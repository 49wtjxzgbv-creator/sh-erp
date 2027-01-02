import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ProductionOrdersService } from './production-orders.service';

describe('ProductionOrdersService', () => {
  let service: ProductionOrdersService;
  let prisma: any;
  let audit: any;
  let stock: any;
  let stockReservationService: any;
  let subAssemblyReservationService: any;
  let finishedGoodsService: any;
  let productionExecutionsService: any;
  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' };

  const baseOrder = {
    id: 'po1',
    assemblyId: 'a1',
    assemblyVersionId: 'v1',
    unitsPlanned: 2,
    status: 'PLANNED',
    currentStageIndex: null,
  };

  beforeEach(() => {
    prisma = {
      tenant: {
        assembly: { findUnique: jest.fn() },
        assemblyVersion: { findFirst: jest.fn(), findUnique: jest.fn() },
        productionOrder: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn(), count: jest.fn(), delete: jest.fn() },
        productionOrderWorker: { createMany: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        product: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn() },
        warehouseStock: { findUnique: jest.fn().mockResolvedValue(null) },
        customerOrderItem: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
        customerOrder: { findMany: jest.fn().mockResolvedValue([]) },
        finishedGood: { count: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn(), updateMany: jest.fn(), createMany: jest.fn(), deleteMany: jest.fn() },
        productionOrderPickListItem: { createMany: jest.fn(), deleteMany: jest.fn() },
        payrollEntry: { createMany: jest.fn() },
        productionStage: { findMany: jest.fn().mockResolvedValue([]) },
        productionOrderStageEvent: { create: jest.fn(), deleteMany: jest.fn() },
        productionExecution: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn() },
        stockMovement: { findMany: jest.fn().mockResolvedValue([]) },
        warehouse: { findFirst: jest.fn().mockResolvedValue({ id: 'wDefault', isDefault: true }) },
      },
    };
    audit = { record: jest.fn() };
    stock = { applyMovement: jest.fn().mockResolvedValue({ id: 'mv1' }) };
    stockReservationService = {
      getReservedForOrder: jest.fn().mockResolvedValue({ fromStock: 0, fromPurchase: 0 }),
      consume: jest.fn().mockResolvedValue(0),
    };
    subAssemblyReservationService = {
      getReservedByOthers: jest.fn().mockResolvedValue(0),
      consume: jest.fn().mockResolvedValue(undefined),
    };
    finishedGoodsService = { generateSerialNumbers: jest.fn().mockResolvedValue(['SN-000001', 'SN-000002']) };
    productionExecutionsService = { remove: jest.fn().mockResolvedValue(undefined), void_: jest.fn().mockResolvedValue(undefined) };
    service = new ProductionOrdersService(prisma, audit, stock, stockReservationService, subAssemblyReservationService, finishedGoodsService, productionExecutionsService);

    // findOne() default plumbing for most tests
    prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder });
  });

  describe('create', () => {
    it('rejects when the assembly does not exist', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue(null);
      await expect(service.create(user, { assemblyId: 'a1', unitsPlanned: 1 })).rejects.toThrow(NotFoundException);
    });

    it('rejects when the assembly has no saved BOM version yet', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1' });
      prisma.tenant.assemblyVersion.findFirst.mockResolvedValue(null);
      await expect(service.create(user, { assemblyId: 'a1', unitsPlanned: 1 })).rejects.toThrow(BadRequestException);
    });

    it('locks in the latest AssemblyVersion at creation time', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1' });
      prisma.tenant.assemblyVersion.findFirst.mockResolvedValue({ id: 'v7', versionNumber: 7 });
      prisma.tenant.productionOrder.create.mockResolvedValue({ ...baseOrder, assemblyVersionId: 'v7' });

      await service.create(user, { assemblyId: 'a1', unitsPlanned: 3 });

      expect(prisma.tenant.productionOrder.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ assemblyId: 'a1', assemblyVersionId: 'v7', unitsPlanned: 3, status: 'PLANNED' }),
      });
    });

    it('writes normalized worker rows when given', async () => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1' });
      prisma.tenant.assemblyVersion.findFirst.mockResolvedValue({ id: 'v1' });
      prisma.tenant.productionOrder.create.mockResolvedValue({ ...baseOrder });

      await service.create(user, {
        assemblyId: 'a1',
        unitsPlanned: 1,
        workers: [{ employeeId: 'e1', percent: 60 }, { employeeId: 'e2', percent: 40 }],
      });

      expect(prisma.tenant.productionOrderWorker.createMany).toHaveBeenCalledWith({
        data: [{ productionOrderId: 'po1', employeeId: 'e1', percent: 60 }, { productionOrderId: 'po1', employeeId: 'e2', percent: 40 }],
      });
    });
  });

  describe('query', () => {
    it('resolves the linked CustomerOrder via customerOrderItemId (a "give to production" batch)', async () => {
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ ...baseOrder, customerOrderItemId: 'item1', subAssemblyForItemId: null }]);
      prisma.tenant.productionOrder.count.mockResolvedValue(1);
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item1', customerOrderId: 'co1' }]);
      prisma.tenant.customerOrder.findMany.mockResolvedValue([{ id: 'co1', clientName: 'Acme', orderNumber: '441639' }]);

      const result = await service.query(user, {});

      expect(prisma.tenant.customerOrderItem.findMany).toHaveBeenCalledWith({ where: { id: { in: ['item1'] } }, select: { id: true, customerOrderId: true } });
      expect(result.items[0].customerOrder).toEqual({ id: 'co1', clientName: 'Acme', orderNumber: '441639' });
    });

    it('resolves the linked CustomerOrder via subAssemblyForItemId (a sub-assembly batch) when customerOrderItemId is null', async () => {
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ ...baseOrder, customerOrderItemId: null, subAssemblyForItemId: 'item2' }]);
      prisma.tenant.productionOrder.count.mockResolvedValue(1);
      prisma.tenant.customerOrderItem.findMany.mockResolvedValue([{ id: 'item2', customerOrderId: 'co2' }]);
      prisma.tenant.customerOrder.findMany.mockResolvedValue([{ id: 'co2', clientName: 'Beta', orderNumber: null }]);

      const result = await service.query(user, {});

      expect(result.items[0].customerOrder).toEqual({ id: 'co2', clientName: 'Beta', orderNumber: null });
    });

    it('leaves customerOrder null for a batch with neither link set, without querying either table', async () => {
      prisma.tenant.productionOrder.findMany.mockResolvedValue([{ ...baseOrder, customerOrderItemId: null, subAssemblyForItemId: null }]);
      prisma.tenant.productionOrder.count.mockResolvedValue(1);

      const result = await service.query(user, {});

      expect(prisma.tenant.customerOrderItem.findMany).not.toHaveBeenCalled();
      expect(result.items[0].customerOrder).toBeNull();
    });
  });

  describe('cancel', () => {
    it('rejects a non-PLANNED order', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS' });
      await expect(service.cancel(user, 'po1')).rejects.toThrow(BadRequestException);
    });

    it('cancels a PLANNED order', async () => {
      prisma.tenant.productionOrder.update.mockResolvedValue({ ...baseOrder, status: 'CANCELLED' });
      const result = await service.cancel(user, 'po1');
      expect(result.status).toBe('CANCELLED');
    });
  });

  describe('remove', () => {
    it('deletes a PLANNED order', async () => {
      await service.remove(user, 'po1');
      expect(prisma.tenant.productionOrder.delete).toHaveBeenCalledWith({ where: { id: 'po1' } });
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'production_order.deleted', entityId: 'po1' }));
    });

    it('deletes a CANCELLED order', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'CANCELLED' });
      await service.remove(user, 'po1');
      expect(prisma.tenant.productionOrder.delete).toHaveBeenCalledWith({ where: { id: 'po1' } });
    });

    it('blocks deleting an IN_PROGRESS order, without touching the row', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS' });
      await expect(service.remove(user, 'po1')).rejects.toThrow(ConflictException);
      expect(prisma.tenant.productionOrder.delete).not.toHaveBeenCalled();
    });

    it('blocks deleting a COMPLETED order, without touching the row', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'COMPLETED' });
      await expect(service.remove(user, 'po1')).rejects.toThrow(ConflictException);
      expect(prisma.tenant.productionOrder.delete).not.toHaveBeenCalled();
    });

    it('real incident (2026-08-25): deletes a reverted-to-PLANNED order by first hard-deleting its (necessarily VOIDED) ProductionExecution rows — SET NULL alone can\'t satisfy the production_executions_exactly_one_parent CHECK constraint for a row with no workTaskId either', async () => {
      await service.remove(user, 'po1');
      expect(prisma.tenant.productionExecution.deleteMany).toHaveBeenCalledWith({ where: { productionOrderId: 'po1' } });
      expect(prisma.tenant.productionOrder.delete).toHaveBeenCalledWith({ where: { id: 'po1' } });
    });
  });

  /*
   * "У замовленні 442324 змінилася оцінка праці на 437144, а я закрив
   * людям по попередній ціні" (2027-01-02). The rate went 150 → 75 €/од.
   * five minutes after three units were confirmed, leaving the batch's
   * frozen fund at 450 € against an estimate of 225 €.
   */
  describe('refreshLaborCost', () => {
    const startedOrder = {
      ...baseOrder,
      status: 'IN_PROGRESS',
      unitsPlanned: 3,
      laborCostEur: 450,
      totalLocalCostEur: 1000,
      totalGermanCostEur: 1100,
      fullCostEur: 1000,
      pickListItems: [],
    };

    beforeEach(() => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...startedOrder });
      prisma.tenant.assembly.findUnique.mockResolvedValue({ id: 'a1', laborCostPerUnit: 75 });
      prisma.tenant.productionOrder.update.mockResolvedValue({ ...startedOrder, laborCostEur: 225 });
    });

    it('re-freezes the fund at the current rate and moves the totals by the same delta', async () => {
      await service.refreshLaborCost(user, 'po1');

      const data = prisma.tenant.productionOrder.update.mock.calls[0][0].data;
      expect(data.laborCostEur).toBe(225);
      // −225 on every total; the MATERIALS inside them are untouched.
      expect(data.totalLocalCostEur).toBe(775);
      expect(data.totalGermanCostEur).toBe(875);
      expect(data.fullCostEur).toBe(775);
    });

    /** The guard that stops a pay change from happening behind somebody's back. */
    it('refuses while a confirmed execution is still attached', async () => {
      prisma.tenant.productionExecution.count.mockResolvedValue(1);

      await expect(service.refreshLaborCost(user, 'po1')).rejects.toThrow(/confirmed execution/i);
      expect(prisma.tenant.productionOrder.update).not.toHaveBeenCalled();
    });

    it('refuses on a batch that was never started — there is nothing frozen yet', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'PLANNED', laborCostEur: null, pickListItems: [] });

      await expect(service.refreshLaborCost(user, 'po1')).rejects.toThrow(BadRequestException);
    });

    it('re-prices the units still in stock, and leaves shipped ones alone', async () => {
      prisma.tenant.finishedGood.findMany.mockResolvedValue([
        { id: 'fg1', unitCostLocalEur: 300, unitCostGermanEur: 320 },
      ]);

      await service.refreshLaborCost(user, 'po1');

      // −225 over 3 units = −75 each.
      expect(prisma.tenant.finishedGood.update).toHaveBeenCalledWith({
        where: { id: 'fg1' },
        data: { unitCostLocalEur: 225, unitCostGermanEur: 245 },
      });
      // Shipped or already allocated units are excluded by the query itself.
      const where = prisma.tenant.finishedGood.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ status: 'IN_STOCK', customerOrderId: null });
    });

    it('records the change, so the old figure stays visible in the audit trail', async () => {
      await service.refreshLaborCost(user, 'po1');

      expect(audit.record).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'production_order.labor_cost_refreshed',
          before: { laborCostEur: 450 },
        }),
      );
    });
  });

  describe('revertStart', () => {
    const startedOrder = {
      ...baseOrder,
      status: 'IN_PROGRESS',
      customerOrderItemId: null,
      pickListItems: [
        { productId: 'p1', subAssemblyId: null, consumedFinishedGoodIds: [] },
        { productId: null, subAssemblyId: 'sub1', consumedFinishedGoodIds: ['fg1', 'fg2'] },
      ],
    };

    it('rejects a non-IN_PROGRESS order', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'PLANNED' });
      await expect(service.revertStart(user, 'po1')).rejects.toThrow(BadRequestException);
    });

    it('blocks when this order\'s own output has already been shipped/consumed/QC-checked elsewhere', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue(startedOrder);
      prisma.tenant.finishedGood.findMany.mockResolvedValue([
        { id: 'out1', serialNumber: 'SN-000001', status: 'SHIPPED', customerOrderId: null, qcChecks: [] },
      ]);
      await expect(service.revertStart(user, 'po1')).rejects.toThrow(ConflictException);
      expect(prisma.tenant.finishedGood.deleteMany).not.toHaveBeenCalled();
    });

    it('reverses stock, sub-assembly consumption, output goods, and DRAFT/CONFIRMED executions, then resets the order to PLANNED', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue(startedOrder);
      prisma.tenant.finishedGood.findMany.mockResolvedValue([
        { id: 'out1', serialNumber: 'SN-000001', status: 'IN_STOCK', customerOrderId: null, qcChecks: [] },
      ]);
      prisma.tenant.stockMovement.findMany.mockResolvedValue([
        { productId: 'p1', warehouseId: 'wDefault', qtyDelta: -6 },
      ]);
      prisma.tenant.productionExecution.findMany.mockResolvedValue([
        { id: 'exec-draft', status: 'DRAFT' },
        { id: 'exec-confirmed', status: 'CONFIRMED' },
        { id: 'exec-voided', status: 'VOIDED' },
      ]);
      prisma.tenant.productionOrder.update.mockResolvedValue({ ...startedOrder, status: 'PLANNED' });

      await service.revertStart(user, 'po1');

      expect(productionExecutionsService.remove).toHaveBeenCalledWith(user, 'exec-draft');
      expect(productionExecutionsService.void_).toHaveBeenCalledWith(user, 'exec-confirmed', expect.any(Object));
      expect(stock.applyMovement).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ productId: 'p1', warehouseId: 'wDefault', type: 'PRODUCTION_REVERSAL', qtyDelta: 6 }),
      );
      expect(prisma.tenant.finishedGood.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['fg1', 'fg2'] } },
        data: { status: 'IN_STOCK', consumedInProductionOrderId: null },
      });
      expect(prisma.tenant.finishedGood.deleteMany).toHaveBeenCalledWith({ where: { productionOrderId: 'po1' } });
      expect(prisma.tenant.productionOrderPickListItem.deleteMany).toHaveBeenCalledWith({ where: { productionOrderId: 'po1' } });
      // Real incident (2026-08-25): production_order_stage_events is a permanently
      // immutable ledger (REVOKE DELETE FROM app_user, migration 20260805000000) —
      // deleting from it 500'd in production the first time this ran.
      expect(prisma.tenant.productionOrderStageEvent.deleteMany).not.toHaveBeenCalled();
      expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith({
        where: { id: 'po1' },
        data: expect.objectContaining({ status: 'PLANNED', currentStageIndex: null, laborCostEur: null }),
      });
    });
  });

  describe('start — availability guard', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1', laborCostPerUnit: 0, packagingCostPerUnit: 0, deliveryCostPerUnit: 0, otherCostPerUnit: 0,
      });
    });

    /*
     * These two used to assert that a raw-material shortage BLOCKS the
     * start. It no longer can (2026-12-12 — "запускати в роботу вироби ми
     * могли без складу і без списання"): starting a batch stopped taking
     * material off the shelf at all, so there is nothing to be short of.
     * Material now leaves the warehouse against a Заявка на видачу в цех,
     * once per customer order, when the storekeeper hands it over.
     *
     * They are kept, inverted, because the thing worth guarding is
     * precisely that neither path consumes any more.
     */
    it('starts despite a raw-material shortage, and takes nothing off the shelf', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
      });
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 5, reservedQty: 0 });
      // These two never reached the cost pass before — they used to throw first.
      prisma.tenant.product.findUniqueOrThrow.mockResolvedValue({ id: 'p1', article: '0013', name: 'Болт', sellPriceEur: 3 });
      prisma.tenant.productionStage.findMany.mockResolvedValue([]);
      prisma.tenant.productionOrder.update.mockImplementation(({ data }: any) => Promise.resolve({ ...baseOrder, ...data }));

      await service.start(user, 'po1', {});

      expect(stock.applyMovement).not.toHaveBeenCalled();
      expect(prisma.tenant.productionOrder.update).toHaveBeenCalled();
    });

    it('starts even when the stock is entirely reserved by another order — nothing is being taken', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
      });
      // needed = 20; physical = 25 but 10 held by another order => available 15.
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 25, reservedQty: 10 });
      // These two never reached the cost pass before — they used to throw first.
      prisma.tenant.product.findUniqueOrThrow.mockResolvedValue({ id: 'p1', article: '0013', name: 'Болт', sellPriceEur: 3 });
      prisma.tenant.productionStage.findMany.mockResolvedValue([]);
      prisma.tenant.productionOrder.update.mockImplementation(({ data }: any) => Promise.resolve({ ...baseOrder, ...data }));

      await service.start(user, 'po1', {});

      expect(stock.applyMovement).not.toHaveBeenCalled();
    });

    it('rejects an ASSEMBLY line with insufficient IN_STOCK finished goods', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }],
      });
      prisma.tenant.finishedGood.count.mockResolvedValue(1); // need 2 (unitsPlanned=2 * qtyPerUnit=1), only 1 available

      await expect(service.start(user, 'po1', {})).rejects.toThrow(BadRequestException);
      expect(stock.applyMovement).not.toHaveBeenCalled();
    });

    it('§2026-08-27: rejects an ASSEMBLY line whose physical stock is enough but already claimed by another order\'s "Зі складу" reservation', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }],
      });
      // need 2; physical 3 but 2 already claimed by another order and this batch has no order of its own => available = 1 < 2
      prisma.tenant.finishedGood.count.mockResolvedValue(3);
      subAssemblyReservationService.getReservedByOthers.mockResolvedValue(2);

      await expect(service.start(user, 'po1', {})).rejects.toThrow(BadRequestException);
      expect(subAssemblyReservationService.getReservedByOthers).toHaveBeenCalledWith(user, 'sub1');
      expect(stock.applyMovement).not.toHaveBeenCalled();
    });

    it('rejects starting an order that is not PLANNED', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'COMPLETED' });
      await expect(service.start(user, 'po1', {})).rejects.toThrow(BadRequestException);
    });

    // "передавати у виробництво... коли якісь деталі відсутні на складі" (2026-11-10)
    describe('allowShortage override', () => {
      it('still rejects an ASSEMBLY shortage even with allowShortage: true — no physical unit exists to consume', async () => {
        prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
          id: 'v1',
          components: [{ componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 }],
        });
        prisma.tenant.finishedGood.count.mockResolvedValue(1); // need 2, only 1

        await expect(service.start(user, 'po1', { allowShortage: true })).rejects.toThrow(BadRequestException);
        expect(stock.applyMovement).not.toHaveBeenCalled();
      });

      /*
       * `allowShortage` is now accepted and ignored for raw material
       * (2026-12-12): there is no consumption left at start for it to
       * authorise. It stays on the DTO so existing callers — the web UI
       * and the Telegram bot's "запустити попри дефіцит" — keep working
       * unchanged, and the fact of the shortage is still recorded.
       */
      it('starts a short PRODUCT line with or without allowShortage, and still records that it was short', async () => {
        prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
          id: 'v1',
          components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
        });
        prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 5, reservedQty: 0 });
        prisma.tenant.product.findUniqueOrThrow.mockResolvedValue({ id: 'p1', sellPriceEur: 3 });
        prisma.tenant.productionStage.findMany.mockResolvedValue([]);
        prisma.tenant.productionOrder.update.mockImplementation(({ data }: any) => Promise.resolve({ ...baseOrder, ...data }));

        await service.start(user, 'po1', {});

        expect(stock.applyMovement).not.toHaveBeenCalled();
        expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ startedWithShortage: true }) }),
        );
      });

      /** The cost snapshot is unaffected by the move — a batch still freezes what its BOM is worth the moment it starts. */
      it('still freezes the material cost even though no material moved', async () => {
        prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
          id: 'v1',
          components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
        });
        prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 500, reservedQty: 0 });
        prisma.tenant.product.findUniqueOrThrow.mockResolvedValue({ id: 'p1', article: '0013', name: 'Болт', sellPriceEur: 3 });
        prisma.tenant.productionStage.findMany.mockResolvedValue([]);
        prisma.tenant.productionOrder.update.mockImplementation(({ data }: any) => Promise.resolve({ ...baseOrder, ...data }));

        await service.start(user, 'po1', {});

        // needed = 20 units × 3 EUR
        expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ totalLocalCostEur: 60 }) }),
        );
      });
    });
  });

  describe('checkReadiness — read-only counterpart of the same availability check (2026-10-06, Telegram bot "Перевірити готовність")', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1', laborCostPerUnit: 0, packagingCostPerUnit: 0, deliveryCostPerUnit: 0, otherCostPerUnit: 0,
      });
    });

    it('reports ready=true and no shortages when everything is sufficient, without consuming anything', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
      });
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 100, reservedQty: 0 });

      const result = await service.checkReadiness(user, 'po1');

      expect(result).toEqual({ unitsPlanned: 2, ready: true, shortages: [], forceable: false });
      expect(stock.applyMovement).not.toHaveBeenCalled();
      expect(prisma.tenant.finishedGood.createMany).not.toHaveBeenCalled();
    });

    it('reports every PRODUCT and ASSEMBLY shortage line, same shape start() throws, without the throw', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [
          { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 },
          { componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 },
        ],
      });
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 5, reservedQty: 0 });
      prisma.tenant.finishedGood.count.mockResolvedValue(1); // need 2, only 1

      const result = await service.checkReadiness(user, 'po1');

      expect(result.ready).toBe(false);
      expect(result.shortages).toEqual([
        { kind: 'PRODUCT', productId: 'p1', needed: 20, available: 5 },
        { kind: 'ASSEMBLY', subAssemblyId: 'sub1', needed: 2, available: 1 },
      ]);
      // "передавати у виробництво... коли якісь деталі відсутні на складі"
      // (2026-11-10) — not forceable: an ASSEMBLY-kind line is in the mix.
      expect(result.forceable).toBe(false);
    });

    it('reports forceable=true when every shortage line is a raw material (no sub-assembly short)', async () => {
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [{ componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 10 }],
      });
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 5, reservedQty: 0 });

      const result = await service.checkReadiness(user, 'po1');

      expect(result.ready).toBe(false);
      expect(result.forceable).toBe(true);
    });

    it('works for an order NOT in PLANNED status too — readiness is about the BOM/stock, not the lifecycle stage', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS' });
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({ id: 'v1', components: [] });
      await expect(service.checkReadiness(user, 'po1')).resolves.toEqual({ unitsPlanned: 2, ready: true, shortages: [], forceable: false });
    });

    it('rejects pre-versioning legacy data with no locked BOM version', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, assemblyVersionId: null });
      await expect(service.checkReadiness(user, 'po1')).rejects.toThrow(ConflictException);
    });
  });

  describe('start — consumption, cost freezing, FinishedGoods, payroll, stage entry', () => {
    beforeEach(() => {
      prisma.tenant.assembly.findUnique.mockResolvedValue({
        id: 'a1', laborCostPerUnit: 10, packagingCostPerUnit: 2, deliveryCostPerUnit: 1, otherCostPerUnit: 0,
      });
      prisma.tenant.assemblyVersion.findUnique.mockResolvedValue({
        id: 'v1',
        components: [
          { componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 3 },
          { componentType: 'ASSEMBLY', subAssemblyId: 'sub1', qtyPerUnit: 1 },
        ],
      });
      prisma.tenant.warehouseStock.findUnique.mockResolvedValue({ qty: 100, reservedQty: 0 });
      // Product pricing consolidated to one field, sellPriceEur (see
      // purchase-orders.service.ts#receive's own actualPrice-writeback
      // comment) — the real cost-freezing code reads that single field for
      // both materialsLocalCost and materialsGermanCost on a PRODUCT line
      // (there is no separate per-line German product price), not the
      // legacy localPriceExclVat/germanPriceExclVat pair.
      prisma.tenant.product.findUniqueOrThrow.mockResolvedValue({ sellPriceEur: 5, article: 'ABC', name: 'Widget part' });
      prisma.tenant.finishedGood.count.mockResolvedValue(5); // enough sub1 units in stock (need 2)
      prisma.tenant.finishedGood.findMany.mockResolvedValue([
        { id: 'fg-old-1', unitCostLocalEur: 20, unitCostGermanEur: 25, manufactureDate: new Date('2026-01-01') },
        { id: 'fg-old-2', unitCostLocalEur: 22, unitCostGermanEur: 27, manufactureDate: new Date('2026-01-02') },
      ]);
      prisma.tenant.assembly.findUnique.mockImplementation(({ where }: any) =>
        Promise.resolve(
          where.id === 'sub1'
            ? { id: 'sub1', name: 'Sub-assembly' }
            : { id: 'a1', laborCostPerUnit: 10, packagingCostPerUnit: 2, deliveryCostPerUnit: 1, otherCostPerUnit: 0 },
        ),
      );
      prisma.tenant.productionOrder.update.mockImplementation(({ data }: any) => Promise.resolve({ ...baseOrder, ...data }));
    });

    /*
     * The inverse of what this test asserted until 2026-12-12. Starting a
     * batch no longer takes raw material off the shelf — that moved to
     * MaterialIssueRequestsService#issue, once per customer order, when
     * the storekeeper hands the kit over. Leaving a consumption here as
     * well would write the same material off twice, so this guards the
     * absence.
     */
    it('does NOT take raw material off the shelf — issuing moved to the Заявка на видачу', async () => {
      await service.start(user, 'po1', {});

      expect(stock.applyMovement).not.toHaveBeenCalled();
    });

    /** Sub-assemblies are a different thing entirely: they are FinishedGood units, not warehouse stock, and they are still consumed here. */
    it('still consumes finished SUB-ASSEMBLIES at start', async () => {
      await service.start(user, 'po1', {});

      expect(prisma.tenant.finishedGood.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ status: 'CONSUMED' }) }),
      );
    });

    it('FIFO-consumes the oldest IN_STOCK finished goods for an ASSEMBLY line and marks them CONSUMED', async () => {
      await service.start(user, 'po1', {});

      expect(prisma.tenant.finishedGood.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { assemblyId: 'sub1', status: 'IN_STOCK' }, orderBy: { manufactureDate: 'asc' }, take: 2 }),
      );
      expect(prisma.tenant.finishedGood.update).toHaveBeenCalledWith({
        where: { id: 'fg-old-1' },
        data: { status: 'CONSUMED', consumedInProductionOrderId: 'po1' },
      });
      expect(prisma.tenant.finishedGood.update).toHaveBeenCalledWith({
        where: { id: 'fg-old-2' },
        data: { status: 'CONSUMED', consumedInProductionOrderId: 'po1' },
      });
    });

    it('freezes total cost = materials (product + consumed sub-assembly cost) + own labor/packaging/delivery/other, and completes immediately when no stages are configured', async () => {
      await service.start(user, 'po1', {});

      // materials local: 6 * 5 (product) + (20 + 22) (consumed sub1 units) = 30 + 42 = 72
      // own: labor 10*2=20, packaging 2*2=4, delivery 1*2=2, other 0 => 26
      // total local = 98
      expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith({
        where: { id: 'po1' },
        data: expect.objectContaining({
          status: 'COMPLETED',
          currentStageIndex: null,
          totalLocalCostEur: 98,
          laborCostEur: 20,
          packagingCostEur: 4,
          deliveryCostEur: 2,
          otherCostEur: 0,
          fullCostEur: 98,
        }),
      });
    });

    it('enters stage tracking at index 0 when stages are configured, instead of completing', async () => {
      prisma.tenant.productionStage.findMany.mockResolvedValue([{ id: 's1', sortOrder: 0 }, { id: 's2', sortOrder: 1 }]);

      await service.start(user, 'po1', {});

      expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith({
        where: { id: 'po1' },
        data: expect.objectContaining({ status: 'IN_PROGRESS', currentStageIndex: 0, completedAt: null }),
      });
    });

    it('generates one FinishedGood per planned unit with the frozen per-unit cost', async () => {
      await service.start(user, 'po1', {});

      expect(finishedGoodsService.generateSerialNumbers).toHaveBeenCalledWith('c1', 2);
      expect(prisma.tenant.finishedGood.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ serialNumber: 'SN-000001', assemblyId: 'a1', productionOrderId: 'po1', status: 'IN_STOCK', unitCostLocalEur: 49 }),
          expect.objectContaining({ serialNumber: 'SN-000002', assemblyId: 'a1', productionOrderId: 'po1', status: 'IN_STOCK', unitCostLocalEur: 49 }),
        ],
      });
    });

    it('production-labor module (2026-08-24): never touches PayrollEntry at start() any more, worker assignments or not — piecework is now generated only by ProductionExecutionsService#confirm', async () => {
      prisma.tenant.productionOrderWorker.findMany.mockResolvedValue([
        { employeeId: 'e1', percent: 60 },
        { employeeId: 'e2', percent: 40 },
      ]);

      await service.start(user, 'po1', {});

      expect(prisma.tenant.payrollEntry.createMany).not.toHaveBeenCalled();
    });

    /*
     * §14/§16 used to be settled here: a batch closed out its order's
     * material reservation as it consumed. Both halves moved together on
     * 2026-12-12 — the hold is released by MaterialIssueRequestsService
     * #issue, in the same step that writes the material off, because a
     * hold released without a physical movement (or the reverse) is
     * exactly how stock drifts.
     *
     * The order's reserved quantity is still READ here, because it feeds
     * the availability figure shown in the shortage warning.
     */
    it('no longer closes the order\'s material reservation — that moved with the write-off', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, customerOrderItemId: 'item1' });
      prisma.tenant.customerOrderItem.findUnique.mockResolvedValue({ id: 'item1', customerOrderId: 'co1' });
      stockReservationService.getReservedForOrder.mockResolvedValue({ fromStock: 4, fromPurchase: 0 });

      await service.start(user, 'po1', {});

      expect(stockReservationService.getReservedForOrder).toHaveBeenCalledWith(user, 'co1', 'p1', 'wDefault');
      expect(stockReservationService.consume).not.toHaveBeenCalled();
    });

    it('an ad-hoc batch with no linked customer order never touches any reservation', async () => {
      await service.start(user, 'po1', {}); // baseOrder has no customerOrderItemId
      expect(stockReservationService.getReservedForOrder).not.toHaveBeenCalled();
      expect(stockReservationService.consume).not.toHaveBeenCalled();
    });

    it('real bug (2026-08-28): a sub-assembly batch (subAssemblyForItemId, not customerOrderItemId) finds its OWN reservation instead of being treated as ad-hoc', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, customerOrderItemId: null, subAssemblyForItemId: 'item1' });
      prisma.tenant.customerOrderItem.findUnique.mockResolvedValue({ id: 'item1', customerOrderId: 'co1' });
      // needed = 6 (unitsPlanned 2 * qtyPerUnit 3); this batch's own order (co1) already
      // reserved all of it via subAssemblyForItemId — before the fix this was invisible to
      // start() (which only ever checked customerOrderItemId), so the batch was falsely
      // treated as ad-hoc with no reservation of its own.
      stockReservationService.getReservedForOrder.mockResolvedValue({ fromStock: 6, fromPurchase: 0 });

      await service.start(user, 'po1', {});

      // Still the point of the 2026-08-28 fix: the batch RESOLVES to its
      // own customer order rather than being mistaken for ad-hoc. What it
      // then does with the reservation moved to the issue document.
      expect(stockReservationService.getReservedForOrder).toHaveBeenCalledWith(user, 'co1', 'p1', 'wDefault');
    });

    it('§2026-08-27: a batch linked to a customer order shrinks THAT ORDER\'s own SubAssemblyReservation as sub-assembly units are consumed', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, customerOrderItemId: 'item1' });
      prisma.tenant.customerOrderItem.findUnique.mockResolvedValue({ id: 'item1', customerOrderId: 'co1' });

      await service.start(user, 'po1', {});

      expect(subAssemblyReservationService.consume).toHaveBeenCalledWith(user, 'co1', 'sub1', 2);
    });

    it('an ad-hoc batch with no linked customer order never touches any SubAssemblyReservation', async () => {
      await service.start(user, 'po1', {}); // baseOrder has no customerOrderItemId
      expect(subAssemblyReservationService.consume).not.toHaveBeenCalled();
    });
  });

  describe('advanceStage', () => {
    it('rejects an order that is not IN_PROGRESS', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'PLANNED', currentStageIndex: null });
      await expect(service.advanceStage(user, 'po1')).rejects.toThrow(BadRequestException);
    });

    it('records a stage event and advances currentStageIndex when more stages remain', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS', currentStageIndex: 0 });
      prisma.tenant.productionStage.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
      prisma.tenant.productionOrder.update.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS', currentStageIndex: 1 });

      const result = await service.advanceStage(user, 'po1');

      expect(prisma.tenant.productionOrderStageEvent.create).toHaveBeenCalledWith({
        data: { productionOrderId: 'po1', stageIndex: 0, actorUserId: 'u1' },
      });
      expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith({
        where: { id: 'po1' },
        data: { currentStageIndex: 1 },
      });
      expect(result.currentStageIndex).toBe(1);
    });

    it('auto-completes when advancing past the last configured stage', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS', currentStageIndex: 1 });
      prisma.tenant.productionStage.findMany.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
      prisma.tenant.productionOrder.update.mockResolvedValue({ ...baseOrder, status: 'COMPLETED', currentStageIndex: null });

      await service.advanceStage(user, 'po1');

      expect(prisma.tenant.productionOrder.update).toHaveBeenCalledWith({
        where: { id: 'po1' },
        data: { status: 'COMPLETED', currentStageIndex: null, completedAt: expect.any(Date) },
      });
    });

    it('throws if IN_PROGRESS but no stages are configured (data inconsistency)', async () => {
      prisma.tenant.productionOrder.findUnique.mockResolvedValue({ ...baseOrder, status: 'IN_PROGRESS', currentStageIndex: 0 });
      prisma.tenant.productionStage.findMany.mockResolvedValue([]);
      await expect(service.advanceStage(user, 'po1')).rejects.toThrow(ConflictException);
    });
  });
});
