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
import { renderHtmlToPdf } from '../src/common/pdf/html-to-pdf';
// The SH-ERP.PRO wordmark, already embedded as a data URI for exactly
// this reason — a server-side renderer must not depend on the frontend
// being reachable to put a logo on a page.
// The sheet is rendered by the SAME template the app uses — see that
// file's header for why there is no second copy of it here.
import {
  canonicalClient,
  formatMoney,
  renderInvoiceReportHtml,
  type InvoiceReportLineView,
  type InvoiceReportView,
  type ReportLanguage,
  reportWords,
} from '../src/modules/reports/invoice-report-renderer';

type ReportInvoice = InvoiceReportLineView;
type ReportModel = InvoiceReportView;
// The parser lives in src/ and not here on purpose: it is the one piece
// of this script that decides an AMOUNT, it has already been wrong once
// (it read the zloty total), and jest only looks at src/.
import { parseStuertzDocument, type ParsedStuertzDocument } from '../src/modules/sales/stuertz-invoice.parser';

const prisma = new PrismaClient();
const r2 = createR2Client();

const DUMP = process.argv.includes('--dump');
/** Write the matched PDFs out, for the scans that have no text layer to parse. */
const SAVE_DIR = process.argv.find((a) => a.startsWith('--save='))?.split('=')[1] ?? '';
/** Where to write the printable report, as `--pdf=/tmp/invoice-report.pdf`. */
const PDF_PATH = process.argv.find((a) => a.startsWith('--pdf='))?.split('=')[1] ?? '';
/**
 * Also pick up photographed invoices (2026-12-17 — "500921 також інвойс
 * у замовленні 441835"). It was missed because it is attached as two
 * WhatsApp JPEGs rather than a PDF, and the query asked for PDFs only.
 * There is nothing to parse in a photo, so these can only be saved and
 * read by a person — hence the pairing with --save.
 */
const WITH_IMAGES = process.argv.includes('--with-images');
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 0);
/** Substring of the filename, for looking at one document family at a time. */
const MATCH = process.argv.find((a) => a.startsWith('--match='))?.split('=')[1]?.toLowerCase() ?? '';
/**
 * Amounts a person read off the document, as
 * `--scan=<number>[:<order>]=<amount>[@<date>][#<note>]`.
 *
 * Two cases, same flag:
 *
 *  - A SCANNED invoice with no text layer at all — nothing to parse, and
 *    no regex will change that, so the figure is supplied.
 *  - An invoice SPLIT between two orders (2026-12-17 — "500857 цей
 *    інвойс до пункта 400 відноситься до замовлення 440172 а після до
 *    441639"). Only the person who placed the orders knows where the
 *    line falls, so it is told, not guessed: `:order` narrows the entry
 *    to one order and `#note` prints why that figure and not the
 *    invoice's own total.
 */
const SCANS = new Map<string, { amount: number; date: string | null; note: string | null }>(
  process.argv
    .filter((a) => a.startsWith('--scan='))
    .map((a) => a.slice('--scan='.length).split('='))
    .map(([key, rest]) => {
      const [amountAndDate, note] = rest.split('#');
      const [amount, date] = amountAndDate.split('@');
      return [key.trim(), { amount: Number(amount), date: date?.trim() ?? null, note: note?.trim() ?? null }];
    }),
);

/** Which language the sheet prints in. The template itself lives in `src/modules/reports/invoice-report-renderer.ts`. */
const LANG: ReportLanguage = process.argv.includes('--lang=de') ? 'de' : 'uk';
const L = reportWords(LANG);

/** `500857:440172` when this order has its own figure, `500857` otherwise. */
function manualEntry(number: string, order: string) {
  return SCANS.get(`${number}:${order}`) ?? SCANS.get(number);
}

/** Comma-separated order numbers, when only some of the book is in scope. */
const ORDERS = (process.argv.find((a) => a.startsWith('--orders='))?.split('=')[1] ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);



/** The console summary uses the same formatter the sheet does. */
const money = (n: number, currency = 'EUR') => formatMoney(n, currency, LANG);

/**
 * The report (2026-12-17 — "зайти в цих три замовлення у продажах
 * подивитись прикріплені пдф файли витягнути інвойси щурц написати
 * номера і суму вкінці цю загальну суму по інвойсах в замовленні").
 *
 * Exactly that and nothing else. An earlier version also compared every
 * line against what the finance module had recorded; the user's answer
 * was "при чому тут що у фінансах" — the question is what the attached
 * invoices say, so that whole column is gone.
 *
 * The one thing that is NOT a plain listing: rows are deduplicated by
 * invoice number. The same PDF is routinely attached twice to one order,
 * and listing it twice would double its money in the total.
 */
function report(parsed: Array<{ order: string; client: string; file: string; head: string } & ParsedStuertzDocument>): ReportModel {
  const model: ReportModel = { orders: [] };

  /*
   * The order the sheet is read in is the order they were ASKED for
   * (2026-12-17 — "441639 поміняй це з цим 440172 місцями"). Alphabetical
   * was an arbitrary default that then needed a code change to overrule;
   * `--orders=441639,440172,441835` now says it directly. Anything not
   * named keeps alphabetical, after the named ones.
   */
  const asked = (o: string) => {
    const at = ORDERS.findIndex((wanted) => o.includes(wanted));
    return at === -1 ? ORDERS.length : at;
  };
  const sequence = [...new Set(parsed.map((p) => p.order))].sort(
    (a, b) => asked(a) - asked(b) || a.localeCompare(b),
  );

  for (const orderNumber of sequence) {
    const byNumber = new Map<string, ReportInvoice>();

    for (const r of parsed) {
      if (r.order !== orderNumber || r.kind !== 'INVOICE' || !r.fromStuertz) continue;
      const number = r.number ?? r.file;
      if (byNumber.has(number)) continue;
      /*
       * A supplied figure WINS over the invoice's own total. That is the
       * point of it: 500857 totals 77 159,27 €, but only its items up to
       * position 400 belong to 440172 — putting the whole total on both
       * orders it is attached to would invent money.
       */
      const manual = manualEntry(number, orderNumber);
      // «Польща» first, then whatever else distinguishes this line.
      const note = [r.alsoInPln ? L.poland : null, manual?.note ?? null].filter(Boolean).join(' · ') || null;
      byNumber.set(number, {
        number,
        amount: manual?.amount ?? r.amount ?? 0,
        currency: manual ? 'EUR' : (r.currency ?? 'EUR'),
        date: manual?.date ?? r.date,
        note,
      });
    }
    // A scanned invoice has no text to parse at all; it exists in this
    // report only because its figure was supplied.
    for (const r of parsed) {
      if (r.order !== orderNumber || r.amount !== null) continue;
      const number = [...SCANS.keys()].map((k) => k.split(':')[0]).find((n) => r.file.includes(n));
      const manual = number ? manualEntry(number, orderNumber) : undefined;
      if (number && manual && !byNumber.has(number)) {
        byNumber.set(number, { number, amount: manual.amount, currency: 'EUR', date: manual.date, note: manual.note });
      }
    }
    /*
     * An entry addressed to THIS order explicitly (`500921:441835`) is
     * an instruction to include that invoice, whether or not a file
     * could be matched to it. 500921 is attached as two WhatsApp photos
     * named after the date they were taken, so there is no filename to
     * recognise it by and nothing in them to parse — it exists in this
     * report only because it was named (2026-12-17 — "500921 також
     * інвойс у замовленні 441835").
     */
    for (const [key, manual] of SCANS) {
      const [number, forOrder] = key.split(':');
      if (forOrder !== orderNumber || byNumber.has(number)) continue;
      byNumber.set(number, { number, amount: manual.amount, currency: 'EUR', date: manual.date, note: manual.note });
    }

    if (byNumber.size === 0) continue;

    const invoices = [...byNumber.values()].sort((a, b) => a.number.localeCompare(b.number));
    model.orders.push({
      orderNumber,
      client: canonicalClient(parsed.find((p) => p.order === orderNumber)?.client ?? ''),
      invoices,
      total: invoices.reduce((sum, i) => sum + i.amount, 0),
    });
  }

  console.log('');
  for (const o of model.orders) {
    console.log(`### Замовлення ${o.orderNumber}`);
    for (const i of o.invoices) console.log(`  ${i.number.padEnd(10)} ${money(i.amount, i.currency).padStart(15)}  ${i.note ?? ''}`);
    console.log(`  ${'РАЗОМ'.padEnd(10)} ${money(o.total).padStart(15)}
`);
  }

  return model;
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
   * The order's own attachments — the Документи list on the Sales order
   * card, which is where the question was asked about
   * ("зайти в цих три замовлення у продажах подивитись прикріплені пдф
   * файли"). The finance module keeps its own copies of some of these,
   * but they are the same files and adding them changed nothing except
   * the number of duplicate rows to merge.
   */
  const files = await prisma.fileAsset.findMany({
    where: {
      entityType: 'CustomerOrder',
      domain: 'CUSTOMER_ORDER_DOCUMENT',
      deletedAt: null,
      mimeType: WITH_IMAGES ? { in: ['application/pdf', 'image/jpeg', 'image/png'] } : 'application/pdf',
      entityId: { in: orders.map((o) => o.id) },
    },
    select: { id: true, entityType: true, entityId: true, originalName: true, storageKey: true, mimeType: true },
    orderBy: { originalName: 'asc' },
  });

  console.log(`${files.length} PDF attachments across ${orders.length} orders\n`);

  const parsed: Array<{ order: string; client: string; file: string; head: string } & ParsedStuertzDocument> = [];
  let seen = 0;
  for (const f of files) {
    if (MATCH && !f.originalName.toLowerCase().includes(MATCH)) continue;
    if (ORDERS.length && !ORDERS.some((o) => (byId.get(f.entityId)?.orderNumber ?? '').includes(o))) continue;
    if (LIMIT && seen >= LIMIT) break;
    seen++;
    const order = byId.get(f.entityId);
    let text = '';
    try {
      const data = await bytes(f.storageKey);
      if (SAVE_DIR) {
        fs.mkdirSync(SAVE_DIR, { recursive: true });
        fs.writeFileSync(`${SAVE_DIR}/${order?.orderNumber ?? 'x'}__${f.originalName}`, data);
      }
      // A photo has no text layer and no PDF structure — saving it is
      // all this script can do; the figure comes back in via --scan.
      text = f.mimeType === 'application/pdf' ? (await new PDFParse({ data }).getText()).text : '';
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
      client: order?.clientName ?? '',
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
    const model = report(parsed);
    if (PDF_PATH) {
      fs.writeFileSync(PDF_PATH, await renderHtmlToPdf(renderInvoiceReportHtml(model, LANG)));
      console.log(`\nPDF: ${PDF_PATH}`);
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
