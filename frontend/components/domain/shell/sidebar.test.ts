import { orderNavItems, NAV_ITEMS } from './sidebar';

/**
 * «Накладні комірнику» hangs under «Заявка комірнику» for whoever runs
 * the orders (2026-12-13). The rule worth pinning is the fallback: the
 * storekeeper's menu has no such parent, and an entry must never vanish
 * because of that.
 */
describe('orderNavItems', () => {
  it('emits a child straight after its parent, indented', () => {
    const result = orderNavItems([
      { labelKey: 'parent' },
      { labelKey: 'after' },
      { labelKey: 'child', under: 'parent' },
    ]);

    expect(result.map((r) => [r.item.labelKey, r.nested])).toEqual([
      ['parent', false],
      ['child', true],
      ['after', false],
    ]);
  });

  it('keeps a child whose parent is not in this menu, at top level', () => {
    const result = orderNavItems([{ labelKey: 'other' }, { labelKey: 'child', under: 'parent' }]);

    expect(result.map((r) => [r.item.labelKey, r.nested])).toEqual([
      ['other', false],
      ['child', false],
    ]);
  });

  it('leaves a flat menu exactly as it was', () => {
    const flat = [{ labelKey: 'a' }, { labelKey: 'b' }, { labelKey: 'c' }];
    expect(orderNavItems(flat)).toEqual(flat.map((item) => ({ item, nested: false })));
  });

  it('never drops or duplicates an entry, on the real menu', () => {
    const result = orderNavItems([...NAV_ITEMS]);
    expect(result).toHaveLength(NAV_ITEMS.length);
    expect(new Set(result.map((r) => `${r.item.href}:${r.item.labelKey}`)).size).toBe(NAV_ITEMS.length);
  });

  it('places «Накладні комірнику» under «Заявка комірнику» in the real menu', () => {
    const result = orderNavItems([...NAV_ITEMS]);
    const parentIndex = result.findIndex((r) => r.item.labelKey === 'issueRequestForStorekeeper');
    const childEntry = result[parentIndex + 1];

    expect(childEntry.item.labelKey).toBe('incomingDocumentsForStorekeeper');
    expect(childEntry.nested).toBe(true);
  });
});
