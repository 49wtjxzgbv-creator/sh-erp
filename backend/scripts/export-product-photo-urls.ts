/**
 * Companion to `evaluate-photo-matching.ts` (2026-12-07 — "водиш по деталі
 * камерою і щоб воно розпізнавало").
 *
 * Emits a JSON manifest of every product photo with a short-lived presigned
 * URL, so the actual image work can happen on a machine with real CPU. The
 * production box is a single vCPU that only just stopped falling over under
 * normal page loads — running a few hundred neural-net embeddings on it
 * during the working day would put the site straight back down. Presigning
 * is pure I/O and costs it nothing.
 *
 * Read-only: touches no table, generates no files, changes no state.
 *
 *   npx ts-node scripts/export-product-photo-urls.ts <companyId> > photos.json
 */
import 'dotenv/config'; // standalone script, not booted through Nest's ConfigModule — load .env the same way it does
import { PrismaClient } from '@prisma/client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createR2Client, R2_BUCKET } from '../src/modules/files/r2-client';

const COMPANY_ID = process.argv[2];
/** Long enough to download several hundred images on a normal connection, short enough that a leaked manifest goes stale fast. */
const URL_TTL_SECONDS = 60 * 60 * 3;

if (!COMPANY_ID) {
  console.error('Usage: npx ts-node scripts/export-product-photo-urls.ts <companyId> > photos.json');
  process.exit(1);
}

async function main() {
  const prisma = new PrismaClient();
  const r2 = createR2Client();
  try {
    await prisma.$transaction(async (tx) => {
      // RLS (ADR-0002) — see zero-out-warehouse-stock.ts for why this has to
      // be set inside the same transaction.
      await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${COMPANY_ID}'`);

      const photos = await tx.fileAsset.findMany({
        where: { companyId: COMPANY_ID, entityType: 'Product', domain: 'PRODUCT_PHOTO', deletedAt: null },
        select: { id: true, entityId: true, storageKey: true, originalName: true, mimeType: true },
        orderBy: { createdAt: 'asc' },
      });

      const products = await tx.product.findMany({
        where: { companyId: COMPANY_ID, deletedAt: null },
        select: { id: true, article: true, name: true },
      });
      const byId = new Map(products.map((p) => [p.id, p]));

      const items = [];
      for (const photo of photos) {
        const product = byId.get(photo.entityId);
        if (!product) continue; // photo of a since-deleted product — not part of the catalogue to match against
        items.push({
          photoId: photo.id,
          productId: photo.entityId,
          article: product.article,
          name: product.name,
          originalName: photo.originalName,
          mimeType: photo.mimeType,
          url: await getSignedUrl(r2, new GetObjectCommand({ Bucket: R2_BUCKET, Key: photo.storageKey }), {
            expiresIn: URL_TTL_SECONDS,
          }),
        });
      }

      // stdout is the manifest itself, so every human-readable line goes to stderr.
      console.error(`${items.length} photo(s) across ${new Set(items.map((i) => i.productId)).size} product(s)`);
      console.log(JSON.stringify(items, null, 2));
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
