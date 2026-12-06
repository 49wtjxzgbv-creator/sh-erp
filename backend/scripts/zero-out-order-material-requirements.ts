/**
 * "там де не вистачає для резервації залишилось" (2026-12-06) — companion to
 * zero-out-warehouse-stock.ts.
 *
 * That script emptied the warehouse, which correctly made the warehouse
 * page's RED "Не вистачає для резервації" column jump to its maximum:
 * `getGlobalShortageByProduct` computes `requiredQty - (reserved + consumed)`
 * over ACTIVE orders, and with every reservation released there is nothing
 * left covering the demand. The number was never stale — it is the honest
 * outstanding demand of the open orders. Zeroing it therefore means
 * clearing the DEMAND, which is a separate decision from clearing stock,
 * and this script is that separate step.
 *
 * Values are zeroed, rows are NOT deleted: `PurchaseOrderItem` carries a FK
 * to `OrderMaterialRequirement` (and `fulfillingPurchaseRequestItemId`
 * links the other way), so deleting would either fail or strand those
 * links. Zeroing leaves every reference intact and makes the shortage
 * computation yield 0 just the same.
 *
 * Only ACTIVE (NEW/IN_PRODUCTION) orders are touched — those are the only
 * ones the shortage calculation reads (`ACTIVE_ORDER_STATUSES` in
 * stock-reservation.service.ts). Requirements on COMPLETED/CANCELLED
 * orders are closed historical records and are left exactly as they are.
 *
 * REVERSIBLE: `refresh-requirement-snapshots.ts` recomputes requiredQty
 * from the orders' own BOM, and the app itself rebuilds requirements
 * whenever an order's items are edited — so this is not a one-way door.
 *
 * Read-only by default. Pass APPLY=1 to write.
 *
 *   npx ts-node scripts/zero-out-order-material-requirements.ts <companyId>
 *   APPLY=1 npx ts-node scripts/zero-out-order-material-requirements.ts <companyId>
 */
import 'dotenv/config'; // standalone script, not booted through Nest's ConfigModule — load .env the same way it does
import { PrismaClient } from '@prisma/client';

const COMPANY_ID = process.argv[2];
const APPLY = process.env.APPLY === '1';

/** Mirrors ACTIVE_ORDER_STATUSES in stock-reservation.service.ts — the only statuses the shortage figure reads. */
const ACTIVE_ORDER_STATUSES = ['NEW', 'IN_PRODUCTION'] as const;

if (!COMPANY_ID) {
  console.error('Usage: [APPLY=1] npx ts-node scripts/zero-out-order-material-requirements.ts <companyId>');
  process.exit(1);
}

function n(value: unknown): number {
  return value === null || value === undefined ? 0 : Number(value);
}

async function main() {
  const prisma = new PrismaClient();
  try {
    // RLS (ADR-0002): fails closed with zero rows unless app.current_company_id
    // is set inside the SAME transaction. See zero-out-warehouse-stock.ts.
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${COMPANY_ID}'`);

        const company = await tx.company.findUnique({ where: { id: COMPANY_ID }, select: { name: true } });
        if (!company) throw new Error(`Company ${COMPANY_ID} not found (or not visible under this role).`);
        console.log(`\nCompany: ${company.name} (${COMPANY_ID})`);
        console.log(APPLY ? '*** APPLY MODE — this WILL write ***\n' : '--- DRY RUN (nothing will be written) ---\n');

        const rows = await tx.orderMaterialRequirement.findMany({
          where: {
            companyId: COMPANY_ID,
            customerOrder: { status: { in: [...ACTIVE_ORDER_STATUSES] } },
            OR: [{ requiredQty: { not: 0 } }, { qtyFromStock: { not: 0 } }, { qtyToPurchase: { not: 0 } }],
          },
          select: {
            id: true,
            requiredQty: true,
            qtyFromStock: true,
            qtyToPurchase: true,
            customerOrder: { select: { orderNumber: true, clientName: true, status: true } },
          },
        });

        if (rows.length === 0) {
          console.log('Nothing to do — every active order already has zero requirements.\n');
          return;
        }

        // Per-order breakdown, so the operator sees WHOSE demand is being cleared.
        const byOrder = new Map<string, { lines: number; required: number; status: string }>();
        for (const r of rows) {
          const label = `${r.customerOrder.orderNumber ?? '(без номера)'} — ${r.customerOrder.clientName}`;
          const acc = byOrder.get(label) ?? { lines: 0, required: 0, status: r.customerOrder.status };
          acc.lines += 1;
          acc.required += n(r.requiredQty);
          byOrder.set(label, acc);
        }

        console.log(`Will zero requiredQty / qtyFromStock / qtyToPurchase on ${rows.length} requirement row(s):\n`);
        for (const [label, acc] of [...byOrder.entries()].sort((a, b) => b[1].required - a[1].required)) {
          console.log(`  ${acc.status.padEnd(14)} ${label}`);
          console.log(`      ${acc.lines} line(s), requiredQty ${acc.required.toFixed(3)} → 0`);
        }
        console.log(`\n  Total demand cleared: ${rows.reduce((a, r) => a + n(r.requiredQty), 0).toFixed(3)} units`);
        console.log('  (COMPLETED/CANCELLED orders are not touched.)\n');

        if (!APPLY) {
          console.log('Nothing written. Re-run with APPLY=1 to perform the reset.\n');
          return;
        }

        const result = await tx.orderMaterialRequirement.updateMany({
          where: { id: { in: rows.map((r) => r.id) } },
          data: { requiredQty: 0, qtyFromStock: 0, qtyToPurchase: 0 },
        });

        await tx.auditEvent.create({
          data: {
            companyId: COMPANY_ID,
            actorUserId: null,
            action: 'order_material_requirements.bulk_zeroed',
            entityType: 'Company',
            entityId: COMPANY_ID,
            after: {
              requirementRowsZeroed: result.count,
              demandCleared: rows.reduce((a, r) => a + n(r.requiredQty), 0),
              orders: [...byOrder.keys()],
            },
          },
        });

        console.log(`Done. ${result.count} requirement row(s) zeroed — "Не вистачає для резервації" is now 0.\n`);
      },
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
