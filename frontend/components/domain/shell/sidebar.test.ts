import { orderNavItems, NAV_ITEMS } from './sidebar';

/**
 * «Накладні комірнику» hangs under «Заявка комірнику» for whoever runs
 * the orders (2026-12-13). The rule worth pinning is the fallback: the
 * storekeeper's menu has no such parent, and an entry must never vanish
 * because of that.
 */
const labels = (result: Array<{ item: { labelKey: string }; nested: boolean }>) =>
  result.map((r) => [r.item.labelKey, r.nested]);

describe('orderNavItems', () => {
  it('emits an open parent’s child straight after it, indented', () => {
    const result = orderNavItems([{ labelKey: 'parent' }, { labelKey: 'after' }, { labelKey: 'child', under: 'parent' }]);

    expect(labels(result)).toEqual([
      ['parent', false],
      ['child', true],
      ['after', false],
    ]);
  });

  it('hides the child of a closed parent, and marks the parent as having one', () => {
    const result = orderNavItems([{ labelKey: 'parent' }, { labelKey: 'child', under: 'parent' }], () => false);

    expect(labels(result)).toEqual([['parent', false]]);
    expect(result[0].hasChildren).toBe(true);
    expect(result[0].expanded).toBe(false);
  });

  it('opens only the parent that was asked for', () => {
    const result = orderNavItems(
      [{ labelKey: 'a' }, { labelKey: 'a-child', under: 'a' }, { labelKey: 'b' }, { labelKey: 'b-child', under: 'b' }],
      (parent) => parent === 'b',
    );

    expect(labels(result)).toEqual([
      ['a', false],
      ['b', false],
      ['b-child', true],
    ]);
  });

  it('keeps a child whose parent is not in this menu, at top level and never hidden', () => {
    const result = orderNavItems([{ labelKey: 'other' }, { labelKey: 'child', under: 'parent' }], () => false);

    expect(labels(result)).toEqual([
      ['other', false],
      ['child', false],
    ]);
  });

  it('leaves a flat menu exactly as it was, open or closed', () => {
    const flat = [{ labelKey: 'a' }, { labelKey: 'b' }, { labelKey: 'c' }];
    expect(labels(orderNavItems(flat, () => false))).toEqual([
      ['a', false],
      ['b', false],
      ['c', false],
    ]);
  });

  it('never drops or duplicates an entry on the real menu while everything is open', () => {
    const result = orderNavItems([...NAV_ITEMS]);
    expect(result).toHaveLength(NAV_ITEMS.length);
    expect(new Set(result.map((r) => `${r.item.href}:${r.item.labelKey}`)).size).toBe(NAV_ITEMS.length);
  });

  it('places «Накладні комірнику» under «Заявка комірнику» once that entry is opened', () => {
    const closed = orderNavItems([...NAV_ITEMS], () => false);
    expect(closed.some((r) => r.item.labelKey === 'incomingDocumentsForStorekeeper')).toBe(false);
    expect(closed.find((r) => r.item.labelKey === 'issueRequestForStorekeeper')?.hasChildren).toBe(true);

    const opened = orderNavItems([...NAV_ITEMS], (parent) => parent === 'issueRequestForStorekeeper');
    const parentIndex = opened.findIndex((r) => r.item.labelKey === 'issueRequestForStorekeeper');

    expect(opened[parentIndex + 1].item.labelKey).toBe('incomingDocumentsForStorekeeper');
    expect(opened[parentIndex + 1].nested).toBe(true);
  });
});
