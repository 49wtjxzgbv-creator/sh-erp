/**
 * One-time backfill (2026-11-09) — "у порталі постачальника гармата це не
 * оновилось, у нього є оцінене замовлення від 03.11.2026 з нього ціни не
 * підтягнулися в його каталог". The supplier-quoted-price -> catalog-price
 * sync (SupplierCatalogService#recordSupplierQuotedPrices) only runs going
 * forward, from the moment it was deployed — any PurchaseRequestItem a
 * supplier had already quoted BEFORE that never got its price synced into
 * ProductSupplier.supplierOfferedPrice. This script applies that exact same
 * rule retroactively to every already-quoted line in the whole database.
 *
 * "Latest quote wins" per (supplierId, productId) — same as if every
 * historical quote had been submitted through quotePurchaseRequest in
 * chronological order, so a product quoted more than once across several
 * заявки ends up with its MOST RECENT price, not an arbitrary one.
 *
 * Usage:
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-supplier-catalog-prices.ts            # dry run, prints what would change
 *   npx ts-node -r tsconfig-paths/register scripts/backfill-supplier-catalog-prices.ts --apply     # actually writes
 */
import { PrismaClient } from '@prisma/client';

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient();

  const rows = await prisma.purchaseRequestItem.findMany({
    where: { supplierQuotedPrice: { not: null }, productId: { not: null } },
    select: {
      productId: true,
      articleSnapshot: true,
      supplierQuotedPrice: true,
      purchaseRequest: {
        select: { companyId: true, supplierId: true, number: true, supplierRespondedAt: true, createdAt: true, supplier: { select: { name: true } } },
      },
    },
  });

  type Candidate = { companyId: string; supplierId: string; supplierName: string; productId: string; article: string; price: number; at: Date; requestNumber: string };
  const latestByKey = new Map<string, Candidate>();

  for (const row of rows) {
    const pr = row.purchaseRequest;
    if (!pr.supplierId) continue; // free-text supplier, no catalog to update
    const at = pr.supplierRespondedAt ?? pr.createdAt;
    const key = `${pr.supplierId}:${row.productId}`;
    const existing = latestByKey.get(key);
    if (existing && existing.at >= at) continue;
    latestByKey.set(key, {
      companyId: pr.companyId,
      supplierId: pr.supplierId,
      supplierName: pr.supplier?.name ?? pr.supplierId,
      productId: row.productId!,
      article: row.articleSnapshot,
      price: Number(row.supplierQuotedPrice),
      at,
      requestNumber: pr.number,
    });
  }

  const candidates = [...latestByKey.values()];
  console.log(`Found ${candidates.length} (supplier, product) catalog price(s) to backfill from ${rows.length} quoted line(s) total.`);
  for (const c of candidates) {
    console.log(`  ${c.supplierName} — ${c.article}: ${c.price} (from ${c.requestNumber}, ${c.at.toISOString().slice(0, 10)})`);
  }

  if (!apply) {
    console.log('\nDry run only — rerun with --apply to write these into ProductSupplier.supplierOfferedPrice.');
    await prisma.$disconnect();
    return;
  }

  for (const c of candidates) {
    await prisma.productSupplier.upsert({
      where: { productId_supplierId: { productId: c.productId, supplierId: c.supplierId } },
      create: { companyId: c.companyId, productId: c.productId, supplierId: c.supplierId, supplierOfferedPrice: c.price },
      update: { supplierOfferedPrice: c.price },
    });
  }
  console.log(`\nApplied ${candidates.length} catalog price update(s).`);
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('BACKFILL FAILED:', err);
  process.exit(1);
});
