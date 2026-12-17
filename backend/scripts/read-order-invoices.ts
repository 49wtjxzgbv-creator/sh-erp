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
import { PLATFORM_LOGO_DATA_URI } from '../src/modules/quotations/platform-logo';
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

/**
 * Which language to print in, as `--lang=de` (2026-12-17 — "зроби ще
 * один точно такий пдф але німецькою мовою").
 *
 * The same report, not a second one: one model, one layout, one set of
 * figures, and only the words and the number format differ. Keeping two
 * copies of the template would mean a correction to one silently
 * missing the other.
 */
const LANG: 'uk' | 'de' = process.argv.includes('--lang=de') ? 'de' : 'uk';

const L = {
  uk: {
    title: (client: string) => `Інвойси ${client} по замовленнях`,
    asOf: (d: string) => `Станом на ${d}`,
    scope: (client: string, orders: string) =>
      `Інвойси <b>${client}</b>, прикріплені до замовлень <b>${orders}</b>. Суми взято з самих інвойсів.`,
    order: 'Замовлення',
    colInvoice: 'Інвойс',
    colDate: 'Дата',
    colAmount: 'Сума',
    totalRow: 'Разом по замовленню',
    generated: (d: string) => `Сформовано ${d} · SH ERP`,
    poland: 'Польща',
    /** 1 інвойс / 3 інвойси / 5 інвойсів. */
    invoices: (n: number) => {
      const lastTwo = n % 100;
      const last = n % 10;
      if (lastTwo >= 11 && lastTwo <= 14) return `${n} інвойсів`;
      if (last === 1) return `${n} інвойс`;
      if (last >= 2 && last <= 4) return `${n} інвойси`;
      return `${n} інвойсів`;
    },
    locale: 'uk-UA',
  },
  de: {
    title: (client: string) => `${client}-Rechnungen nach Aufträgen`,
    asOf: (d: string) => `Stand: ${d}`,
    scope: (client: string, orders: string) =>
      `Rechnungen von <b>${client}</b>, die den Aufträgen <b>${orders}</b> beigefügt sind. Die Beträge stammen aus den Rechnungen selbst.`,
    order: 'Auftrag',
    colInvoice: 'Rechnung',
    colDate: 'Datum',
    colAmount: 'Betrag',
    totalRow: 'Summe Auftrag',
    generated: (d: string) => `Erstellt am ${d} · SH ERP`,
    poland: 'Polen',
    invoices: (n: number) => `${n} ${n === 1 ? 'Rechnung' : 'Rechnungen'}`,
    locale: 'de-DE',
  },
}[LANG];

/** `500857:440172` when this order has its own figure, `500857` otherwise. */
function manualEntry(number: string, order: string) {
  return SCANS.get(`${number}:${order}`) ?? SCANS.get(number);
}

/** Comma-separated order numbers, when only some of the book is in scope. */
const ORDERS = (process.argv.find((a) => a.startsWith('--orders='))?.split('=')[1] ?? '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);



/** «12 345,67 €» in Ukrainian, «12.345,67 €» in German — each language groups digits its own way, and a German sheet using thin spaces reads as a translation rather than as a document. */
function money(n: number, currency = 'EUR'): string {
  const figure = new Intl.NumberFormat(L.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  return `${figure} ${currency === 'EUR' ? '€' : currency}`;
}

/**
 * The report itself (2026-12-17 — "номер замовлення, інвойси які в нього
 * входять, сума біля кожного інвойса і загальна сума по замовленню").
 *
 * Deduplicated BY INVOICE NUMBER, which is the whole reason this is not
 * a one-line SQL query: the same invoice PDF is routinely attached twice
 * — once to the order and once to the finance record somebody created
 * from it — and adding both would overstate every total.
 */
interface ReportInvoice {
  number: string;
  amount: number;
  /** Printed as given. An invoice stating PLN must never reach the page wearing a € sign — that is exactly what went wrong once. */
  currency: string;
  date: string | null;
  /** Why this figure rather than the invoice's own total — e.g. «поз. 10–400». */
  note: string | null;
}
interface ReportOrder {
  orderNumber: string;
  client: string;
  invoices: ReportInvoice[];
  total: number;
}
interface ReportModel {
  orders: ReportOrder[];
}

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

/**
 * The counterparty's name as it is actually registered (2026-12-17 —
 * "Stuertz STURTZ як правильно напиши по всьому файлу").
 *
 * The documents carry three spellings and they are not interchangeable:
 * STÜRTZ is the wordmark on every page and the Polish entity's legal
 * name; «Stuertz» is how the German entity writes itself in its address
 * and register block (HRB 30817, stuertz.com); «STURTZ» — no umlaut and
 * no `ue` — appears nowhere on any document and is only how the client
 * got typed into our own database.
 *
 * A financial report should carry the registered form, so every variant
 * is normalised to one and the report cannot show two of them on the
 * same sheet.
 */
const CLIENT_CANONICAL = 'Stuertz';

function canonicalClient(name: string): string {
  return /st(ü|ue|u)rtz/i.test(name) ? CLIENT_CANONICAL : name;
}

/** `<`, `&` and friends, so a counterparty name with an ampersand cannot break the page. */
function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** «Oct 1, 2026» as Stuertz prints it → «01.10.2026», the way this office reads a date. */
function uaDate(raw: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`;
}

/**
 * The printable report (2026-12-17 — "дай мені цей звіт в пдфці гарно
 * оформлений і щоб з нашим лейблом і сайтом").
 *
 * Three columns and a total, which is the whole ask: "написати номера і
 * суму вкінці цю загальну суму по інвойсах в замовленні". An earlier
 * draft also carried a finance-module comparison down the side of every
 * row; it was answering a question nobody had asked, and it is gone.
 *
 * Laid out as a document rather than a dashboard: one accent on the
 * totals, hairline rules instead of boxes, and tabular figures so the
 * money column lines up and a reader can check the sum by eye.
 * `page-break-inside: avoid` on each order, because an order's invoices
 * separated from their own total across two sheets is how somebody ends
 * up adding the wrong numbers.
 */
function reportHtml(model: ReportModel): string {
  const today = new Date();
  const stamp = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;

  const orderBlocks = model.orders
    .map(
      (o) => `<section class="order">
        <header class="order-head">
          <h2>${L.order} ${esc(o.orderNumber)}</h2>
          <span class="client">${esc(o.client)}</span>
        </header>
        <table class="invoices">
          <thead><tr><th>${L.colInvoice}</th><th>${L.colDate}</th><th class="money">${L.colAmount}</th></tr></thead>
          <tbody>
            ${o.invoices
              .map(
                (inv) => `<tr>
                  <td class="num">${esc(inv.number)}${inv.note ? `<span class="part">${esc(inv.note)}</span>` : ''}</td>
                  <td class="date">${uaDate(inv.date)}</td>
                  <td class="money">${money(inv.amount, inv.currency)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
          <tfoot><tr>
            <td colspan="2">${L.totalRow} · ${L.invoices(o.invoices.length)}</td>
            <td class="money">${money(o.total)}</td>
          </tr></tfoot>
        </table>
      </section>`,
    )
    .join('');

  return `<!doctype html><html lang="${LANG}"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 18mm 16mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
      font-size: 10.5pt;
      line-height: 1.45;
      /* Near-black carrying a little of the accent's blue, so the page
         reads as chosen rather than as a browser default. */
      color: #15181d;
    }
    .sheet-head { display: flex; align-items: flex-start; justify-content: space-between; border-bottom: 2px solid #15181d; padding-bottom: 11px; }
    .brand img { height: 34px; display: block; }
    .brand .site { font-size: 9pt; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6472; margin-top: 6px; }
    .sheet-title { text-align: right; }
    .sheet-title h1 { font-size: 17pt; margin: 0; letter-spacing: -0.2px; }
    .sheet-title .sub { font-size: 9pt; color: #5b6472; margin-top: 3px; }
    .scope { margin: 16px 0 26px; font-size: 10pt; color: #3a424e; }
    .scope b { color: #15181d; }

    .order { page-break-inside: avoid; margin-bottom: 30px; }
    .order-head { display: flex; align-items: baseline; gap: 10px; border-bottom: 1px solid #c9ced8; padding-bottom: 6px; margin-bottom: 9px; }
    .order-head h2 { font-size: 13pt; margin: 0; }
    /* NOT uppercased: text-transform would render the registered
       «Stuertz» as STUERTZ, which is a fourth spelling of a name that
       already has three. (And a backtick in here would end the template
       literal this stylesheet lives in.) */
    .order-head .client { font-size: 9.5pt; color: #5b6472; letter-spacing: 0.01em; }

    table { width: 100%; border-collapse: collapse; }
    th { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.08em; color: #5b6472; font-weight: 600; text-align: left; padding: 0 8px 5px 0; }
    td { padding: 7px 8px 7px 0; border-bottom: 1px solid #e7eaef; }
    .num { font-weight: 600; white-space: nowrap; }
    /* Says which part of a split invoice this line is — without it the
       figure silently disagrees with the total printed on the PDF. */
    .part { display: block; font-weight: 400; font-size: 8.5pt; color: #5b6472; white-space: nowrap; }
    .date { color: #5b6472; white-space: nowrap; }
    /* Figures line up down the column — that is what lets the reader
       check the total without a calculator. */
    .money { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; width: 130px; }
    tfoot td { border-bottom: none; border-top: 2px solid #15181d; padding-top: 9px; font-weight: 700; font-size: 11.5pt; }
    tfoot .money { color: #16366b; }

    .foot { margin-top: 30px; padding-top: 8px; border-top: 1px solid #e7eaef; font-size: 8pt; color: #7b8494; display: flex; justify-content: space-between; }
  </style></head><body>
    <div class="sheet-head">
      <div class="brand">
        <img src="${PLATFORM_LOGO_DATA_URI}" alt="SH ERP" />
        <div class="site">sh-erp.pro</div>
      </div>
      <div class="sheet-title">
        <h1>${L.title(CLIENT_CANONICAL)}</h1>
        <div class="sub">${L.asOf(stamp)}</div>
      </div>
    </div>

    <p class="scope">${L.scope(CLIENT_CANONICAL, esc(model.orders.map((o) => o.orderNumber).join(', ')))}</p>

    ${orderBlocks}

    <div class="foot">
      <span>${L.generated(stamp)}</span>
      <span>sh-erp.pro</span>
    </div>
  </body></html>`;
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
      fs.writeFileSync(PDF_PATH, await renderHtmlToPdf(reportHtml(model)));
      console.log(`\nPDF: ${PDF_PATH}`);
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
