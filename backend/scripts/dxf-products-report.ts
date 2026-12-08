/**
 * One-off report (2026-11-12) — "сфорфуй мені список всіх товарів в який є
 * dxf файли зроби цей список як заявку постачальнику щоб так виглядало".
 * Finds every Product with at least one PRODUCT_DOCUMENT FileAsset whose
 * filename ends in .dxf, renders them through the EXACT SAME
 * PurchaseRequestRendererService template real заявки use (same header,
 * party cards, item table), and separately downloads the real DXF bytes
 * from R2 so each can be sent to Telegram as its own document — the PDF
 * is a readable index, not a container for the DXFs (same "CAD sources
 * have no printable page rendering" reasoning PurchaseRequestPdfService's
 * own mergeAttachments already documents).
 *
 * `qty` in the rendered table is repurposed to show how many DXF files
 * are attached to that line (almost always 1; a few parts have 2 — e.g. a
 * flat pattern plus a "розгортка" unfold) — the comment on the generated
 * PDF spells this out so it doesn't read as an actual order quantity.
 *
 * Run with DATABASE_URL + R2_* env vars from /etc/sh-erp/backend.env on
 * the VPS (plain PrismaClient, bypasses RLS — read-only here, so that's
 * fine; same convention as the other one-off scripts in this directory).
 *
 * Usage: npx ts-node -r tsconfig-paths/register scripts/dxf-products-report.ts [--company-slug=131313]
 * Outputs: /tmp/dxf-products-list.pdf, /tmp/dxf-files/<article>__<original filename>.dxf
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createR2Client, R2_BUCKET } from '../src/modules/files/r2-client';
import { PurchaseRequestRendererService } from '../src/modules/procurement/purchase-request-renderer.service';
import { renderHtmlToPdf } from '../src/common/pdf/html-to-pdf';

const OUT_PDF = '/tmp/dxf-products-list.pdf';
const OUT_DIR = '/tmp/dxf-files';

async function getObjectBytes(r2: ReturnType<typeof createR2Client>, storageKey: string): Promise<Buffer> {
  const object = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: storageKey }));
  const chunks: Buffer[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- AWS SDK v3's Body is a Node Readable at runtime here, typed as a browser/Node union.
  for await (const chunk of object.Body as any) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function main() {
  const companySlugArg = process.argv.find((a) => a.startsWith('--company-slug='));
  const companySlug = companySlugArg ? companySlugArg.split('=')[1] : '131313';

  const prisma = new PrismaClient();
  const r2 = createR2Client();

  const company = await prisma.company.findUnique({ where: { slug: companySlug } });
  if (!company) {
    console.error(`No company with slug "${companySlug}" found.`);
    process.exit(1);
  }
  console.log(`Target company: ${company!.name} (slug "${companySlug}")`);

  const dxfFiles = await prisma.fileAsset.findMany({
    where: {
      companyId: company!.id,
      domain: 'PRODUCT_DOCUMENT',
      entityType: 'Product',
      deletedAt: null,
      originalName: { endsWith: '.dxf', mode: 'insensitive' },
    },
    orderBy: { createdAt: 'asc' },
  });

  const dxfByProductId = new Map<string, typeof dxfFiles>();
  for (const f of dxfFiles) {
    const arr = dxfByProductId.get(f.entityId) ?? [];
    arr.push(f);
    dxfByProductId.set(f.entityId, arr);
  }
  const productIds = [...dxfByProductId.keys()];
  console.log(`Found ${dxfFiles.length} DXF file(s) across ${productIds.length} product(s).`);

  const products = await prisma.product.findMany({
    where: { id: { in: productIds }, companyId: company!.id, deletedAt: null },
    orderBy: { article: 'asc' },
  });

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
      qty: (dxfByProductId.get(p.id) ?? []).length,
      photoUrl: photoKey ? await presign(photoKey) : null,
    });
  }

  const renderer = new PurchaseRequestRendererService();
  const html = renderer.renderHtml({
    number: `DXF-${new Date().toISOString().slice(0, 10)}`,
    createdAt: new Date(),
    fromName: company!.name,
    fromLogoUrl: null,
    supplier: { name: 'Перелік товарів з прикріпленими DXF-кресленнями' },
    comment: `Усього позицій: ${products.length}, DXF-файлів: ${dxfFiles.length}. У колонці "Кількість" — число прикріплених DXF-файлів до цієї позиції (не замовна кількість).`,
    items,
  });

  console.log('Rendering PDF...');
  const pdfBytes = await renderHtmlToPdf(html);
  fs.writeFileSync(OUT_PDF, pdfBytes);
  console.log(`Wrote ${OUT_PDF} (${items.length} item(s)).`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  let downloaded = 0;
  for (const p of products) {
    for (const f of dxfByProductId.get(p.id) ?? []) {
      const bytes = await getObjectBytes(r2, f.storageKey);
      const safeName = `${p.article}__${f.originalName}`.replace(/[/\\]/g, '_');
      fs.writeFileSync(path.join(OUT_DIR, safeName), bytes);
      downloaded++;
    }
  }
  console.log(`Downloaded ${downloaded} DXF file(s) to ${OUT_DIR}.`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
