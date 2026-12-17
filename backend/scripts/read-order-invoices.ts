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
import * as fs from 'fs';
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
/** Write the matched PDFs out, for the scans that have no text layer to parse. */
const SAVE_DIR = process.argv.find((a) => a.startsWith('--save='))?.split('=')[1] ?? '';
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 0);
/** Substring of the filename, for looking at one document family at a time. */
const MATCH = process.argv.find((a) => a.startsWith('--match='))?.split('=')[1]?.toLowerCase() ?? '';
/** Comma-separated order numbers, when only some of the book is in scope. */
const ORDERS = (process.argv.find((a) => a.startsWith('--orders='))?.split('=')[1] ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);


/**
 * What a Stuertz document says about itself.
 *
 * Deterministic parsing, not an AI read. Every one of these is produced
 * by the same ERP on the other side, and it prints the same three
 * anchors every time:
 *
 *   INVOICE            <- first line; a delivery note says DELIVERY NOTE
 *   223861             <- the number, on the line straight after it
 *   ...
 *   8,157.84\tInvoice Amount EUR
 *
 * Checked against the amounts somebody had already typed into the
 * finance module by hand: they agree to the cent. An AI read would cost
 * money per page, vary between runs, and could not be checked the way
 * this can.
 */
interface ParsedDocument {
  kind: 'INVOICE' | 'DELIVERY_NOTE' | 'OTHER';
  number: string | null;
  amount: number | null;
  currency: string | null;
  date: string | null;
}

/** «8,157.84» — thousands with commas, decimals with a dot. */
function parseMoney(raw: string): number | null {
  const n = Number(raw.replace(/\s/g, '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function parseStuertzDocument(text: string): ParsedDocument {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines.slice(0, 3).join(' ').toUpperCase();

  const kind: ParsedDocument['kind'] = head.includes('DELIVERY NOTE')
    ? 'DELIVERY_NOTE'
    : head.includes('INVOICE') || head.includes('RECHNUNG')
      ? 'INVOICE'
      : 'OTHER';

  // The number sits alone on the line after the heading.
  const headingAt = lines.findIndex((l) => /^(INVOICE|DELIVERY NOTE|RECHNUNG)$/i.test(l));
  const numberLine = headingAt >= 0 ? lines[headingAt + 1] : undefined;
  const number = numberLine && /^[A-Z0-9/\-. ]{3,20}$/i.test(numberLine) ? numberLine.trim() : null;

  // «8,157.84\tInvoice Amount EUR» — the grand total, on the LAST page.
  // Earlier pages carry «6,302.32 EUR\tAmount Carrie..» running subtotals,
  // which is why this matches the words rather than "the last number".
  let amount: number | null = null;
  let currency: string | null = null;
  for (const line of lines) {
    const m = line.match(/^([\d.,]+)\s*(?:EUR|USD|PLN)?\s*(?:Invoice Amount|Rechnungsbetrag|Gesamtbetrag)\s*(EUR|USD|PLN)?$/i);
    if (!m) continue;
    const value = parseMoney(m[1]);
    if (value === null) continue;
    amount = value;
    currency = (m[2] ?? 'EUR').toUpperCase();
  }

  const date = lines.find((l) => /^Date:\s*/i.test(l))?.replace(/^Date:\s*/i, '').trim() ?? null;

  return { kind, number, amount, currency, date };
}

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

  /*
   * An invoice can be attached in TWO places, and both have to be read.
   *
   *  - on the order itself (CUSTOMER_ORDER_DOCUMENT / CustomerOrder) —
   *    where somebody simply dropped the PDF;
   *  - on a finance record (FINANCE_DOCUMENT / CustomerOrderDocument) —
   *    where somebody also typed a number and an amount in by hand.
   *
   * Reading only the first would miss invoices; reading only the second
   * would miss the five orders that have no finance records at all.
   */
  const financeDocs = await prisma.customerOrderDocument.findMany({
    where: { customerOrderId: { in: orders.map((o) => o.id) } },
    select: {
      id: true,
      customerOrderId: true,
      documentType: true,
      documentNumber: true,
      amount: true,
      currency: true,
      counterparty: { select: { name: true } },
    },
  });
  const orderIdByFinanceDocId = new Map(financeDocs.map((d) => [d.id, d.customerOrderId]));

  const files = await prisma.fileAsset.findMany({
    where: {
      deletedAt: null,
      mimeType: 'application/pdf',
      OR: [
        { entityType: 'CustomerOrder', domain: 'CUSTOMER_ORDER_DOCUMENT', entityId: { in: orders.map((o) => o.id) } },
        { entityType: 'CustomerOrderDocument', domain: 'FINANCE_DOCUMENT', entityId: { in: financeDocs.map((d) => d.id) } },
      ],
    },
    select: { id: true, entityType: true, entityId: true, originalName: true, storageKey: true },
    orderBy: { originalName: 'asc' },
  });

  /** A file hangs off either the order or one of its finance records — resolve both to the order. */
  const orderIdOf = (f: { entityType: string; entityId: string }): string | undefined =>
    f.entityType === 'CustomerOrder' ? f.entityId : orderIdByFinanceDocId.get(f.entityId);

  console.log(`${files.length} PDF attachments across ${orders.length} orders\n`);

  const parsed: Array<{ order: string; file: string; head: string } & ParsedDocument> = [];
  let seen = 0;
  for (const f of files) {
    if (MATCH && !f.originalName.toLowerCase().includes(MATCH)) continue;
    if (ORDERS.length && !ORDERS.some((o) => (byId.get(orderIdOf(f) ?? '')?.orderNumber ?? '').includes(o))) continue;
    if (LIMIT && seen >= LIMIT) break;
    seen++;
    const order = byId.get(orderIdOf(f) ?? '');
    let text = '';
    try {
      const data = await bytes(f.storageKey);
      if (SAVE_DIR) {
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        fs.writeFileSync(`${SAVE_DIR}/${order?.orderNumber ?? 'x'}__${f.originalName}`, data);
      }
      text = (await new PDFParse({ data }).getText()).text;
    } catch (err) {
      console.log(`[${order?.orderNumber}] ${f.originalName}  — UNREADABLE: ${(err as Error).message}`);
      continue;
    }
    if (DUMP) {
      const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
      console.log(`\n=============== [${order?.orderNumber}] ${f.originalName}  (${lines.length} lines)`);
      console.log(lines.join('\n'));
      continue;
    }

    const doc = parseStuertzDocument(text);
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    parsed.push({
      order: order?.orderNumber ?? '(без номера)',
      file: f.originalName,
      ...doc,
      // So an OTHER can be identified without a second round trip — and
      // so a PDF with no text layer at all (a scan) is visible as such.
      head: lines.slice(0, 4).join(' / ') || '(НЕМАЄ ТЕКСТОВОГО ШАРУ — скан)',
    });
  }

  if (!DUMP) {
    const pad = (v: string | number | null, w: number) => String(v ?? '—').padEnd(w).slice(0, w);
    console.log(`${pad('ЗАМОВЛЕННЯ', 36)} ${pad('ТИП', 14)} ${pad('НОМЕР', 12)} ${'СУМА'.padStart(12)}  ФАЙЛ`);
    for (const r of parsed) {
      console.log(
        `${pad(r.order, 36)} ${pad(r.kind, 14)} ${pad(r.number, 12)} ` +
          `${(r.amount === null ? '—' : r.amount.toFixed(2)).padStart(12)}  ${r.file}`,
      );
    }
    console.log('\n--- що саме в тих, які не інвойси ---');
    for (const r of parsed.filter((x) => x.kind !== 'INVOICE')) {
      console.log(`[${r.order}] ${r.file}\n    ${r.head.slice(0, 150)}`);
    }

    const invoices = parsed.filter((r) => r.kind === 'INVOICE');
    console.log(`\n${invoices.length} invoices, ${invoices.filter((r) => r.amount === null).length} of them with NO amount parsed`);
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
