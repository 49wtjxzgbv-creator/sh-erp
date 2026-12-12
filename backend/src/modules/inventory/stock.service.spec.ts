import { BadRequestException } from '@nestjs/common';
import { StockService } from './stock.service';

describe('StockService', () => {
  let service: StockService;
  let prisma: any;
  let audit: any;
  let stockReservationService: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' };

  beforeEach(() => {
    prisma = {
      tenant: {
        warehouseStock: { upsert: jest.fn() },
        stockMovement: { create: jest.fn(), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
        product: { update: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        warehouse: { findFirst: jest.fn().mockResolvedValue(null) },
      },
    };
    audit = { record: jest.fn() };
    stockReservationService = { topUp: jest.fn().mockResolvedValue(0), trimToAvailable: jest.fn().mockResolvedValue(0), getGlobalShortageByProduct: jest.fn().mockResolvedValue(new Map()) };
    service = new StockService(prisma, audit, stockReservationService);
  });

  describe('applyMovement — atomicity and ledger correctness', () => {
    it('uses an atomic increment on WarehouseStock.qty, never read-then-write', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 15 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, {
        productId: 'p1',
        warehouseId: 'w1',
        type: 'RECEIVE',
        qtyDelta: 5,
      });

      const upsertCall = prisma.tenant.warehouseStock.upsert.mock.calls[0][0];
      expect(upsertCall.update).toEqual({ qty: { increment: 5 } });
      expect(upsertCall.create.qty).toBe(5);
    });

    it('stamps qtyAfter on the StockMovement from the post-increment WarehouseStock value', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 42 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ADJUST', qtyDelta: -3 });

      expect(prisma.tenant.stockMovement.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ qtyAfter: 42, qtyDelta: -3 }) }),
      );
    });

    it('keeps Product.qty in sync via the same atomic increment (denormalized total cache)', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 10 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ISSUE', qtyDelta: -7 });

      expect(prisma.tenant.product.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { qty: { increment: -7 } },
      });
    });

    it('logs an audit event tagged with the movement type', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 1 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'DEFECT_WRITE_OFF', qtyDelta: -1 });

      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'stock.defect_write_off', entityType: 'StockMovement' }),
      );
    });

    it('skips the WarehouseStock allocation step when no warehouse is given, but still ledgers and updates Product.qty', async () => {
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: null, type: 'ADJUST', qtyDelta: 2 });

      expect(prisma.tenant.warehouseStock.upsert).not.toHaveBeenCalled();
      expect(prisma.tenant.product.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { qty: { increment: 2 } },
      });
      expect(stockReservationService.topUp).not.toHaveBeenCalled();
    });

    it('§ simplified reservation spec: tops up outstanding order demand for any positive delta into a warehouse — a receipt or a plain manual addition', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 15 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ADJUST', qtyDelta: 5 });

      expect(stockReservationService.topUp).toHaveBeenCalledWith(user, {
        productId: 'p1',
        warehouseId: 'w1',
        qtyAvailable: 5,
        preferredOrderId: undefined,
      });
    });

    it('never tops up on a negative delta (consumption/write-off, not new supply)', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 5 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ISSUE', qtyDelta: -5 });

      expect(stockReservationService.topUp).not.toHaveBeenCalled();
    });

    /**
     * Real production incident (2026-12-06): a manual qty edit up to 250
     * auto-reserved 25, then the same edit back down to 0 left the hold in
     * place — qty 0 / reservedQty 25, available negative, and from then on
     * grantReservation's clamp granted 0 for that product forever.
     */
    it('trims stranded holds back under the balance on a negative delta', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 0 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ADJUST', qtyDelta: -250 });

      expect(stockReservationService.trimToAvailable).toHaveBeenCalledWith(user, 'p1', 'w1');
    });

    it('never trims on a positive delta — that is topUp\'s direction', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 15 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ADJUST', qtyDelta: 5 });

      expect(stockReservationService.trimToAvailable).not.toHaveBeenCalled();
    });

    /**
     * ProductionOrdersService#start posts this movement and then calls
     * consume() against quantities snapshotted beforehand. Trimming in
     * between would release the hold consume is about to close, so the
     * consumption would record 0 and revertStart would have nothing to
     * replay.
     */
    it('does NOT trim on PRODUCTION_CONSUMPTION — its caller closes the hold itself', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 0 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'PRODUCTION_CONSUMPTION', qtyDelta: -25 });

      expect(stockReservationService.trimToAvailable).not.toHaveBeenCalled();
    });

    /** AssembliesService#produce touches no reservation at all, so it genuinely needs the trim. */
    it('DOES trim on ASSEMBLY_CONSUMPTION, which has no reservation bookkeeping of its own', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 0 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'ASSEMBLY_CONSUMPTION', qtyDelta: -5 });

      expect(stockReservationService.trimToAvailable).toHaveBeenCalledWith(user, 'p1', 'w1');
    });

    it('does not trim a warehouse-less movement — reservations are per-warehouse', async () => {
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: null, type: 'ADJUST', qtyDelta: -2 });

      expect(stockReservationService.trimToAvailable).not.toHaveBeenCalled();
    });

    it('passes preferredOrderId through to topUp when the movement is traceable to a specific order', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValue({ qty: 15 });
      prisma.tenant.stockMovement.create.mockResolvedValue({ id: 'm1' });

      await service.applyMovement(user, { productId: 'p1', warehouseId: 'w1', type: 'RECEIVE', qtyDelta: 10, preferredOrderId: 'co1' });

      expect(stockReservationService.topUp).toHaveBeenCalledWith(user, {
        productId: 'p1',
        warehouseId: 'w1',
        qtyAvailable: 10,
        preferredOrderId: 'co1',
      });
    });
  });

  describe('move — two correlated movements', () => {
    it('rejects moving stock to the same warehouse', async () => {
      await expect(
        service.move(user, { productId: 'p1', fromWarehouseId: 'w1', toWarehouseId: 'w1', qty: 5 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects a non-positive quantity', async () => {
      await expect(
        service.move(user, { productId: 'p1', fromWarehouseId: 'w1', toWarehouseId: 'w2', qty: 0 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('creates a negative movement out of the source and a positive movement into the destination, sharing one correlation id', async () => {
      prisma.tenant.warehouseStock.upsert.mockResolvedValueOnce({ qty: 5 }).mockResolvedValueOnce({ qty: 5 });
      prisma.tenant.stockMovement.create
        .mockResolvedValueOnce({ id: 'out1' })
        .mockResolvedValueOnce({ id: 'in1' });

      const result = await service.move(user, { productId: 'p1', fromWarehouseId: 'w1', toWarehouseId: 'w2', qty: 5 });

      const [outCall, inCall] = prisma.tenant.stockMovement.create.mock.calls;
      expect(outCall[0].data.qtyDelta).toBe(-5);
      expect(outCall[0].data.warehouseId).toBe('w1');
      expect(inCall[0].data.qtyDelta).toBe(5);
      expect(inCall[0].data.warehouseId).toBe('w2');
      expect(outCall[0].data.sourceId).toBe(inCall[0].data.sourceId); // same correlation id
      expect(result.correlationId).toBe(outCall[0].data.sourceId);
    });
  });

  describe('getLevels / getHistory filters', () => {
    it('filters levels by productId and warehouseId when given', async () => {
      prisma.tenant.warehouseStock.findMany = jest.fn().mockResolvedValue([]);
      await service.getLevels(user, { productId: 'p1', warehouseId: 'w1' });
      expect(prisma.tenant.warehouseStock.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { productId: 'p1', warehouseId: 'w1' } }),
      );
    });

    it('paginates history with sensible defaults', async () => {
      await service.getHistory(user, {});
      expect(prisma.tenant.stockMovement.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 50, skip: 0, orderBy: { createdAt: 'desc' } }),
      );
    });
  });

  describe('getLevels — zero-row synthesis scope (2026-08-28 fix)', () => {
    it('does NOT synthesize a zero row for every catalog product when browsing a specific NON-default warehouse — only real WarehouseStock rows show', async () => {
      prisma.tenant.warehouse.findFirst = jest.fn().mockResolvedValueOnce({ id: 'wDefault' });
      prisma.tenant.warehouseStock.findMany = jest.fn().mockResolvedValue([{ productId: 'p1', warehouseId: 'w2', qty: '5', reservedQty: '0' }]);
      prisma.tenant.product.findMany = jest.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }]);

      const result = await service.getLevels(user, { warehouseId: 'w2' });

      expect(prisma.tenant.product.findMany).not.toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0].productId).toBe('p1');
    });

    it('still synthesizes zero rows for every un-stocked product when browsing "all warehouses" (no warehouseId filter)', async () => {
      prisma.tenant.warehouse.findFirst = jest.fn().mockResolvedValueOnce({ id: 'wDefault' });
      prisma.tenant.warehouseStock.findMany = jest.fn().mockResolvedValue([]);
      prisma.tenant.product.findMany = jest.fn().mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);

      const result = await service.getLevels(user, {});

      expect(prisma.tenant.product.findMany).toHaveBeenCalled();
      expect(result).toHaveLength(2);
      expect(result.every((r: any) => r.warehouseId === 'wDefault')).toBe(true);
    });

    it('still synthesizes zero rows when the default warehouse itself is explicitly browsed', async () => {
      prisma.tenant.warehouse.findFirst = jest.fn().mockResolvedValueOnce({ id: 'wDefault' });
      prisma.tenant.warehouseStock.findMany = jest.fn().mockResolvedValue([]);
      prisma.tenant.product.findMany = jest.fn().mockResolvedValue([{ id: 'p1' }]);

      const result = await service.getLevels(user, { warehouseId: 'wDefault' });

      expect(prisma.tenant.product.findMany).toHaveBeenCalled();
      expect(result).toHaveLength(1);
    });
  });
});

/**
 * Оприбуткування вручну (2026-12-12) — a delivery with no purchase order
 * behind it. The capability existed one line at a time; what is new is
 * that it is a DOCUMENT, so the tests that matter are about all lines
 * going through the same chokepoint and about the sign.
 */
describe('StockService#receiveManual', () => {
  let prisma: any;
  let audit: any;
  let reservations: any;
  let service: StockService;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' } as any;

  beforeEach(() => {
    prisma = {
      tenant: {
        warehouseStock: { upsert: jest.fn().mockResolvedValue({ qty: 10, reservedQty: 0 }), findUnique: jest.fn() },
        product: { update: jest.fn().mockResolvedValue({ qty: 10 }), findUnique: jest.fn().mockResolvedValue({ qty: 10 }) },
        stockMovement: { create: jest.fn().mockResolvedValue({ id: 'm1' }) },
      },
    };
    audit = { record: jest.fn() };
    reservations = { topUp: jest.fn().mockResolvedValue(0), trimToAvailable: jest.fn().mockResolvedValue(0) };
    service = new StockService(prisma, audit, reservations);
  });

  it('posts one positive RECEIVE per line, all to the chosen warehouse', async () => {
    const result = await service.receiveManual(user, {
      warehouseId: 'w1',
      lines: [
        { productId: 'p1', qty: 4 },
        { productId: 'p2', qty: 2.5 },
      ],
    });

    expect(result).toEqual({ received: 2 });
    expect(prisma.tenant.stockMovement.create).toHaveBeenCalledTimes(2);
    for (const call of prisma.tenant.stockMovement.create.mock.calls) {
      expect(call[0].data).toMatchObject({ type: 'RECEIVE', warehouseId: 'w1' });
      expect(Number(call[0].data.qtyDelta)).toBeGreaterThan(0);
    }
  });

  /** There is no document number to point at, so the comment is where "звідки це взялось" lives. */
  it('records where it came from in the comment', async () => {
    await service.receiveManual(user, { warehouseId: 'w1', comment: 'привіз Петро', lines: [{ productId: 'p1', qty: 1 }] });

    expect(prisma.tenant.stockMovement.create.mock.calls[0][0].data.comment).toContain('привіз Петро');
  });

  it('still says it was a manual receipt when nobody typed a reason', async () => {
    await service.receiveManual(user, { warehouseId: 'w1', lines: [{ productId: 'p1', qty: 1 }] });

    expect(prisma.tenant.stockMovement.create.mock.calls[0][0].data.comment).toBe('Оприбуткування вручну');
  });

  /** Goes through applyMovement like everything else, so a reservation waiting on this product is topped up. */
  it('tops up reservations, same as any other stock increase', async () => {
    await service.receiveManual(user, { warehouseId: 'w1', lines: [{ productId: 'p1', qty: 4 }] });

    expect(reservations.topUp).toHaveBeenCalled();
  });
});
