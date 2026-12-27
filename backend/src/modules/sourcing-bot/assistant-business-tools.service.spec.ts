import { AssistantBusinessToolsService } from './assistant-business-tools.service';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';

/**
 * The permission gate is the half of this worth testing hardest. A
 * shortage figure that is slightly off is a bug; a storekeeper reading
 * the company's money through a chat window is a breach, and the only
 * thing standing between the two is `denied()`.
 */
describe('AssistantBusinessToolsService', () => {
  let tx: any;
  let prisma: any;
  let service: AssistantBusinessToolsService;

  const identityWith = (...permissions: string[]): ResolvedSourcingIdentity => ({
    chatId: '424242',
    userId: 'u1',
    companyId: 'c1',
    fullName: 'Іван Петренко',
    isAdmin: false,
    permissions: new Set(permissions),
  });

  beforeEach(() => {
    tx = {
      customerOrder: { findMany: jest.fn().mockResolvedValue([]) },
      customerOrderItem: { findMany: jest.fn().mockResolvedValue([]) },
      customerOrderPayment: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseOrder: { findMany: jest.fn().mockResolvedValue([]) },
      purchaseOrderItem: { findFirst: jest.fn().mockResolvedValue(null) },
      productionOrder: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]) },
      assemblyComponent: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma = { runInTenantTransaction: jest.fn((_ctx: unknown, cb: (t: unknown) => unknown) => cb(tx)) };
    service = new AssistantBusinessToolsService(prisma);
  });

  describe('permission gate', () => {
    it.each([
      ['listOrders', 'customer-orders:read'],
      ['getOrder', 'customer-orders:read'],
      ['getOrderShortages', 'customer-orders:read'],
      ['listPurchaseOrders', 'purchase-orders:read'],
      ['getProductionStatus', 'production-orders:read'],
      ['getOrderMoney', 'finance:read'],
    ])('%s is gated on %s', async (tool, permission) => {
      expect(AssistantBusinessToolsService.permissionFor(tool)).toBe(permission);
    });

    it('refuses without the permission, and never reaches the database', async () => {
      const result: any = await (service as any).getOrderMoney(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.error).toMatch(/finance:read/);
      expect(prisma.runInTenantTransaction).not.toHaveBeenCalled();
    });

    /*
     * Refusal is RETURNED, not thrown, on purpose: the assistant runs
     * several tools per answer, and a throw would discard the parts it
     * was allowed to see. The model relays this sentence instead.
     */
    it('refuses by returning a sentence the model can relay, not by throwing', async () => {
      await expect((service as any).listOrders(identityWith())).resolves.toMatchObject({ error: expect.stringContaining('Немає доступу') });
    });

    it('lets a holder straight through', async () => {
      await service.listOrders(identityWith('customer-orders:read'));
      expect(prisma.runInTenantTransaction).toHaveBeenCalled();
    });

    it('covers every declared tool in the permission table', () => {
      expect(AssistantBusinessToolsService.allToolNames().every((name) => AssistantBusinessToolsService.permissionFor(name))).toBe(true);
    });
  });

  describe('listOrders', () => {
    it('reports days left and keeps a blank order number readable', async () => {
      /*
       * Twelve hours of slack, not an exact ten days: `daysUntil` floors
       * the difference, so a deadline set to exactly `now + 10 days`
       * becomes 9 the moment a millisecond of test execution passes.
       * The first version of this test did that and failed roughly
       * whenever the suite ran slowly.
       */
      const inTenDays = new Date(Date.now() + (10 * 24 + 12) * 60 * 60 * 1000);
      tx.customerOrder.findMany.mockResolvedValue([
        { orderNumber: '  ', clientName: 'STURTZ', status: 'NEW', priority: 'NORMAL', deadline: inTenDays, _count: { items: 3 } },
      ]);

      const result: any = await service.listOrders(identityWith('customer-orders:read'));

      expect(result.orders[0]).toMatchObject({ number: '(без номера)', client: 'STURTZ', daysLeft: 10, itemCount: 3 });
    });

    /* Real numbers on this installation carry stray spaces — "442581 " is an actual row. */
    it('trims the stray spaces real order numbers carry', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { orderNumber: '442581 ', clientName: 'STURTZ', status: 'NEW', priority: 'NORMAL', deadline: null, _count: { items: 5 } },
      ]);

      const result: any = await service.listOrders(identityWith('customer-orders:read'));

      expect(result.orders[0].number).toBe('442581');
      expect(result.orders[0].daysLeft).toBeNull();
    });

    it('hides completed orders unless asked for them', async () => {
      await service.listOrders(identityWith('customer-orders:read'));
      expect(tx.customerOrder.findMany.mock.calls[0][0].where).toEqual({ status: { notIn: ['COMPLETED', 'CANCELLED'] } });

      await service.listOrders(identityWith('customer-orders:read'), { onlyOpen: false });
      expect(tx.customerOrder.findMany.mock.calls[1][0].where).toEqual({});
    });
  });

  describe('resolving which order was meant', () => {
    const order = {
      id: 'o1',
      orderNumber: '442324',
      clientName: 'STURTZ',
      status: 'NEW',
      priority: 'NORMAL',
      deadline: null,
      comment: null,
      salePrice: null,
    };

    it('names the candidates back when a query matches several, instead of guessing', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order, { ...order, id: 'o2', orderNumber: '442325' }]);

      const result: any = await service.getOrder(identityWith('customer-orders:read'), { order: '4423' });

      expect(result.error).toContain('442324');
      expect(result.error).toContain('442325');
      expect(result.error).toMatch(/Уточніть/);
    });

    it('says plainly when nothing matches', async () => {
      const result: any = await service.getOrder(identityWith('customer-orders:read'), { order: 'немає такого' });
      expect(result.error).toMatch(/не знайдено/);
    });

    it('asks for an order rather than listing everything when the argument is blank', async () => {
      const result: any = await service.getOrder(identityWith('customer-orders:read'), { order: '   ' });

      expect(result.error).toMatch(/Не вказано/);
      expect(tx.customerOrder.findMany).not.toHaveBeenCalled();
    });

    it('matches a substring case-insensitively, because the numbers are free text', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order]);

      await service.getOrder(identityWith('customer-orders:read'), { order: 'sturtz' });

      expect(tx.customerOrder.findMany.mock.calls[0][0].where.OR).toEqual([
        { orderNumber: { contains: 'sturtz', mode: 'insensitive' } },
        { clientName: { contains: 'sturtz', mode: 'insensitive' } },
      ]);
    });
  });

  describe('getOrder', () => {
    it('counts launched batches and ignores cancelled ones', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { id: 'o1', orderNumber: '442324', clientName: 'STURTZ', status: 'IN_PRODUCTION', priority: 'HIGH', deadline: null, comment: 'терміново', salePrice: null },
      ]);
      tx.customerOrderItem.findMany.mockResolvedValue([
        {
          qty: '4',
          itemDeadline: null,
          assembly: { article: '440158', name: 'Rollenbahn' },
          productionOrders: [
            { status: 'IN_PROGRESS', unitsPlanned: '2' },
            { status: 'CANCELLED', unitsPlanned: '99' },
          ],
        },
      ]);

      const result: any = await service.getOrder(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.items[0]).toMatchObject({ article: '440158', qty: 4, inProduction: 2 });
      expect(result.comment).toBe('терміново');
    });

    /* `Assembly.article` is nullable — a BOM can exist before it is numbered. */
    it('survives an assembly that has no article yet', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { id: 'o1', orderNumber: 'X', clientName: 'C', status: 'NEW', priority: 'NORMAL', deadline: null, comment: null, salePrice: null },
      ]);
      tx.customerOrderItem.findMany.mockResolvedValue([
        { qty: '1', itemDeadline: null, assembly: { article: null, name: 'Нова рама' }, productionOrders: [] },
      ]);

      const result: any = await service.getOrder(identityWith('customer-orders:read'), { order: 'X' });

      expect(result.items[0]).toMatchObject({ article: undefined, name: 'Нова рама', inProduction: 0 });
    });
  });

  describe('getOrderShortages', () => {
    const openOrder = (deadline: Date | null) => [
      { id: 'o1', orderNumber: '442324', clientName: 'STURTZ', status: 'NEW', priority: 'NORMAL', deadline, comment: null, salePrice: null },
    ];

    beforeEach(() => {
      tx.customerOrderItem.findMany.mockResolvedValue([{ assemblyId: 'a1', qty: '2' }]);
      tx.assemblyComponent.findMany.mockImplementation(async ({ where }: any) =>
        where.assemblyId.in.includes('a1') ? [{ assemblyId: 'a1', componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, qtyPerUnit: '3' }] : [],
      );
    });

    it('multiplies BOM quantity by order quantity and reports only what is actually short', async () => {
      tx.customerOrder.findMany.mockResolvedValue(openOrder(null));
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: '263853', name: 'Tragrolle', nameUk: 'Опорний ролик', qty: '2' },
        { id: 'p2', article: '999999', name: 'Plenty', nameUk: null, qty: '1000' },
      ]);

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      // 3 per unit × 2 units = 6 needed, 2 on the shelf.
      expect(result.shortages).toHaveLength(1);
      expect(result.shortages[0]).toMatchObject({ article: '263853', name: 'Опорний ролик', needed: 6, inStock: 2, missing: 4 });
    });

    it('marks a shortage covered when the purchase order lands before the deadline', async () => {
      const deadline = new Date('2027-03-01');
      tx.customerOrder.findMany.mockResolvedValue(openOrder(deadline));
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '263853', name: 'Tragrolle', nameUk: null, qty: '0' }]);
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: new Date('2027-02-01') } });

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages[0]).toMatchObject({ incoming: '2027-02-01', coveredInTime: true });
    });

    /*
     * The real case this caught (2026-12-15, live order book): part
     * 293022 on ЗАМ-2026-0005 — expected 20.11, still ORDERED, 0 of 90
     * received. Comparing that stale date with the 02.12 deadline said
     * "covered in time" about a delivery 25 days late with nothing in
     * the building.
     */
    it('refuses to call a part covered by a delivery date that has already passed', async () => {
      const deadline = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const alreadyPassed = new Date(Date.now() - 25 * 24 * 60 * 60 * 1000);
      tx.customerOrder.findMany.mockResolvedValue(openOrder(deadline));
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '293022', name: 'Verlängerung', nameUk: null, qty: '0' }]);
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: alreadyPassed } });

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages[0].coveredInTime).toBe(false);
      expect(result.shortages[0].incomingOverdue).toBe(true);
    });

    it('marks a still-future delivery as not overdue', async () => {
      const deadline = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
      const soon = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
      tx.customerOrder.findMany.mockResolvedValue(openOrder(deadline));
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '263853', name: 'Tragrolle', nameUk: null, qty: '0' }]);
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: soon } });

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages[0]).toMatchObject({ incomingOverdue: false, coveredInTime: true });
    });

    it('does not call a shortage covered when the delivery lands after the deadline', async () => {
      tx.customerOrder.findMany.mockResolvedValue(openOrder(new Date('2027-01-01')));
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '263853', name: 'Tragrolle', nameUk: null, qty: '0' }]);
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: new Date('2027-02-01') } });

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages[0].coveredInTime).toBe(false);
    });

    /* An order with no deadline cannot have anything "in time" — saying true would invent a promise. */
    it('never claims coverage for an order with no deadline', async () => {
      tx.customerOrder.findMany.mockResolvedValue(openOrder(null));
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '263853', name: 'Tragrolle', nameUk: null, qty: '0' }]);
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: new Date('2027-02-01') } });

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages[0].coveredInTime).toBe(false);
    });

    it('says so when the order has no BOM lines at all, rather than returning a bare empty list', async () => {
      tx.customerOrder.findMany.mockResolvedValue(openOrder(null));
      tx.assemblyComponent.findMany.mockResolvedValue([]);

      const result: any = await service.getOrderShortages(identityWith('customer-orders:read'), { order: '442324' });

      expect(result.shortages).toEqual([]);
      expect(result.note).toMatch(/немає жодної деталі/);
    });
  });

  describe('listPurchaseOrders', () => {
    /* PurchaseOrderStatus is ORDERED | PARTIAL | DELIVERED — a filter naming CANCELLED would throw at the database. */
    it('treats everything not yet delivered as open', async () => {
      await service.listPurchaseOrders(identityWith('purchase-orders:read'));
      expect(tx.purchaseOrder.findMany.mock.calls[0][0].where).toEqual({ status: { not: 'DELIVERED' } });
    });

    it('keeps the date we asked for separate from the date the supplier promised', async () => {
      tx.purchaseOrder.findMany.mockResolvedValue([
        {
          number: 'ЗАМ-2026-0001',
          supplierNameSnapshot: 'Sturtz',
          status: 'ORDERED',
          orderDate: new Date('2026-09-21'),
          expectedDeliveryDate: new Date('2026-12-01'),
          supplierConfirmedDeliveryDate: new Date('2026-12-20'),
          _count: { items: 7 },
        },
      ]);

      const result: any = await service.listPurchaseOrders(identityWith('purchase-orders:read'));

      expect(result.purchaseOrders[0]).toMatchObject({ expected: '2026-12-01', supplierPromised: '2026-12-20', itemCount: 7 });
    });
  });

  describe('getOrderMoney', () => {
    it('sums payments and works out the balance', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { id: 'o1', orderNumber: '442324', clientName: 'STURTZ', status: 'NEW', priority: 'NORMAL', deadline: null, comment: null, salePrice: '10000.00' },
      ]);
      tx.customerOrderPayment.findMany.mockResolvedValue([
        { amount: '2500.00', currency: 'EUR', paidAt: new Date('2026-10-01'), method: 'bank' },
        { amount: '1000.50', currency: 'EUR', paidAt: new Date('2026-11-01'), method: null },
      ]);

      const result: any = await service.getOrderMoney(identityWith('finance:read'), { order: '442324' });

      expect(result).toMatchObject({ salePrice: 10000, paid: 3500.5, balance: 6499.5 });
      expect(result.payments[0]).toMatchObject({ amount: 2500, paidAt: '2026-10-01', method: 'bank' });
    });

    /* A missing sale price is not zero — reporting a balance from it would invent a debt. */
    it('refuses to invent a balance when no sale price was entered', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { id: 'o1', orderNumber: '442324', clientName: 'STURTZ', status: 'NEW', priority: 'NORMAL', deadline: null, comment: null, salePrice: null },
      ]);
      tx.customerOrderPayment.findMany.mockResolvedValue([{ amount: '500', currency: 'EUR', paidAt: new Date('2026-10-01'), method: null }]);

      const result: any = await service.getOrderMoney(identityWith('finance:read'), { order: '442324' });

      expect(result.salePrice).toBeNull();
      expect(result.balance).toBeNull();
      expect(result.paid).toBe(500);
      expect(result.note).toMatch(/не вказана/);
    });
  });

  describe('getProductionStatus', () => {
    it('lists only batches still in flight', async () => {
      await service.getProductionStatus(identityWith('production-orders:read'));
      expect(tx.productionOrder.findMany.mock.calls[0][0].where).toEqual({ status: { notIn: ['COMPLETED', 'CANCELLED'] } });
    });
  });
});
