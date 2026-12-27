import { PDFDocument } from 'pdf-lib';
import { SourcingAppService } from './sourcing-app.service';
import { OutreachLetterRendererService } from './outreach-letter-renderer.service';
import { renderHtmlToPdf } from '../../common/pdf/html-to-pdf';

jest.mock('../../common/pdf/html-to-pdf');
const mockRenderHtmlToPdf = renderHtmlToPdf as jest.MockedFunction<typeof renderHtmlToPdf>;

/** `renderAndMergeCandidatePdf` really parses this via pdf-lib (`PDFDocument.load`) — a literal fake buffer like `Buffer.from('%PDF-fake')` throws there, so every test touching that path needs a REAL, loadable PDF, same fixture pattern `supplier-request-documents-pdf.service.spec.ts` already uses for the same reason. */
async function makeMinimalPdf(pageCount = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([595.28, 841.89]);
  return Buffer.from(await doc.save());
}

describe('SourcingAppService (2026-11-10 — Mini App API)', () => {
  let prisma: any;
  let filesService: any;
  let aiSettingsService: any;
  let geminiAdapter: any;
  let deepSeekAdapter: any;
  let claudeAdapter: any;
  let emailService: any;
  let botApi: any;
  let tx: any;
  let service: SourcingAppService;

  const identity = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false, permissions: new Set<string>() } as any;
  /** The orders screens are the only endpoints here behind a permission — everything else is catalogue data, open to any paired user. */
  const orderReader = { ...identity, permissions: new Set(['customer-orders:read']) } as any;
  const valuationReader = { ...identity, permissions: new Set(['reports:valuation']) } as any;

  beforeEach(async () => {
    tx = {
      sourcingCategory: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      product: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn(), count: jest.fn().mockResolvedValue(0) },
      supplier: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      productSupplier: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
      fileAsset: { findMany: jest.fn().mockResolvedValue([]) },
      sourcingCandidateSupplier: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn(), findUnique: jest.fn() },
      company: { findUnique: jest.fn().mockResolvedValue({ name: 'Наша Компанія' }) },
      sourcingOutreach: { update: jest.fn(), create: jest.fn() },
      assembly: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      assemblyComponent: { findMany: jest.fn().mockResolvedValue([]) },
      sourcingNote: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn(), deleteMany: jest.fn() },
      sourcingPriceProposal: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn() },
      warehouseStock: { aggregate: jest.fn().mockResolvedValue({ _sum: { reservedQty: null } }) },
      customerOrder: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      customerOrderItem: { findMany: jest.fn().mockResolvedValue([]) },
      productionOrder: { findMany: jest.fn().mockResolvedValue([]) },
      finishedGood: { groupBy: jest.fn().mockResolvedValue([]) },
      shipment: { groupBy: jest.fn().mockResolvedValue([]), aggregate: jest.fn().mockResolvedValue({ _min: { shipDate: null } }) },
    };
    prisma = { runInTenantTransaction: jest.fn((_ctx: unknown, work: (tx: unknown) => unknown) => work(tx)) };
    filesService = {
      getDownloadUrl: jest.fn().mockResolvedValue({ downloadUrl: 'https://example.test/photo.jpg' }),
      listForEntities: jest.fn().mockResolvedValue({}),
      getFileAssetBytes: jest.fn().mockResolvedValue({ bytes: await makeMinimalPdf(), mimeType: 'application/pdf', originalName: 'drawing.pdf' }),
      storeGeneratedAsset: jest.fn().mockResolvedValue({ fileAssetId: 'letter-file-1' }),
    };
    aiSettingsService = {
      getProvider: jest.fn().mockResolvedValue('gemini'),
      getEffectiveApiKey: jest.fn().mockResolvedValue('test-gemini-key'),
      // Read alongside provider/key since 2026-12-07 so the Mini App assistant
      // gets the company blurb from the same tenant-scoped trip.
      getContextText: jest.fn().mockResolvedValue(''),
    };
    geminiAdapter = { generateContent: jest.fn().mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Перекладена назва' }] } }) };
    deepSeekAdapter = { generateContent: jest.fn().mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Перекладена назва (DeepSeek)' }] } }) };
    claudeAdapter = { generateContent: jest.fn().mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Перекладена назва (Claude)' }] } }) };
    emailService = { send: jest.fn().mockResolvedValue({ sent: true }) };
    mockRenderHtmlToPdf.mockReset().mockResolvedValue(await makeMinimalPdf());
    botApi = { sendDocument: jest.fn().mockResolvedValue(true) };
    service = new SourcingAppService(prisma, filesService, aiSettingsService, geminiAdapter, deepSeekAdapter, claudeAdapter, emailService, new OutreachLetterRendererService(), botApi);
  });

  /**
   * «Замовлення» tab (2026-12-15 — "зроби в веб додатку телеграм вкладку
   * замовлення").
   */
  describe('getOrders', () => {
    const order = (over: Record<string, unknown> = {}) => ({
      id: 'o1',
      orderNumber: '441835 ',
      clientName: 'STURTZ',
      status: 'IN_PRODUCTION',
      priority: 'NORMAL',
      salePrice: '285745.54',
      plannedShipmentAt: new Date('2026-12-04'),
      items: [{ id: 'i1', qty: '10' }],
      ...over,
    });

    it('refuses without customer-orders:read, before touching the database', async () => {
      await expect(service.getOrders(identity)).rejects.toThrow(/доступу/);
      expect(prisma.runInTenantTransaction).not.toHaveBeenCalled();
    });

    it('trims the stray spaces real order numbers carry and reads the price as a number', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order()]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0]).toMatchObject({ number: '441835', client: 'STURTZ', salePrice: 285745.54 });
    });

    /*
     * Measured on the live book: planned and actual disagree where both
     * exist (441835 — planned 04.12, shipped 15.12). Showing the plan for
     * a shipped order would say a promise was kept when the fact is
     * eleven days later.
     */
    it('prefers the real ship date over the planned one, and says which it is', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order()]);
      tx.shipment.groupBy.mockResolvedValue([{ customerOrderId: 'o1', _min: { shipDate: new Date('2026-12-15') } }]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0]).toMatchObject({ shipDate: '2026-12-15', shipped: true });
    });

    it('falls back to the planned date and marks it as not yet shipped', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order()]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0]).toMatchObject({ shipDate: '2026-12-04', shipped: false });
    });

    it('leaves the date null when neither exists, rather than inventing one', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order({ plannedShipmentAt: null })]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0].shipDate).toBeNull();
    });

    it('counts a unit as done when its labour was confirmed', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order({ items: [{ id: 'i1', qty: '10' }] })]);
      tx.productionOrder.findMany.mockResolvedValue([{ id: 'b1', customerOrderItemId: 'i1' }]);
      tx.finishedGood.groupBy.mockResolvedValue([{ productionOrderId: 'b1', _count: { _all: 7 } }]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0].percentComplete).toBe(70);
    });

    /* 129 of 136 on the real order 441835 — the number the ERP's own plan shows. */
    it('rounds the way the production plan does', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order({ items: [{ id: 'i1', qty: '136' }] })]);
      tx.productionOrder.findMany.mockResolvedValue([{ id: 'b1', customerOrderItemId: 'i1' }]);
      tx.finishedGood.groupBy.mockResolvedValue([{ productionOrderId: 'b1', _count: { _all: 129 } }]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0].percentComplete).toBe(95);
    });

    it('never reports more than 100, even if more units exist than were ordered', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order({ items: [{ id: 'i1', qty: '10' }] })]);
      tx.productionOrder.findMany.mockResolvedValue([{ id: 'b1', customerOrderItemId: 'i1' }]);
      tx.finishedGood.groupBy.mockResolvedValue([{ productionOrderId: 'b1', _count: { _all: 14 } }]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0].percentComplete).toBe(100);
    });

    /*
     * The list is "what ships next", so three things are deliberately
     * absent from it (2026-12-15 — "там не має бути готових замовлень та
     * замовлень з клієнтом тест").
     */
    it('asks the database for neither finished nor cancelled orders', async () => {
      await service.getOrders(orderReader);

      expect(tx.customerOrder.findMany.mock.calls[0][0].where.status).toEqual({ notIn: ['COMPLETED', 'CANCELLED'] });
    });

    it('excludes the scratch TEST client by exact match, so a real "Testa GmbH" is never hidden', async () => {
      await service.getOrders(orderReader);

      expect(tx.customerOrder.findMany.mock.calls[0][0].where.NOT).toEqual({ clientName: { equals: 'TEST', mode: 'insensitive' } });
    });

    it('puts the soonest shipment first and the undated last', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        order({ id: 'late', orderNumber: 'C', plannedShipmentAt: new Date('2027-03-26') }),
        order({ id: 'none', orderNumber: 'D', plannedShipmentAt: null }),
        order({ id: 'soon', orderNumber: 'A', plannedShipmentAt: new Date('2026-12-30') }),
        order({ id: 'mid', orderNumber: 'B', plannedShipmentAt: new Date('2027-02-19') }),
      ]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders.map((o: any) => o.number)).toEqual(['A', 'B', 'C', 'D']);
    });

    /*
     * Sorting on the EFFECTIVE date, not the planned one. 441835 was
     * planned for 04.12 and actually shipped on the 15th — ordering by
     * the plan would file it eleven days from where it belongs.
     */
    it('sorts a shipped order by when it shipped, not when it was planned', async () => {
      tx.customerOrder.findMany.mockResolvedValue([
        order({ id: 'shipped-late', orderNumber: 'SHIPPED', plannedShipmentAt: new Date('2026-12-04') }),
        order({ id: 'planned', orderNumber: 'PLANNED', plannedShipmentAt: new Date('2026-12-10') }),
      ]);
      tx.shipment.groupBy.mockResolvedValue([{ customerOrderId: 'shipped-late', _min: { shipDate: new Date('2026-12-20') } }]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders.map((o: any) => o.number)).toEqual(['PLANNED', 'SHIPPED']);
    });

    it('does not leak the internal sort key to the client', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order()]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0]).not.toHaveProperty('effectiveShipAt');
    });

    it('reports null, not zero, for an order with no lines at all', async () => {
      tx.customerOrder.findMany.mockResolvedValue([order({ items: [] })]);

      const result: any = await service.getOrders(orderReader);

      expect(result.orders[0].percentComplete).toBeNull();
    });
  });

  /*
   * "Додай також можливість відображати у вебдодатку телеграм
   * собівартість складу з списком" (2026-12-19). What the stock is
   * worth is not something every paired user may see, so the permission
   * is the first thing this covers.
   */
  describe('getStockCost', () => {
    const withStock = [
      {
        id: 'p1',
        article: 'A1',
        name: 'U-Blech',
        nameUk: null,
        qty: '10',
        sellPriceEur: '5',
        stockGroup: { id: 'g1', name: 'Короба', position: 0 },
        unit: { name: 'шт' },
        suppliers: [{ price: '4', isDefault: false, supplier: { id: 's1', name: 'Stuertz' } }],
      },
      {
        id: 'p2',
        article: 'A2',
        name: 'Schraube',
        nameUk: null,
        qty: '3',
        sellPriceEur: null,
        stockGroup: null,
        unit: { name: 'шт' },
        suppliers: [],
      },
    ];

    it('refuses a user without reports:valuation', async () => {
      await expect(service.getStockCost(identity)).rejects.toThrow(/доступу/);
    });

    it('groups by stock group and totals each one', async () => {
      tx.product.findMany.mockResolvedValue(withStock);

      const result: any = await service.getStockCost(valuationReader);

      expect(result.totalCost).toBe(50);
      const boxes = result.groups.find((g: any) => g.name === 'Короба');
      expect(boxes).toMatchObject({ itemCount: 1, totalCost: 50 });
    });

    it('groups by supplier when asked, counting each product once', async () => {
      tx.product.findMany.mockResolvedValue(withStock);

      const result: any = await service.getStockCost(valuationReader, 'supplier');

      expect(result.groups.map((g: any) => g.name).sort()).toEqual(['Stuertz', 'Без постачальника']);
      expect(result.totalCost).toBe(50);
    });

    it('lists a product with no price and flags it rather than hiding it', async () => {
      tx.product.findMany.mockResolvedValue(withStock);

      const result: any = await service.getStockCost(valuationReader);
      const ungrouped = result.groups.find((g: any) => g.name === 'Без групи');

      expect(ungrouped).toMatchObject({ missingPriceCount: 1, totalCost: 0 });
      expect(ungrouped.items[0]).toMatchObject({ article: 'A2', missingPrice: true });
    });
  });

  /*
   * "Зроби можливість друкувати пдф оцінку складу в додатку телеграм"
   * (2026-12-27). The sheet goes to the CHAT, not down the response —
   * see `sendStockCostPdf`'s own comment — so what these cover is: the
   * permission still bites, the selection actually narrows the sheet,
   * and a Telegram failure is not reported as a success.
   */
  describe('sendStockCostPdf', () => {
    const withStock = [
      {
        id: 'p1',
        article: 'A1',
        name: 'U-Blech',
        nameUk: null,
        qty: '10',
        sellPriceEur: '5',
        stockGroup: { id: 'g1', name: 'Короба', position: 0 },
        unit: { name: 'шт' },
        suppliers: [{ price: '4', isDefault: false, supplier: { id: 's1', name: 'Stuertz' } }],
      },
      {
        id: 'p2',
        article: 'A2',
        name: 'Schraube',
        nameUk: null,
        qty: '3',
        sellPriceEur: '2',
        stockGroup: { id: 'g2', name: 'Метизи', position: 1 },
        unit: { name: 'шт' },
        suppliers: [],
      },
    ];

    beforeEach(() => {
      tx.product.findMany.mockResolvedValue(withStock);
    });

    it('refuses a user without reports:valuation', async () => {
      await expect(service.sendStockCostPdf(identity, { groupBy: 'group' })).rejects.toThrow(/доступу/);
      expect(botApi.sendDocument).not.toHaveBeenCalled();
    });

    it('sends the whole warehouse to the caller\'s own chat', async () => {
      const result = await service.sendStockCostPdf(valuationReader, { groupBy: 'group' });

      expect(result).toMatchObject({ sent: true, groupCount: 2, itemCount: 2, totalCost: 56 });
      const [chatId, buffer, filename] = botApi.sendDocument.mock.calls[0];
      expect(chatId).toBe(valuationReader.chatId);
      expect(Buffer.isBuffer(buffer)).toBe(true);
      expect(filename).toMatch(/^Собівартість-складу-\d{4}-\d{2}-\d{2}\.pdf$/);
    });

    it('prints only the chosen products, and says on the sheet that it is partial', async () => {
      const result = await service.sendStockCostPdf(valuationReader, { groupBy: 'group', productIds: ['p2'] });

      // One group left, holding one product worth 3 x 2.
      expect(result).toMatchObject({ groupCount: 1, itemCount: 1, totalCost: 6 });
      const view = (mockRenderHtmlToPdf as unknown as jest.Mock).mock.calls.length;
      expect(view).toBeGreaterThan(0);
      // The caption has to admit it is a subset — a smaller total next to
      // no such note reads as the whole warehouse having shrunk.
      expect(botApi.sendDocument.mock.calls[0][3]).toContain('обрані позиції');
    });

    it('rejects a selection that matches nothing rather than sending an empty sheet', async () => {
      await expect(
        service.sendStockCostPdf(valuationReader, { groupBy: 'group', productIds: ['nope'] }),
      ).rejects.toThrow(/Нічого друкувати/);
      expect(botApi.sendDocument).not.toHaveBeenCalled();
    });

    it('reports a Telegram failure instead of claiming the file was sent', async () => {
      botApi.sendDocument.mockResolvedValue(false);

      await expect(service.sendStockCostPdf(valuationReader, { groupBy: 'group' })).rejects.toThrow(/чат/);
    });
  });

  describe('getOrderItems', () => {
    beforeEach(() => {
      tx.customerOrder.findUnique.mockResolvedValue({
        id: 'o1',
        orderNumber: '441835',
        clientName: 'STURTZ',
        status: 'COMPLETED',
        priority: 'NORMAL',
        salePrice: '285745.54',
        plannedShipmentAt: new Date('2026-12-04'),
      });
    });

    it('refuses without the permission', async () => {
      await expect(service.getOrderItems(identity, 'o1')).rejects.toThrow(/доступу/);
    });

    it('returns the assembly id the row opens, not the order-line id', async () => {
      tx.customerOrderItem.findMany.mockResolvedValue([
        { id: 'line-1', qty: '38', assemblyId: 'asm-1', assembly: { id: 'asm-1', name: 'Förderband/VBG', article: '452024', _count: { components: 12 } } },
      ]);
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'photo-1', entityId: 'asm-1' }]);

      const result: any = await service.getOrderItems(orderReader, 'o1');

      expect(result.items[0]).toMatchObject({ id: 'line-1', assemblyId: 'asm-1', article: '452024', qty: 38, componentCount: 12 });
      expect(result.items[0].photoUrl).toBe('https://example.test/photo.jpg');
    });

    /* `Assembly.article` is nullable — a BOM can exist before it is numbered. */
    it('survives an assembly with no article and no photo', async () => {
      tx.customerOrderItem.findMany.mockResolvedValue([
        { id: 'line-1', qty: '1', assemblyId: 'asm-1', assembly: { id: 'asm-1', name: 'Нова рама', article: null, _count: { components: 0 } } },
      ]);

      const result: any = await service.getOrderItems(orderReader, 'o1');

      expect(result.items[0]).toMatchObject({ article: null, photoUrl: null, name: 'Нова рама' });
    });

    it('says so when the order does not exist', async () => {
      tx.customerOrder.findUnique.mockResolvedValue(null);
      await expect(service.getOrderItems(orderReader, 'nope')).rejects.toThrow(/не знайдено/);
    });

    /*
     * "Коли відкриваємо замовлення щоб було зрозуміло що ці вироби входять
     * до замовлення" (2026-12-16). The screen leads with the same card the
     * list draws, which only works if this endpoint carries the same
     * fields — a missing one renders as an em-dash, i.e. as "this order
     * has no ship date" rather than as a bug.
     */
    it('carries the whole summary, not just the number', async () => {
      tx.customerOrderItem.findMany.mockResolvedValue([
        { id: 'line-1', qty: '38', assemblyId: 'asm-1', assembly: { id: 'asm-1', name: 'Förderband', article: '452024', _count: { components: 12 } } },
      ]);

      const result: any = await service.getOrderItems(orderReader, 'o1');

      expect(result).toMatchObject({
        number: '441835',
        client: 'STURTZ',
        priority: 'NORMAL',
        salePrice: 285745.54,
        shipDate: '2026-12-04',
        shipped: false,
        itemCount: 1,
      });
    });

    it('prefers the real shipment date over the plan, exactly as the list does', async () => {
      tx.customerOrderItem.findMany.mockResolvedValue([
        { id: 'line-1', qty: '1', assemblyId: 'asm-1', assembly: { id: 'asm-1', name: 'Рама', article: null, _count: { components: 0 } } },
      ]);
      // 441835 really did ship eleven days after it was planned to.
      tx.shipment.aggregate.mockResolvedValue({ _min: { shipDate: new Date('2026-12-15') } });

      const result: any = await service.getOrderItems(orderReader, 'o1');

      expect(result.shipDate).toBe('2026-12-15');
      expect(result.shipped).toBe(true);
    });

    it('does not leak the list-only sort key', async () => {
      const result: any = await service.getOrderItems(orderReader, 'o1');

      expect(result).not.toHaveProperty('effectiveShipAt');
    });
  });

  /**
   * "в боті телеграм я задаю питання які короба в нас є ... а він не знає"
   * (2026-12-14). The catalogue calls them "U-Blech"; nobody had written
   * down that the shop floor says "короб", so the search matched nothing
   * and the assistant truthfully reported it found nothing.
   */
  describe('search by shop-floor names', () => {
    it('matches the aliases field, not only article/name/nameUk', async () => {
      await service.search(identity as never, 'короб', undefined);

      const where = tx.product.count.mock.calls[0][0].where;
      const fields = where.OR.map((clause: Record<string, unknown>) => Object.keys(clause)[0]);
      expect(fields).toEqual(['article', 'name', 'nameUk', 'aliases']);
      expect(where.OR.at(-1)).toEqual({ aliases: { contains: 'короб', mode: 'insensitive' } });
    });

    it('returns aliases and purpose on each row, so the assistant can say what it matched on', async () => {
      tx.product.count.mockResolvedValue(1);
      tx.product.findMany.mockResolvedValue([
        {
          id: 'p1',
          article: '281655',
          name: 'U-Blech; 3x98x173x3661',
          nameUk: 'U-подібний лист',
          aliases: 'короб',
          purpose: 'бокова стінка конвеєра',
          qty: 600,
          unit: { name: 'шт' },
          _count: { suppliers: 1 },
          weightPerUnitKg: null,
          germanPriceExclVat: null,
          germanPriceInclVat: null,
          localPriceExclVat: null,
          localPriceInclVat: null,
          sellPriceEur: null,
        },
      ]);

      const result = await service.search(identity as never, 'короб', undefined);

      expect(result.items[0]).toMatchObject({ aliases: 'короб', purpose: 'бокова стінка конвеєра', stockQty: 600 });
    });
  });

  describe('getCategories', () => {
    it('maps _count.products to a plain productCount', async () => {
      tx.sourcingCategory.findMany.mockResolvedValue([{ id: 'cat1', code: 'A', name: 'А. Метизи', _count: { products: 112 } }]);
      const result = await service.getCategories(identity as any);
      expect(result).toEqual([{ id: 'cat1', code: 'A', name: 'А. Метизи', productCount: 112 }]);
    });
  });

  describe('getCategoryProducts', () => {
    it('includes the search term in the where clause and reports hasMore from the total', async () => {
      tx.product.count.mockResolvedValue(45);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: '0013', name: 'Шуруповерт', germanPriceExclVat: 10, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: 15, weightPerUnitKg: 1.5, _count: { suppliers: 2 } },
      ]);

      const result = await service.getCategoryProducts(identity as any, 'cat1', 'шуруп', 0);

      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ sourcingCategoryId: 'cat1', OR: expect.any(Array) }) });
      expect(result.total).toBe(45);
      expect(result.hasMore).toBe(true);
      expect(result.items[0]).toMatchObject({ id: 'p1', article: '0013', supplierCount: 2, weightKg: 1.5 });
      expect(result.items[0].prices).toEqual([
        { field: 'germanPriceExclVat', icon: '🇩🇪', label: 'DE без ПДВ', value: 10 },
        { field: 'sellPriceEur', icon: '💰', label: 'Наша собівартість', value: 15 },
      ]);
    });

    // "до кожного товару ще додати вагу" (2026-11-11)
    it('is null when the product has no weight set', async () => {
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: '0013', name: 'Шуруповерт', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, weightPerUnitKg: null, _count: { suppliers: 0 } },
      ]);
      const result = await service.getCategoryProducts(identity as any, 'cat1', undefined, 0);
      expect(result.items[0].weightKg).toBeNull();
    });

    /**
     * 339 of the live catalogue's 398 names are Latin-only German, so a
     * Ukrainian query used to match nothing for 85% of it. The guard that
     * matters is that nameUk is IN the OR — drop it and the regression is
     * invisible everywhere else, because every other fixture is matched by
     * article.
     */
    it('searches the stored Ukrainian name and the shop-floor aliases as well as the article and the German name', async () => {
      await service.getCategoryProducts(identity as any, 'cat1', 'болт', 0);

      const { OR } = tx.product.count.mock.calls[0][0].where;
      // `aliases` joined the list on 2026-12-14 for the same class of miss
      // as nameUk: the catalogue says "U-Blech", the shop floor says
      // "короб", and a query for the spoken word found nothing.
      expect(OR).toEqual([
        { article: { contains: 'болт', mode: 'insensitive' } },
        { name: { contains: 'болт', mode: 'insensitive' } },
        { nameUk: { contains: 'болт', mode: 'insensitive' } },
        { aliases: { contains: 'болт', mode: 'insensitive' } },
      ]);
    });

    it('returns the stored nameUk on the row, so a list needs no translate request', async () => {
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: '0013', name: 'Sechskantschraube_M12', nameUk: 'Болт шестигранний M12', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, weightPerUnitKg: null, _count: { suppliers: 0 } },
      ]);

      const result = await service.getCategoryProducts(identity as any, 'cat1', undefined, 0);

      expect(result.items[0].nameUk).toBe('Болт шестигранний M12');
    });

    it('the "all" sentinel id browses every category\'s products, not just one (2026-11-10 — "категорія всі")', async () => {
      await service.getCategoryProducts(identity as any, 'all', undefined, 0);
      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ sourcingCategoryId: { not: null } }) });
    });

    // "фільтри в списку товарів — лише без жодного постачальника / лише без ціни" (2026-11-10)
    it('filter=noSupplier adds a suppliers:{none:{}} clause', async () => {
      await service.getCategoryProducts(identity as any, 'cat1', undefined, 0, 'noSupplier');
      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ suppliers: { none: {} } }) });
    });

    it('filter=noPrice adds a sellPriceEur:null clause', async () => {
      await service.getCategoryProducts(identity as any, 'cat1', undefined, 0, 'noPrice');
      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ sellPriceEur: null }) });
    });

    it('an unrecognized filter value is ignored (no extra clause)', async () => {
      await service.getCategoryProducts(identity as any, 'cat1', undefined, 0, 'bogus');
      const where = tx.product.count.mock.calls[0][0].where;
      expect(where).not.toHaveProperty('suppliers');
      expect(where).not.toHaveProperty('sellPriceEur');
    });
  });

  describe('getProductDetail', () => {
    it('throws SOURCING_PRODUCT_NOT_FOUND when the product does not exist', async () => {
      tx.product.findUnique.mockResolvedValue(null);
      await expect(service.getProductDetail(identity as any, 'missing')).rejects.toMatchObject({ response: { code: 'SOURCING_PRODUCT_NOT_FOUND' } });
    });

    it('assembles prices, real supplier prices, and category candidate suppliers', async () => {
      tx.product.findUnique.mockResolvedValue({
        id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: 'cat1',
        germanPriceExclVat: 10, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: 15, weightPerUnitKg: 0.35,
      });
      tx.productSupplier.findMany.mockResolvedValue([{ price: 12, supplierOfferedPrice: 11, supplier: { id: 's1', name: 'ARGIP' } }]);
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'file1' }]);
      tx.sourcingCandidateSupplier.findMany.mockResolvedValue([{ id: 'cand1', name: 'НовийПостач', region: null, location: null, phone: null, email: null, website: null, whatTheyDo: null, outreach: { status: 'CONTACTED' } }]);
      tx.sourcingCategory.findUnique.mockResolvedValue({ id: 'cat1', name: 'А. Метизи', rfqTemplate: 'Доброго дня!' });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.realSuppliers).toEqual([{ id: 's1', name: 'ARGIP', ourPrice: 12, supplierOfferedPrice: 11, pendingProposal: null }]);
      expect(result.candidateSuppliers[0]).toMatchObject({ id: 'cand1', status: 'CONTACTED', statusLabel: '✉️ Написали' });
      expect(result.category).toEqual({ id: 'cat1', name: 'А. Метизи', rfqTemplate: 'Доброго дня!' });
      expect(result.photoUrls).toEqual(['https://example.test/photo.jpg']);
      expect(result.modelUrl).toBeNull();
      expect(result.weightKg).toBe(0.35);
    });

    /**
     * "щоб також писало у кожній деталі кількість яка є на складі"
     * (2026-12-11). `Product.qty` is the running total over every
     * warehouse; what is RESERVED comes from the stock rows, because a
     * full shelf with every piece held for an order is not stock anyone
     * can take, and this card is where somebody decides whether to buy.
     */
    it('reports what is on the shelf, what is held, and in which unit', async () => {
      tx.product.findUnique.mockResolvedValue({
        id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null,
        germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null,
        qty: 42, unit: { name: 'шт' },
      });
      tx.warehouseStock.aggregate.mockResolvedValue({ _sum: { reservedQty: 12 } });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.stockQty).toBe(42);
      expect(result.reservedQty).toBe(12);
      expect(result.unit).toBe('шт');
    });

    /** No stock rows at all must read as a plain zero — "немає на складі" is a fact, not missing data. */
    it('reports zero rather than null when a product has never been stocked', async () => {
      tx.product.findUnique.mockResolvedValue({
        id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null,
        germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null,
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.stockQty).toBe(0);
      expect(result.reservedQty).toBe(0);
      expect(result.unit).toBeNull();
    });

    it('returns every uploaded photo (not just the newest), newest first', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'file-new' }, { id: 'file-old' }]);
      filesService.getDownloadUrl.mockImplementation((_actor: unknown, fileAssetId: string) =>
        Promise.resolve({ downloadUrl: `https://example.test/${fileAssetId}.jpg` }),
      );

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.photoUrls).toEqual(['https://example.test/file-new.jpg', 'https://example.test/file-old.jpg']);
    });

    it('resolves a 3D model URL when the product has a usable PRODUCT_DOCUMENT .glb (optimized variant preferred)', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      filesService.listForEntities.mockResolvedValue({
        p1: [{ id: 'f1', originalName: 'part.glb', downloadUrl: 'https://example.test/part.glb', optimizedDownloadUrl: 'https://example.test/part-optimized.glb' }],
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(filesService.listForEntities).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', companyId: 'c1' }), 'Product', ['p1'], ['PRODUCT_DOCUMENT']);
      expect(result.modelUrl).toBe('https://example.test/part-optimized.glb');
    });

    /**
     * "суть не в тому а в тому що на сайті розпізнає у деталі 3д а тут ні"
     * (2026-12-08) — the whole explanation, and it was never about the
     * explorer. The main ERP shows a 3D button per FILE, so the user opens
     * the STEP-derived model by hand; the Mini App picks one file for them,
     * newest-first, and a .glb exported straight out of CAD and uploaded
     * later won. Measured on this company's own files: that .glb names
     * none of its 130 parts ("Твердое тело1"), while the GLB our converter
     * writes from the same виріб's STEP names all 227. `files` arrives
     * newest-first, so the STEP file here is deliberately the OLDER one.
     */
    it('prefers a STEP-derived model over a directly-uploaded .glb, whichever was uploaded later', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      filesService.listForEntities.mockResolvedValue({
        p1: [
          { id: 'f-newer', originalName: 'part.glb', downloadUrl: 'https://example.test/uploaded.glb', optimizedDownloadUrl: 'https://example.test/uploaded-optimized.glb' },
          { id: 'f-older', originalName: 'part.STEP', downloadUrl: 'https://example.test/part.step', convertedDownloadUrl: 'https://example.test/from-step.glb' },
        ],
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.modelUrl).toBe('https://example.test/from-step.glb');
      // The .glb that lost is a model, not a document — it must not
      // reappear in the documents list either way (nor the STEP itself).
      expect(result.documents).toEqual([]);
    });

    /**
     * AR (2026-12-09) gets the de-instanced variant, never the ordinary
     * optimized one. `optimizedDownloadUrl` carries EXT_mesh_gpu_instancing,
     * which model-viewer's USDZ exporter flattens to ONE copy of each
     * repeated part — iOS Quick Look would show an assembly missing every
     * duplicate bolt (the 2026-10-10 "440158 відображається в ар
     * неправильно" finding; see GlbOptimizationService).
     */
    it('serves the de-instanced variant for AR and the optimized one for the viewer', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      filesService.listForEntities.mockResolvedValue({
        p1: [{
          id: 'f1',
          originalName: 'part.glb',
          downloadUrl: 'https://example.test/part.glb',
          optimizedDownloadUrl: 'https://example.test/part-optimized.glb',
          arOptimizedDownloadUrl: 'https://example.test/part-ar.glb',
        }],
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.modelUrl).toBe('https://example.test/part-optimized.glb');
      expect(result.arModelUrl).toBe('https://example.test/part-ar.glb');
    });

    it('falls back to the ordinary model for AR when no de-instanced variant was generated', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      filesService.listForEntities.mockResolvedValue({
        p1: [{ id: 'f1', originalName: 'part.glb', downloadUrl: 'https://example.test/part.glb' }],
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.arModelUrl).toBe('https://example.test/part.glb');
    });

    it('pulls in PDF/DXF documents (2026-11-10 — "щоб у картку товару підтягувався пдф файл і dxf") without listing the model file again as a document', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      filesService.listForEntities.mockResolvedValue({
        p1: [
          { id: 'f1', originalName: 'part.glb', downloadUrl: 'https://example.test/part.glb' },
          { id: 'f2', originalName: 'drawing.pdf', downloadUrl: 'https://example.test/drawing.pdf' },
          { id: 'f3', originalName: 'part.dxf', downloadUrl: 'https://example.test/part.dxf' },
          { id: 'f4', originalName: 'readme.txt', downloadUrl: 'https://example.test/readme.txt' },
        ],
      });

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(result.modelUrl).toBe('https://example.test/part.glb');
      expect(result.documents).toEqual([
        { id: 'f2', name: 'drawing.pdf', url: 'https://example.test/drawing.pdf' },
        { id: 'f3', name: 'part.dxf', url: 'https://example.test/part.dxf' },
      ]);
    });

    // "в описі також має писати до якого виробу специфікації він належить"
    // (2026-11-10)
    it('lists every виріб (Assembly) this product is a direct component of, deduped, with photo', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      tx.assemblyComponent.findMany.mockResolvedValue([
        { assembly: { id: 'asm1', name: 'Моноблок А', article: 'M-A' } },
        { assembly: { id: 'asm1', name: 'Моноблок А', article: 'M-A' } }, // same assembly twice (e.g. two BOM lines) — must not duplicate
        { assembly: { id: 'asm2', name: 'Моноблок Б', article: null } },
      ]);
      tx.fileAsset.findMany.mockImplementation(({ where }: any) =>
        Promise.resolve(where.entityType === 'Assembly' && where.entityId?.in?.includes('asm1') ? [{ id: 'photo1', entityId: 'asm1' }] : []),
      );

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(tx.assemblyComponent.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { productId: 'p1', componentType: 'PRODUCT', assembly: { deletedAt: null } } }),
      );
      expect(result.usedInAssemblies).toEqual([
        { id: 'asm1', name: 'Моноблок А', article: 'M-A', photoUrl: 'https://example.test/photo.jpg' },
        { id: 'asm2', name: 'Моноблок Б', article: null, photoUrl: null },
      ]);
    });

    // "нотатки до товару/постачальника... видимий усій команді" (2026-11-10)
    it('includes the team-shared note when one exists, null otherwise', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      tx.sourcingNote.findMany.mockResolvedValue([{ entityId: 'p1', note: 'Перевірити зразок перед замовленням', updatedAt: new Date() }]);

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(tx.sourcingNote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { entityType: 'Product', entityId: { in: ['p1'] } } }),
      );
      expect(result.note).toBe('Перевірити зразок перед замовленням');
    });

    // "правка ціни щоб було тільки через підтвердження в основній erp" (2026-11-10)
    it('attaches the pending price proposal (if any) onto its own real supplier', async () => {
      tx.product.findUnique.mockResolvedValue({ id: 'p1', article: '0013', name: 'Шуруповерт', sourcingCategoryId: null, germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null });
      tx.productSupplier.findMany.mockResolvedValue([{ price: 12, supplierOfferedPrice: null, supplier: { id: 's1', name: 'ARGIP' } }]);
      tx.sourcingPriceProposal.findMany.mockResolvedValue([{ supplierId: 's1', proposedPriceEur: 14.5, note: 'подешевшало' }]);

      const result = await service.getProductDetail(identity as any, 'p1');

      expect(tx.sourcingPriceProposal.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { productId: 'p1', status: 'PENDING' } }),
      );
      expect(result.realSuppliers[0].pendingProposal).toEqual({ proposedPriceEur: 14.5, note: 'подешевшало' });
    });
  });

  describe('getAssemblies (2026-11-10 — "пошук товарів не по категоріям а по виробах")', () => {
    it('maps _count.components to a plain componentCount, with no photo', async () => {
      tx.assembly.findMany.mockResolvedValue([{ id: 'asm1', name: 'Моноблок А', article: 'M-A', _count: { components: 7 } }]);
      const result = await service.getAssemblies(identity as any);
      expect(result).toEqual([{ id: 'asm1', name: 'Моноблок А', article: 'M-A', componentCount: 7, photoUrl: null }]);
    });

    it('includes a photoUrl when the assembly has an ASSEMBLY_PHOTO (2026-11-10 — "у списку виробів також має бути фото виробу")', async () => {
      tx.assembly.findMany.mockResolvedValue([{ id: 'asm1', name: 'Моноблок А', article: 'M-A', _count: { components: 7 } }]);
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'file1', entityId: 'asm1' }]);
      const result = await service.getAssemblies(identity as any);
      expect(tx.fileAsset.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ entityType: 'Assembly', domain: 'ASSEMBLY_PHOTO' }) }));
      expect(result[0].photoUrl).toBe('https://example.test/photo.jpg');
    });

    it('orders by component count descending — "список виробів має бути сортований по кількості компонентів від більшої кількості до меншої" (2026-11-25)', async () => {
      await service.getAssemblies(identity as any);
      expect(tx.assembly.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { components: { _count: 'desc' } } }));
    });
  });

  describe('getAssembly (2026-11-25 — "вгорі фото виробу артикул назва")', () => {
    it('returns a single assembly by id with its photo and componentCount', async () => {
      tx.assembly.findUnique.mockResolvedValue({ id: 'asm1', name: 'Моноблок А', article: 'M-A', deletedAt: null, _count: { components: 7 } });
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'file1', entityId: 'asm1' }]);

      const result = await service.getAssembly(identity as any, 'asm1');

      expect(tx.assembly.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'asm1' } }));
      expect(result).toEqual({ id: 'asm1', name: 'Моноблок А', article: 'M-A', componentCount: 7, photoUrl: 'https://example.test/photo.jpg', modelUrl: null, arModelUrl: null });
    });

    it('resolves a 3D model URL when the assembly has a usable ASSEMBLY_DOCUMENT .glb — "також щоб можна було відкрити фото виробу та 3д модель" (2026-11-25)', async () => {
      tx.assembly.findUnique.mockResolvedValue({ id: 'asm1', name: 'Моноблок А', article: 'M-A', deletedAt: null, _count: { components: 7 } });
      filesService.listForEntities.mockResolvedValue({
        asm1: [{ id: 'f1', originalName: 'part.glb', downloadUrl: 'https://example.test/part.glb', optimizedDownloadUrl: 'https://example.test/part-optimized.glb' }],
      });

      const result = await service.getAssembly(identity as any, 'asm1');

      expect(filesService.listForEntities).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1', companyId: 'c1' }), 'Assembly', ['asm1'], ['ASSEMBLY_DOCUMENT']);
      expect(result.modelUrl).toBe('https://example.test/part-optimized.glb');
    });

    it('throws SOURCING_ASSEMBLY_NOT_FOUND for a missing or soft-deleted assembly', async () => {
      tx.assembly.findUnique.mockResolvedValue(null);
      await expect(service.getAssembly(identity as any, 'missing')).rejects.toMatchObject({ response: { code: 'SOURCING_ASSEMBLY_NOT_FOUND' } });

      tx.assembly.findUnique.mockResolvedValue({ id: 'asm1', name: 'X', article: null, deletedAt: new Date(), _count: { components: 0 } });
      await expect(service.getAssembly(identity as any, 'asm1')).rejects.toMatchObject({ response: { code: 'SOURCING_ASSEMBLY_NOT_FOUND' } });
    });
  });

  describe('getAssemblyProducts', () => {
    it('collects direct PRODUCT lines', async () => {
      tx.assemblyComponent.findMany.mockResolvedValue([
        { componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null },
        { componentType: 'PRODUCT', productId: 'p2', subAssemblyId: null },
      ]);
      tx.product.count.mockResolvedValue(2);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Деталь 1', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, _count: { suppliers: 0 } },
        { id: 'p2', article: 'A2', name: 'Деталь 2', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, _count: { suppliers: 0 } },
      ]);

      const result = await service.getAssemblyProducts(identity as any, 'asm1', undefined, 0);

      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ id: { in: expect.arrayContaining(['p1', 'p2']) } }) });
      expect(result.items).toHaveLength(2);
    });

    it('filter=noSupplier/noPrice composes with the flattened id list', async () => {
      tx.assemblyComponent.findMany.mockResolvedValue([{ componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null }]);
      await service.getAssemblyProducts(identity as any, 'asm1', undefined, 0, 'noSupplier');
      expect(tx.product.count).toHaveBeenCalledWith({ where: expect.objectContaining({ suppliers: { none: {} } }) });
    });

    // "flattenAssemblyProductIds" batches by LEVEL (2026-11-11): one query
    // per depth, each `where.assemblyId` an `{ in: [...] }` of every
    // assembly id at that level — not one query per node.
    it('recurses through ASSEMBLY lines to collect sub-assembly products too, batching one query per BOM depth', async () => {
      tx.assemblyComponent.findMany.mockImplementation(({ where }: { where: { assemblyId: { in: string[] } } }) => {
        if (where.assemblyId.in.includes('parent')) {
          return Promise.resolve([
            { componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null },
            { componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'child' },
          ]);
        }
        if (where.assemblyId.in.includes('child')) {
          return Promise.resolve([{ componentType: 'PRODUCT', productId: 'p2', subAssemblyId: null }]);
        }
        return Promise.resolve([]);
      });
      tx.product.count.mockResolvedValue(2);
      tx.product.findMany.mockResolvedValue([]);

      await service.getAssemblyProducts(identity as any, 'parent', undefined, 0);

      expect(tx.assemblyComponent.findMany).toHaveBeenCalledTimes(2); // level 0 (parent) → level 1 (child); child has no sub-assembly, so the walk stops there
      const where = tx.product.count.mock.calls[0][0].where;
      expect(where.id.in).toEqual(expect.arrayContaining(['p1', 'p2']));
      expect(where.id.in).toHaveLength(2);
    });

    it('a circular BOM does not loop forever — same cycle-guard shape as AssembliesService#flattenRequirements', async () => {
      tx.assemblyComponent.findMany.mockImplementation(({ where }: { where: { assemblyId: { in: string[] } } }) => {
        if (where.assemblyId.in.includes('a')) return Promise.resolve([{ componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'b' }]);
        if (where.assemblyId.in.includes('b')) return Promise.resolve([{ componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'a' }]);
        return Promise.resolve([]);
      });

      await expect(service.getAssemblyProducts(identity as any, 'a', undefined, 0)).resolves.toBeDefined();
    });

    it('returns an empty page without querying products when the assembly has none', async () => {
      tx.assemblyComponent.findMany.mockResolvedValue([]);
      const result = await service.getAssemblyProducts(identity as any, 'asm1', undefined, 0);
      expect(result).toEqual({ items: [], total: 0, page: 0, pageSize: 30, hasMore: false });
      expect(tx.product.count).not.toHaveBeenCalled();
    });

    // "бажано щоб ще писало кількість деталей яка входить до цього виробу" (2026-11-25)
    it('reports qtyInAssembly: a direct PRODUCT line uses its own qtyPerUnit, and a line inside a sub-assembly multiplies through the parent sub-assembly line\'s own qtyPerUnit', async () => {
      tx.assemblyComponent.findMany.mockImplementation(({ where }: { where: { assemblyId: { in: string[] } } }) => {
        if (where.assemblyId.in.includes('parent')) {
          return Promise.resolve([
            { componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, assemblyId: 'parent', qtyPerUnit: 3 },
            { componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'child', assemblyId: 'parent', qtyPerUnit: 2 },
          ]);
        }
        if (where.assemblyId.in.includes('child')) {
          return Promise.resolve([{ componentType: 'PRODUCT', productId: 'p2', subAssemblyId: null, assemblyId: 'child', qtyPerUnit: 5 }]);
        }
        return Promise.resolve([]);
      });
      tx.product.count.mockResolvedValue(2);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Деталь 1', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, _count: { suppliers: 0 } },
        { id: 'p2', article: 'A2', name: 'Деталь 2', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, _count: { suppliers: 0 } },
      ]);

      const result = await service.getAssemblyProducts(identity as any, 'parent', undefined, 0);

      expect(result.items.find((i) => i.id === 'p1')?.qtyInAssembly).toBe(3); // direct line, own qtyPerUnit
      expect(result.items.find((i) => i.id === 'p2')?.qtyInAssembly).toBe(10); // 2 (sub-assembly line) * 5 (its own line inside child)
    });

    it('sums qtyInAssembly across two sibling lines pointing at the same sub-assembly, at the same BOM depth', async () => {
      tx.assemblyComponent.findMany.mockImplementation(({ where }: { where: { assemblyId: { in: string[] } } }) => {
        if (where.assemblyId.in.includes('parent')) {
          return Promise.resolve([
            { componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'shared', assemblyId: 'parent', qtyPerUnit: 1 },
            { componentType: 'ASSEMBLY', productId: null, subAssemblyId: 'shared', assemblyId: 'parent', qtyPerUnit: 4 },
          ]);
        }
        if (where.assemblyId.in.includes('shared')) {
          return Promise.resolve([{ componentType: 'PRODUCT', productId: 'p1', subAssemblyId: null, assemblyId: 'shared', qtyPerUnit: 2 }]);
        }
        return Promise.resolve([]);
      });
      tx.product.count.mockResolvedValue(1);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Деталь 1', germanPriceExclVat: null, germanPriceInclVat: null, localPriceExclVat: null, localPriceInclVat: null, sellPriceEur: null, _count: { suppliers: 0 } },
      ]);

      const result = await service.getAssemblyProducts(identity as any, 'parent', undefined, 0);

      expect(result.items.find((i) => i.id === 'p1')?.qtyInAssembly).toBe(10); // (1 + 4) combined multiplier into `shared` * 2 inside it
    });
  });

  describe('getSuppliers (paginated by supplier, 2026-11-11)', () => {
    beforeEach(() => {
      tx.supplier.findMany.mockResolvedValue([{ id: 's1', name: 'ARGIP', phone: null, email: null }]);
      tx.supplier.count.mockResolvedValue(1);
    });

    it('groups multiple linked products under the same supplier', async () => {
      tx.productSupplier.findMany.mockResolvedValue([
        { supplierId: 's1', price: 10, supplierOfferedPrice: null, product: { id: 'p1', article: 'A1', name: 'Товар 1' } },
        { supplierId: 's1', price: 20, supplierOfferedPrice: null, product: { id: 'p2', article: 'A2', name: 'Товар 2' } },
      ]);
      const result = await service.getSuppliers(identity as any);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].products).toHaveLength(2);
    });

    it('paginates by supplier, reporting hasMore from the total', async () => {
      tx.supplier.count.mockResolvedValue(45);
      const result = await service.getSuppliers(identity as any, 0);
      expect(tx.supplier.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 0, take: 30 }));
      expect(result.total).toBe(45);
      expect(result.hasMore).toBe(true);
    });

    it('returns an empty page without querying product links when no supplier matches', async () => {
      tx.supplier.findMany.mockResolvedValue([]);
      tx.supplier.count.mockResolvedValue(0);
      const result = await service.getSuppliers(identity as any);
      expect(result).toEqual({ items: [], total: 0, page: 0, pageSize: 30, hasMore: false });
      expect(tx.productSupplier.findMany).not.toHaveBeenCalled();
    });

    // "цей повний список товарів який відкриваємо у постачальника має бути
    // з фото" (2026-11-10)
    it('attaches a thumbnail photoUrl per product, null when none uploaded', async () => {
      tx.productSupplier.findMany.mockResolvedValue([
        { supplierId: 's1', price: 10, supplierOfferedPrice: null, product: { id: 'p1', article: 'A1', name: 'Товар 1' } },
        { supplierId: 's1', price: 20, supplierOfferedPrice: null, product: { id: 'p2', article: 'A2', name: 'Товар 2' } },
      ]);
      tx.fileAsset.findMany.mockResolvedValue([{ id: 'photo1', entityId: 'p1' }]);

      const result = await service.getSuppliers(identity as any);

      const [p1, p2] = result.items[0].products;
      expect(p1.photoUrl).toBe('https://example.test/photo.jpg');
      expect(p2.photoUrl).toBeNull();
    });

    it('includes the team-shared note on the supplier, null when none exists', async () => {
      tx.productSupplier.findMany.mockResolvedValue([
        { supplierId: 's1', price: 10, supplierOfferedPrice: null, product: { id: 'p1', article: 'A1', name: 'Товар 1' } },
      ]);
      tx.sourcingNote.findMany.mockResolvedValue([{ entityId: 's1', note: 'Повільна доставка', updatedAt: new Date() }]);

      const result = await service.getSuppliers(identity as any);

      expect(tx.sourcingNote.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { entityType: 'Supplier', entityId: { in: ['s1'] } } }),
      );
      expect(result.items[0].note).toBe('Повільна доставка');
    });

    // "правка ціни щоб було тільки через підтвердження в основній erp"
    // (2026-11-10) — SupplierSheet's own product rows need this too
    // (2026-11-11), not just ProductSheet's.
    it('attaches a pending price proposal onto its own (supplier, product) pair', async () => {
      tx.productSupplier.findMany.mockResolvedValue([
        { supplierId: 's1', price: 10, supplierOfferedPrice: null, product: { id: 'p1', article: 'A1', name: 'Товар 1' } },
      ]);
      tx.sourcingPriceProposal.findMany.mockResolvedValue([{ supplierId: 's1', productId: 'p1', proposedPriceEur: 12.5, note: null }]);

      const result = await service.getSuppliers(identity as any);

      expect(result.items[0].products[0].pendingProposal).toEqual({ proposedPriceEur: 12.5, note: null });
    });
  });

  describe('getCandidates', () => {
    it('passes the categoryId filter through to the query', async () => {
      await service.getCandidates(identity as any, 'cat1', undefined);
      expect(tx.sourcingCandidateSupplier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ categoryId: 'cat1' }) }),
      );
    });
  });

  describe('createCandidate (2026-11-10 — "має бути можливість додавати можливих постачальників")', () => {
    it('refuses a non-admin, without touching the database', async () => {
      await expect(
        service.createCandidate({ ...identity, isAdmin: false } as any, { categoryId: 'cat1', name: 'Новий' } as any),
      ).rejects.toMatchObject({ response: { code: 'SOURCING_CANDIDATE_CREATE_FORBIDDEN' } });
      expect(tx.sourcingCandidateSupplier.create).not.toHaveBeenCalled();
    });

    it('an admin creates the candidate plus its NOT_CONTACTED outreach row', async () => {
      tx.sourcingCandidateSupplier.create.mockResolvedValue({ id: 'cand1' });
      const result = await service.createCandidate({ ...identity, isAdmin: true } as any, {
        categoryId: 'cat1',
        name: 'Новий Постач',
        phone: '+380501112233',
      } as any);

      expect(tx.sourcingCandidateSupplier.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ categoryId: 'cat1', name: 'Новий Постач', phone: '+380501112233', source: 'user_added' }) }),
      );
      expect(tx.sourcingOutreach.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ candidateSupplierId: 'cand1', status: 'NOT_CONTACTED' }) }),
      );
      expect(result).toEqual({ id: 'cand1' });
    });
  });

  describe('createPriceProposal (2026-11-10 — "правка ціни щоб було тільки через підтвердження в основній erp")', () => {
    it('refuses a non-admin, without touching the database', async () => {
      await expect(
        service.createPriceProposal({ ...identity, isAdmin: false } as any, 'p1', 's1', 14.5, undefined),
      ).rejects.toMatchObject({ response: { code: 'SOURCING_PRICE_PROPOSAL_FORBIDDEN' } });
      expect(tx.sourcingPriceProposal.create).not.toHaveBeenCalled();
    });

    it('an admin creates a PENDING proposal — never touches ProductSupplier.price', async () => {
      tx.sourcingPriceProposal.create.mockResolvedValue({ id: 'prop1', status: 'PENDING' });

      const result = await service.createPriceProposal({ ...identity, isAdmin: true } as any, 'p1', 's1', 14.5, 'подешевшало');

      expect(tx.sourcingPriceProposal.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ productId: 'p1', supplierId: 's1', proposedPriceEur: 14.5, note: 'подешевшало', proposedByUserId: 'u1' }) }),
      );
      expect(tx.productSupplier.update).not.toHaveBeenCalled();
      expect(result).toEqual({ id: 'prop1', status: 'PENDING' });
    });
  });

  describe('updateOutreach', () => {
    it('a status change stamps contactedByUserId/contactedAt', async () => {
      await service.updateOutreach(identity as any, 'cand1', { status: 'CONTACTED' } as any);
      const call = tx.sourcingOutreach.update.mock.calls[0][0];
      expect(call.data).toMatchObject({ status: 'CONTACTED', contactedByUserId: 'u1' });
      expect(call.data.contactedAt).toBeInstanceOf(Date);
    });

    it('a note-only update does NOT stamp contactedByUserId/contactedAt', async () => {
      await service.updateOutreach(identity as any, 'cand1', { note: 'подзвонили, думають' } as any);
      const call = tx.sourcingOutreach.update.mock.calls[0][0];
      expect(call.data).toEqual({ lastNote: 'подзвонили, думають' });
    });

    it('a quoted price with no explicit status auto-sets QUOTE_RECEIVED, mirroring the bot', async () => {
      await service.updateOutreach(identity as any, 'cand1', { quotedPriceEur: 150.5 } as any);
      const call = tx.sourcingOutreach.update.mock.calls[0][0];
      expect(call.data).toMatchObject({ quotedPriceEur: 150.5, status: 'QUOTE_RECEIVED' });
    });

    it('an explicit status wins over the quote auto-status', async () => {
      await service.updateOutreach(identity as any, 'cand1', { status: 'WON', quotedPriceEur: 150.5 } as any);
      const call = tx.sourcingOutreach.update.mock.calls[0][0];
      expect(call.data.status).toBe('WON');
    });
  });

  describe('getStatusOverview', () => {
    it('counts candidates per status, defaulting missing outreach to NOT_CONTACTED', async () => {
      tx.sourcingCandidateSupplier.findMany.mockResolvedValue([
        { id: 'c1', name: 'A', category: { name: 'Cat' }, outreach: { status: 'CONTACTED' } },
        { id: 'c2', name: 'B', category: { name: 'Cat' }, outreach: null },
      ]);
      const result = await service.getStatusOverview(identity as any);
      expect(result.counts.CONTACTED).toBe(1);
      expect(result.counts.NOT_CONTACTED).toBe(1);
      expect(result.items).toHaveLength(2);
    });
  });

  describe('translateName (2026-11-10 — "додай можливість перекладу назв товарів на українську")', () => {
    it('uses the platform/company Gemini key and returns the translated text', async () => {
      const result = await service.translateName(identity as any, 'Rillenkugellager-6205-2RS');

      expect(aiSettingsService.getProvider).toHaveBeenCalledWith('c1');
      expect(aiSettingsService.getEffectiveApiKey).toHaveBeenCalledWith('c1');
      expect(geminiAdapter.generateContent).toHaveBeenCalledWith(
        [{ role: 'user', parts: [{ text: expect.stringContaining('Rillenkugellager-6205-2RS') }] }],
        'test-gemini-key',
      );
      expect(result).toEqual({ translated: 'Перекладена назва' });
    });

    // "переклад не працює" (2026-11-10 follow-up) — a company that switched
    // to DeepSeek was still being routed through GeminiAdapter with a
    // Gemini-only key lookup, which silently failed. Routes through
    // DeepSeekAdapter instead whenever that's the company's own provider.
    it('routes through DeepSeekAdapter when that is the company\'s configured provider', async () => {
      aiSettingsService.getProvider.mockResolvedValue('deepseek');
      aiSettingsService.getEffectiveApiKey.mockResolvedValue('test-deepseek-key');

      const result = await service.translateName(identity as any, 'Rillenkugellager-6205-2RS');

      expect(deepSeekAdapter.generateContent).toHaveBeenCalledWith(
        [{ role: 'user', parts: [{ text: expect.stringContaining('Rillenkugellager-6205-2RS') }] }],
        'test-deepseek-key',
      );
      expect(geminiAdapter.generateContent).not.toHaveBeenCalled();
      expect(result).toEqual({ translated: 'Перекладена назва (DeepSeek)' });
    });

    it('throws a coded error when the provider returns no text at all', async () => {
      geminiAdapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [] } });
      await expect(service.translateName(identity as any, 'test')).rejects.toMatchObject({ response: { code: 'SOURCING_TRANSLATE_EMPTY' } });
    });
  });

  describe('upsertNote (2026-11-10 — "нотатки до товару/постачальника... видимий усій команді")', () => {
    it('upserts a non-empty note by the company/entityType/entityId compound key', async () => {
      const result = await service.upsertNote(identity as any, 'Product', 'p1', '  Перевірити зразок  ');

      expect(tx.sourcingNote.upsert).toHaveBeenCalledWith({
        where: { companyId_entityType_entityId: { companyId: 'c1', entityType: 'Product', entityId: 'p1' } },
        create: { entityType: 'Product', entityId: 'p1', note: 'Перевірити зразок', updatedByUserId: 'u1' },
        update: { note: 'Перевірити зразок', updatedByUserId: 'u1' },
      });
      expect(result).toEqual({ note: 'Перевірити зразок' });
    });

    it('a blank/whitespace-only note deletes the row instead of storing an empty string', async () => {
      const result = await service.upsertNote(identity as any, 'Supplier', 's1', '   ');

      expect(tx.sourcingNote.deleteMany).toHaveBeenCalledWith({ where: { entityType: 'Supplier', entityId: 's1' } });
      expect(tx.sourcingNote.upsert).not.toHaveBeenCalled();
      expect(result).toEqual({ note: null });
    });
  });

  describe('generateOutreachLetter (2026-11-11 — "сформувати листа ... запит на співпрацю")', () => {
    const candidate = { id: 'cand1', name: 'НовийПостач', whatTheyDo: 'виробництво метизів', email: 'cand@example.test', phone: '+380501112233', category: { id: 'cat1', name: 'Б. Труби', code: 'B' } };

    it('refuses a non-admin', async () => {
      await expect(service.generateOutreachLetter({ ...identity, isAdmin: false } as any, 'cand1')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_FORBIDDEN' },
      });
      expect(tx.sourcingCandidateSupplier.findUnique).not.toHaveBeenCalled();
    });

    it('throws when the candidate does not exist', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(null);
      await expect(service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'missing')).rejects.toMatchObject({
        response: { code: 'SOURCING_CANDIDATE_NOT_FOUND' },
      });
    });

    it('throws when the candidate\'s category has no products', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([]);
      await expect(service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_NO_PRODUCTS' },
      });
    });

    // "ті товари в яких пдф файла немає не потрібно додавати в запит на
    // прорахунок" (2026-11-11)
    it('throws when the category has products but none of them has a PDF attached', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({}); // no PRODUCT_DOCUMENT files for p1 at all
      await expect(service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_NO_PRODUCTS' },
      });
    });

    // "в категорії метизи не потрібно додавати деталі тільки з
    // кресленнями, так як метизи йдуть стандартні і креслення на них
    // ніхто не робить" (2026-11-12)
    it('includes every product of a fastener-category (code A) candidate even with no PDF attached', async () => {
      const fastenerCandidate = { ...candidate, category: { id: 'cat1', name: 'А. Метизи', code: 'A' } };
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(fastenerCandidate);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Болт M12x120 DIN933' },
        { id: 'p2', article: 'A2', name: 'Гайка М12' },
      ]);
      filesService.listForEntities.mockResolvedValue({}); // no PRODUCT_DOCUMENT files at all — standard fasteners never get a drawing

      const result = await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1');

      expect(result.productCount).toBe(2);
    });

    it('throws for a fastener-category candidate only when the category itself has no products', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue({ ...candidate, category: { id: 'cat1', name: 'А. Метизи', code: 'A' } });
      tx.product.findMany.mockResolvedValue([]);
      await expect(service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_NO_PRODUCTS' },
      });
    });

    // "поле від кого зараз [неправильне] ... вносити вручну перед
    // генеруванням пдф" (2026-11-11)
    it('uses the admin-provided fromName override instead of the company name', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({ p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }] });
      tx.company.findUnique.mockResolvedValue({ name: 'Назва з профілю компанії' });
      const renderHtmlSpy = jest.spyOn((service as any).outreachLetterRenderer, 'renderHtml');

      await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1', 'Моя Фірма ТОВ');

      expect(renderHtmlSpy).toHaveBeenCalledWith(expect.objectContaining({ fromName: 'Моя Фірма ТОВ' }));
    });

    it('falls back to the company name when no fromName override is given', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({ p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }] });
      tx.company.findUnique.mockResolvedValue({ name: 'Назва з профілю компанії' });
      const renderHtmlSpy = jest.spyOn((service as any).outreachLetterRenderer, 'renderHtml');

      await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1');

      expect(renderHtmlSpy).toHaveBeenCalledWith(expect.objectContaining({ fromName: 'Назва з профілю компанії' }));
    });

    it('excludes a product with no PDF attached while keeping one that has it', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Гвинт М6' },
        { id: 'p2', article: 'A2', name: 'Гайка М6' },
      ]);
      filesService.listForEntities.mockResolvedValue({
        p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }],
        p2: [{ id: 'f2', mimeType: 'image/jpeg', originalName: 'photo-only.jpg' }], // has a file, but not a PDF — still excluded
      });

      const result = await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1');

      expect(result.productCount).toBe(1);
    });

    // "так і не додає до пдф файла товарів вкладені у товари файли пдф з
    // кресленнями" (2026-11-11) — the real root cause: the first fix
    // filtered by `mimeType === 'application/pdf'`, which silently matched
    // nothing for a real upload whose stored mimeType isn't that exact
    // string. Must match by filename extension instead.
    it('includes a product whose PDF has a non-"application/pdf" stored mimeType, as long as the filename ends in .pdf', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({
        p1: [{ id: 'f1', mimeType: 'application/octet-stream', originalName: 'kreslennia.pdf' }],
      });

      const result = await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1');

      expect(result.productCount).toBe(1);
      expect(filesService.getFileAssetBytes).toHaveBeenCalledWith(expect.anything(), 'f1');
    });

    it('generates AI text referencing the candidate and category, merges each product\'s own PDF in, and reports productCount/contact fields', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Гвинт М6' },
        { id: 'p2', article: 'A2', name: 'Гайка М6' },
      ]);
      filesService.listForEntities.mockResolvedValue({
        p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }],
        p2: [{ id: 'f2', mimeType: 'application/pdf', originalName: 'gayka.pdf' }],
      });
      filesService.getFileAssetBytes.mockImplementation(async () => ({ bytes: await makeMinimalPdf(2), mimeType: 'application/pdf', originalName: 'drawing.pdf' }));
      geminiAdapter.generateContent.mockResolvedValue({ message: { role: 'model', parts: [{ text: 'Доброго дня! Пропонуємо співпрацю.' }] } });

      const result = await service.generateOutreachLetter({ ...identity, isAdmin: true } as any, 'cand1');

      expect(geminiAdapter.generateContent).toHaveBeenCalledWith(
        [{ role: 'user', parts: [{ text: expect.stringMatching(/НовийПостач.*Б\. Труби/s) }] }],
        'test-gemini-key',
      );
      expect(mockRenderHtmlToPdf).toHaveBeenCalled();
      expect(filesService.getFileAssetBytes).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'c1' }), 'f1');
      expect(filesService.getFileAssetBytes).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'c1' }), 'f2');
      expect(result).toMatchObject({
        text: 'Доброго дня! Пропонуємо співпрацю.',
        productCount: 2,
        candidateEmail: 'cand@example.test',
        candidatePhone: '+380501112233',
      });
      // "неможливо скачати" (2026-11-11) — a real presigned URL now, not a client-only blob:.
      expect(result.pdfUrl).toBe('https://example.test/photo.jpg');
      expect(filesService.storeGeneratedAsset).toHaveBeenCalledWith(
        expect.objectContaining({ domain: 'SOURCING_OUTREACH_LETTER', entityType: 'SourcingCandidateSupplier', entityId: 'cand1', mimeType: 'application/pdf' }),
      );
      // 1 main table page + 2 pages from each merged attachment = 5
      const storedBytes = filesService.storeGeneratedAsset.mock.calls[0][0].bytes;
      const merged = await PDFDocument.load(storedBytes);
      expect(merged.getPageCount()).toBe(5);
    });
  });

  describe('sendOutreachLetterEmail (2026-11-11)', () => {
    const candidate = { id: 'cand1', name: 'НовийПостач', whatTheyDo: null, email: 'cand@example.test', phone: null, category: { id: 'cat1', name: 'Б. Труби', code: 'B' } };

    it('refuses a non-admin', async () => {
      await expect(service.sendOutreachLetterEmail({ ...identity, isAdmin: false } as any, 'cand1', 'text')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_FORBIDDEN' },
      });
      expect(emailService.send).not.toHaveBeenCalled();
    });

    it('refuses when the candidate has no email on file', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue({ ...candidate, email: null });
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({ p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }] });
      await expect(service.sendOutreachLetterEmail({ ...identity, isAdmin: true } as any, 'cand1', 'text')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_NO_EMAIL' },
      });
      expect(emailService.send).not.toHaveBeenCalled();
    });

    it('refuses when none of the category\'s products has a PDF attached', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({});
      await expect(service.sendOutreachLetterEmail({ ...identity, isAdmin: true } as any, 'cand1', 'text')).rejects.toMatchObject({
        response: { code: 'SOURCING_OUTREACH_LETTER_NO_PRODUCTS' },
      });
      expect(emailService.send).not.toHaveBeenCalled();
    });

    it('sends the reviewed text with the table PDF plus each product\'s own PDF merged in', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue(candidate);
      tx.product.findMany.mockResolvedValue([{ id: 'p1', article: 'A1', name: 'Гвинт М6' }]);
      filesService.listForEntities.mockResolvedValue({ p1: [{ id: 'f1', mimeType: 'application/pdf', originalName: 'gvynt.pdf' }] });

      const result = await service.sendOutreachLetterEmail({ ...identity, isAdmin: true } as any, 'cand1', 'Доброго дня!');

      expect(emailService.send).toHaveBeenCalledWith(
        'cand@example.test',
        expect.stringContaining('Б. Труби'),
        'Доброго дня!',
        [expect.objectContaining({ contentType: 'application/pdf' })],
      );
      const [, , , attachments] = emailService.send.mock.calls[0];
      const merged = await PDFDocument.load(attachments[0].content);
      expect(merged.getPageCount()).toBe(2); // 1 table page + 1 page from the merged attachment
      expect(result).toEqual({ sent: true });
    });

    // "в категорії метизи не потрібно додавати деталі тільки з
    // кресленнями" (2026-11-12)
    it('includes every product of a fastener-category (code A) candidate even with no PDF attached', async () => {
      tx.sourcingCandidateSupplier.findUnique.mockResolvedValue({ ...candidate, category: { id: 'cat1', name: 'А. Метизи', code: 'A' } });
      tx.product.findMany.mockResolvedValue([
        { id: 'p1', article: 'A1', name: 'Болт M10x70 DIN933' },
        { id: 'p2', article: 'A2', name: 'Шайба DIN125' },
      ]);
      filesService.listForEntities.mockResolvedValue({});

      const result = await service.sendOutreachLetterEmail({ ...identity, isAdmin: true } as any, 'cand1', 'Доброго дня!');

      expect(emailService.send).toHaveBeenCalled();
      const [, , , attachments] = emailService.send.mock.calls[0];
      const merged = await PDFDocument.load(attachments[0].content);
      expect(merged.getPageCount()).toBe(1); // table page only — neither product has an attachment to merge
      expect(result).toEqual({ sent: true });
    });
  });
});
