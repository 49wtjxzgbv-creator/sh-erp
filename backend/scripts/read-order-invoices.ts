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
/**
 * Amounts read off a SCAN by a person, as `--scan=500857=77159.27`.
 *
 * Some invoices arrive as a photographed/scanned PDF with no text layer
 * at all — nothing to parse, and no amount of regex will change that.
 * Rather than leave a hole in the total, the figure is passed in and the
 * report says, next to that line, where it came from.
 */
const SCANS = new Map<string, number>(
  process.argv
    .filter((a) => a.startsWith('--scan='))
    .map((a) => a.slice('--scan='.length).split('='))
    .map(([num, amount]) => [num.trim(), Number(amount)]),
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
) {
  const recorded = new Map<string, number>();
  for (const d of financeDocs) {
    if (d.documentType !== 'INVOICE' || !d.documentNumber) continue;
    if (!/sturtz|щурц/i.test(d.counterparty.name)) continue;
    const orderNumber = byId.get(d.customerOrderId)?.orderNumber ?? '';
    recorded.set(`${orderNumber}|${d.documentNumber.trim()}`, Number(d.amount ?? 0));
  }

  const orders = [...new Set(parsed.map((p) => p.order))].sort();
  console.log('\n\n==================== ЗВІТ ПО ІНВОЙСАХ ЩУРЦА ====================');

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
      if (num && !byNumber.has(num)) byNumber.set(num, { amount: SCANS.get(num)!, files: [scan.file], date: null });
    }
    if (byNumber.size === 0) continue;

    console.log(`\n### Замовлення ${orderNumber}`);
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
      console.log(`  ${number.padEnd(10)} ${money(info.amount).padStart(15)}${source}   (${note})`);
      if (info.files.length > 1) console.log(`${' '.repeat(13)}прикріплений ${info.files.length}×`);
    }
    console.log(`  ${'РАЗОМ'.padEnd(10)} ${money(total).padStart(15)}`);
    grand += total;

    // Recorded in finance with no PDF anywhere — real money, no document.
    const orphans = [...recorded.entries()]
      .filter(([k]) => k.startsWith(`${orderNumber}|`))
      .filter(([k]) => !byNumber.has(k.split('|')[1]));
    if (orphans.length) {
      console.log('  — записані у фінансах, але файлу немає:');
      for (const [k, v] of orphans) console.log(`    ${k.split('|')[1].padEnd(10)} ${money(v).padStart(15)}`);
      console.log(`    ${'разом'.padEnd(10)} ${money(orphans.reduce((s, [, v]) => s + v, 0)).padStart(15)}`);
    }
  }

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
    if (ordersWithIt.size > 1) console.log(`\n УВАГА: інвойс ${number} прикріплений до кількох замовлень: ${[...ordersWithIt].join(', ')}`);
  }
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
    report(parsed, financeDocs, byId);
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
