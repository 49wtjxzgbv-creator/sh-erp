/**
 * Pure label-printing model, shared by the picker dialog, the printable
 * sheet and the new-tab preview — none of which may import from each
 * other (the dialog renders the sheet, the preview route renders the
 * sheet without the dialog, and the sheet needs the types both of them
 * use; keeping all three pointing here is what keeps that acyclic).
 */

export interface SelectedLabel {
  productId: string;
  article: string;
  code: string | null;
  name: string;
  cell: string | null;
  copies: number;
}

/** Repeats each selected product `copies` times into a flat print-ready list. */
export function expandLabelCopies(selected: SelectedLabel[]): SelectedLabel[] {
  return selected.flatMap((s) => Array.from({ length: s.copies }, () => s));
}

/**
 * A4 less the printer's own unprintable edge. Chrome's "default" margins
 * are 10mm; the sheet itself adds none (`.print-area--labels` in
 * globals.css), because a label sheet that starts 12mm down the page
 * wastes a whole row.
 */
export const PRINTABLE_WIDTH_MM = 190;
export const PRINTABLE_HEIGHT_MM = 277;

/**
 * Sizes are a GRID, not millimetres (2026-12-13 — "дивись щоб розміри
 * друку етикеток нормально використовували листок а4 якщо залишається
 * місце то зроби більші етикетки").
 *
 * Fixed millimetre sizes left the page half empty: 70mm labels tile two
 * to a 190mm row and throw 50mm away, every row, every sheet. Choosing
 * how many fit instead and dividing the page by that uses all of it —
 * the label simply comes out as big as the sheet allows. The resulting
 * physical size is shown in the picker, so it is still a known quantity
 * when you cut them.
 */
export const LABEL_LAYOUTS = {
  '2x4': { columns: 2, rows: 4 },
  '3x6': { columns: 3, rows: 6 },
  '4x8': { columns: 4, rows: 8 },
  '5x11': { columns: 5, rows: 11 },
} as const;

export type LabelSizeId = keyof typeof LABEL_LAYOUTS;

export const DEFAULT_LABEL_SIZE: LabelSizeId = '3x6';

export function isLabelSizeId(value: string | null | undefined): value is LabelSizeId {
  return Boolean(value && value in LABEL_LAYOUTS);
}

/** The real millimetres one label occupies at this layout. */
export function labelDimensions(size: LabelSizeId): { width: number; height: number } {
  const { columns, rows } = LABEL_LAYOUTS[size];
  return { width: PRINTABLE_WIDTH_MM / columns, height: PRINTABLE_HEIGHT_MM / rows };
}

/** Exact, not an estimate: the grid is chosen to divide the page. */
export function labelsPerPage(size: LabelSizeId): number {
  const { columns, rows } = LABEL_LAYOUTS[size];
  return columns * rows;
}

/**
 * How big the article can be, and over how many lines.
 *
 * Two things were got wrong here and found by rendering a real sheet and
 * measuring it (2026-12-13):
 *
 *  - a font picked from the label's HEIGHT alone came out at 11mm in a
 *    20mm-wide column and clipped 16 of 18 articles. The width of the
 *    column it lives in, and the length of the article itself, decide
 *    the size; the height only caps it.
 *  - `0.58` as the glyph width was optimistic. Measured in a browser at
 *    weight 800: `AL-2040-0` 0.59, `ДУЖЕ-ДОВГИЙ-АРТИКУЛ-12` 0.64, all
 *    digits 0.66. 0.68 was still optimistic on a rendered sheet (21 of
 *    55 articles clipped on the densest grid, all of them Cyrillic);
 *    0.72 cleared it. Only a pathological all-M string exceeds that
 *    (0.86), and it clips its tail rather than breaking the label.
 *
 * `availableHeightMm` is what is left AFTER the photo/QR row has taken
 * its share — deliberately that way round, because a three-line article
 * that eats the row leaves an unscannable 5mm QR, which was the second
 * thing the rendered sheet showed.
 */
const GLYPH_WIDTH_RATIO = 0.72;
const MIN_ARTICLE_MM = 2.6;
const MAX_ARTICLE_MM = 11;

export function articleFontMm({
  availableHeightMm,
  textWidthMm,
  articleLength,
  maxLines = 3,
}: {
  availableHeightMm: number;
  textWidthMm: number;
  articleLength: number;
  maxLines?: number;
}): { fontMm: number; lines: number } {
  let best = { fontMm: MIN_ARTICLE_MM, lines: 1 };
  for (let lines = 1; lines <= maxLines; lines += 1) {
    const byWidth = textWidthMm / (Math.ceil(articleLength / lines) * GLYPH_WIDTH_RATIO);
    // 1.1 is the line box: the 1.05 line-height plus a hair of slack.
    const byHeight = availableHeightMm / (lines * 1.1);
    const fontMm = Math.min(byWidth, byHeight, MAX_ARTICLE_MM);
    if (fontMm > best.fontMm) best = { fontMm, lines };
  }
  // Floor, deliberately: an article too long for any of those layouts is
  // beyond saving on a sticker, and 2.6mm at least stays readable with
  // the tail clipped rather than vanishing into a grey smear.
  return { fontMm: Math.max(MIN_ARTICLE_MM, best.fontMm), lines: best.lines };
}

/**
 * The photo and the QR are squares on one row under the article, and
 * they are sized FIRST — see articleFontMm. A third of the width keeps
 * room beside them for the cell, and half the height keeps the article
 * a line of its own even on the densest grid.
 */
export function labelSquareMm(widthMm: number, contentHeightMm: number): number {
  return Math.min(widthMm * 0.32, contentHeightMm * 0.5);
}

/**
 * What the QR on a label encodes (2026-12-13 — "подумай над створенням
 * кюар кодів до кожного товару ... думаю потім ми зможемо якось їх
 * використовувати").
 *
 * The product's own page in this ERP, so scanning with any phone camera
 * — no special app, nothing to install — lands on the card with stock,
 * suppliers and photos. Nothing is stored per product: the code is
 * derived from the id, so it is stable forever and costs no migration,
 * and the id inside it is what any future scanner (receiving, stock-take,
 * issuing) would look up anyway.
 */
export function productLabelQrPayload(origin: string, productId: string): string {
  return `${origin.replace(/\/+$/, '')}/catalog/${productId}`;
}
