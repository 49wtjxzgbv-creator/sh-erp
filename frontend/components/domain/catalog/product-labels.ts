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
 * Фізичні розміри етикеток. A label is a physical object: printed at 100%
 * scale these come out of the printer at exactly these millimetres, which
 * is what makes them cuttable (and stickable onto a bin) at all. The old
 * sheet sized them in CSS pixels — `minmax(170px, 1fr)` — so the same
 * label came out a different size on every printer and scale setting.
 */
export const LABEL_SIZES = {
  '105x57': { width: 105, height: 57 },
  '70x37': { width: 70, height: 37 },
  '50x30': { width: 50, height: 30 },
  '38x21': { width: 38, height: 21 },
} as const;

export type LabelSizeId = keyof typeof LABEL_SIZES;

export const DEFAULT_LABEL_SIZE: LabelSizeId = '70x37';

export function isLabelSizeId(value: string | null | undefined): value is LabelSizeId {
  return Boolean(value && value in LABEL_SIZES);
}

/**
 * How many fit on one A4 page, so the dialog can say how much paper this
 * is before anything is sent to the printer.
 *
 * `margin` is the printer's own unprintable edge — the sheet itself gets
 * no padding (see `.print-area--labels` in globals.css), because a label
 * sheet that starts 12mm down the page wastes a whole row. 10mm is the
 * usual Chrome "default margins" value; printing with margins set to
 * «none» simply fits the same or more, never fewer.
 */
export function labelsPerPage(size: LabelSizeId, margin = 10): number {
  const { width, height } = LABEL_SIZES[size];
  const columns = Math.floor((210 - 2 * margin) / width);
  const rows = Math.floor((297 - 2 * margin) / height);
  return Math.max(1, columns * rows);
}
