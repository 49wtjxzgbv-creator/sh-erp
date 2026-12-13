import { expandLabelCopies, labelsPerPage, isLabelSizeId, LABEL_SIZES, type SelectedLabel } from './product-labels';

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
 * The dialog promises a sheet count before anything is printed, so the
 * arithmetic behind that promise is worth pinning: it is plain A4 geometry
 * (210×297 less the printer's own margin), and it must never say "0 pages"
 * for a label too big to tile.
 */
describe('labelsPerPage', () => {
  it('tiles A4 by whole labels only, with the printer margin taken off both sides', () => {
    // 190×277 usable at the default 10mm margin.
    expect(labelsPerPage('70x37')).toBe(Math.floor(190 / 70) * Math.floor(277 / 37)); // 2 × 7
    expect(labelsPerPage('50x30')).toBe(Math.floor(190 / 50) * Math.floor(277 / 30)); // 3 × 9
  });

  it('fits more with the margins set to none', () => {
    expect(labelsPerPage('70x37', 0)).toBeGreaterThan(labelsPerPage('70x37', 10));
    expect(labelsPerPage('70x37', 0)).toBe(3 * 8); // 210/70 exactly — the classic 24-up sheet
  });

  it('never reports a page that holds nothing', () => {
    for (const size of Object.keys(LABEL_SIZES) as Array<keyof typeof LABEL_SIZES>) {
      expect(labelsPerPage(size, 40)).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('isLabelSizeId', () => {
  it('accepts a known size and rejects anything else from the URL', () => {
    expect(isLabelSizeId('70x37')).toBe(true);
    expect(isLabelSizeId('70X37')).toBe(false);
    expect(isLabelSizeId('999x999')).toBe(false);
    expect(isLabelSizeId(null)).toBe(false);
    expect(isLabelSizeId(undefined)).toBe(false);
    expect(isLabelSizeId('')).toBe(false);
  });
});
