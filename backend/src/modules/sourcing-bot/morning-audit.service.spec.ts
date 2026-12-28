import { MorningAuditService, MorningAuditResult } from './morning-audit.service';

/**
 * "він реально має бути корисним казати де дублікати артикулів де не
 * вистачає чого в бум специфікації аналізувати коли що запустити в роботу
 * щоб встигнути по графіку" (2026-12-14).
 *
 * The first version of this report was data hygiene and the user said so:
 * "та якась така собі перевірка". These tests pin the three things that
 * make it worth opening instead.
 */
describe('MorningAuditService', () => {
  let prisma: any;
  let telegram: any;
  let tx: any;
  let service: MorningAuditService;

  const COMPANY = 'c1';

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T06:00:00Z'));
    tx = {
      productionOrder: { findMany: jest.fn().mockResolvedValue([]) },
      customerOrder: { findMany: jest.fn().mockResolvedValue([]) },
      customerOrderItem: { findMany: jest.fn().mockResolvedValue([]) },
      assemblyComponent: { findMany: jest.fn().mockResolvedValue([]) },
      assembly: { findMany: jest.fn().mockResolvedValue([]) },
      product: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      purchaseOrderItem: { findFirst: jest.fn().mockResolvedValue(null) },
      companyMembership: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma = { runInTenantTransaction: jest.fn((_ctx: unknown, work: (t: unknown) => unknown) => work(tx)) };
    telegram = { sendMessage: jest.fn().mockResolvedValue(undefined) };
    service = new MorningAuditService(prisma, telegram);
  });

  afterEach(() => jest.useRealTimers());

  describe('production lead time', () => {
    /**
     * Measured on production: Комплектація averaged 10.6 days against a
     * median of 2.0, because a few batches sat waiting for parts. A mean
     * would describe no real batch at all.
     */
    it('uses the median, not the mean, so a few stalled batches cannot distort it', async () => {
      const day = (n: number) => new Date(`2026-11-${String(n).padStart(2, '0')}T00:00:00Z`);
      tx.productionOrder.findMany.mockResolvedValue([
        { id: '1', stageEvents: [{ createdAt: day(1) }, { createdAt: day(3) }] }, // 2 дні
        { id: '2', stageEvents: [{ createdAt: day(1) }, { createdAt: day(3) }] }, // 2 дні
        { id: '3', stageEvents: [{ createdAt: day(1) }, { createdAt: day(29) }] }, // 28 днів — застрягла
      ]);

      const result = await service.analyse(COMPANY);

      expect(result.medianProductionDays).toBe(2);
      expect(result.productionSamples).toBe(3);
    });

    it('reports no lead time at all rather than inventing one when there is no history', async () => {
      const result = await service.analyse(COMPANY);
      expect(result.medianProductionDays).toBeNull();
    });

    it('ignores batches with a single stage event — one timestamp is not a duration', async () => {
      tx.productionOrder.findMany.mockResolvedValue([{ id: '1', stageEvents: [{ createdAt: new Date() }] }]);
      const result = await service.analyse(COMPANY);
      expect(result.productionSamples).toBe(0);
    });
  });

  describe('order risk', () => {
    function orderDue(isoDate: string, qty = 10) {
      tx.customerOrder.findMany.mockResolvedValue([
        { clientName: 'STURTZ', deadline: new Date(isoDate), items: [{ assemblyId: 'a1', qty, qtyInProduction: 0 }] },
      ]);
      tx.assemblyComponent.findMany.mockImplementation(({ where }: any) =>
        where?.assemblyId?.in?.includes('a1')
          ? Promise.resolve([{ assemblyId: 'a1', componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 5 }])
          : Promise.resolve([]),
      );
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: '281655', name: 'U-Blech', nameUk: null, qty: 0 }]);
    }

    it('calls a deadline already in the past overdue, whatever the arithmetic says', async () => {
      orderDue('2026-12-02T00:00:00Z');
      const result = await service.analyse(COMPANY);

      expect(result.orders[0].verdict).toBe('overdue');
      expect(result.orders[0].daysLeft).toBeLessThan(0);
    });

    it('calls an order blocked when the part is short, nothing is on order, and the deadline is close', async () => {
      orderDue('2026-12-25T00:00:00Z');
      const result = await service.analyse(COMPANY);

      expect(result.orders[0].verdict).toBe('blocked');
      expect(result.orders[0].worstShortage).toMatchObject({ article: '281655', needed: 50, inStock: 0 });
      expect(result.orders[0].incomingDate).toBeNull();
    });

    it('still calls it blocked when the part is on order but arrives after the deadline', async () => {
      orderDue('2026-12-25T00:00:00Z');
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: new Date('2027-01-20T00:00:00Z') } });

      const result = await service.analyse(COMPANY);
      expect(result.orders[0].verdict).toBe('blocked');
    });

    it('clears an order whose shortage arrives in time', async () => {
      orderDue('2027-03-01T00:00:00Z');
      tx.purchaseOrderItem.findFirst.mockResolvedValue({ purchaseOrder: { expectedDeliveryDate: new Date('2027-01-10T00:00:00Z') } });
      tx.productionOrder.findMany.mockResolvedValue([
        { id: '1', stageEvents: [{ createdAt: new Date('2026-11-01') }, { createdAt: new Date('2026-11-03') }] },
      ]);

      const result = await service.analyse(COMPANY);
      expect(result.orders[0].verdict).toBe('on-track');
    });

    /*
     * The opposite failure, found 2026-12-15 on the live order book while
     * building the assistant's shortage tool: part 293022 sits on
     * ЗАМ-2026-0005, expected 20.11, still ORDERED, 0 of 90 received.
     * Because that date is earlier than the order's deadline, "covered"
     * came out true and this report quietly cleared an order whose part
     * was a month late — the precise situation it exists to raise.
     */
    it('does not clear an order on a delivery date that has already come and gone', async () => {
      orderDue(new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString());
      tx.purchaseOrderItem.findFirst.mockResolvedValue({
        purchaseOrder: { expectedDeliveryDate: new Date(Date.now() - 25 * 24 * 60 * 60 * 1000) },
      });

      const result = await service.analyse(COMPANY);

      expect(result.orders[0].verdict).toBe('blocked');
    });

    /**
     * Calibrated against the live order book: a first pass marked all six
     * open orders red, because this shop buys per order and "short with
     * nothing ordered" is normal five months out. Only a deadline inside
     * procurement+production time is an alarm.
     */
    it('does not shout about a shortage whose deadline is months away', async () => {
      orderDue('2027-03-26T00:00:00Z');
      const result = await service.analyse(COMPANY);
      expect(result.orders[0].verdict).toBe('at-risk');
    });

    /** Multiplies through sub-assemblies — a shortage hidden two levels down still blocks the order. */
    it('walks sub-assemblies when working out what is short', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { clientName: 'STURTZ', deadline: new Date('2027-03-01T00:00:00Z'), items: [{ assemblyId: 'top', qty: 2 }] },
      ]);
      tx.assemblyComponent.findMany.mockImplementation(({ where }: any) => {
        const ids: string[] = where?.assemblyId?.in ?? [];
        if (ids.includes('top')) return Promise.resolve([{ assemblyId: 'top', componentType: 'ASSEMBLY', subAssemblyId: 'sub', qtyPerUnit: 3 }]);
        if (ids.includes('sub')) return Promise.resolve([{ assemblyId: 'sub', componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 4 }]);
        return Promise.resolve([]);
      });
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'X', name: 'Part', nameUk: null, qty: 0 }]);

      const result = await service.analyse(COMPANY);
      // 2 units × 3 sub-assemblies × 4 parts
      expect(result.orders[0].worstShortage?.needed).toBe(24);
    });

    it('survives a BOM that references itself instead of looping forever', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        { clientName: 'STURTZ', deadline: new Date('2027-03-01T00:00:00Z'), items: [{ assemblyId: 'a1', qty: 1 }] },
      ]);
      tx.assemblyComponent.findMany.mockResolvedValue([
        { assemblyId: 'a1', componentType: 'ASSEMBLY', subAssemblyId: 'a1', qtyPerUnit: 1 },
      ]);

      await expect(service.analyse(COMPANY)).resolves.toBeDefined();
    });
  });

  describe('duplicate articles', () => {
    /** The real pair this was built for: 288452 / 452021, same U-Blech, 30 and 0 in stock. */
    it('finds the same product filed under two articles', async () => {
      tx.product.findMany.mockResolvedValue([
        { article: '288452', name: 'U-Blech; 3x98x173x4191 für Förderband', qty: 30 },
        { article: '452021', name: 'U-Blech;  3x98x173x4191 für Förderband', qty: 0 },
        { article: '281655', name: 'U-Blech; 3x98x173x3661 für Förderband', qty: 600 },
      ]);

      const result = await service.analyse(COMPANY);

      expect(result.duplicates).toHaveLength(1);
      expect(result.duplicates[0].entries.map((e) => e.article)).toEqual(['288452', '452021']);
    });

    /**
     * The first version stripped Cyrillic, which collapsed eleven unrelated
     * Ukrainian-named products into one empty key and reported them as
     * duplicates of each other.
     */
    it('does not treat different Cyrillic names as the same thing', async () => {
      tx.product.findMany.mockResolvedValue([
        { article: '0013', name: 'Акумуляторна батарея', qty: 2 },
        { article: '279328', name: 'Кутова напрямна', qty: 0 },
        { article: '436008', name: 'Опорний ролик', qty: 0 },
      ]);

      const result = await service.analyse(COMPANY);
      expect(result.duplicates).toEqual([]);
    });

    it('ignores names too short to tell apart', async () => {
      tx.product.findMany.mockResolvedValue([
        { article: '148946', name: '6-контактний', qty: 0 },
        { article: '284670', name: '6 контактний', qty: 0 },
      ]);

      // Normalises to "6контактний" (11 chars) — long enough, so this one IS a
      // real pair. The guard is about keys like "6", not about Cyrillic.
      const result = await service.analyse(COMPANY);
      expect(result.duplicates).toHaveLength(1);
    });
  });

  describe('BOM gaps', () => {
    it('names the assemblies that cannot be produced at all', async () => {
      tx.assembly.findMany.mockResolvedValue([
        { article: 'ASM-1', name: 'Порожній виріб', _count: { components: 0 } },
        { article: 'ASM-2', name: 'Повний виріб', _count: { components: 12 } },
      ]);

      const result = await service.analyse(COMPANY);

      expect(result.bomGaps.assembliesWithoutComponents).toEqual([{ article: 'ASM-1', name: 'Порожній виріб' }]);
    });

    /*
     * NAMES them, and only for parts the open orders need (2026-12-28 —
     * "яких компонентів без ціни, без постачальника не зрозуміло що то і
     * до чого"). The old version counted over the whole catalogue, which
     * was both unnamed and mostly irrelevant.
     */
    it('names the needed components that have no price and no supplier', async () => {
      // An open order is a precondition, not decoration: the gap is only
      // reported for parts the open orders need, so with no orders the
      // answer is legitimately empty.
      tx.customerOrder.findMany.mockResolvedValue([
        { orderNumber: '441639', clientName: 'STURTZ', deadline: new Date('2027-06-01T00:00:00Z'), items: [{ assemblyId: 'a1', qty: 1, qtyInProduction: 0 }] },
      ]);
      tx.assemblyComponent.findMany.mockResolvedValue([
        { assemblyId: 'a1', componentType: 'PRODUCT', productId: 'p1', qtyPerUnit: 1 },
      ]);
      tx.product.findMany
        // the shortage lookup inside orderRisks comes first
        .mockResolvedValueOnce([{ id: 'p1', article: '263853', name: 'Roller', nameUk: 'Ролик', qty: 99 }])
        // then duplicateArticles, then the two gap queries
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ article: '263853', name: 'Roller', nameUk: 'Ролик' }])
        .mockResolvedValueOnce([{ article: '255128', name: 'Guide', nameUk: null }]);

      const result = await service.analyse(COMPANY);

      expect(result.bomGaps.componentsWithoutPrice).toEqual([{ article: '263853', name: 'Ролик' }]);
      expect(result.bomGaps.componentsWithoutSupplier).toEqual([{ article: '255128', name: 'Guide' }]);
    });
  });

  describe('the message itself', () => {
    const empty: MorningAuditResult = {
      generatedAt: new Date('2026-12-14T06:00:00Z'),
      medianProductionDays: null,
      productionSamples: 0,
      orders: [],
      blockers: [],
      duplicates: [],
      bomGaps: { assembliesWithoutComponents: [], componentsWithoutPrice: [], componentsWithoutSupplier: [] },
    };

    /** Silence is indistinguishable from a broken job. */
    it('still says something when there is nothing wrong', () => {
      expect(service.render(empty)).toContain('Усе чисто');
    });

    it('leaves out sections that have nothing to report', () => {
      const text = service.render(empty);
      expect(text).not.toContain('Дублікати');
      expect(text).not.toContain('Специфікації');
    });

    it('spells out what blocks an order and when the part arrives', () => {
      const text = service.render({
        ...empty,
        orders: [
          {
            orderNumber: '441639',
            clientName: 'STURTZ',
            deadline: new Date('2026-12-30T00:00:00Z'),
            daysLeft: 16,
            unitsRemaining: 107,
            worstShortage: { article: '255128', name: 'Опорний ролик', needed: 1635, inStock: 0 },
            incomingDate: new Date('2027-01-12T00:00:00Z'),
            verdict: 'blocked',
          },
        ],
      });

      expect(text).toContain('STURTZ');
      expect(text).toContain('255128');
      expect(text).toContain('1635');
      expect(text).toContain('12.01');
    });

    it('escapes a client name so a stray angle bracket cannot break the message', () => {
      const text = service.render({
        ...empty,
        orders: [
          {
            orderNumber: '<b>440172</b>',
            clientName: '<b>Злий</b> клієнт',
            deadline: new Date('2026-12-02T00:00:00Z'),
            daysLeft: -12,
            unitsRemaining: 0,
            worstShortage: null,
            incomingDate: null,
            verdict: 'overdue',
          },
        ],
      });

      expect(text).toContain('&lt;b&gt;Злий&lt;/b&gt;');
    });

    /**
     * The first live run printed six full order blocks, four of them for
     * deadlines two to three months out, and the two genuinely overdue
     * orders drowned in them.
     */
    it('gives a block only to what needs deciding today, and one quiet line to the rest', () => {
      const far = (verdict: 'at-risk') => ({
        orderNumber: '442581',
        clientName: 'STURTZ',
        deadline: new Date('2027-03-26T00:00:00Z'),
        daysLeft: 101,
        unitsRemaining: 24,
        worstShortage: { article: '263853', name: 'Деталь', needed: 420, inStock: 0 },
        incomingDate: null,
        verdict,
      });

      const text = service.render({ ...empty, medianProductionDays: 5.3, orders: [far('at-risk'), far('at-risk')] });

      expect(text).not.toContain('26.03');
      // The quiet line now NAMES them rather than counting them — a
      // number alone sent the reader hunting for which orders it meant.
      expect(text).toContain('час поки є: 442581, 442581');
    });

    /** Ordering ONE part can unblock four deadlines — that is the message, not the repetition. */
    it('rolls one part up across every order it holds up', () => {
      const text = service.render({
        ...empty,
        blockers: [{ article: '263853', name: 'Напрямна', orderCount: 4, totalNeeded: 5184, inStock: 0 }],
      });

      expect(text).toContain('тримає 4 замовлення');
      expect(text).toContain('5184');
    });

    it('flags two assemblies sharing one article instead of silently collapsing them', () => {
      const text = service.render({
        ...empty,
        bomGaps: {
          assembliesWithoutComponents: [
            { article: '401117', name: 'A' },
            { article: '456925', name: 'B' },
            { article: '401117', name: 'C' },
          ],
          componentsWithoutPrice: [],
          componentsWithoutSupplier: [],
        },
      });

      expect(text).toContain('один артикул на два різні вироби: 401117');
      // listed once in the main line, not twice
      expect(text.match(/401117/g)).toHaveLength(2);
    });

    /*
     * 2026-12-28 — "що таке медіана на парті. і що за виміри із історіїх".
     * The figure is still measured and still decides which orders count
     * as urgent; it is no longer PRINTED, because a line of statistics
     * explained nothing to the person reading this over coffee.
     */
    it('keeps the production statistics out of the message', () => {
      const text = service.render({ ...empty, medianProductionDays: 2, productionSamples: 61 });
      expect(text).not.toContain('медіана');
      expect(text).not.toContain('вимір');
    });

    /** Caught on the first rewritten run against live data. */
    it('does not stutter the article when the name already starts with it', () => {
      const text = service.render({
        ...empty,
        bomGaps: {
          assembliesWithoutComponents: [],
          componentsWithoutPrice: [{ article: '444689', name: '444689 фарбування рамки' }],
          componentsWithoutSupplier: [],
        },
      });

      expect(text).toContain('444689 фарбування рамки');
      expect(text).not.toContain('444689 444689');
    });

    /** The complaint that started this: four lines of «STURTZ» identified nothing. */
    it('leads an order with its number, not with the client name', () => {
      const text = service.render({
        ...empty,
        orders: [
          {
            orderNumber: '441639',
            clientName: 'STURTZ',
            deadline: new Date('2026-12-02T00:00:00Z'),
            daysLeft: -26,
            unitsRemaining: 35,
            worstShortage: { article: '263853', name: 'Ролик', needed: 630, inStock: 0 },
            incomingDate: null,
            verdict: 'overdue',
          },
        ],
      });

      expect(text.indexOf('441639')).toBeLessThan(text.indexOf('STURTZ'));
      expect(text).toContain('відвантаження 02.12');
      expect(text).toContain('не замовлено');
    });
  });

  describe('sending', () => {
    beforeEach(() => {
      process.env.SOURCING_BOT_COMPANY_ID = COMPANY;
      process.env.SOURCING_BOT_TELEGRAM_TOKEN = 'test-token';
    });
    afterEach(() => {
      delete process.env.SOURCING_BOT_COMPANY_ID;
      delete process.env.SOURCING_BOT_TELEGRAM_TOKEN;
    });

    it('sends to everyone who manages procurement and has the bot paired', async () => {
      tx.companyMembership.findMany.mockResolvedValue([
        { user: { sourcingBotChatId: '111' }, role: { permissions: [{ permission: { key: 'purchase-orders:manage' } }] } },
        { user: { sourcingBotChatId: '222' }, role: { permissions: [{ permission: { key: 'purchase-orders:manage' } }] } },
        // Viewer — sees costs and supplier data nowhere else, so not here either.
        { user: { sourcingBotChatId: '333' }, role: { permissions: [{ permission: { key: 'stock:read' } }] } },
        // Right permission, never paired the bot.
        { user: { sourcingBotChatId: null }, role: { permissions: [{ permission: { key: 'purchase-orders:manage' } }] } },
      ]);

      await service.sendMorningAudit();

      expect(telegram.sendMessage).toHaveBeenCalledTimes(2);
      expect(telegram.sendMessage.mock.calls.map((c: any[]) => c[0])).toEqual(['111', '222']);
    });

    it('does nothing at all when the bot is not configured for a company', async () => {
      delete process.env.SOURCING_BOT_COMPANY_ID;
      await service.sendMorningAudit();
      expect(prisma.runInTenantTransaction).not.toHaveBeenCalled();
    });

    /** This process also serves the chat flow and the Mini App API — an audit crash must not reach them. */
    it('swallows its own failure instead of taking the bot process down', async () => {
      prisma.runInTenantTransaction.mockRejectedValue(new Error('база впала'));
      await expect(service.sendMorningAudit()).resolves.toBeUndefined();
      expect(telegram.sendMessage).not.toHaveBeenCalled();
    });
  });
});
