/**
 * Bulk-refresh OrderMaterialRequirement.requiredQty for every EXISTING row
 * on both live orders. requiredQty is a locked-at-the-moment snapshot by
 * design (customer-order-shortage.service.ts's own header comment) — fine
 * for a stable BOM, but this session changed the underlying calculation
 * TWICE in a row (finished-goods offset, then switched from an automatic
 * IN_STOCK guess to the order's own explicit SubAssemblyReservation claim),
 * so every row touched by a "Забронювати зі складу" click under either of
 * the earlier, now-superseded versions is carrying a stale number.
 *
 * Reimplements buildPools/walkAssembly's CURRENT logic (as of
 * customer-order-shortage.service.ts on this same commit — kept in lockstep
 * manually since this is a standalone script, not a Nest-DI caller of the
 * real service) read-only against assemblyComponent/assemblySupplier/
 * subAssemblyReservation, and writes back ONLY requiredQty + qtyToPurchase
 * (= max(requiredQty - existing qtyFromStock, 0)) for rows that already
 * exist. Never touches qtyFromStock or any StockReservation/WarehouseStock
 * row — reservation itself stays a separate, explicit step via the normal
 * "Забронювати зі складу" button afterward.
 *
 * DRY_RUN by default; APPLY=1 writes.
 */
import 'dotenv/config';
import { PrismaClient, Prisma } from '@prisma/client';

const COMPANY_ID = process.argv[2];
const APPLY = process.env.APPLY === '1';

async function buildProductPool(
  tx: any,
  companyId: string,
  orderId: string,
  items: { assemblyId: string; qty: any }[],
): Promise<Map<string, number>> {
  const productPool = new Map<string, number>();
  const claimedStock = new Map<string, number>();

  async function drawFromClaimedStock(assemblyId: string, neededQty: number): Promise<number> {
    if (!claimedStock.has(assemblyId)) {
      const row = await tx.subAssemblyReservation.findUnique({
        where: { companyId_customerOrderId_assemblyId: { companyId, customerOrderId: orderId, assemblyId } },
      });
      claimedStock.set(assemblyId, row ? Number(row.qty) : 0);
    }
    const available = claimedStock.get(assemblyId)!;
    const fromStock = Math.min(neededQty, available);
    claimedStock.set(assemblyId, available - fromStock);
    return neededQty - fromStock;
  }

  async function walk(assemblyId: string, qtyOfAssembly: number, visited: Set<string>) {
    if (visited.has(assemblyId)) throw new Error(`Circular BOM at ${assemblyId}`);
    visited.add(assemblyId);
    const components = await tx.assemblyComponent.findMany({ where: { companyId, assemblyId } });
    for (const line of components) {
      const neededQty = qtyOfAssembly * Number(line.qtyPerUnit);
      if (line.componentType === 'PRODUCT' && line.productId) {
        productPool.set(line.productId, (productPool.get(line.productId) ?? 0) + neededQty);
      } else if (line.componentType === 'ASSEMBLY' && line.subAssemblyId) {
        const sub = await tx.assembly.findUnique({ where: { id: line.subAssemblyId } });
        if (!sub) continue;
        const hasSupplierLink = Boolean(sub.defaultSupplierId) || (await tx.assemblySupplier.count({ where: { companyId, assemblyId: line.subAssemblyId } })) > 0;
        if (hasSupplierLink) continue; // bought whole — not this script's concern (assemblyBuyPool)
        const stillToBuild = await drawFromClaimedStock(line.subAssemblyId, neededQty);
        if (stillToBuild > 0) await walk(line.subAssemblyId, stillToBuild, visited);
      }
    }
    visited.delete(assemblyId);
  }

  for (const item of items) {
    const stillToBuild = await drawFromClaimedStock(item.assemblyId, Number(item.qty));
    if (stillToBuild > 0) await walk(item.assemblyId, stillToBuild, new Set());
  }
  return productPool;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${COMPANY_ID}'`);

        const orders = await tx.customerOrder.findMany({ where: { companyId: COMPANY_ID, status: { in: ['NEW', 'IN_PRODUCTION'] } }, include: { items: true } });
        const products = await tx.product.findMany({ where: { companyId: COMPANY_ID }, select: { id: true, article: true } });
        const articleById = new Map(products.map((p: any) => [p.id, p.article]));

        let totalChanged = 0;
        for (const order of orders) {
          const productPool = await buildProductPool(tx, COMPANY_ID, order.id, order.items as any[]);
          const existingReqs = await tx.orderMaterialRequirement.findMany({ where: { customerOrderId: order.id } });
          console.log(`\n=== Order ${order.orderNumber ?? order.id} (${existingReqs.length} existing requirement rows) ===`);
          for (const req of existingReqs) {
            const trueRequired = productPool.get(req.productId) ?? 0;
            const oldRequired = Number(req.requiredQty);
            if (trueRequired === oldRequired) continue;
            const qtyFromStock = Number(req.qtyFromStock);
            const newQtyToPurchase = Math.max(trueRequired - qtyFromStock, 0);
            totalChanged++;
            console.log(
              `  ${articleById.get(req.productId) ?? req.productId}: requiredQty ${oldRequired} -> ${trueRequired}, ` +
                `qtyToPurchase ${req.qtyToPurchase} -> ${newQtyToPurchase} (qtyFromStock unchanged at ${qtyFromStock})`,
            );
            if (APPLY) {
              await tx.orderMaterialRequirement.update({
                where: { id: req.id },
                data: { requiredQty: new Prisma.Decimal(trueRequired), qtyToPurchase: new Prisma.Decimal(newQtyToPurchase) },
              });
            }
          }
        }
        console.log(`\n${APPLY ? 'Applied' : 'Would change'}: ${totalChanged} row(s) total.`);
        if (!APPLY) console.log('DRY RUN — re-run with APPLY=1 to write.');
      },
      { timeout: 60000 },
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
