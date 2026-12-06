/**
 * "обнули склад зроби все по 0" (2026-12-06) — one-off bulk reset of a
 * single company's warehouse balances to zero.
 *
 * Deliberately NOT a raw `UPDATE warehouse_stock SET qty = 0`. The balance
 * lives in TWO places (`warehouse_stock.qty` per location and the
 * denormalized `products.qty` rollup), and `stock_movements` is a
 * schema-declared immutable ledger whose `qtyAfter` values chain — a blind
 * UPDATE leaves every report reading the stale rollup and puts a permanent
 * unexplained discontinuity in the ledger that cannot be retro-patched.
 * So this mirrors what `StockService#applyMovement` does per movement:
 * post a compensating ADJUST of `-qty`, write the ledger row, and bring
 * both balances down together. History survives; the reset is auditable
 * and could be undone by posting the inverse.
 *
 * THE NON-OBVIOUS PART — reservations must be released in the same pass.
 * `WarehouseStock.reservedQty` is a running counter that every reservation
 * path assumes satisfies `reservedQty <= qty`
 * (`StockReservationService#grantReservation` clamps with
 * `GREATEST(qty - reservedQty, 0)`). Zeroing `qty` while leaving
 * `reservedQty` populated makes available stock negative, at which point
 * EVERY future reservation silently grants 0 — including the automatic one
 * on NEW→IN_PRODUCTION — and production orders stop being startable. That
 * failure is silent, which is exactly why it is handled here rather than
 * left to a follow-up script.
 *
 * `OrderMaterialRequirement.qtyFromStock` is brought to 0 only for ACTIVE
 * (NEW/IN_PRODUCTION) orders: it is a coverage decision that is no longer
 * true once the stock is gone. Rows on COMPLETED/CANCELLED orders are left
 * untouched — those are closed historical records and rewriting them would
 * falsify what was actually decided at the time, for no functional gain.
 *
 * Read-only by default (prints exactly what it would change and touches
 * nothing). Pass APPLY=1 to write.
 *
 *   npx ts-node scripts/zero-out-warehouse-stock.ts <companyId>
 *   APPLY=1 npx ts-node scripts/zero-out-warehouse-stock.ts <companyId>
 *
 * KNOWN LANDMINE, left in place by explicit decision (2026-12-06): an
 * InventorySession that is still IN_PROGRESS snapshotted `expectedQty` when
 * it was opened, and completing it posts INVENTORY_RECONCILIATION movements
 * that would RESTORE the stock this script zeroed. This script refuses to
 * run while such a session exists unless ALLOW_OPEN_INVENTORY=1 is set, so
 * nobody hits that by accident without having been told.
 */
import 'dotenv/config'; // standalone script, not booted through Nest's ConfigModule — load .env the same way it does
import { PrismaClient } from '@prisma/client';

const COMPANY_ID = process.argv[2];
const APPLY = process.env.APPLY === '1';
const ALLOW_OPEN_INVENTORY = process.env.ALLOW_OPEN_INVENTORY === '1';

/** Statuses whose coverage decisions are still live and so must reflect the now-empty stock. */
const ACTIVE_ORDER_STATUSES = ['NEW', 'IN_PRODUCTION'] as const;

if (!COMPANY_ID) {
  console.error('Usage: [APPLY=1] npx ts-node scripts/zero-out-warehouse-stock.ts <companyId>');
  process.exit(1);
}

function n(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

async function main() {
  const prisma = new PrismaClient();
  try {
    // warehouse_stock / stock_reservations / products / order_material_requirements
    // are all RLS-protected (ADR-0002) and fail closed with zero rows unless
    // `app.current_company_id` is set inside the SAME transaction (SET LOCAL is
    // transaction-scoped). Mirrors PrismaService#runInTenantTransaction.
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${COMPANY_ID}'`);

        // Printed as a deliberate safety read-back: this script is destructive
        // and company-scoped, so the operator sees the NAME of what they are
        // about to empty, not just the uuid they typed.
        const company = await tx.company.findUnique({ where: { id: COMPANY_ID }, select: { name: true } });
        if (!company) throw new Error(`Company ${COMPANY_ID} not found (or not visible under this role).`);
        console.log(`\nCompany: ${company.name} (${COMPANY_ID})`);
        console.log(APPLY ? '*** APPLY MODE — this WILL write ***\n' : '--- DRY RUN (nothing will be written) ---\n');

        const openSessions = await tx.inventorySession.findMany({
          where: { companyId: COMPANY_ID, status: 'IN_PROGRESS' },
          select: { id: true, name: true, startedAt: true },
        });
        if (openSessions.length > 0) {
          console.log(`!! ${openSessions.length} inventory session(s) still IN_PROGRESS:`);
          for (const s of openSessions) console.log(`     "${s.name}" opened ${s.startedAt.toISOString().slice(0, 10)}`);
          console.log('   Completing one of these AFTER this reset would post reconciliation');
          console.log('   movements and RESTORE the stock. Nobody must press "Завершити" on them.\n');
          if (APPLY && !ALLOW_OPEN_INVENTORY) {
            throw new Error('Refusing to apply while an inventory session is open. Re-run with ALLOW_OPEN_INVENTORY=1 to proceed anyway.');
          }
        }

        const stocks = await tx.warehouseStock.findMany({
          where: { companyId: COMPANY_ID },
          select: { id: true, productId: true, warehouseId: true, qty: true, reservedQty: true },
        });
        const toZeroQty = stocks.filter((s) => n(s.qty) !== 0);
        const toZeroReserved = stocks.filter((s) => n(s.reservedQty) !== 0);

        const reservations = await tx.stockReservation.findMany({
          where: { companyId: COMPANY_ID, qty: { gt: 0 } },
          select: { id: true, qty: true, releasedQty: true, customerOrderId: true },
        });

        const requirements = await tx.orderMaterialRequirement.findMany({
          where: { companyId: COMPANY_ID, qtyFromStock: { gt: 0 }, customerOrder: { status: { in: [...ACTIVE_ORDER_STATUSES] } } },
          select: { id: true, qtyFromStock: true },
        });

        const productsNonZero = await tx.product.count({ where: { companyId: COMPANY_ID, qty: { not: 0 } } });

        // Stock is allowed to go negative in this system (production can consume
        // past the recorded balance), so "zero everything" moves rows in BOTH
        // directions. Reported split so the operator isn't surprised that some
        // balances go UP.
        const positives = toZeroQty.filter((s) => n(s.qty) > 0);
        const negatives = toZeroQty.filter((s) => n(s.qty) < 0);

        console.log('Will change:');
        console.log(`  warehouse_stock.qty       → 0   : ${toZeroQty.length} row(s)`);
        console.log(`      of which written DOWN to 0  : ${positives.length} row(s), −${n(positives.reduce((a, s) => a + n(s.qty), 0)).toFixed(3)} units`);
        console.log(`      of which raised UP to 0     : ${negatives.length} row(s), +${Math.abs(n(negatives.reduce((a, s) => a + n(s.qty), 0))).toFixed(3)} units (already negative)`);
        console.log(`  warehouse_stock.reservedQty → 0 : ${toZeroReserved.length} row(s), ${n(toZeroReserved.reduce((a, s) => a + n(s.reservedQty), 0)).toFixed(3)} units`);
        console.log(`  stock_reservations released      : ${reservations.length} row(s), ${n(reservations.reduce((a, r) => a + n(r.qty), 0)).toFixed(3)} units across ${new Set(reservations.map((r) => r.customerOrderId)).size} order(s)`);
        console.log(`  products.qty              → 0   : ${productsNonZero} row(s)`);
        console.log(`  requirements.qtyFromStock → 0   : ${requirements.length} row(s) on active orders only, ${n(requirements.reduce((a, r) => a + n(r.qtyFromStock), 0)).toFixed(3)} units`);
        console.log(`  stock_movements ADJUST posted    : ${toZeroQty.length} new ledger row(s)\n`);

        if (!APPLY) {
          console.log('Nothing written. Re-run with APPLY=1 to perform the reset.\n');
          return;
        }

        // 1) Release the holds FIRST, paired exactly as StockReservationService#release
        //    does it: the reservation row's live qty moves into releasedQty (so the
        //    "everything ever reserved" invariant qty+consumedQty+releasedQty holds),
        //    and the denormalized counter on warehouse_stock is reset to match.
        for (const r of reservations) {
          await tx.stockReservation.update({
            where: { id: r.id },
            data: { qty: 0, releasedQty: n(r.releasedQty) + n(r.qty) },
          });
        }
        for (const s of toZeroReserved) {
          await tx.warehouseStock.update({ where: { id: s.id }, data: { reservedQty: 0 } });
        }

        // 2) Post a compensating ADJUST per (product, warehouse) and bring the
        //    per-location balance down with it, so the ledger explains the change.
        for (const s of toZeroQty) {
          await tx.stockMovement.create({
            data: {
              companyId: COMPANY_ID,
              productId: s.productId,
              warehouseId: s.warehouseId,
              type: 'ADJUST',
              // Numeric negation, not string interpolation: a balance that is
              // ALREADY negative (99 of 180 rows on this company — production
              // may consume past the recorded qty) produced "--32" and was
              // rejected by Prisma. The delta is whatever brings qty to 0.
              qtyDelta: -n(s.qty),
              qtyAfter: 0,
              comment: 'Bulk reset of warehouse stock to zero (scripted)',
              // No actorUserId on purpose: nobody clicked this per-product, it was
              // one scripted bulk operation — the AuditEvent below records the run.
              sourceType: 'Script',
            },
          });
          await tx.warehouseStock.update({ where: { id: s.id }, data: { qty: 0 } });
        }

        // 3) The denormalized rollup every report/dashboard/planner actually reads.
        await tx.product.updateMany({ where: { companyId: COMPANY_ID, qty: { not: 0 } }, data: { qty: 0 } });

        // 4) Coverage decisions on still-live orders — no longer true with no stock.
        for (const req of requirements) {
          await tx.orderMaterialRequirement.update({ where: { id: req.id }, data: { qtyFromStock: 0 } });
        }

        await tx.auditEvent.create({
          data: {
            companyId: COMPANY_ID,
            actorUserId: null,
            action: 'stock.bulk_zeroed',
            entityType: 'Company',
            entityId: COMPANY_ID,
            after: {
              warehouseStockRowsZeroed: toZeroQty.length,
              unitsRemoved: toZeroQty.reduce((a, s) => a + n(s.qty), 0),
              reservationsReleased: reservations.length,
              reservedUnitsReleased: reservations.reduce((a, r) => a + n(r.qty), 0),
              productsZeroed: productsNonZero,
              requirementsReset: requirements.length,
            },
          },
        });

        console.log('Done. Stock, reservations and the products rollup are all at zero.\n');
      },
      // 180 movements + 180 balance updates + 85 releases + 269 requirement
      // resets in one atomic transaction — comfortably past the 5s default.
      { timeout: 120_000 },
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
