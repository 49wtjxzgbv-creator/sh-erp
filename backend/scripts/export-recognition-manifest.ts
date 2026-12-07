/**
 * Emits everything the part-recognition reference set is built from
 * (2026-12-07): every product and виріб, with presigned URLs for its photos
 * AND for its 3D model where one exists.
 *
 * Why both — measured, not assumed. Photo-to-photo matching scored 79.7%
 * top-1 / 91.4% top-5 over 360 held-out queries on this catalogue, and its
 * failures were almost entirely parts that look identical and differ only in
 * size. The other weakness is structural: a photo captures ONE viewpoint, so
 * a part held at an unfamiliar angle has nothing close to match against.
 * Models fix that half — they can be rendered from as many angles as we
 * like — which is why their URLs come out of here alongside the photos.
 *
 * Model preference mirrors `SourcingAppService#findModelAndDocuments` so the
 * renders come from the same GLB the app itself shows: optimised, then
 * mobile-optimised, then the STEP-converted one, then a plain .glb upload.
 *
 * Read-only. Presigning is pure I/O — the heavy rendering and embedding
 * happen off this box, which is a single vCPU serving the live app.
 *
 *   npx ts-node scripts/export-recognition-manifest.ts <companyId> > manifest.json
 */
import 'dotenv/config'; // standalone script, not booted through Nest's ConfigModule — load .env the same way it does
import { PrismaClient } from '@prisma/client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createR2Client, R2_BUCKET } from '../src/modules/files/r2-client';

const COMPANY_ID = process.argv[2];
const URL_TTL_SECONDS = 60 * 60 * 6;

if (!COMPANY_ID) {
  console.error('Usage: npx ts-node scripts/export-recognition-manifest.ts <companyId> > manifest.json');
  process.exit(1);
}

type FileRow = {
  id: string;
  entityId: string;
  storageKey: string;
  originalName: string;
  optimizedStorageKey: string | null;
  mobileOptimizedStorageKey: string | null;
  convertedStorageKey: string | null;
};

/** Same order of preference the Mini App's own 3D viewer uses, so renders match what staff see on screen. */
function bestModelKey(file: FileRow): string | null {
  if (file.optimizedStorageKey) return file.optimizedStorageKey;
  if (file.mobileOptimizedStorageKey) return file.mobileOptimizedStorageKey;
  if (file.convertedStorageKey) return file.convertedStorageKey;
  return /\.glb$/i.test(file.originalName) ? file.storageKey : null;
}

async function main() {
  const prisma = new PrismaClient();
  const r2 = createR2Client();
  const sign = (key: string) =>
    getSignedUrl(r2, new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }), { expiresIn: URL_TTL_SECONDS });

  try {
    await prisma.$transaction(async (tx) => {
      // RLS (ADR-0002): must be set inside the same transaction.
      await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${COMPANY_ID}'`);

      const fileSelect = {
        id: true,
        entityId: true,
        storageKey: true,
        originalName: true,
        optimizedStorageKey: true,
        mobileOptimizedStorageKey: true,
        convertedStorageKey: true,
      } as const;

      const [products, assemblies, files] = await Promise.all([
        tx.product.findMany({ where: { companyId: COMPANY_ID, deletedAt: null }, select: { id: true, article: true, name: true } }),
        tx.assembly.findMany({ where: { companyId: COMPANY_ID, deletedAt: null }, select: { id: true, article: true, name: true } }),
        tx.fileAsset.findMany({
          where: {
            companyId: COMPANY_ID,
            deletedAt: null,
            entityType: { in: ['Product', 'Assembly'] },
            domain: { in: ['PRODUCT_PHOTO', 'ASSEMBLY_PHOTO', 'PRODUCT_DOCUMENT', 'ASSEMBLY_DOCUMENT'] },
          },
          select: { ...fileSelect, domain: true, entityType: true },
        }),
      ]);

      const photosByEntity = new Map<string, FileRow[]>();
      const modelsByEntity = new Map<string, FileRow[]>();
      for (const f of files) {
        const isPhoto = f.domain === 'PRODUCT_PHOTO' || f.domain === 'ASSEMBLY_PHOTO';
        const bucket = isPhoto ? photosByEntity : modelsByEntity;
        // Documents hold PDFs and DXFs too — only the ones that resolve to a
        // GLB are of any use for rendering.
        if (!isPhoto && !bestModelKey(f)) continue;
        const list = bucket.get(f.entityId) ?? [];
        list.push(f);
        bucket.set(f.entityId, list);
      }

      const items = [];
      for (const [kind, rows] of [['product', products], ['assembly', assemblies]] as const) {
        for (const row of rows) {
          const photos = photosByEntity.get(row.id) ?? [];
          const models = modelsByEntity.get(row.id) ?? [];
          if (photos.length === 0 && models.length === 0) continue; // nothing to recognise it by

          items.push({
            kind,
            id: row.id,
            article: row.article,
            name: row.name,
            photos: await Promise.all(photos.map(async (p) => ({ fileId: p.id, url: await sign(p.storageKey) }))),
            // Only the first usable model: a part with several GLBs is almost
            // always the same geometry re-uploaded, and rendering each would
            // multiply the work for duplicate reference views.
            model: models.length > 0 ? { fileId: models[0].id, url: await sign(bestModelKey(models[0])!) } : null,
          });
        }
      }

      const withModel = items.filter((i) => i.model).length;
      const photoCount = items.reduce((n, i) => n + i.photos.length, 0);
      // stdout is the manifest; everything human-readable goes to stderr.
      console.error(`${items.length} items — ${photoCount} photo(s), ${withModel} with a 3D model`);
      console.log(JSON.stringify(items));
    });
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
