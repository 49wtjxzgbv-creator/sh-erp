/**
 * The printable stock-cost sheet (2026-12-19 — "додай також можливість
 * друкувати і зберігати цей звіт пдф з можливістю обирати категорії і
 * товари які потраплять у цей звіт").
 *
 * Same brand and the same restraint as the invoice sheet: the SH ERP
 * mark and sh-erp.pro, one accent used only on totals, hairline rules,
 * and tabular figures so the money column can be checked by eye.
 */
import { PLATFORM_LOGO_DATA_URI } from '../quotations/platform-logo';

export interface StockCostPrintItem {
  article: string;
  name: string;
  unit: string | null;
  qty: number;
  unitCost: number;
  cost: number;
  missingPrice: boolean;
}

export interface StockCostPrintGroup {
  name: string;
  items: StockCostPrintItem[];
  totalCost: number;
}

export interface StockCostPrintView {
  /** «За групами» or «За постачальниками» — printed so the sheet says which lens it is. */
  lens: string;
  groups: StockCostPrintGroup[];
  totalCost: number;
  /** Set when the sheet shows a chosen subset, so a smaller total is not mistaken for the whole warehouse. */
  partial: boolean;
}

export function renderStockCostHtml(view: StockCostPrintView): string {
  const today = new Date();
  const stamp = `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;

  const groups = view.groups
    .map(
      (g) => `<section class="group">
        <header class="group-head">
          <h2>${esc(g.name)}</h2>
          <span class="count">${positions(g.items.length)}</span>
          <span class="group-total">${money(g.totalCost)}</span>
        </header>
        <table>
          <thead><tr>
            <th class="art">Артикул</th><th>Назва</th>
            <th class="num">Кількість</th><th class="num">Собівартість за од.</th><th class="num">Сума</th>
          </tr></thead>
          <tbody>
            ${g.items
              .map(
                (i) => `<tr>
                  <td class="art">${esc(i.article)}</td>
                  <td>${esc(i.name)}</td>
                  <td class="num">${qty(i.qty)}${i.unit ? ` ${esc(i.unit)}` : ''}</td>
                  <td class="num">${i.missingPrice ? '<span class="warn">немає ціни</span>' : money(i.unitCost)}</td>
                  <td class="num">${money(i.cost)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </section>`,
    )
    .join('');

  return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 16mm 14mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 9.5pt; line-height: 1.4; color: #15181d; }
    .sheet-head { display: flex; align-items: flex-start; justify-content: space-between; border-bottom: 2px solid #15181d; padding-bottom: 10px; }
    .brand img { height: 32px; display: block; }
    .brand .site { font-size: 8.5pt; letter-spacing: 0.08em; text-transform: uppercase; color: #5b6472; margin-top: 5px; }
    .sheet-title { text-align: right; }
    .sheet-title h1 { font-size: 16pt; margin: 0; }
    .sheet-title .sub { font-size: 8.5pt; color: #5b6472; margin-top: 3px; }

    .grand { display: flex; align-items: baseline; justify-content: space-between; margin: 14px 0 18px; padding: 10px 14px; background: #16366b; color: #fff; }
    .grand span { font-size: 9.5pt; letter-spacing: 0.06em; text-transform: uppercase; }
    .grand b { font-size: 14pt; font-variant-numeric: tabular-nums; }
    .partial { margin: -12px 0 18px; font-size: 8.5pt; color: #94491a; }

    /* A group may legitimately run over a page; its HEADER must not be
       left stranded at the bottom of one. */
    .group { margin-bottom: 18px; }
    .group-head { display: flex; align-items: baseline; gap: 10px; border-bottom: 1px solid #c9ced8; padding-bottom: 4px; margin-bottom: 6px; page-break-after: avoid; }
    .group-head h2 { font-size: 11.5pt; margin: 0; flex: 1; }
    .group-head .count { font-size: 8.5pt; color: #5b6472; }
    .group-head .group-total { font-size: 11.5pt; font-weight: 700; color: #16366b; font-variant-numeric: tabular-nums; }

    table { width: 100%; border-collapse: collapse; }
    th { font-size: 7.5pt; text-transform: uppercase; letter-spacing: 0.07em; color: #5b6472; font-weight: 600; text-align: left; padding: 0 6px 3px 0; }
    td { padding: 4px 6px 4px 0; border-bottom: 1px solid #e7eaef; }
    tr { page-break-inside: avoid; }
    .art { width: 80px; font-weight: 600; white-space: nowrap; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; width: 100px; }
    .warn { color: #94491a; }

    .foot { margin-top: 20px; padding-top: 6px; border-top: 1px solid #e7eaef; font-size: 7.5pt; color: #7b8494; display: flex; justify-content: space-between; }
  </style></head><body>
    <div class="sheet-head">
      <div class="brand">
        <img src="${PLATFORM_LOGO_DATA_URI}" alt="SH ERP" />
        <div class="site">sh-erp.pro</div>
      </div>
      <div class="sheet-title">
        <h1>Собівартість складу</h1>
        <div class="sub">${esc(view.lens)} · станом на ${stamp}</div>
      </div>
    </div>

    <div class="grand"><span>Разом</span><b>${money(view.totalCost)}</b></div>
    ${view.partial ? '<p class="partial">Друкується вибрана частина складу, не весь залишок.</p>' : ''}

    ${groups}

    <div class="foot"><span>Сформовано ${stamp} · SH ERP</span><span>sh-erp.pro</span></div>
  </body></html>`;
}

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function money(n: number): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
}

function qty(n: number): string {
  return new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 3 }).format(n);
}

/** 1 позиція / 3 позиції / 12 позицій. */
function positions(n: number): string {
  const lastTwo = n % 100;
  const last = n % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return `${n} позицій`;
  if (last === 1) return `${n} позиція`;
  if (last >= 2 && last <= 4) return `${n} позиції`;
  return `${n} позицій`;
}
