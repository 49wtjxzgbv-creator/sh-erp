import { parseStuertzDocument } from './stuertz-invoice.parser';

/*
 * The real failure this file exists for (2026-12-17 — "інвойс 500858 ти
 * взяв злоті а не євро має бути євро").
 *
 * STÜRTZ POLSKA states the total TWICE, EUR first and PLN second. The
 * parser kept whichever matched last, so it took the zloty figure — and
 * the report printed it with a € sign. 750,42 € was shown as 3 227,78 €,
 * every Polish invoice in the report was overstated by the 4.3013 rate,
 * and nothing looked broken.
 */
const POLSKA_500858 = `
INVOICE
500858
Page: 1 of 2
Date: Jul 27, 2026
STÜRTZ POLSKA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ
Kurs: 1 EUR = 4.3013 PLN ab (NBP - Durschnittskurs (PLN))
10 249915 6,822.00 piece 0.11 750.42 EUR	750.42	0 %
Net 750.42 EUR
VAT 0 % 0.00 EUR
750.42	Invoice Amount EUR
Net 3,227.78 PLN
VAT 0 % 0.00 PLN
3,227.78	Invoice Amount PLN
`;

const GMBH_223861 = `
INVOICE
223861
Page: 1 of 4
Date: Oct 1, 2026
Stuertz GmbH, Linzer Straße 24, D. 53577 Neustadt/Wied
6,302.32 EUR	Amount Carrie..
6,302.32 EUR	Carry Forward:
Net 8,157.84 EUR
VAT 0 % 0.00 EUR
8,157.84	Invoice Amount EUR
`;

const DELIVERY_NOTE = `
DELIVERY NOTE
247342
Date: Nov 9, 2026
Stuertz GmbH, Linzer Str. 24, 53577 Neustadt/Wied-Rott
Item Part No. Delivery Qty Unit	Back Order Qty
10 288467 30.00 piece	0.00
`;

describe('parseStuertzDocument', () => {
  it('takes the EUR total from an invoice that also states zloty', () => {
    const doc = parseStuertzDocument(POLSKA_500858);

    expect(doc.amount).toBe(750.42);
    expect(doc.currency).toBe('EUR');
  });

  it('marks a zloty-carrying invoice as the Polish entity', () => {
    // "Де є злоті то роби приписку біля інвойса польща" (2026-12-17).
    expect(parseStuertzDocument(POLSKA_500858).alsoInPln).toBe(true);
    expect(parseStuertzDocument(GMBH_223861).alsoInPln).toBe(false);
  });

  it('reads an EUR-only invoice from the German entity', () => {
    const doc = parseStuertzDocument(GMBH_223861);

    expect(doc.kind).toBe('INVOICE');
    expect(doc.number).toBe('223861');
    expect(doc.amount).toBe(8157.84);
    expect(doc.date).toBe('Oct 1, 2026');
  });

  /* Every page but the last carries a running subtotal that is NOT the total. */
  it('does not mistake a page carry-forward for the invoice total', () => {
    expect(parseStuertzDocument(GMBH_223861).amount).not.toBe(6302.32);
  });

  it('knows a delivery note is not an invoice and has no amount', () => {
    const doc = parseStuertzDocument(DELIVERY_NOTE);

    expect(doc.kind).toBe('DELIVERY_NOTE');
    expect(doc.amount).toBeNull();
  });

  /* An ARGIP proforma sits in order 440172's documents and is not Stuertz money. */
  it('does not claim a document from another supplier', () => {
    expect(parseStuertzDocument('Proforma invoice No. 109695/OD/2026_2\nArgip Sp. z o. o.\n').fromStuertz).toBe(false);
  });
});
