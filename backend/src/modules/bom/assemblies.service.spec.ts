import { BadRequestException, ConflictException } from '@nestjs/common';
import { AssembliesService } from './assemblies.service';
import { ComponentTypeDto } from './dto/assembly-component.dto';

describe('AssembliesService', () => {
  let service: AssembliesService;
  let prisma: any;
  let audit: any;
  let stock: any;
  let subAssemblyReservationService: any;
  let exchangeRatesService: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' };

  beforeEach(() => {
    prisma = {
      tenant: {
        assembly: {
          create: jest.fn(),
          findUnique: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
          count: jest.fn().mockResolvedValue(0),
          update: jest.fn(),
        },
        assemblyComponent: {
          deleteMany: jest.fn(),
          createMany: jest.fn(),
          findMany: jest.fn().mockResolvedValue([]),
        },
        assemblyVersion: {
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn(),
          findMany: jest.fn(),
        },
        assemblyVersionComponent: { createMany: jest.fn() },
        productCuttingSpec: { findMany: jest.fn().mockResolvedValue([]) },
        product: { findUnique: jest.fn() },
        warehouse: { findFirst: jest.fn() },
        finishedGood: { count: jest.fn().mockResolvedValue(0) },
        customerOrderItem: { findMany: jest.fn().mockResolvedValue([]) },
        productionOrder: { findMany: jest.fn().mockResolvedValue([]) },
      },
    };
    audit = { record: jest.fn() };
    stock = { applyMovement: jest.fn() };
    subAssemblyReservationService = { getBreakdown: jest.fn().mockResolvedValue([]), getClaimedIncludingConsumedForOrder: jest.fn().mockResolvedValue(0) };
    // Default: identity conversion (same currency in/out) — exercises the
    // exact same code path real same-currency fixtures hit, since none of
    // this spec's mocked assembly/product rows set `currency` explicitly
    // (both sides resolve to the 'EUR' fallback and never actually call
    // this mock in practice, but it's wired in case a future test does).
    exchangeRatesService = { convert: jest.fn((amount: number) => Promise.resolve(amount)), getBaseCurrency: jest.fn().mockResolvedValue('EUR') };
    service = new AssembliesService(prisma, audit, stock, subAssemblyReservationService, exchangeRatesService);
  });

  describe('setComponents — validation, versioning, cycle detection', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', components: [] });
    });

    it('rejects a PRODUCT line missing productId', async () => {
      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.PRODUCT, qtyPerUnit: 1 } as any],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an ASSEMBLY line missing subAssemblyId', async () => {
      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.ASSEMBLY, qtyPerUnit: 1 } as any],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an assembly containing itself as a component', async () => {
      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.ASSEMBLY, subAssemblyId: 'a1', qtyPerUnit: 1 }],
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects a transitive cycle (a1 -> a2, and a2 already contains a1)', async () => {
      // a2's existing (already-saved) components already point back to a1
      prisma.tenant.assemblyComponent.findMany.mockResolvedValue([
        { componentType: 'ASSEMBLY', subAssemblyId: 'a1' },
      ]);

      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.ASSEMBLY, subAssemblyId: 'a2', qtyPerUnit: 1 }],
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects a PRODUCT line with cutLengthCm against a SHEET material but no cutWidthCm', async () => {
      prisma.tenant.productCuttingSpec.findMany.mockResolvedValue([{ productId: 'p1', kind: 'SHEET' }]);

      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.PRODUCT, productId: 'p1', qtyPerUnit: 1, cutLengthCm: 50 }],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('allows a PRODUCT line with cutLengthCm against a BAR material and no cutWidthCm', async () => {
      prisma.tenant.productCuttingSpec.findMany.mockResolvedValue([{ productId: 'p1', kind: 'BAR' }]);
      prisma.tenant.assemblyVersion.create.mockResolvedValue({ id: 'v1', versionNumber: 1 });

      await expect(
        service.setComponents(user, 'a1', {
          components: [{ componentType: ComponentTypeDto.PRODUCT, productId: 'p1', qtyPerUnit: 1, cutLengthCm: 50 }],
        }),
      ).resolves.toBeDefined();
    });

    it('replaces all existing lines, creates version 1 for a fresh assembly', async () => {
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([]); // no existing lines on a2 to check for cycles
      prisma.tenant.assemblyVersion.create.mockResolvedValue({ id: 'v1', versionNumber: 1 });
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([{ id: 'line1' }]); // getComponents() call at the end

      const result = await service.setComponents(user, 'a1', {
        components: [{ componentType: ComponentTypeDto.PRODUCT, productId: 'p1', qtyPerUnit: 2 }],
      });

      expect(prisma.tenant.assemblyComponent.deleteMany).toHaveBeenCalledWith({ where: { assemblyId: 'a1' } });
      expect(prisma.tenant.assemblyComponent.createMany).toHaveBeenCalledWith({
        data: [{ assemblyId: 'a1', componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, warehouseId: null, qtyPerUnit: 2, cutLengthCm: null, cutWidthCm: null, cutShapePolygon: null }],
      });
      expect(prisma.tenant.assemblyVersion.create).toHaveBeenCalledWith({
        data: { assemblyId: 'a1', versionNumber: 1, createdById: 'u1' },
      });
      expect(result.version.versionNumber).toBe(1);
    });

    it('increments versionNumber on subsequent saves', async () => {
      prisma.tenant.assemblyVersion.findFirst.mockResolvedValue({ versionNumber: 4 });
      prisma.tenant.assemblyVersion.create.mockResolvedValue({ id: 'v5', versionNumber: 5 });

      await service.setComponents(user, 'a1', { components: [] });

      expect(prisma.tenant.assemblyVersion.create).toHaveBeenCalledWith({
        data: { assemblyId: 'a1', versionNumber: 5, createdById: 'u1' },
      });
    });
  });

  describe('duplicate — "Дублювати специфікацію" (2026-10-07 user request)', () => {
    const source = {
      id: 'a1',
      name: 'Förderband 60x3006',
      article: '409219.L',
      note: 'orig note',
      laborCostPerUnit: 10,
      packagingCostPerUnit: 2,
      deliveryCostPerUnit: 1,
      otherCostPerUnit: 0,
      baseSalePriceEur: 500,
      germanPriceEur: 600,
      soloAllowed: false,
      defaultSupplierId: 'sup1',
      components: [
        { componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, warehouseId: 'w1', qtyPerUnit: 4 },
        { componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'sub1', warehouseId: null, qtyPerUnit: 1 },
      ],
    };

    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(where.id === 'a1' ? { ...source } : { ...source, id: 'a2', name: `${source.name} (копія)` }),
      );
      prisma.tenant.assembly.create.mockResolvedValue({ id: 'a2' });
      prisma.tenant.assemblyVersion.create.mockResolvedValue({ id: 'v1', versionNumber: 1 });
    });

    it('copies every header field (name suffixed with "(копія)") into a brand-new Assembly', async () => {
      await service.duplicate(user, 'a1');

      expect(prisma.tenant.assembly.create).toHaveBeenCalledWith({
        data: {
          name: 'Förderband 60x3006 (копія)',
          article: '409219.L',
          note: 'orig note',
          laborCostPerUnit: 10,
          packagingCostPerUnit: 2,
          deliveryCostPerUnit: 1,
          otherCostPerUnit: 0,
          baseSalePriceEur: 500,
          germanPriceEur: 600,
          soloAllowed: false,
          defaultSupplierId: 'sup1',
        },
      });
    });

    it('copies the current BOM lines onto the new assembly, and snapshots them as version 1', async () => {
      await service.duplicate(user, 'a1');

      expect(prisma.tenant.assemblyComponent.createMany).toHaveBeenCalledWith({
        data: [
          { assemblyId: 'a2', componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, warehouseId: 'w1', qtyPerUnit: 4 },
          { assemblyId: 'a2', componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'sub1', warehouseId: null, qtyPerUnit: 1 },
        ],
      });
      expect(prisma.tenant.assemblyVersion.create).toHaveBeenCalledWith({ data: { assemblyId: 'a2', versionNumber: 1, createdById: 'u1' } });
      expect(prisma.tenant.assemblyVersionComponent.createMany).toHaveBeenCalledWith({
        data: [
          { assemblyVersionId: 'v1', componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, warehouseId: 'w1', qtyPerUnit: 4 },
          { assemblyVersionId: 'v1', componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'sub1', warehouseId: null, qtyPerUnit: 1 },
        ],
      });
    });

    it('a source with no saved BOM yet produces a copy with no version either (matching, not inventing, state)', async () => {
      prisma.tenant.assembly.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(where.id === 'a1' ? { ...source, components: [] } : { ...source, id: 'a2', components: [] }),
      );

      await service.duplicate(user, 'a1');

      expect(prisma.tenant.assemblyComponent.createMany).not.toHaveBeenCalled();
      expect(prisma.tenant.assemblyVersion.create).not.toHaveBeenCalled();
    });

    it('records an audit entry pointing back at the source assembly', async () => {
      await service.duplicate(user, 'a1');
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'assembly.duplicated', entityId: 'a2', after: expect.objectContaining({ sourceAssemblyId: 'a1' }) }));
    });
  });

  describe('calculateCost — recursive calcAssemblyCost_ port', () => {
    it('sums own per-unit costs + PRODUCT component costs from sellPriceEur', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        laborCostPerUnit: 10,
        packagingCostPerUnit: 2,
        deliveryCostPerUnit: 1,
        otherCostPerUnit: 0,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 3 }],
      });
      // localPriceExclVat/germanPriceExclVat are informational only — never
      // part of the calculation — so a component's cost must come from
      // sellPriceEur alone, not either of those.
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, localPriceExclVat: 999, germanPriceExclVat: 999 });

      const result = await service.calculateCost(user, 'a1');

      // own = 13, plus 3 * 5 = 15 -> 28
      expect(result.costPerUnit).toBe(28);
    });

    it('recurses into ASSEMBLY components and multiplies by qtyPerUnit', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({
          id: 'parent',
          laborCostPerUnit: 0,
          packagingCostPerUnit: 0,
          deliveryCostPerUnit: 0,
          otherCostPerUnit: 0,
          components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'child', qtyPerUnit: 2 }],
        })
        .mockResolvedValueOnce({
          id: 'child',
          laborCostPerUnit: 5,
          packagingCostPerUnit: 0,
          deliveryCostPerUnit: 0,
          otherCostPerUnit: 0,
          components: [],
        });

      const result = await service.calculateCost(user, 'parent');

      expect(result.costPerUnit).toBe(10); // child costs 5/unit, parent needs 2
    });

    it('converts a sub-assembly\'s cost into the parent\'s own currency before summing (2026-10-29 multi-currency)', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({
          id: 'parent',
          currency: 'UAH',
          laborCostPerUnit: 0,
          packagingCostPerUnit: 0,
          deliveryCostPerUnit: 0,
          otherCostPerUnit: 0,
          components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'child', qtyPerUnit: 1 }],
        })
        .mockResolvedValueOnce({
          id: 'child',
          currency: 'EUR',
          laborCostPerUnit: 10,
          packagingCostPerUnit: 0,
          deliveryCostPerUnit: 0,
          otherCostPerUnit: 0,
          components: [],
        });
      // 1 EUR = 50 UAH, child costs 10 EUR -> should contribute 500 UAH to parent.
      exchangeRatesService.convert.mockImplementation((amount: number, from: string, to: string) =>
        Promise.resolve(from === to ? amount : amount * 50),
      );

      const result = await service.calculateCost(user, 'parent');

      expect(result.currency).toBe('UAH');
      expect(result.costPerUnit).toBe(500);
      expect(exchangeRatesService.convert).toHaveBeenCalledWith(10, 'EUR', 'UAH', user.companyId, expect.any(Date));
    });

    it('converts a PRODUCT component\'s sellPriceEur into the assembly\'s own currency before summing (2026-10-29 multi-currency)', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        currency: 'UAH',
        laborCostPerUnit: 0,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 2 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, currency: 'EUR' });
      exchangeRatesService.convert.mockImplementation((amount: number, from: string, to: string) =>
        Promise.resolve(from === to ? amount : amount * 50),
      );

      const result = await service.calculateCost(user, 'a1');

      // 5 EUR -> 250 UAH per unit, x 2 qty -> 500 UAH
      expect(result.costPerUnit).toBe(500);
    });

    it('throws ConflictException on a circular BOM rather than looping forever', async () => {
      prisma.tenant.assembly.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve({
          id: where.id,
          laborCostPerUnit: 0,
          packagingCostPerUnit: 0,
          deliveryCostPerUnit: 0,
          otherCostPerUnit: 0,
          components: [{ componentType: 'ASSEMBLY', subAssemblyId: where.id === 'a1' ? 'a2' : 'a1', qtyPerUnit: 1 }],
        }),
      );

      await expect(service.calculateCost(user, 'a1')).rejects.toThrow(ConflictException);
    });
  });

  describe('calculateGermanPriceFromBom — one level deep, not recursive (2026-10-15 user request)', () => {
    it('sums PRODUCT component German prices from Product.germanPriceInclVat × qtyPerUnit', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 3 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ germanPriceInclVat: 5, germanPriceExclVat: 999, sellPriceEur: 999 });

      const result = await service.calculateGermanPriceFromBom(user, 'a1');

      expect(result.germanPricePerUnit).toBe(15);
      expect(result.complete).toBe(true);
    });

    it('for an ASSEMBLY component, reads the sub-assembly\'s OWN germanPriceEur directly — does NOT recurse into its components', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({
          id: 'parent',
          components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'child', qtyPerUnit: 2 }],
        })
        .mockResolvedValueOnce({
          id: 'child',
          germanPriceEur: 100,
          // If this were recursive (like calculateCost/calculateWeight), the
          // child's own PRODUCT component below would matter — it must not,
          // since only child.germanPriceEur itself is read.
          components: [{ componentType: 'PRODUCT', productId: 'p-deep', qtyPerUnit: 999 }],
        });

      const result = await service.calculateGermanPriceFromBom(user, 'parent');

      expect(result.germanPricePerUnit).toBe(200); // 100 * 2, never touching the child's own BOM
      expect(result.complete).toBe(true);
      expect(prisma.tenant.product.findUnique).not.toHaveBeenCalled();
    });

    it('flags complete=false and contributes 0 when a PRODUCT has no germanPriceInclVat set', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 3 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ germanPriceInclVat: null });

      const result = await service.calculateGermanPriceFromBom(user, 'a1');

      expect(result.germanPricePerUnit).toBe(0);
      expect(result.complete).toBe(false);
    });

    /**
     * "порівнювати ціну продажу з ціною німецькою з пдв" (2026-12-13) made
     * the comparison read germanPriceInclVat, which turned five real
     * catalogue products — priced ONLY ex-VAT — into rows that looked
     * exactly like products nobody had ever priced. The distinction is the
     * whole point: one needs somebody to go find a price, the other needs
     * somebody to move a number into the right field.
     */
    it('reports the ex-VAT price a product does have when its incl-VAT one is missing', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 3 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ germanPriceInclVat: null, germanPriceExclVat: 9.65 });

      const result = await service.calculateGermanPriceFromBom(user, 'a1');

      expect(result.breakdown[0]).toMatchObject({ unitGermanPrice: null, unitGermanPriceExclVatOnly: 9.65 });
      // Still 0, never grossed up by an assumed VAT rate.
      expect(result.germanPricePerUnit).toBe(0);
      expect(result.complete).toBe(false);
    });

    it('does not claim an ex-VAT-only price when the incl-VAT price is present', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ germanPriceInclVat: 11.49, germanPriceExclVat: 9.65 });

      const result = await service.calculateGermanPriceFromBom(user, 'a1');

      expect(result.breakdown[0].unitGermanPriceExclVatOnly).toBeNull();
    });

    it('flags complete=false when a sub-assembly has no germanPriceEur set, while still summing known lines', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({
          id: 'parent',
          components: [
            { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 },
            { componentType: 'ASSEMBLY', subAssemblyId: 'child', qtyPerUnit: 1 },
          ],
        })
        .mockResolvedValueOnce({ id: 'child', germanPriceEur: null, components: [] });
      prisma.tenant.product.findUnique.mockResolvedValue({ germanPriceInclVat: 50 });

      const result = await service.calculateGermanPriceFromBom(user, 'parent');

      expect(result.germanPricePerUnit).toBe(50);
      expect(result.complete).toBe(false);
    });
  });

  describe('compareCostToGermanPrice — line-by-line cost vs German price comparison (2026-10-17 user request)', () => {
    it('computes lineDelta per PRODUCT line; own labor/packaging/delivery/other cost counts only on the cost side', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        laborCostPerUnit: 10,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        germanPriceEur: 50,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 2 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, germanPriceInclVat: 8 });

      const result = await service.compareCostToGermanPrice(user, 'a1');

      expect(result.costPerUnit).toBe(20); // 10 own labor + 2*5 product
      expect(result.freshGermanPricePerUnit).toBe(16); // 2*8 — no labor equivalent at all
      expect(result.ownLaborCost).toBe(10);
      expect(result.lines[0]).toMatchObject({ unitCost: 5, unitGermanPrice: 8, lineCost: 10, lineGermanPrice: 16, lineDelta: 6, germanPriceMissing: false });
      expect(result.storedGermanPriceEur).toBe(50);
      expect(result.isStoredGermanPriceStale).toBe(true); // saved 50 no longer matches a fresh 16
    });

    it('for an ASSEMBLY line, uses the sub-assembly\'s FULL recursive cost but its own one-level germanPriceEur (never derived from the sub\'s own components)', async () => {
      prisma.tenant.assembly.findUnique.mockImplementation(({ where }: any) => {
        if (where.id === 'parent') {
          return Promise.resolve({
            id: 'parent',
            laborCostPerUnit: 0,
            packagingCostPerUnit: 0,
            deliveryCostPerUnit: 0,
            otherCostPerUnit: 0,
            germanPriceEur: null,
            components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'child', qtyPerUnit: 2 }],
          });
        }
        if (where.id === 'child') {
          return Promise.resolve({
            id: 'child',
            laborCostPerUnit: 1,
            packagingCostPerUnit: 0,
            deliveryCostPerUnit: 0,
            otherCostPerUnit: 0,
            germanPriceEur: 7,
            components: [{ componentType: 'PRODUCT', productId: 'deep', qtyPerUnit: 1 }],
          });
        }
        return Promise.resolve(null);
      });
      // germanPriceInclVat: 999 must be IGNORED — the ASSEMBLY line's own
      // German price comes from child.germanPriceEur (7), never re-derived
      // from this deep product.
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 3, germanPriceInclVat: 999 });

      const result = await service.compareCostToGermanPrice(user, 'parent');

      // child cost = 1 (own labor) + 3 (product) = 4; parent cost = 2 * 4 = 8
      expect(result.costPerUnit).toBe(8);
      expect(result.lines[0].unitCost).toBe(4);
      expect(result.lines[0].unitGermanPrice).toBe(7);
      expect(result.freshGermanPricePerUnit).toBe(14); // 2 * 7
    });

    it('flags germanPriceMissing per line and leaves isStoredGermanPriceStale=false when nothing is saved yet', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        laborCostPerUnit: 0,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        germanPriceEur: null,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, germanPriceInclVat: null });

      const result = await service.compareCostToGermanPrice(user, 'a1');

      expect(result.lines[0].germanPriceMissing).toBe(true);
      expect(result.freshGermanPriceComplete).toBe(false);
      expect(result.storedGermanPriceEur).toBeNull();
      expect(result.isStoredGermanPriceStale).toBe(false); // nothing stored, so nothing to call stale
    });

    /** Same distinction as in calculateGermanPriceFromBom above — this is the report people actually read. */
    it('surfaces an ex-VAT-only price in the comparison, so the gap is explained rather than blank', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        laborCostPerUnit: 0,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        germanPriceEur: null,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 2 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, germanPriceInclVat: null, germanPriceExclVat: 71.69 });

      const result = await service.compareCostToGermanPrice(user, 'a1');

      expect(result.lines[0]).toMatchObject({ germanPriceMissing: true, unitGermanPriceExclVatOnly: 71.69 });
      expect(result.lines[0].lineGermanPrice).toBe(0);
    });

    it('does not flag staleness for a cent of rounding drift', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        laborCostPerUnit: 0,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        germanPriceEur: 16.005,
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 }],
      });
      prisma.tenant.product.findUnique.mockResolvedValue({ sellPriceEur: 5, germanPriceInclVat: 16 });

      const result = await service.compareCostToGermanPrice(user, 'a1');

      expect(result.isStoredGermanPriceStale).toBe(false);
    });
  });

  describe('checkAvailability / produce', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', components: [] });
    });

    it('flattens PRODUCT and nested ASSEMBLY components into a single per-product requirement map', async () => {
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([
          { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 2 },
          { componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 3 },
        ])
        .mockResolvedValueOnce([{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 }]); // sub1's own components also need p1

      prisma.tenant.product.findUnique.mockResolvedValue({ qty: 100 });

      const result = await service.checkAvailability(user, 'a1', 5);

      // top-level: 5 * 2 = 10 of p1 directly, plus 5*3=15 units of sub1, each needing 1 of p1 => +15 => 25 total
      expect(result.requirements).toEqual([{ productId: 'p1', needed: 25 }]);
      expect(result.sufficient).toBe(true);
    });

    it('reports a shortage when available stock is less than needed', async () => {
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([
        { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 },
      ]);
      prisma.tenant.product.findUnique.mockResolvedValue({ qty: 5 });

      const result = await service.checkAvailability(user, 'a1', 1);

      expect(result.sufficient).toBe(false);
      expect(result.shortages).toEqual([{ productId: 'p1', needed: 10, available: 5, shortage: 5 }]);
    });

    it('produce() rejects when stock is insufficient, without consuming anything', async () => {
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([
        { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 },
      ]);
      prisma.tenant.product.findUnique.mockResolvedValue({ qty: 1 });

      await expect(service.produce(user, 'a1', { qty: 1 } as any)).rejects.toThrow(BadRequestException);
      expect(stock.applyMovement).not.toHaveBeenCalled();
    });

    it('produce() consumes each flattened requirement via StockService.applyMovement with ASSEMBLY_CONSUMPTION, defaulting to the default warehouse', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1',
        name: 'Widget',
        laborCostPerUnit: 0,
        packagingCostPerUnit: 0,
        deliveryCostPerUnit: 0,
        otherCostPerUnit: 0,
        components: [],
      });
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 4 }]) // checkAvailability's flatten
        ;
      prisma.tenant.product.findUnique.mockResolvedValue({ qty: 100 });
      prisma.tenant.warehouse.findFirst.mockResolvedValue({ id: 'wDefault', isDefault: true });
      stock.applyMovement.mockResolvedValue({ id: 'm1' });

      const result = await service.produce(user, 'a1', { qty: 2 } as any);

      expect(stock.applyMovement).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          productId: 'p1',
          warehouseId: 'wDefault',
          type: 'ASSEMBLY_CONSUMPTION',
          qtyDelta: -8,
          sourceType: 'Assembly',
          sourceId: 'a1',
        }),
      );
      expect(result.qtyProduced).toBe(2);
      expect(result.warehouseId).toBe('wDefault');
    });

    it('produce() throws if no warehouse is given and none is configured as default', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', name: 'Widget', components: [] });
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([]);
      prisma.tenant.warehouse.findFirst.mockResolvedValue(null);

      await expect(service.produce(user, 'a1', { qty: 1 } as any)).rejects.toThrow(BadRequestException);
    });
  });

  describe('listSubAssembliesNeeded', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', components: [] });
    });

    it('aggregates the same sub-assembly across multiple branches into one qtyNeeded total', async () => {
      // a1: 2x sub1 (direct) + 1x sub2, sub2 itself needs 3x sub1 -> sub1 needed = 2 + 1*3 = 5
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([
          { componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 2 },
          { componentType: 'ASSEMBLY', subAssemblyId: 'sub2', qtyPerUnit: 1 },
        ])
        .mockResolvedValueOnce([]) // sub1's own components
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 3 }]); // sub2's own components

      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] }) // findOne() top-level existence check
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub One', article: 'S1' })
        .mockResolvedValueOnce({ id: 'sub2', name: 'Sub Two', article: 'S2' });
      prisma.tenant.finishedGood.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

      const result = await service.listSubAssembliesNeeded(user, 'a1', 1);

      expect(result).toEqual(
        expect.arrayContaining([
          { assemblyId: 'sub1', name: 'Sub One', article: 'S1', qtyNeeded: 5, qtyInStock: 1, reservedByOthers: 0, reservedBreakdown: [] },
          { assemblyId: 'sub2', name: 'Sub Two', article: 'S2', qtyNeeded: 1, qtyInStock: 0, reservedByOthers: 0, reservedBreakdown: [] },
        ]),
      );
      expect(result).toHaveLength(2);
    });

    it('sums reservedByOthers from the breakdown returned by SubAssemblyReservationService (2026-08-27)', async () => {
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }]).mockResolvedValueOnce([]);
      prisma.tenant.assembly.findUnique.mockResolvedValueOnce({ id: 'a1', components: [] }).mockResolvedValueOnce({ id: 'sub1', name: 'Sub One', article: 'S1' });
      prisma.tenant.finishedGood.count.mockResolvedValueOnce(5);
      subAssemblyReservationService.getBreakdown.mockResolvedValueOnce([
        { customerOrderId: 'co-other', orderNumber: '№42', clientName: 'Other Client', qty: 3 },
      ]);

      const result = await service.listSubAssembliesNeeded(user, 'a1', 1);

      expect(result).toEqual([
        {
          assemblyId: 'sub1',
          name: 'Sub One',
          article: 'S1',
          qtyNeeded: 1,
          qtyInStock: 5,
          reservedByOthers: 3,
          reservedBreakdown: [{ customerOrderId: 'co-other', orderNumber: '№42', clientName: 'Other Client', qty: 3 }],
        },
      ]);
    });

    it('returns an empty list for an assembly with no sub-assembly components', async () => {
      prisma.tenant.assemblyComponent.findMany.mockResolvedValueOnce([{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 }]);
      const result = await service.listSubAssembliesNeeded(user, 'a1', 3);
      expect(result).toEqual([]);
    });

    it('detects a circular BOM instead of recursing forever', async () => {
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'a1', qtyPerUnit: 1 }]); // sub1 points back at a1

      await expect(service.listSubAssembliesNeeded(user, 'a1', 1)).rejects.toThrow(ConflictException);
    });
  });

  describe('getProductionTree', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', components: [] });
    });

    it('builds a real parent -> child tree; `done` follows live confirmed IN_STOCK count, but laborFundEstimate follows this order\'s own reservation claim instead (2026-08-31 fix)', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] }) // findOne() top-level existence check
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: 'ART-A1', laborCostPerUnit: 10 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: null, laborCostPerUnit: 4 });
      // Live confirmed stock: a1 has 2 (done), sub1 has 1 (not done). Then,
      // per node, the purchased-only IN_STOCK lookup (none purchased here).
      prisma.tenant.finishedGood.count
        .mockResolvedValueOnce(2) // a1: general IN_STOCK
        .mockResolvedValueOnce(0) // a1: purchased IN_STOCK
        .mockResolvedValueOnce(1) // sub1: general IN_STOCK
        .mockResolvedValueOnce(0); // sub1: purchased IN_STOCK
      // This order's own "Зі складу" claim (SubAssemblyReservation), the
      // OPPOSITE pattern — a1 has nothing claimed (full labor charged
      // despite live stock covering it), sub1 has its full qty claimed (no
      // labor charged despite live stock NOT covering it) — proves the two
      // are genuinely decoupled, not just both happening to move together.
      subAssemblyReservationService.getClaimedIncludingConsumedForOrder.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([]);

      const result = await service.getProductionTree(user, 'a1', 2, 'order-1', 'item1');

      expect(result).toEqual({
        assemblyId: 'a1',
        name: 'A1',
        article: 'ART-A1',
        qtyNeeded: 2,
        qtyInStock: 2,
        done: true, // live stock covers it
        laborFundEstimate: 20, // nothing claimed "Зі складу" at order creation — full labor still charged
        children: [
          {
            assemblyId: 'sub1',
            name: 'Sub1',
            article: null,
            qtyNeeded: 2,
            qtyInStock: 1,
            done: false, // live stock does NOT cover it
            laborFundEstimate: 0, // fully claimed "Зі складу" at order creation — no labor charged regardless of live stock
            children: [],
          },
        ],
      });

      // 2026-08-31 fix: an IN_STOCK FinishedGood whose production hasn't
      // been confirmed yet (payroll not closed for it) must not count as
      // available stock for `done` — otherwise a sub-assembly still
      // mid-production shows "Готово". 2026-09-01 fix: but a PURCHASED unit
      // (productionOrderId null — e.g. claimed "Зі складу" at order
      // creation) has no execution to confirm at all, so it must still
      // count via the OR — see FinishedGood.confirmedByExecutionId's own
      // schema comment.
      for (const call of prisma.tenant.finishedGood.count.mock.calls.filter((c: any) => c[0].where.OR)) {
        expect(call[0].where).toMatchObject({
          status: 'IN_STOCK',
          OR: [{ productionOrderId: null }, { confirmedByExecutionId: { not: null } }],
        });
      }
      expect(subAssemblyReservationService.getClaimedIncludingConsumedForOrder).toHaveBeenCalledWith(user, 'order-1', 'a1');
      expect(subAssemblyReservationService.getClaimedIncludingConsumedForOrder).toHaveBeenCalledWith(user, 'order-1', 'sub1');
    });

    it('a sub-assembly bought ready-made and consumed into another виріб for THIS order still counts as `done` AND stays free of labor estimate, even after its "Зі складу" claim row is fully spent (2026-09-17 fix — used to flip to "потрібно виготовити" / re-add labor cost)', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] }) // findOne() top-level existence check
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: 'ART-A1', laborCostPerUnit: 10 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: null, laborCostPerUnit: 4 });
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item1' }]);
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ id: 'po1' }]);
      // sub1 was fully claimed "Зі складу" at order creation, then its 2
      // physical units got pulled (FIFO-consumed) into a1's own batch —
      // nothing left sitting IN_STOCK as sub1 anymore.
      prisma.tenant.finishedGood.count
        .mockResolvedValueOnce(2) // a1: general IN_STOCK
        .mockResolvedValueOnce(0) // a1: general CONSUMED-for-this-order (none — a1 is the top-level виріб)
        .mockResolvedValueOnce(0) // a1: purchased IN_STOCK
        .mockResolvedValueOnce(0) // a1: purchased CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // sub1: general IN_STOCK — none left on the shelf
        .mockResolvedValueOnce(2) // sub1: general CONSUMED-for-this-order — the 2 units built into a1
        .mockResolvedValueOnce(0) // sub1: purchased IN_STOCK
        .mockResolvedValueOnce(0); // sub1: purchased CONSUMED-for-this-order — this test covers the CLAIM route, not the purchased-signal route
      // SubAssemblyReservationService#consume shrank sub1's LIVE claim to 0
      // as those 2 units got eaten by a1's batch, but
      // getClaimedIncludingConsumedForOrder folds the live qty and the
      // running consumedQty back together, so this order's own labor
      // estimate still sees the full original claim (2), not 0.
      subAssemblyReservationService.getClaimedIncludingConsumedForOrder.mockResolvedValueOnce(0).mockResolvedValueOnce(2);
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([]);

      const result = await service.getProductionTree(user, 'a1', 2, 'order-1', 'item1');

      expect(result.children[0]).toEqual({
        assemblyId: 'sub1',
        name: 'Sub1',
        article: null,
        qtyNeeded: 2,
        qtyInStock: 0,
        done: true, // 0 on the shelf + 2 already consumed into a1's own batch for this order = fulfilled
        laborFundEstimate: 0, // getClaimedIncludingConsumedForOrder still reports the full original claim (2), not the shrunk live qty (0)
        children: [],
      });
      expect(prisma.tenant.customerOrderItem.findMany).toHaveBeenCalledWith({ where: { customerOrderId: 'order-1' }, select: { id: true } });
      expect(prisma.tenant.productionOrder.findMany).toHaveBeenCalledWith({
        where: { OR: [{ customerOrderItemId: { in: ['item1'] } }, { subAssemblyForItemId: { in: ['item1'] } }] },
        select: { id: true },
      });
      expect(prisma.tenant.productionOrder.findMany).toHaveBeenCalledWith({
        where: { OR: [{ customerOrderItemId: 'item1' }, { subAssemblyForItemId: 'item1' }] },
        select: { id: true },
      });
      for (const call of prisma.tenant.finishedGood.count.mock.calls.filter((c: any) => c[0].where.status === 'CONSUMED' && !('productionOrderId' in c[0].where))) {
        expect(call[0].where).toEqual({ assemblyId: expect.any(String), status: 'CONSUMED', consumedInProductionOrderId: { in: ['po1'] } });
      }
    });

    it('a MANUFACTURED (never claimed "Зі складу") sub-assembly keeps its full labor estimate even after it gets consumed into its parent\'s batch (2026-09-17 regression — "має бути все що було в замовленні окрім того що купили на склад")', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] })
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: 'ART-A1', laborCostPerUnit: 10 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: null, laborCostPerUnit: 4 });
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item1' }]);
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ id: 'po1' }]);
      // sub1 was chosen "Виготовити" (never claimed "Зі складу"), manufactured
      // via its own batch, then FIFO-consumed into a1's batch same as any
      // other sub-assembly — done via done, but real labor WAS needed.
      prisma.tenant.finishedGood.count
        .mockResolvedValueOnce(2) // a1: general IN_STOCK
        .mockResolvedValueOnce(0) // a1: general CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // a1: purchased IN_STOCK
        .mockResolvedValueOnce(0) // a1: purchased CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // sub1: general IN_STOCK — none left on the shelf, all consumed into a1
        .mockResolvedValueOnce(2) // sub1: general CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // sub1: purchased IN_STOCK — none ever purchased
        .mockResolvedValueOnce(0); // sub1: purchased CONSUMED-for-this-order — the 2 consumed units were MANUFACTURED, not purchased, so this stays 0
      subAssemblyReservationService.getClaimedIncludingConsumedForOrder.mockResolvedValueOnce(0).mockResolvedValueOnce(0); // no claim ever made on either node
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([]);

      const result = await service.getProductionTree(user, 'a1', 2, 'order-1', 'item1');

      expect(result.children[0]).toEqual({
        assemblyId: 'sub1',
        name: 'Sub1',
        article: null,
        qtyNeeded: 2,
        qtyInStock: 0,
        done: true, // fulfilled — it got manufactured and used
        laborFundEstimate: 8, // 4 * 2 — real labor, must NOT be zeroed just because it was already consumed into a1
        children: [],
      });
    });

    it('a sub-assembly bought ready-made through ordinary procurement — never through the "Підвироби" dialog, so no SubAssemblyReservation ever existed — still zeroes its labor estimate by its own PURCHASED (productionOrderId: null) origin (2026-09-17, real order #441639/articles 264112 & 264193)', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] })
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: 'ART-A1', laborCostPerUnit: 10 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: null, laborCostPerUnit: 1 });
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item1' }]);
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ id: 'po1' }]);
      prisma.tenant.finishedGood.count
        .mockResolvedValueOnce(2) // a1: general IN_STOCK
        .mockResolvedValueOnce(0) // a1: general CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // a1: purchased IN_STOCK
        .mockResolvedValueOnce(0) // a1: purchased CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // sub1: general IN_STOCK — none left on the shelf
        .mockResolvedValueOnce(2) // sub1: general CONSUMED-for-this-order
        .mockResolvedValueOnce(0) // sub1: purchased IN_STOCK
        .mockResolvedValueOnce(2); // sub1: purchased CONSUMED-for-this-order — both consumed units were PURCHASED (productionOrderId: null)
      subAssemblyReservationService.getClaimedIncludingConsumedForOrder.mockResolvedValue(0); // no "Зі складу" claim was ever made — the dialog was never opened for this
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([]);

      const result = await service.getProductionTree(user, 'a1', 2, 'order-1', 'item1');

      expect(result.children[0]).toEqual({
        assemblyId: 'sub1',
        name: 'Sub1',
        article: null,
        qtyNeeded: 2,
        qtyInStock: 0,
        done: true,
        laborFundEstimate: 0, // no claim needed — purchased origin alone zeroes it
        children: [],
      });
      const purchasedConsumedCall = prisma.tenant.finishedGood.count.mock.calls.find(
        (c: any) => c[0].where.assemblyId === 'sub1' && c[0].where.status === 'CONSUMED' && 'productionOrderId' in c[0].where,
      );
      expect(purchasedConsumedCall![0].where).toEqual({
        assemblyId: 'sub1',
        status: 'CONSUMED',
        productionOrderId: null,
        consumedInProductionOrderId: { in: ['po1'] },
      });
    });

    it('skips the order-wide CONSUMED-stock lookup when this order has no items yet instead of querying with an empty `in` — the item-scoped lookup still runs (scalar itemId, no `in` to be empty) but finds nothing either', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValueOnce({ id: 'a1', components: [] }).mockResolvedValueOnce({ id: 'a1', name: 'A1', article: null, laborCostPerUnit: 0 });
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([]);
      prisma.tenant.finishedGood.count.mockResolvedValue(0);

      await service.getProductionTree(user, 'a1', 1, 'order-1', 'item1');

      expect(prisma.tenant.productionOrder.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.tenant.productionOrder.findMany).toHaveBeenCalledWith({
        where: { OR: [{ customerOrderItemId: 'item1' }, { subAssemblyForItemId: 'item1' }] },
        select: { id: true },
      });
      expect(prisma.tenant.finishedGood.count).toHaveBeenCalledTimes(2); // general IN_STOCK + purchased IN_STOCK only, no CONSUMED lookups
    });

    it('detects a circular BOM instead of recursing forever', async () => {
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] })
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: null })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: null });
      prisma.tenant.finishedGood.count.mockResolvedValue(0);
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }])
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'a1', qtyPerUnit: 1 }]); // sub1 points back at a1

      await expect(service.getProductionTree(user, 'a1', 1, 'order-1', 'item1')).rejects.toThrow(ConflictException);
    });

    it('a sub-assembly shared by TWO different line items is NOT marked `done` for a sibling item just because the OTHER item already produced and consumed its own units (2026-11-24 fix, real order #441835 — "чому я не можу запустити в роботу" on article 288171_172_173, needed by three Förderband line items at once: qty 79/38/3)', async () => {
      // item-288442 needed 79 of sub1 and already produced+consumed all 79
      // into its OWN batch (po-288442). item-452024 independently needs 38
      // of the SAME sub1 and never produced any — its own item-scoped
      // production-order lookup finds nothing, so the 79 units consumed by
      // its sibling must NOT count toward its own requirement.
      prisma.tenant.assembly.findUnique
        .mockResolvedValueOnce({ id: 'a1', components: [] }) // findOne() for item-288442's call
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: null, laborCostPerUnit: 0 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: '288171_172_173', laborCostPerUnit: 0 })
        .mockResolvedValueOnce({ id: 'a1', components: [] }) // findOne() for item-452024's call
        .mockResolvedValueOnce({ id: 'a1', name: 'A1', article: null, laborCostPerUnit: 0 })
        .mockResolvedValueOnce({ id: 'sub1', name: 'Sub1', article: '288171_172_173', laborCostPerUnit: 0 });
      prisma.tenant.assemblyComponent.findMany
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }]) // a1's children, item-288442's call
        .mockResolvedValueOnce([]) // sub1's children, item-288442's call
        .mockResolvedValueOnce([{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }]) // a1's children, item-452024's call
        .mockResolvedValueOnce([]); // sub1's children, item-452024's call
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item-288442' }, { id: 'item-452024' }]);
      prisma.tenant.productionOrder.findMany.mockImplementation((args: any) => {
        const or = args.where.OR;
        if (typeof or[0].customerOrderItemId === 'object') return Promise.resolve([{ id: 'po-order-wide' }]); // order-wide lookup, `{ in: [...] }` shape — irrelevant to `done` here
        const itemId = or[0].customerOrderItemId ?? or[0].subAssemblyForItemId; // item-scoped lookup, bare itemId
        return Promise.resolve(itemId === 'item-288442' ? [{ id: 'po-288442' }] : []);
      });
      prisma.tenant.finishedGood.count.mockImplementation((args: any) => {
        const where = args.where;
        if (where.status === 'IN_STOCK') return Promise.resolve(0); // nothing sitting on the shelf for either node
        if (where.status === 'CONSUMED' && !('productionOrderId' in where)) {
          return Promise.resolve(where.consumedInProductionOrderId.in.includes('po-288442') ? 79 : 0);
        }
        return Promise.resolve(0); // purchased-consumed — irrelevant here
      });
      subAssemblyReservationService.getClaimedIncludingConsumedForOrder.mockResolvedValue(0);

      const doneNode = await service.getProductionTree(user, 'a1', 79, 'order-1', 'item-288442');
      const notDoneNode = await service.getProductionTree(user, 'a1', 38, 'order-1', 'item-452024');

      expect(doneNode.children[0]).toMatchObject({ assemblyId: 'sub1', qtyNeeded: 79, done: true });
      expect(notDoneNode.children[0]).toMatchObject({ assemblyId: 'sub1', qtyNeeded: 38, done: false });
    });
  });
});
