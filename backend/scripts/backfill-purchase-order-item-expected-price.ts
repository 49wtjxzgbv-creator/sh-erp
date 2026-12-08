/**
 * One-time backfill (2026-11-09) — "так [backfill the already-created 26
 * rows]". The customer-order-shortage.service.ts fix (resolveLinkPrice
 * falling back to ProductSupplier.supplierOfferedPrice) only applies to
 * NEW shortage-driven PurchaseOrders going forward. The 5 PurchaseOrders
 * already created earlier today for ТзОВ "Гармата Україна" (and any other
 * historical row in the same situation, for any supplier) still have
 * `expectedPrice: null` on the lines that were missing a staff-entered
 * price at the time, even though the supplier's own catalog price
 * (supplierOfferedPrice) is now known. This fills those in — never
 * touches a line that already has an expectedPrice, and never touches
 * `actualPrice` (a real receive already happened) at all.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-purchase-order-item-expected-price.ts            # dry run
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-purchase-order-item-expected-price.ts --apply     # actually writes
 */
import { PrismaClient } from '@prisma/client';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const items = await prisma.purchaseOrderItem.findMany({
    where: { expectedPrice: null, productId: { not: null } },
    select: {
      id: true,
      articleSnapshot: true,
      productId: true,
      purchaseOrder: { select: { id: true, number: true, supplierId: true, supplierNameSnapshot: true } },
    },
  });
  const withSupplier = items.filter((i) => i.purchaseOrder.supplierId != null);

  const pairs = [...new Set(withSupplier.map((i) => `${i.productId}:${i.purchaseOrder.supplierId}`))];
  const links = await prisma.productSupplier.findMany({
    where: { OR: withSupplier.map((i) => ({ productId: i.productId as string, supplierId: i.purchaseOrder.supplierId as string })) },
    select: { productId: true, supplierId: true, supplierOfferedPrice: true },
  });
  const priceByPair = new Map(
    links.filter((l) => l.supplierOfferedPrice != null).map((l) => [`${l.productId}:${l.supplierId}`, Number(l.supplierOfferedPrice)]),
  );

  const updates = withSupplier
    .map((i) => ({
      itemId: i.id,
      article: i.articleSnapshot,
      orderNumber: i.purchaseOrder.number,
      supplierName: i.purchaseOrder.supplierNameSnapshot,
      price: priceByPair.get(`${i.productId}:${i.purchaseOrder.supplierId}`),
    }))
    .filter((u): u is typeof u & { price: number } => u.price != null);

  console.log(`Found ${updates.length} PurchaseOrderItem line(s) with no expectedPrice that now have a known supplierOfferedPrice (scanned ${pairs.length} distinct product/supplier pairs).`);
  for (const u of updates) {
    console.log(`  [${u.orderNumber}] ${u.supplierName} — ${u.article}: expectedPrice <- ${u.price}`);
  }

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write these.');
    await prisma.$disconnect();
    return;
  }

  for (const u of updates) {
    await prisma.purchaseOrderItem.update({ where: { id: u.itemId }, data: { expectedPrice: u.price } });
  }
  console.log(`\nApplied ${updates.length} expectedPrice update(s).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BACKFILL FAILED:', err);
  process.exit(1);
});
