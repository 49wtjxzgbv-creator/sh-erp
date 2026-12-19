/**
 * The printable invoice report — ONE template for the whole system.
 *
 * It started life inside `scripts/read-order-invoices.ts` and moved here
 * when the report became a feature (2026-12-19 — "можна це автоматизувати
 * щоб робити такі звіти в програмі автоматично"). The script still prints
 * through this exact function rather than keeping a copy: a correction
 * made in one place and not the other is how two documents that are
 * supposed to be identical quietly stop being so.
 */
import { PLATFORM_LOGO_DATA_URI } from '../quotations/platform-logo';

export type ReportLanguage = 'uk' | 'de';

export interface InvoiceReportLineView {
  number: string;
  amount: number;
  currency: string;
  /** As the document prints it, or ISO — both are parsed. Null prints «—». */
  date: string | null;
  /** Printed under the number: «Польща», «поз. 10–400». */
  note: string | null;
}

export interface InvoiceReportOrderView {
  orderNumber: string;
  client: string;
  invoices: InvoiceReportLineView[];
  total: number;
}

export interface InvoiceReportView {
  orders: InvoiceReportOrderView[];
}

/** The sheet's own vocabulary, for the few places outside the template that must use the same words — the automatic «Польща»/«Polen» tag, and the script's console summary. */
export function reportWords(lang: ReportLanguage) {
  return DICT[lang];
}

/** «12 345,67 €» in Ukrainian, «12.345,67 €» in German — each language groups digits its own way, and a German sheet using thin spaces reads as a translation rather than as a document. */
export function formatMoney(n: number, currency: string, lang: ReportLanguage): string {
  const figure = new Intl.NumberFormat(DICT[lang].locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  return `${figure} ${currency === 'EUR' ? '€' : currency}`;
}

const DICT = {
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
  },};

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
export const CLIENT_CANONICAL = 'Stuertz';

export function canonicalClient(name: string): string {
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
export function renderInvoiceReportHtml(model: InvoiceReportView, lang: ReportLanguage): string {
  const L = DICT[lang];
  const money = (n: number, currency = 'EUR') => formatMoney(n, currency, lang);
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

  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><style>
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

