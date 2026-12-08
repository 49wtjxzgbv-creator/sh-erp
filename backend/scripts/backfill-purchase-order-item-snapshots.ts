/**
 * One-time backfill (2026-11-09) — "тай у друці плана виробництва також
 * нічого не змінилось з назвою і артикулом". The createPurchaseOrdersFromGroups
 * fix (customer-order-shortage.service.ts) only changes how NEW
 * PurchaseOrderItem rows get created — it does nothing for rows already
 * created with the bug: `articleSnapshot` and `productNameSnapshot` both
 * stamped with the same combined "article — name" string. Every affected
 * row still has a real `productId`, so the correct fix is to re-derive
 * both fields straight from the live Product row (confirmed in production:
 * 347 rows, all PRODUCT-kind with a real productId resolving to a Product
 * whose own article/name exactly reconstruct the old combined string).
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-purchase-order-item-snapshots.ts            # dry run
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-purchase-order-item-snapshots.ts --apply     # actually writes
 */
import { PrismaClient } from '@prisma/client';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const items = await prisma.purchaseOrderItem.findMany({
    where: { productId: { not: null } },
    select: { id: true, productId: true, articleSnapshot: true, productNameSnapshot: true },
  });
  const affected = items.filter((i) => i.articleSnapshot === i.productNameSnapshot);

  console.log(`Found ${affected.length} affected PurchaseOrderItem row(s) out of ${items.length} product-linked lines scanned.`);

  const productIds = [...new Set(affected.map((i) => i.productId as string))];
  const products = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, article: true, name: true } });
  const productById = new Map(products.map((p) => [p.id, p]));

  let skippedNoProduct = 0;
  const updates: { id: string; article: string; name: string; oldCombined: string }[] = [];
  for (const item of affected) {
    const product = productById.get(item.productId as string);
    if (!product) {
      skippedNoProduct++;
      continue;
    }
    updates.push({ id: item.id, article: product.article, name: product.name, oldCombined: item.articleSnapshot });
  }

  for (const u of updates.slice(0, 20)) {
    console.log(`  [${u.id}] "${u.oldCombined}" -> articleSnapshot="${u.article}", productNameSnapshot="${u.name}"`);
  }
  if (updates.length > 20) console.log(`  ...and ${updates.length - 20} more`);
  if (skippedNoProduct > 0) console.log(`Skipped ${skippedNoProduct} row(s) whose productId no longer resolves to a live Product.`);

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write these corrected snapshots.');
    await prisma.$disconnect();
    return;
  }

  for (const u of updates) {
    await prisma.purchaseOrderItem.update({
      where: { id: u.id },
      data: { articleSnapshot: u.article, productNameSnapshot: u.name },
    });
  }
  console.log(`\nApplied ${updates.length} corrected snapshot(s).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BACKFILL FAILED:', err);
  process.exit(1);
});
