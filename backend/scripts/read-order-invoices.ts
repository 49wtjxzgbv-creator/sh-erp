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

const prisma = new PrismaClient();
const r2 = createR2Client();

const DUMP = process.argv.includes('--dump');
/** Write the matched PDFs out, for the scans that have no text layer to parse. */
const SAVE_DIR = process.argv.find((a) => a.startsWith('--save='))?.split('=')[1] ?? '';
/** Where to write the printable report, as `--pdf=/tmp/invoice-report.pdf`. */
const PDF_PATH = process.argv.find((a) => a.startsWith('--pdf='))?.split('=')[1] ?? '';
const LIMIT = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? 0);
/** Substring of the filename, for looking at one document family at a time. */
const MATCH = process.argv.find((a) => a.startsWith('--match='))?.split('=')[1]?.toLowerCase() ?? '';
/**
 * Amounts read off a SCAN by a person, as `--scan=500857=77159.27`.
 *
 * Some invoices arrive as a photographed/scanned PDF with no text layer
 * at all — nothing to parse, and no amount of regex will change that.
 * Rather than leave a hole in the total, the figure is passed in and the
 * report says, next to that line, where it came from.
 */
const SCANS = new Map<string, { amount: number; date: string | null }>(
  process.argv
    .filter((a) => a.startsWith('--scan='))
    .map((a) => a.slice('--scan='.length).split('='))
    .map(([num, rest]) => {
      // `500857=77159.27@2026-07-24` — the date is optional, and without
      // it the row simply prints «—» rather than inventing one.
      const [amount, date] = rest.split('@');
      return [num.trim(), { amount: Number(amount), date: date?.trim() ?? null }];
    }),
);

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
  /** Issued by Stuertz (GmbH or the Polish entity) — the only ones in scope, 2026-12-17: "нас цікавлять тільки інвойси щурц у замовленнях". */
  fromStuertz: boolean;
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

  // Both legal entities print their own name on every page — Stuertz GmbH
  // in Neustadt/Wied and STÜRTZ POLSKA in Jaryszki. An ARGIP proforma sits
  // in the same order's documents and must not be counted as Stuertz money.
  const fromStuertz = /st(ü|ue|u)rtz/i.test(text);

  return { kind, fromStuertz, number, amount, currency, date };
}

/** `12 345,67 €`, the way this company writes money. */
function money(n: number, currency = 'EUR'): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} ${currency === 'EUR' ? '€' : currency}`;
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
  date: string | null;
  attachments: number;
  fromScan: boolean;
  recorded: number | null;
}
interface ReportOrder {
  orderNumber: string;
  client: string;
  invoices: ReportInvoice[];
  total: number;
  /** Recorded in the finance module with no file anywhere — real money, no document. */
  orphans: Array<{ number: string; amount: number }>;
}
interface ReportModel {
  orders: ReportOrder[];
  grand: number;
  duplicates: Array<{ number: string; orders: string[] }>;
}

function report(
  parsed: Array<{ order: string; file: string; head: string } & ParsedDocument>,
  financeDocs: Array<{
    customerOrderId: string;
    documentType: string;
    documentNumber: string | null;
    amount: unknown;
    counterparty: { name: string };
  }>,
  byId: Map<string, { id: string; orderNumber: string | null; clientName: string }>,
): ReportModel {
  const recorded = new Map<string, number>();
  for (const d of financeDocs) {
    if (d.documentType !== 'INVOICE' || !d.documentNumber) continue;
    if (!/sturtz|щурц/i.test(d.counterparty.name)) continue;
    const orderNumber = byId.get(d.customerOrderId)?.orderNumber ?? '';
    recorded.set(`${orderNumber}|${d.documentNumber.trim()}`, Number(d.amount ?? 0));
  }

  const orders = [...new Set(parsed.map((p) => p.order))].sort();
  console.log('\n\n==================== ЗВІТ ПО ІНВОЙСАХ ЩУРЦА ====================');

  const model: ReportModel = { orders: [], grand: 0, duplicates: [] };
  let grand = 0;
  for (const orderNumber of orders) {
    const rows = parsed.filter((p) => p.order === orderNumber && p.kind === 'INVOICE' && p.fromStuertz);
    /*
     * A scan is anything we could not read that carries a --scan number
     * in its filename. Detecting it by "the text layer is empty" does
     * NOT work: pdf-parse still returns one «-- 3 of 17 --» marker per
     * page, so the text is non-empty and says nothing.
     */
    const scansHere = parsed.filter((p) => p.order === orderNumber && p.amount === null);

    // One line per INVOICE NUMBER, however many times its PDF is attached.
    const byNumber = new Map<string, { amount: number; files: string[]; date: string | null }>();
    for (const r of rows) {
      const key = r.number ?? r.file;
      const entry = byNumber.get(key) ?? { amount: r.amount ?? 0, files: [], date: r.date };
      entry.files.push(r.file);
      byNumber.set(key, entry);
    }
    // A scan has no parsed number; it is matched by the number in its filename.
    for (const scan of scansHere) {
      const num = [...SCANS.keys()].find((n) => scan.file.includes(n));
      if (num && !byNumber.has(num)) {
        byNumber.set(num, { amount: SCANS.get(num)!.amount, files: [scan.file], date: SCANS.get(num)!.date });
      }
    }
    if (byNumber.size === 0) continue;

    console.log(`\n### Замовлення ${orderNumber}`);
    const modelOrder: ReportOrder = {
      orderNumber,
      client: [...byId.values()].find((o) => o.orderNumber === orderNumber)?.clientName ?? '',
      invoices: [],
      total: 0,
      orphans: [],
    };
    let total = 0;
    for (const [number, info] of [...byNumber.entries()].sort()) {
      total += info.amount;
      const wasRecorded = recorded.get(`${orderNumber}|${number}`);
      const note =
        wasRecorded === undefined
          ? 'у фінансах не записаний'
          : Math.abs(wasRecorded - info.amount) < 0.01
            ? 'збігається з фінансами'
            : `У ФІНАНСАХ ЗАПИСАНО ${money(wasRecorded)}`;
      const source = SCANS.has(number) ? ' [скан, прочитано вручну]' : '';
      modelOrder.invoices.push({
        number,
        amount: info.amount,
        date: info.date,
        attachments: info.files.length,
        fromScan: SCANS.has(number),
        recorded: wasRecorded ?? null,
      });
      console.log(`  ${number.padEnd(10)} ${money(info.amount).padStart(15)}${source}   (${note})`);
      if (info.files.length > 1) console.log(`${' '.repeat(13)}прикріплений ${info.files.length}×`);
    }
    console.log(`  ${'РАЗОМ'.padEnd(10)} ${money(total).padStart(15)}`);
    modelOrder.total = total;
    grand += total;

    // Recorded in finance with no PDF anywhere — real money, no document.
    const orphans = [...recorded.entries()]
      .filter(([k]) => k.startsWith(`${orderNumber}|`))
      .filter(([k]) => !byNumber.has(k.split('|')[1]));
    model.orders.push(modelOrder);
    if (orphans.length) {
      console.log('  — записані у фінансах, але файлу немає:');
      for (const [k, v] of orphans) {
        modelOrder.orphans.push({ number: k.split('|')[1], amount: v });
        console.log(`    ${k.split('|')[1].padEnd(10)} ${money(v).padStart(15)}`);
      }
      console.log(`    ${'разом'.padEnd(10)} ${money(orphans.reduce((s, [, v]) => s + v, 0)).padStart(15)}`);
    }
  }

  model.grand = grand;
  console.log(`\n==================== РАЗОМ ПО ВСІХ: ${money(grand)} ====================`);

  // The same invoice sitting on two different orders is a real risk of
  // counting its money twice, so it is named rather than silently summed.
  const seen = new Map<string, Set<string>>();
  const note = (number: string, order: string) => {
    const set = seen.get(number) ?? new Set<string>();
    set.add(order);
    seen.set(number, set);
  };
  for (const p of parsed.filter((x) => x.kind === 'INVOICE' && x.fromStuertz && x.number)) note(p.number!, p.order);
  // Scans have no parsed number, so they would otherwise slip past this
  // check — and 500857, the one scan here, is exactly the invoice that
  // turned out to be attached to two different orders.
  for (const p of parsed.filter((x) => x.amount === null)) {
    const num = [...SCANS.keys()].find((n) => p.file.includes(n));
    if (num) note(num, p.order);
  }
  for (const [number, ordersWithIt] of seen) {
    if (ordersWithIt.size > 1) {
      model.duplicates.push({ number, orders: [...ordersWithIt].sort() });
      console.log(`\n УВАГА: інвойс ${number} прикріплений до кількох замовлень: ${[...ordersWithIt].join(', ')}`);
    }
  }

  return model;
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
 * Built as a plain A4 document, not a dashboard: it is a financial sheet
 * somebody prints, signs off on and files. So — one accent (the deep
 * blue of the platform mark) used only on totals and warnings, tabular
 * figures that line up down the column, and hairline rules instead of
 * boxes. The money column is the only thing allowed to be heavy.
 *
 * `page-break-inside: avoid` on each order block: an order's invoices and
 * its total splitting across two sheets is how a reader ends up adding
 * the wrong numbers.
 */
function reportHtml(model: ReportModel): string {
  const today = new Date();
  const stamp = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;
  const orderNumbers = model.orders.map((o) => o.orderNumber).join(', ');

  const orderBlocks = model.orders
    .map((o) => {
      const rows = o.invoices
        .map((inv) => {
          const flag =
            inv.recorded === null
              ? '<span class="tag tag-muted">у фінансах не записаний</span>'
              : Math.abs(inv.recorded - inv.amount) < 0.01
                ? '<span class="tag tag-ok">звірено з фінансами</span>'
                : `<span class="tag tag-warn">у фінансах ${money(inv.recorded)}</span>`;
          const scan = inv.fromScan ? '<span class="tag tag-muted">скан, зчитано вручну</span>' : '';
          const dup = inv.attachments > 1 ? `<span class="tag tag-muted">файл ${inv.attachments}×</span>` : '';
          return `<tr>
            <td class="num">${esc(inv.number)}</td>
            <td class="date">${uaDate(inv.date)}</td>
            <td class="tags">${flag}${scan}${dup}</td>
            <td class="money">${money(inv.amount)}</td>
          </tr>`;
        })
        .join('');

      const orphans = o.orphans.length
        ? `<div class="orphans">
             <div class="orphans-title">Записані у фінансах, файлу немає</div>
             <table class="orphan-table">
               ${o.orphans.map((x) => `<tr><td class="num">${esc(x.number)}</td><td class="money">${money(x.amount)}</td></tr>`).join('')}
               <tr class="orphan-sum"><td>разом</td><td class="money">${money(o.orphans.reduce((s, x) => s + x.amount, 0))}</td></tr>
             </table>
           </div>`
        : '';

      return `<section class="order">
        <header class="order-head">
          <h2>Замовлення ${esc(o.orderNumber)}</h2>
          <span class="client">${esc(o.client)}</span>
        </header>
        <table class="invoices">
          <thead><tr><th>Інвойс</th><th>Дата</th><th></th><th class="money">Сума</th></tr></thead>
          <tbody>${rows}</tbody>
          <tfoot><tr><td colspan="3">Разом по замовленню</td><td class="money">${money(o.total)}</td></tr></tfoot>
        </table>
        ${orphans}
      </section>`;
    })
    .join('');

  const warnings = model.duplicates
    .map(
      (d) =>
        `<li><b>Інвойс ${esc(d.number)}</b> прикріплений до кількох замовлень: ${esc(d.orders.join(', '))}. У підсумку «разом по всіх» його сума порахована двічі.</li>`,
    )
    .join('');

  const mismatches = model.orders
    .flatMap((o) => o.invoices.filter((i) => i.recorded !== null && Math.abs(i.recorded - i.amount) >= 0.01).map((i) => ({ o, i })))
    .map(
      ({ o, i }) =>
        `<li>Замовлення ${esc(o.orderNumber)}, інвойс <b>${esc(i.number)}</b>: в інвойсі ${money(i.amount)}, у фінансах записано ${money(i.recorded!)}.</li>`,
    )
    .join('');

  return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm 14mm 18mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Helvetica Neue", Helvetica, Arial, sans-serif;
      font-size: 10pt;
      line-height: 1.45;
      /* Near-black with a hint of the accent's blue, so the page reads as
         chosen rather than as a default browser printout. */
      color: #15181d;
    }
    .sheet-head { display: flex; align-items: flex-start; justify-content: space-between; border-bottom: 2px solid #15181d; padding-bottom: 10px; }
    .brand img { height: 30px; display: block; }
    .brand .site { font-size: 9pt; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6472; margin-top: 5px; }
    .sheet-title { text-align: right; }
    .sheet-title h1 { font-size: 16pt; margin: 0; letter-spacing: -0.2px; }
    .sheet-title .sub { font-size: 9pt; color: #5b6472; margin-top: 3px; }
    .scope { margin: 14px 0 20px; font-size: 9.5pt; color: #3a424e; }
    .scope b { color: #15181d; }

    .order { page-break-inside: avoid; margin-bottom: 22px; }
    .order-head { display: flex; align-items: baseline; gap: 10px; border-bottom: 1px solid #c9ced8; padding-bottom: 5px; margin-bottom: 8px; }
    .order-head h2 { font-size: 12pt; margin: 0; }
    .order-head .client { font-size: 9pt; color: #5b6472; text-transform: uppercase; letter-spacing: 0.06em; }

    table { width: 100%; border-collapse: collapse; }
    th { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.08em; color: #5b6472; font-weight: 600; text-align: left; padding: 0 6px 4px 0; }
    td { padding: 5px 6px 5px 0; border-bottom: 1px solid #e7eaef; vertical-align: baseline; }
    .num { font-weight: 600; white-space: nowrap; }
    .date { color: #5b6472; white-space: nowrap; width: 70px; }
    /* Figures must line up down the column — this is the whole reason the
       reader can check the total without a calculator. */
    .money { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; width: 110px; }
    tfoot td { border-bottom: none; border-top: 2px solid #15181d; padding-top: 7px; font-weight: 700; font-size: 11pt; }
    tfoot .money { color: #16366b; }

    .tag { display: inline-block; font-size: 7.5pt; padding: 1px 6px; border-radius: 9px; margin-right: 4px; white-space: nowrap; }
    .tag-ok { background: #eef4ec; color: #37642f; }
    .tag-warn { background: #fdf0e7; color: #94491a; }
    .tag-muted { background: #f1f3f6; color: #5b6472; }

    .orphans { margin-top: 8px; padding: 7px 10px; background: #f7f8fa; border-left: 2px solid #c9ced8; }
    .orphans-title { font-size: 8pt; text-transform: uppercase; letter-spacing: 0.08em; color: #5b6472; margin-bottom: 3px; }
    .orphan-table td { border: none; padding: 1px 0; font-size: 9pt; }
    .orphan-sum td { border-top: 1px solid #c9ced8; padding-top: 3px; font-weight: 600; }

    .grand { display: flex; align-items: baseline; justify-content: space-between; margin-top: 4px; padding: 11px 14px; background: #16366b; color: #fff; }
    .grand span { font-size: 10pt; letter-spacing: 0.06em; text-transform: uppercase; }
    .grand b { font-size: 15pt; font-variant-numeric: tabular-nums; }

    .notes { margin-top: 20px; page-break-inside: avoid; }
    .notes h3 { font-size: 9pt; text-transform: uppercase; letter-spacing: 0.08em; color: #94491a; margin: 0 0 6px; }
    .notes ul { margin: 0; padding-left: 16px; font-size: 9pt; color: #3a424e; }
    .notes li { margin-bottom: 4px; }

    .foot { margin-top: 24px; padding-top: 7px; border-top: 1px solid #e7eaef; font-size: 8pt; color: #7b8494; display: flex; justify-content: space-between; }
  </style></head><body>
    <div class="sheet-head">
      <div class="brand">
        <img src="${PLATFORM_LOGO_DATA_URI}" alt="SH ERP" />
        <div class="site">sh-erp.pro</div>
      </div>
      <div class="sheet-title">
        <h1>Звіт по інвойсах</h1>
        <div class="sub">Станом на ${stamp}</div>
      </div>
    </div>

    <p class="scope">
      Інвойси <b>Stuertz</b> у замовленнях <b>${esc(orderNumbers)}</b>.
      Суми взято з самих інвойсів; де інвойс прикріплений кількома копіями, він порахований один раз.
    </p>

    ${orderBlocks}

    <div class="grand"><span>Разом по всіх замовленнях</span><b>${money(model.grand)}</b></div>

    ${
      warnings || mismatches
        ? `<div class="notes"><h3>На що звернути увагу</h3><ul>${warnings}${mismatches}</ul></div>`
        : ''
    }

    <div class="foot">
      <span>Сформовано ${stamp} · SH ERP</span>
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
    const model = report(parsed, financeDocs, byId);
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
