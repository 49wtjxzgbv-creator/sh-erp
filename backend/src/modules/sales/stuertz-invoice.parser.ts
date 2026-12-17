/**
 * Reads a Stuertz invoice or delivery note that has already been turned
 * into text (2026-12-17).
 *
 * Deterministic, not an AI read: every one of these comes off the same
 * ERP on the other side and prints the same anchors. Extracted out of
 * `scripts/read-order-invoices.ts` so it can be tested — it is the one
 * piece that decides an AMOUNT, and it has already been wrong once in a
 * way that quietly overstated a report by a factor of 4.3.
 */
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
export interface ParsedStuertzDocument {
  kind: 'INVOICE' | 'DELIVERY_NOTE' | 'OTHER';
  /** Issued by Stuertz (GmbH or the Polish entity) — the only ones in scope, 2026-12-17: "нас цікавлять тільки інвойси щурц у замовленнях". */
  fromStuertz: boolean;
  /**
   * The document ALSO states its total in zloty, which only STÜRTZ
   * POLSKA does (2026-12-17 — "де є злоті то роби приписку біля інвойса
   * польща"). The report marks those lines, so it is obvious why an
   * invoice from the same customer carries a Polish document number.
   */
  alsoInPln: boolean;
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

export function parseStuertzDocument(text: string): ParsedStuertzDocument {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines.slice(0, 3).join(' ').toUpperCase();

  const kind: ParsedStuertzDocument['kind'] = head.includes('DELIVERY NOTE')
    ? 'DELIVERY_NOTE'
    : head.includes('INVOICE') || head.includes('RECHNUNG')
      ? 'INVOICE'
      : 'OTHER';

  // The number sits alone on the line after the heading.
  const headingAt = lines.findIndex((l) => /^(INVOICE|DELIVERY NOTE|RECHNUNG)$/i.test(l));
  const numberLine = headingAt >= 0 ? lines[headingAt + 1] : undefined;
  const number = numberLine && /^[A-Z0-9/\-. ]{3,20}$/i.test(numberLine) ? numberLine.trim() : null;

  /*
   * «8,157.84\tInvoice Amount EUR» — the grand total, on the LAST page.
   * Matched by the WORDS, not by "the last number on the page": earlier
   * pages carry «6,302.32 EUR\tAmount Carrie..» running subtotals.
   *
   * THE POLISH ENTITY PRINTS IT TWICE (found 2026-12-17 — "інвойс 500858
   * ти взяв злоті а не євро"). STÜRTZ POLSKA invoices state the total in
   * both currencies, EUR first and PLN second:
   *
   *     750.42\tInvoice Amount EUR
   *     3,227.78\tInvoice Amount PLN
   *
   * Keeping whichever matched last therefore took the ZLOTY figure — and
   * printed it with a € sign, which is how 750,42 € became 3 227,78 €.
   * So every match is collected and EUR is preferred; the rate is on the
   * same page («Kurs: 1 EUR = 4.3013 PLN») but converting would be
   * inventing a number the invoice already states itself.
   */
  const totals: Array<{ amount: number; currency: string }> = [];
  for (const line of lines) {
    const m = line.match(/^([\d.,]+)\s*(EUR|USD|PLN)?\s*(?:Invoice Amount|Rechnungsbetrag|Gesamtbetrag)\s*(EUR|USD|PLN)?$/i);
    if (!m) continue;
    const value = parseMoney(m[1]);
    if (value === null) continue;
    totals.push({ amount: value, currency: (m[2] ?? m[3] ?? 'EUR').toUpperCase() });
  }
  const chosen = totals.find((t) => t.currency === 'EUR') ?? totals[totals.length - 1] ?? null;
  const amount = chosen?.amount ?? null;
  const currency = chosen?.currency ?? null;
  const alsoInPln = totals.some((t) => t.currency === 'PLN');

  const date = lines.find((l) => /^Date:\s*/i.test(l))?.replace(/^Date:\s*/i, '').trim() ?? null;

  // Both legal entities print their own name on every page — Stuertz GmbH
  // in Neustadt/Wied and STÜRTZ POLSKA in Jaryszki. An ARGIP proforma sits
  // in the same order's documents and must not be counted as Stuertz money.
  const fromStuertz = /st(ü|ue|u)rtz/i.test(text);

  return { kind, fromStuertz, alsoInPln, number, amount, currency, date };
}
