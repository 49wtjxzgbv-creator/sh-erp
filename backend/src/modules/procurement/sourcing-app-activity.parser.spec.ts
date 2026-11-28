import { parseActivityPath } from './sourcing-app-activity.parser';

const PRODUCT_ID = 'f204d505-3789-4c2d-9c90-d93bdd70ca0b';
const ASSEMBLY_ID = '7c1e823f-ef91-46f0-bd6d-ae88044a30c9';
const CATEGORY_ID = '11111111-2222-3333-4444-555555555555';
const CANDIDATE_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('parseActivityPath (2026-11-28 — "там де графа екран має конкретно писати що робиться")', () => {
  it('treats the me call as the app being opened', () => {
    expect(parseActivityPath('GET', 'me')).toEqual({ action: 'appOpened' });
  });

  it('maps a product card to its own product id so the name can be resolved', () => {
    expect(parseActivityPath('GET', `products/${PRODUCT_ID}`)).toEqual({
      action: 'productCard',
      entityType: 'product',
      entityId: PRODUCT_ID,
    });
  });

  it('distinguishes an assembly card from its parts list', () => {
    expect(parseActivityPath('GET', `assemblies/${ASSEMBLY_ID}`)).toMatchObject({ action: 'assemblyCard', entityId: ASSEMBLY_ID });
    expect(parseActivityPath('GET', `assemblies/${ASSEMBLY_ID}/products?page=0`)).toMatchObject({
      action: 'assemblyParts',
      entityType: 'assembly',
      entityId: ASSEMBLY_ID,
    });
  });

  it('maps the list endpoints with no entity of their own', () => {
    expect(parseActivityPath('GET', 'categories')).toEqual({ action: 'categoryList' });
    expect(parseActivityPath('GET', 'assemblies')).toEqual({ action: 'assemblyList' });
    expect(parseActivityPath('GET', 'suppliers?page=0')).toEqual({ action: 'supplierList' });
    expect(parseActivityPath('GET', 'status')).toEqual({ action: 'statusDashboard' });
  });

  it('resolves a real category browse to that category, and the "all" sentinel to the whole catalogue', () => {
    expect(parseActivityPath('GET', `categories/${CATEGORY_ID}/products?page=1`)).toEqual({
      action: 'categoryProducts',
      entityType: 'category',
      entityId: CATEGORY_ID,
    });
    // ALL_CATEGORIES_ID is synthetic — there is no such row to look up.
    expect(parseActivityPath('GET', 'categories/all/products?page=0')).toEqual({ action: 'allProducts' });
  });

  /** The whole reason the query string is now kept in the log. */
  it('surfaces what was actually searched for', () => {
    expect(parseActivityPath('GET', 'search?q=%D0%B1%D0%BE%D0%BB%D1%82%20%D0%BC8')).toEqual({
      action: 'search',
      literalDetail: 'болт м8',
    });
  });

  it('reports a search with no term as a plain search rather than inventing a detail', () => {
    expect(parseActivityPath('GET', 'search')).toEqual({ action: 'search' });
    expect(parseActivityPath('GET', 'search?q=%20%20')).toEqual({ action: 'search' });
  });

  /** Path alone can't tell these apart — this is why `method` is logged. */
  it('separates browsing candidate suppliers from adding one, by method', () => {
    expect(parseActivityPath('GET', 'candidates?region=all')).toEqual({ action: 'candidateList' });
    expect(parseActivityPath('POST', 'candidates')).toEqual({ action: 'candidateAdded' });
  });

  it('maps every candidate sub-action to its own candidate', () => {
    expect(parseActivityPath('PATCH', `candidates/${CANDIDATE_ID}/outreach`)).toEqual({
      action: 'candidateOutreachUpdated',
      entityType: 'candidate',
      entityId: CANDIDATE_ID,
    });
    expect(parseActivityPath('POST', `candidates/${CANDIDATE_ID}/outreach-letter`)).toMatchObject({ action: 'outreachLetterGenerated' });
    expect(parseActivityPath('POST', `candidates/${CANDIDATE_ID}/outreach-letter/send`)).toMatchObject({ action: 'outreachLetterSent' });
  });

  it('maps the write actions that have no id in the path', () => {
    expect(parseActivityPath('POST', 'translate')).toEqual({ action: 'nameTranslated' });
    expect(parseActivityPath('PATCH', 'notes')).toEqual({ action: 'noteEdited' });
    expect(parseActivityPath('POST', 'price-proposals')).toEqual({ action: 'priceProposed' });
  });

  it('still maps the removed price-analysis route so old rows stay readable', () => {
    expect(parseActivityPath('GET', 'price-analysis?page=0')).toEqual({ action: 'priceAnalysis' });
  });

  it('defaults the method to GET when an older row has none recorded', () => {
    expect(parseActivityPath(null, 'candidates')).toEqual({ action: 'candidateList' });
  });

  it('ignores a path segment that is not a real uuid instead of passing it off as an id', () => {
    expect(parseActivityPath('GET', 'products/not-a-uuid')).toEqual({ action: 'productCard', entityType: 'product', entityId: undefined });
  });

  it('falls back to unknown for an empty or unrecognised path rather than throwing', () => {
    expect(parseActivityPath('GET', '')).toEqual({ action: 'unknown' });
    expect(parseActivityPath('GET', '/')).toEqual({ action: 'unknown' });
    expect(parseActivityPath('GET', 'some-future-route/123')).toEqual({ action: 'unknown' });
  });
});
