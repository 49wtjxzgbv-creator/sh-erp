import { StockCostService } from './stock-cost.service';

const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' } as any;

const product = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'p1',
  article: 'A1',
  name: 'U-Blech; 3x98x173x4191',
  nameUk: null,
  qty: '10',
  sellPriceEur: '5',
  stockGroup: { id: 'g1', name: 'Короба', position: 0 },
  unit: { name: 'шт' },
  suppliers: [{ price: '4', isDefault: false, supplier: { id: 's1', name: 'Stuertz' } }],
  ...over,
});

describe('StockCostService', () => {
  let service: StockCostService;
  let prisma: any;

  beforeEach(() => {
    prisma = {
      tenant: {
        product: { findMany: jest.fn().mockResolvedValue([]) },
        finishedGood: { findMany: jest.fn().mockResolvedValue([]) },
      },
    };
    service = new StockCostService(prisma);
  });

  it('values a line as quantity times its cost, and totals the group', async () => {
    prisma.tenant.product.findMany.mockResolvedValue([
      product(),
      product({ id: 'p2', article: 'A2', qty: '2', sellPriceEur: '100' }),
    ]);

    const result = await service.getStockCost(user, 'group');

    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ name: 'Короба', itemCount: 2, totalCost: 250 });
    expect(result.totalCost).toBe(250);
  });

  it('puts the dearest line first, which is what the group is opened to see', async () => {
    prisma.tenant.product.findMany.mockResolvedValue([
      product({ id: 'cheap', qty: '1', sellPriceEur: '1' }),
      product({ id: 'dear', qty: '1', sellPriceEur: '900' }),
    ]);

    const [group] = (await service.getStockCost(user, 'group')).groups;

    expect(group.items.map((i) => i.productId)).toEqual(['dear', 'cheap']);
  });

  /*
   * A part with no price is not a free part. It is counted into the
   * group's item list and flagged, so a total can be read with the right
   * amount of trust instead of looking complete when it is not.
   */
  it('flags a line that has no price rather than quietly valuing it at zero', async () => {
    prisma.tenant.product.findMany.mockResolvedValue([product({ sellPriceEur: null })]);

    const [group] = (await service.getStockCost(user, 'group')).groups;

    expect(group.missingPriceCount).toBe(1);
    expect(group.items[0]).toMatchObject({ cost: 0, missingPrice: true });
  });

  it('collects products that have no group under «Без групи»', async () => {
    prisma.tenant.product.findMany.mockResolvedValue([product({ stockGroup: null })]);

    const [group] = (await service.getStockCost(user, 'group')).groups;

    expect(group).toMatchObject({ key: 'none', name: 'Без групи' });
  });

  describe('by supplier', () => {
    it('counts a product once even when two suppliers offer it', async () => {
      // Listing it under both would double its money in the valuation.
      prisma.tenant.product.findMany.mockResolvedValue([
        product({
          suppliers: [
            { price: '9', isDefault: false, supplier: { id: 's1', name: 'Перший' } },
            { price: '4', isDefault: false, supplier: { id: 's2', name: 'Другий' } },
          ],
        }),
      ]);

      const result = await service.getStockCost(user, 'supplier');

      expect(result.groups).toHaveLength(1);
      expect(result.totalCost).toBe(50);
      // The cheaper offer — the one we would actually buy at.
      expect(result.groups[0].name).toBe('Другий');
    });

    it('lets an explicitly chosen supplier win over the cheaper one', async () => {
      prisma.tenant.product.findMany.mockResolvedValue([
        product({
          suppliers: [
            { price: '9', isDefault: true, supplier: { id: 's1', name: 'Основний' } },
            { price: '4', isDefault: false, supplier: { id: 's2', name: 'Дешевший' } },
          ],
        }),
      ]);

      expect((await service.getStockCost(user, 'supplier')).groups[0].name).toBe('Основний');
    });

    it('does not hide a product that has no supplier at all', async () => {
      prisma.tenant.product.findMany.mockResolvedValue([product({ suppliers: [] })]);

      expect((await service.getStockCost(user, 'supplier')).groups[0].name).toBe('Без постачальника');
    });
  });

  /*
   * Finished units carry the cost actually recorded when they were made,
   * unlike every product above whose figure is a current price times a
   * quantity. Mixing the two into one number would be comparing a fact
   * with an estimate.
   */
  it('reports finished goods separately, at their recorded production cost', async () => {
    prisma.tenant.finishedGood.findMany.mockResolvedValue([
      { unitCostLocalEur: '122.24', assembly: { id: 'a1', name: 'Förderband', article: '452024' } },
      { unitCostLocalEur: '122.24', assembly: { id: 'a1', name: 'Förderband', article: '452024' } },
    ]);

    const { finishedGoods } = await service.getStockCost(user, 'group');

    expect(finishedGoods).toMatchObject({ units: 2, totalCost: 244.48 });
    expect(finishedGoods.items[0]).toMatchObject({ article: '452024', units: 2 });
  });
});
