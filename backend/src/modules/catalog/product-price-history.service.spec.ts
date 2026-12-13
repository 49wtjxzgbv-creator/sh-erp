import { ProductPriceHistoryService } from './product-price-history.service';

/**
 * "вносимо нову ціну німецьку з пдв і без пдв вона застосовується але
 * також бачимо і стару ціну яка була до цього" (2026-12-13).
 *
 * The two things this has to get right: a row appears for every price
 * that really moved, and no row appears for anything else — a trail
 * padded with "saved, nothing changed" entries stops answering the
 * question it exists for.
 */
describe('ProductPriceHistoryService', () => {
  let service: ProductPriceHistoryService;
  let prisma: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      tenant: {
        productPriceChange: {
          createMany: jest.fn().mockResolvedValue({ count: 1 }),
          findMany: jest.fn().mockResolvedValue([]),
        },
      },
    };
    service = new ProductPriceHistoryService(prisma);
  });

  const rows = () => prisma.tenant.productPriceChange.createMany.mock.calls[0][0].data;

  it('records both German prices when both move', async () => {
    await service.record(
      user,
      'p1',
      { germanPriceExclVat: 100, germanPriceInclVat: 119 },
      { germanPriceExclVat: 110, germanPriceInclVat: 130.9 },
    );

    expect(rows()).toEqual([
      { productId: 'p1', field: 'GERMAN_EXCL_VAT', oldValue: 100, newValue: 110, source: 'MANUAL', changedById: 'u1' },
      { productId: 'p1', field: 'GERMAN_INCL_VAT', oldValue: 119, newValue: 130.9, source: 'MANUAL', changedById: 'u1' },
    ]);
  });

  it('records only the field that moved', async () => {
    await service.record(
      user,
      'p1',
      { germanPriceExclVat: 100, germanPriceInclVat: 119 },
      { germanPriceExclVat: 100, germanPriceInclVat: 125 },
    );

    expect(rows()).toHaveLength(1);
    expect(rows()[0].field).toBe('GERMAN_INCL_VAT');
  });

  it('writes nothing when a save touched no price', async () => {
    await service.record(user, 'p1', { germanPriceExclVat: 100, germanPriceInclVat: 119 }, { germanPriceExclVat: 100, germanPriceInclVat: 119 });

    expect(prisma.tenant.productPriceChange.createMany).not.toHaveBeenCalled();
  });

  /** Decimal(14,2) round-trips as `9.650`; that is the same price as `9.65`. */
  it('does not mistake a re-serialised Decimal for a change', async () => {
    await service.record(user, 'p1', { germanPriceExclVat: '9.650' }, { germanPriceExclVat: 9.65 });

    expect(prisma.tenant.productPriceChange.createMany).not.toHaveBeenCalled();
  });

  it('treats a first-ever price as a change from nothing, not from zero', async () => {
    await service.record(user, 'p1', { germanPriceExclVat: null }, { germanPriceExclVat: 42 });

    expect(rows()[0]).toMatchObject({ oldValue: null, newValue: 42 });
  });

  it('records a cleared price too', async () => {
    await service.record(user, 'p1', { germanPriceInclVat: 42 }, { germanPriceInclVat: null });

    expect(rows()[0]).toMatchObject({ field: 'GERMAN_INCL_VAT', oldValue: 42, newValue: null });
  });

  it('marks what the bulk import wrote, so a mass change is recognisable later', async () => {
    await service.record(user, 'p1', { germanPriceExclVat: 10 }, { germanPriceExclVat: 12 }, 'IMPORT');

    expect(rows()[0].source).toBe('IMPORT');
  });

  it('never stamps companyId — the tenant extension owns it', async () => {
    await service.record(user, 'p1', {}, { germanPriceExclVat: 5 });

    expect(rows()[0]).not.toHaveProperty('companyId');
  });

  it('lists newest first with who made the change', async () => {
    prisma.tenant.productPriceChange.findMany.mockResolvedValue([
      {
        id: 'h1',
        field: 'GERMAN_INCL_VAT',
        oldValue: '119.00',
        newValue: '130.90',
        source: 'MANUAL',
        changedAt: new Date('2026-12-13T10:00:00Z'),
        changedBy: { id: 'u1', fullName: 'Адмін' },
      },
    ]);

    const history = await service.list(user, 'p1');

    expect(prisma.tenant.productPriceChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { productId: 'p1' }, orderBy: { changedAt: 'desc' } }),
    );
    expect(history[0]).toMatchObject({ oldValue: 119, newValue: 130.9, changedBy: { fullName: 'Адмін' } });
  });
});
