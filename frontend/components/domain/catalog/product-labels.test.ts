import {
  expandLabelCopies,
  labelsPerPage,
  labelDimensions,
  articleFontMm,
  isLabelSizeId,
  productLabelQrPayload,
  labelSquareMm,
  LABEL_LAYOUTS,
  PRINTABLE_WIDTH_MM,
  PRINTABLE_HEIGHT_MM,
  type LabelSizeId,
  type SelectedLabel,
} from './product-labels';

const label = (overrides: Partial<SelectedLabel> = {}): SelectedLabel => ({
  productId: 'p1',
  article: 'ABC-1',
  code: null,
  name: 'Гвинт M6',
  cell: null,
  copies: 1,
  ...overrides,
});

describe('expandLabelCopies', () => {
  it('repeats a product once per requested copy', () => {
    const result = expandLabelCopies([label({ copies: 3 })]);
    expect(result).toHaveLength(3);
    expect(result.every((r) => r.productId === 'p1')).toBe(true);
  });

  it('flattens multiple products, each with its own copy count', () => {
    const result = expandLabelCopies([
      label({ productId: 'p1', copies: 2 }),
      label({ productId: 'p2', copies: 1 }),
    ]);
    expect(result.map((r) => r.productId)).toEqual(['p1', 'p1', 'p2']);
  });

  it('returns an empty list for an empty selection', () => {
    expect(expandLabelCopies([])).toEqual([]);
  });

  it('produces no labels for a product with 0 copies (edge case, UI enforces min 1 but the helper itself should not assume that)', () => {
    const result = expandLabelCopies([label({ copies: 0 })]);
    expect(result).toEqual([]);
  });
});

/**
 * The grid replaced fixed millimetres so the page stops being half empty
 * (2026-12-13). What is worth pinning is the promise that makes: the
 * labels tile the printable area EXACTLY, with nothing left over.
 */
describe('labelDimensions / labelsPerPage', () => {
  it('divides the printable area with no waste', () => {
    for (const id of Object.keys(LABEL_LAYOUTS) as LabelSizeId[]) {
      const { columns, rows } = LABEL_LAYOUTS[id];
      const { width, height } = labelDimensions(id);
      expect(width * columns).toBeCloseTo(PRINTABLE_WIDTH_MM, 6);
      expect(height * rows).toBeCloseTo(PRINTABLE_HEIGHT_MM, 6);
      expect(labelsPerPage(id)).toBe(columns * rows);
    }
  });

  it('a denser grid means a smaller label, in both directions', () => {
    const big = labelDimensions('2x4');
    const small = labelDimensions('5x11');
    expect(small.width).toBeLessThan(big.width);
    expect(small.height).toBeLessThan(big.height);
    expect(labelsPerPage('5x11')).toBeGreaterThan(labelsPerPage('2x4'));
  });
});

describe('articleFontMm', () => {
  // A 3x6 label: 58.3mm of width, and what is left under the photo/QR row.
  const textWidthMm = 58.3;
  const availableHeightMm = 19.4;
  const GLYPH_RATIO = 0.72; // the ratio the helper itself assumes, measured in a browser at weight 800

  it('shrinks a long article so it still fits the column', () => {
    const short = articleFontMm({ availableHeightMm, textWidthMm, articleLength: 9 });
    const long = articleFontMm({ availableHeightMm, textWidthMm, articleLength: 22 });
    expect(long.fontMm).toBeLessThan(short.fontMm);
  });

  /**
   * The bug this was written for: a font picked from the label's height
   * alone came out at 11mm in a 20mm-wide column, and every article on a
   * real rendered sheet was clipped to two characters.
   */
  it('never returns a size that overflows the space it sized for', () => {
    for (const articleLength of [4, 9, 14, 22]) {
      const { fontMm, lines } = articleFontMm({ availableHeightMm, textWidthMm, articleLength });
      expect(fontMm * Math.ceil(articleLength / lines) * GLYPH_RATIO).toBeLessThanOrEqual(textWidthMm + 0.001);
      expect(fontMm * lines * 1.1).toBeLessThanOrEqual(availableHeightMm + 0.001);
    }
  });

  it('uses more lines rather than shrinking, when the column is narrow', () => {
    expect(articleFontMm({ availableHeightMm, textWidthMm: 20, articleLength: 22 }).lines).toBeGreaterThan(1);
  });

  it('falls back to the readable floor for an article no label could hold', () => {
    expect(articleFontMm({ availableHeightMm, textWidthMm: 20, articleLength: 200 }).fontMm).toBe(2.6);
  });

  it('does not run away on a huge label', () => {
    expect(articleFontMm({ availableHeightMm: 40, textWidthMm: 200, articleLength: 2 }).fontMm).toBeLessThanOrEqual(11);
  });
});

/**
 * The second thing the rendered sheet showed: a three-line article left
 * the photo/QR row 5mm, and a 5mm QR scans from nothing. The row claims
 * its height first, so it can never be squeezed below this.
 */
describe('labelSquareMm', () => {
  it('leaves the article at least half the height on every grid', () => {
    for (const id of Object.keys(LABEL_LAYOUTS) as LabelSizeId[]) {
      const { width, height } = labelDimensions(id);
      const contentHeight = height - 2 * (height < 30 ? 1.5 : 2.5);
      expect(labelSquareMm(width, contentHeight)).toBeLessThanOrEqual(contentHeight * 0.5 + 0.001);
    }
  });

  it('keeps a scannable QR even on the densest grid (≥0.28mm per module for a 37-module code)', () => {
    const { width, height } = labelDimensions('5x11');
    const contentHeight = height - 2 * 1.5;
    expect(labelSquareMm(width, contentHeight) / 37).toBeGreaterThan(0.28);
  });
});

describe('isLabelSizeId', () => {
  it('accepts a known layout and rejects anything else from the URL', () => {
    expect(isLabelSizeId('3x6')).toBe(true);
    expect(isLabelSizeId('70x37')).toBe(false); // the previous scheme — a stale bookmark must not crash the preview
    expect(isLabelSizeId('999x999')).toBe(false);
    expect(isLabelSizeId(null)).toBe(false);
    expect(isLabelSizeId(undefined)).toBe(false);
    expect(isLabelSizeId('')).toBe(false);
  });
});

/**
 * The QR is derived, never stored (see productLabelQrPayload's own
 * comment), so the one thing that must hold is that it points at THIS
 * deployment's own product page.
 */
describe('productLabelQrPayload', () => {
  it('points at the product card on the origin it was printed from', () => {
    expect(productLabelQrPayload('https://erp.example.com', 'p1')).toBe('https://erp.example.com/catalog/p1');
  });

  it('does not double the slash when the origin carries one', () => {
    expect(productLabelQrPayload('https://erp.example.com/', 'p1')).toBe('https://erp.example.com/catalog/p1');
  });
});
