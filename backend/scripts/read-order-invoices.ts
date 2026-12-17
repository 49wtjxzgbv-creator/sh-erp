/**
 * Reads the Sturtz invoices attached to customer orders and prints what
 * is inside them (2026-12-17 — "у кожного замовлення в документах є
 * інвойс нам потрібно зробити звіт... ти можеш відкривати ті інвойси і
 * дивитись там суму", "нас цікавлять інвойси тільки від щурца").
 *
 * Read-only: it downloads from R2 and parses; it writes nothing and
 * restarts nothing.
 *
 * Run through `ops/read-order-invoices.sh`, which loads the env. That
 * script sources the BOT's env rather than the backend's — the four R2_*
 * variables and DATABASE_URL all live there too, and it is the file the
 * existing read-only ops scripts already use.
 *
 *   --dump   print the extracted text of each PDF instead of a summary
 *   --limit  stop after N files (exploration)
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { PDFParse } from 'pdf-parse';
// The app's own client, not a hand-rolled one: this endpoint is served
// path-style, and a default S3Client puts the bucket in the HOSTNAME
// instead — which fails as a DNS lookup for a host that does not exist
// («ENOTFOUND sh-erp-files.storage.sh-erp.pro», first run).
import { createR2Client, R2_BUCKET } from '../src/modules/files/r2-client';

const prisma = new PrismaClient();
const r2 = createR2Client();

const DUMP = process.argv.includes('--dump');
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 0);
/** Substring of the filename, for looking at one document family at a time. */
const MATCH = process.argv.find((a) => a.startsWith('--match='))?.split('=')[1]?.toLowerCase() ?? '';

async function bytes(storageKey: string): Promise<Buffer> {
  const res = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: storageKey }));
  return Buffer.from(await res.Body!.transformToByteArray());
}

/**
 * Every table here is behind row-level security, and a plain client has
 * no company context — the first run returned "0 PDF attachments across
 * 0 orders" rather than an error, which is RLS working exactly as
 * designed. `false` (not `true`) because this is a session setting
 * outside any transaction.
 */
async function enterCompany(): Promise<void> {
  const companyId = process.env.SOURCING_BOT_COMPANY_ID;
  if (!companyId) throw new Error('SOURCING_BOT_COMPANY_ID is not set — cannot choose a company.');
  await prisma.$executeRaw`SELECT set_config('app.current_company_id', ${companyId}, false)`;
}

async function main() {
  await enterCompany();

  const orders = await prisma.customerOrder.findMany({
    select: { id: true, orderNumber: true, clientName: true },
    orderBy: { orderNumber: 'asc' },
  });
  const byId = new Map(orders.map((o) => [o.id, o]));

  const files = await prisma.fileAsset.findMany({
    where: {
      entityType: 'CustomerOrder',
      domain: 'CUSTOMER_ORDER_DOCUMENT',
      deletedAt: null,
      mimeType: 'application/pdf',
      entityId: { in: orders.map((o) => o.id) },
    },
    select: { id: true, entityId: true, originalName: true, storageKey: true },
    orderBy: { originalName: 'asc' },
  });

  console.log(`${files.length} PDF attachments across ${orders.length} orders\n`);

  let seen = 0;
  for (const f of files) {
    if (MATCH && !f.originalName.toLowerCase().includes(MATCH)) continue;
    if (LIMIT && seen >= LIMIT) break;
    seen++;
    const order = byId.get(f.entityId);
    let text = '';
    try {
      text = (await new PDFParse({ data: await bytes(f.storageKey) }).getText()).text;
    } catch (err) {
      console.log(`[${order?.orderNumber}] ${f.originalName}  — UNREADABLE: ${(err as Error).message}`);
      continue;
    }
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    console.log(`\n=============== [${order?.orderNumber}] ${f.originalName}  (${lines.length} lines)`);
    if (DUMP) {
      console.log(lines.join('\n'));
    } else {
      console.log(lines.slice(0, 12).join(' | '));
      const money = lines.filter((l) => /(summe|gesamt|total|betrag|rechnung|invoice|eur|€)/i.test(l));
      console.log('  MONEY-ISH:', money.slice(0, 12).join(' | '));
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
