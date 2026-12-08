/**
 * One-off report (2026-11-13) — "витягни мені всі метизи які є сформуй
 * пдф файл ... сформуй як заявку постачальнику на прорахунок цін".
 * Lists every Product in the "А. Метизи" sourcing category (code 'A')
 * and renders them through the EXACT SAME PurchaseRequestRendererService
 * template real заявки use (header, party cards, item table) — a generic
 * price-quote request, not addressed to one specific supplier, so the
 * "Постачальник" party card carries a descriptive label instead of a
 * real supplier name. `qty` is uniformly 1 (this lists the CATALOG, not a
 * real order) — spelled out in the rendered comment so it never reads as
 * an actual order quantity.
 *
 * Run with DATABASE_URL=$MIGRATION_DATABASE_URL (RLS-bypassing superuser
 * connection — same convention as every other one-off script here).
 *
 * Usage: npx ts-node -r tsconfig-paths/register scripts/metizy-rfq-report.ts [--company-slug=131313] [--category-code=A]
 * Output: /tmp/metizy-rfq.pdf
 */
import 'dotenv/config';
import * as fs from 'fs';
import { PrismaClient } from '@prisma/client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createR2Client, R2_BUCKET } from '../src/modules/files/r2-client';
import { PurchaseRequestRendererService } from '../src/modules/procurement/purchase-request-renderer.service';
import { renderHtmlToPdf } from '../src/common/pdf/html-to-pdf';

const OUT_PDF = '/tmp/metizy-rfq.pdf';

async function main() {
  const companySlugArg = process.argv.find((a) => a.startsWith('--company-slug='));
  const companySlug = companySlugArg ? companySlugArg.split('=')[1] : '131313';
  const categoryCodeArg = process.argv.find((a) => a.startsWith('--category-code='));
  const categoryCode = categoryCodeArg ? categoryCodeArg.split('=')[1] : 'A';

  const prisma = new PrismaClient();
  const r2 = createR2Client();

  const company = await prisma.company.findUnique({ where: { slug: companySlug } });
  if (!company) {
    console.error(`No company with slug "${companySlug}" found.`);
    process.exit(1);
  }
  console.log(`Target company: ${company!.name} (slug "${companySlug}")`);

  const category = await prisma.sourcingCategory.findFirst({ where: { companyId: company!.id, code: categoryCode } });
  if (!category) {
    console.error(`No sourcing category with code "${categoryCode}" found for this company.`);
    process.exit(1);
  }
  console.log(`Category: ${category!.name}`);

  const products = await prisma.product.findMany({
    where: { companyId: company!.id, sourcingCategoryId: category!.id, deletedAt: null },
    orderBy: { article: 'asc' },
  });
  console.log(`Found ${products.length} product(s) in this category.`);

  const productIds = products.map((p) => p.id);
  const photos = await prisma.fileAsset.findMany({
    where: { companyId: company!.id, domain: 'PRODUCT_PHOTO', entityType: 'Product', entityId: { in: productIds }, deletedAt: null },
    orderBy: { createdAt: 'desc' }, // newest first — first match per product wins below
  });
  const photoStorageKeyByProductId = new Map<string, string>();
  for (const p of photos) if (!photoStorageKeyByProductId.has(p.entityId)) photoStorageKeyByProductId.set(p.entityId, p.storageKey);

  async function presign(storageKey: string): Promise<string> {
    return getSignedUrl(r2, new GetObjectCommand({ Bucket: R2_BUCKET, Key: storageKey }), { expiresIn: 3600 });
  }

  const items = [];
  for (const p of products) {
    const photoKey = photoStorageKeyByProductId.get(p.id);
    items.push({
      articleSnapshot: p.article,
      productNameSnapshot: p.name,
      qty: 1,
      photoUrl: photoKey ? await presign(photoKey) : null,
    });
  }

  const renderer = new PurchaseRequestRendererService();
  const html = renderer.renderHtml({
    number: `RFQ-${categoryCode}-${new Date().toISOString().slice(0, 10)}`,
    createdAt: new Date(),
    fromName: company!.name,
    fromLogoUrl: null,
    supplier: { name: `Запит на прорахунок цін — ${category!.name}` },
    comment: `Усього позицій: ${products.length}. Прохання прорахувати вартість кожної позиції (одиниця у колонці "Кількість" — не замовна кількість, це перелік усієї номенклатури категорії для прорахунку).`,
    items,
  });

  console.log('Rendering PDF...');
  const pdfBytes = await renderHtmlToPdf(html);
  fs.writeFileSync(OUT_PDF, pdfBytes);
  console.log(`Wrote ${OUT_PDF} (${items.length} item(s)).`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
