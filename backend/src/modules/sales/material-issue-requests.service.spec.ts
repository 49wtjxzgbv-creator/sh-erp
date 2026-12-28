import { MaterialIssueRequestsService } from './material-issue-requests.service';

/**
 * Заявка на видачу в цех (2026-12-12). This service is now the ONLY place
 * raw material leaves the warehouse for production, so the tests that
 * matter are the ones about quantities and the ledger — everything else
 * is presentation.
 */
describe('MaterialIssueRequestsService', () => {
  let prisma: any;
  let stockService: any;
  let stockReservationService: any;
  let shortageService: any;
  let service: MaterialIssueRequestsService;

  const user = { userId: 'u1', companyId: 'c1', email: 'a@b.com', roleId: 'r1' } as any;

  /** Two lines on one request: 10 of 0013 wanted, 4 already out; 5 of 0020 wanted, none out. */
  function requestWithLines(overrides: Record<string, unknown> = {}) {
    return {
      id: 'req1',
      number: 'ВЦ-2026-0001',
      customerOrderId: 'ord1',
      status: 'NEW',
      issuedById: null,
      lines: [
        { id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 0, issuedQty: 0, articleSnapshot: '0013', nameSnapshot: 'Болт' },
        { id: 'l2', productId: 'p2', requiredQty: 5, pickedQty: 0, issuedQty: 0, articleSnapshot: '0020', nameSnapshot: 'Гайка' },
      ],
      ...overrides,
    };
  }

  beforeEach(() => {
    prisma = {
      tenant: {
        customerOrder: { findUnique: jest.fn().mockResolvedValue({ id: 'ord1', orderNumber: '441835' }) },
        product: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'p1', article: '0013', name: 'Болт', qty: 100, unit: { name: 'шт' },
              category: 'комплектуючі', productGroup: 'метиз',
              suppliers: [{ isDefault: true, supplier: { name: 'Кріпмаркет' } }],
            },
            {
              id: 'p2', article: '0020', name: 'Гайка', qty: 2, unit: { name: 'шт' },
              category: null, productGroup: 'метиз',
              suppliers: [],
            },
          ]),
        },
        warehouse: { findFirst: jest.fn().mockResolvedValue({ id: 'wMain', isDefault: true }) },
        // The shelf the issue will actually debit — see
        // issuableStockByProduct. p1 has 10 there even though Product.qty
        // (the all-warehouse total) says 100.
        warehouseStock: {
          findMany: jest.fn().mockResolvedValue([
            { productId: 'p1', qty: 10 },
            { productId: 'p2', qty: 0 },
          ]),
        },
        materialIssueRequest: {
          count: jest.fn().mockResolvedValue(3),
          create: jest.fn().mockResolvedValue({ id: 'req1' }),
          findUnique: jest.fn().mockResolvedValue(requestWithLines()),
          findMany: jest.fn().mockResolvedValue([]),
          update: jest.fn().mockResolvedValue({}),
        },
        materialIssueRequestLine: {
          groupBy: jest.fn().mockResolvedValue([]),
          findMany: jest.fn().mockResolvedValue([]),
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn().mockResolvedValue({ id: 'l1', requestId: 'req1' }),
          create: jest.fn().mockResolvedValue({ id: 'l3' }),
          update: jest.fn().mockResolvedValue({}),
          delete: jest.fn().mockResolvedValue({}),
        },
        // canSeeDrafts(): the role behind `customer-orders:manage`.
        role: {
          findUnique: jest.fn().mockResolvedValue({ permissions: [{ permission: { key: 'customer-orders:manage' } }] }),
        },
        $queryRaw: jest.fn().mockResolvedValue([{ lastValue: 1 }]),
      },
    };
    stockService = { applyMovement: jest.fn().mockResolvedValue({}) };
    stockReservationService = { consume: jest.fn().mockResolvedValue(0) };
    shortageService = { getOrderProductRequirements: jest.fn().mockResolvedValue(new Map([['p1', 10], ['p2', 5]])) };
    service = new MaterialIssueRequestsService(prisma, stockService, stockReservationService, shortageService);
  });

  describe('createForOrder', () => {
    it('builds the lines from the ORDER-WIDE pool, not from a fresh BOM walk', async () => {
      await service.createForOrder(user, 'ord1');

      expect(shortageService.getOrderProductRequirements).toHaveBeenCalledWith(user, 'ord1');
      const created = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data;
      expect(created.lines.create).toHaveLength(2);
      expect(created.lines.create.map((l: any) => [l.productId, l.requiredQty])).toEqual([
        ['p1', 10],
        ['p2', 5],
      ]);
    });

    /**
     * The payload shape, not just its numbers (2026-12-13). Every нова
     * заявка failed in production with Prisma's
     * `Unknown argument 'companyId'` because each nested line carried a
     * companyId of its own. MaterialIssueRequestLine reaches its request
     * through the composite relation `[companyId, requestId]`, so Prisma
     * takes both from the parent and refuses to be told them — and being
     * told them made it reject the tenant extension's own top-level
     * companyId too.
     *
     * A mocked Prisma cannot reproduce that (it accepts anything), which
     * is exactly how it shipped. This test locks the shape; the real
     * create was run against a throwaway Postgres before the fix landed.
     */
    it('never stamps companyId onto the nested lines — Prisma takes it from the parent', async () => {
      await service.createForOrder(user, 'ord1');

      const created = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data;
      for (const line of created.lines.create) {
        expect(line).not.toHaveProperty('companyId');
      }
    });

    /**
     * The reason this subtraction exists: forming a second document after
     * a partial handover must ask for the REMAINDER. Without it the
     * storekeeper is sent to fetch the same material twice.
     */
    it('subtracts what earlier requests already issued for the same order', async () => {
      prisma.tenant.materialIssueRequestLine.groupBy.mockResolvedValue([{ productId: 'p1', _sum: { issuedQty: 4 } }]);

      await service.createForOrder(user, 'ord1');

      const created = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data;
      expect(created.lines.create.find((l: any) => l.productId === 'p1').requiredQty).toBe(6);
    });

    it('ignores cancelled requests when counting what was already issued', async () => {
      await service.createForOrder(user, 'ord1');
      expect(prisma.tenant.materialIssueRequestLine.groupBy.mock.calls[0][0].where.request.status).toEqual({ not: 'CANCELLED' });
    });

    it('refuses rather than creating an empty document when nothing is outstanding', async () => {
      prisma.tenant.materialIssueRequestLine.groupBy.mockResolvedValue([
        { productId: 'p1', _sum: { issuedQty: 10 } },
        { productId: 'p2', _sum: { issuedQty: 5 } },
      ]);

      await expect(service.createForOrder(user, 'ord1')).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MATERIAL_ISSUE_REQUEST_NOTHING_OUTSTANDING' }),
      });
      expect(prisma.tenant.materialIssueRequest.create).not.toHaveBeenCalled();
    });

    it('freezes the article and name into the line, so a renamed product cannot change a printed sheet', async () => {
      await service.createForOrder(user, 'ord1');
      const created = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data;
      expect(created.lines.create[0]).toMatchObject({ articleSnapshot: '0013', nameSnapshot: 'Болт' });
    });
  });

  describe('issue', () => {
    it('writes material off the warehouse — one negative movement per line, tagged to the request', async () => {
      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });

      expect(stockService.applyMovement).toHaveBeenCalledTimes(1);
      expect(stockService.applyMovement.mock.calls[0][1]).toMatchObject({
        productId: 'p1',
        warehouseId: 'wMain',
        type: 'PRODUCTION_CONSUMPTION',
        qtyDelta: -4,
        sourceType: 'MaterialIssueRequest',
        sourceId: 'req1',
      });
    });

    it('closes this order\'s hold for what went out — STOCK first, then PURCHASE', async () => {
      stockReservationService.consume.mockResolvedValueOnce(3).mockResolvedValueOnce(1);

      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });

      expect(stockReservationService.consume.mock.calls[0][1]).toMatchObject({ customerOrderId: 'ord1', source: 'STOCK' });
      expect(stockReservationService.consume.mock.calls[0][2]).toBe(4);
      // Only the remainder is asked of the PURCHASE hold.
      expect(stockReservationService.consume.mock.calls[1][1]).toMatchObject({ source: 'PURCHASE' });
      expect(stockReservationService.consume.mock.calls[1][2]).toBe(1);
    });

    it('stops asking once the hold is fully consumed', async () => {
      stockReservationService.consume.mockResolvedValueOnce(4);
      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });
      expect(stockReservationService.consume).toHaveBeenCalledTimes(1);
    });

    it('accumulates onto the line rather than overwriting it, and clears the working copy', async () => {
      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });
      expect(prisma.tenant.materialIssueRequestLine.update).toHaveBeenCalledWith({
        where: { id: 'l1' },
        data: { issuedQty: { increment: 4 }, pickedQty: 0 },
      });
    });

    it('skips zero-quantity lines, so the UI can submit the whole sheet', async () => {
      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 0 }, { lineId: 'l2', qty: 2 }] });
      expect(stockService.applyMovement).toHaveBeenCalledTimes(1);
      expect(stockService.applyMovement.mock.calls[0][1].productId).toBe('p2');
    });

    it('refuses a line that belongs to another request', async () => {
      await expect(service.issue(user, 'req1', { lines: [{ lineId: 'alien', qty: 1 }] })).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MATERIAL_ISSUE_LINE_NOT_FOUND' }),
      });
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });

    it('refuses to issue anything against a cancelled request', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'CANCELLED' }));
      await expect(service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 1 }] })).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MATERIAL_ISSUE_REQUEST_CANCELLED' }),
      });
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });

    /**
     * Deliberate: a fitter who needs three more bolts than the BOM claims
     * should not need a second document, and the ledger records what
     * physically left the shelf either way.
     */
    it('allows issuing MORE than the line asked for', async () => {
      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 12 }] });
      expect(stockService.applyMovement.mock.calls[0][1].qtyDelta).toBe(-12);
    });
  });

  describe('status', () => {
    it('is PARTIALLY_ISSUED while anything is outstanding', async () => {
      prisma.tenant.materialIssueRequestLine.findMany.mockResolvedValue([
        { requiredQty: 10, issuedQty: 4 },
        { requiredQty: 5, issuedQty: 0 },
      ]);

      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });

      expect(prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data).toMatchObject({ status: 'PARTIALLY_ISSUED', issuedAt: null });
    });

    it('is ISSUED with a timestamp once every line is covered', async () => {
      prisma.tenant.materialIssueRequestLine.findMany.mockResolvedValue([
        { requiredQty: 10, issuedQty: 10 },
        { requiredQty: 5, issuedQty: 5 },
      ]);

      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 10 }] });

      const data = prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data;
      expect(data.status).toBe('ISSUED');
      expect(data.issuedAt).toBeInstanceOf(Date);
    });

    it('records the person who STARTED the pick, and does not overwrite them later', async () => {
      prisma.tenant.materialIssueRequestLine.findMany.mockResolvedValue([{ requiredQty: 10, issuedQty: 4 }]);
      prisma.tenant.materialIssueRequest.findUnique.mockImplementation(({ select }: any) =>
        select ? Promise.resolve({ issuedById: 'uFirst' }) : Promise.resolve(requestWithLines()),
      );

      await service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 4 }] });

      expect(prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data.issuedById).toBe('uFirst');
    });
  });

  /**
   * The two steps the storekeeper actually works in (2026-12-12 — "він
   * передивиться можливо редагує якусь кількість, збере на складі що
   * видати, і після того аж як сам підтвердить списання воно спишеться
   * зі складу"). The first cut had only one, and saving progress wrote
   * stock off — these tests exist so it cannot quietly become one again.
   */
  describe('savePicked', () => {
    it('saves the gathered quantity WITHOUT touching the warehouse', async () => {
      await service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', pickedQty: 7 }] });

      expect(prisma.tenant.materialIssueRequestLine.update).toHaveBeenCalledWith({
        where: { id: 'l1' },
        data: { pickedQty: 7 },
      });
      expect(stockService.applyMovement).not.toHaveBeenCalled();
      expect(stockReservationService.consume).not.toHaveBeenCalled();
    });

    it('lets the storekeeper correct the asked-for quantity and leave a note', async () => {
      await service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', pickedQty: 4, requiredQty: 6, note: 'більше немає' }] });

      expect(prisma.tenant.materialIssueRequestLine.update.mock.calls[0][0].data).toEqual({
        pickedQty: 4,
        requiredQty: 6,
        note: 'більше немає',
      });
    });

    it('puts the request into PICKING — visible from the list, warehouse untouched', async () => {
      prisma.tenant.materialIssueRequestLine.findMany.mockResolvedValue([
        { requiredQty: 10, pickedQty: 7, issuedQty: 0 },
        { requiredQty: 5, pickedQty: 0, issuedQty: 0 },
      ]);

      await service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', pickedQty: 7 }] });

      expect(prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data.status).toBe('PICKING');
    });

    it('refuses to edit a cancelled request', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'CANCELLED' }));
      await expect(service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', pickedQty: 1 }] })).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MATERIAL_ISSUE_REQUEST_CANCELLED' }),
      });
    });
  });

  describe('issue — the confirmation step', () => {
    it('confirms exactly what was gathered when no explicit lines are given', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(
        requestWithLines({
          lines: [
            { id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 7, issuedQty: 0, articleSnapshot: '0013', nameSnapshot: 'Болт' },
            { id: 'l2', productId: 'p2', requiredQty: 5, pickedQty: 0, issuedQty: 0, articleSnapshot: '0020', nameSnapshot: 'Гайка' },
          ],
        }),
      );

      await service.issue(user, 'req1', {});

      // Only the gathered line moves, and by the gathered amount.
      expect(stockService.applyMovement).toHaveBeenCalledTimes(1);
      expect(stockService.applyMovement.mock.calls[0][1]).toMatchObject({ productId: 'p1', qtyDelta: -7 });
    });

    it('spends the working copy on confirmation, so the same material cannot go out twice', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(
        requestWithLines({
          lines: [{ id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 7, issuedQty: 0, articleSnapshot: '0013', nameSnapshot: 'Болт' }],
        }),
      );

      await service.issue(user, 'req1', {});

      expect(prisma.tenant.materialIssueRequestLine.update).toHaveBeenCalledWith({
        where: { id: 'l1' },
        data: { issuedQty: { increment: 7 }, pickedQty: 0 },
      });
    });

    it('refuses to confirm when nothing was gathered', async () => {
      await expect(service.issue(user, 'req1', {})).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MATERIAL_ISSUE_NOTHING_TO_ISSUE' }),
      });
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });
  });

  describe('cancel', () => {
    it('leaves already-issued quantities alone — the material is physically in the shop', async () => {
      await service.cancel(user, 'req1');

      expect(prisma.tenant.materialIssueRequest.update).toHaveBeenCalledWith({ where: { id: 'req1' }, data: { status: 'CANCELLED' } });
      expect(prisma.tenant.materialIssueRequestLine.update).not.toHaveBeenCalled();
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });
  });

  /**
   * «Більше не видаватиметься» (2026-12-28 — "комірник ... видав частково
   * а не все що в запиті ... фактично видачі більше не буде").
   *
   * The thing these guard is the DIFFERENCE from cancel: nothing moves,
   * the issued history stays, and — the part that caused the complaint —
   * the document stops counting as work in front of the storekeeper.
   */
  describe('close', () => {
    it('marks it closed with who/when, and touches neither the lines nor the ledger', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(
        requestWithLines({
          status: 'PARTIALLY_ISSUED',
          lines: [
            { id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 0, issuedQty: 4, articleSnapshot: '0013', nameSnapshot: 'Болт' },
            { id: 'l2', productId: 'p2', requiredQty: 5, pickedQty: 0, issuedQty: 0, articleSnapshot: '0020', nameSnapshot: 'Гайка' },
          ],
        }),
      );

      await service.close(user, 'req1', '  немає на складі  ');

      const data = prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data;
      expect(data.status).toBe('CLOSED');
      expect(data.closedById).toBe('u1');
      expect(data.closedAt).toBeInstanceOf(Date);
      // Trimmed, and an empty note stored as null rather than ''.
      expect(data.closeReason).toBe('немає на складі');
      expect(prisma.tenant.materialIssueRequestLine.update).not.toHaveBeenCalled();
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });

    it('refuses a draft — that one is sent or deleted, not closed', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));

      await expect(service.close(user, 'req1')).rejects.toThrow(/draft/i);
      expect(prisma.tenant.materialIssueRequest.update).not.toHaveBeenCalled();
    });

    it('refuses a request whose every line is already issued in full', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(
        requestWithLines({
          status: 'ISSUED',
          lines: [{ id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 0, issuedQty: 10, articleSnapshot: '0013', nameSnapshot: 'Болт' }],
        }),
      );

      await expect(service.close(user, 'req1')).rejects.toThrow(/issued/i);
      expect(prisma.tenant.materialIssueRequest.update).not.toHaveBeenCalled();
    });

    it('refuses further picking and further issuing once closed', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'CLOSED' }));

      await expect(service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', qty: 1 }] } as any)).rejects.toThrow(/closed/i);
      await expect(service.issue(user, 'req1', { lines: [{ lineId: 'l1', qty: 1 }] } as any)).rejects.toThrow(/closed/i);
      expect(stockService.applyMovement).not.toHaveBeenCalled();
    });

    /*
     * The badge is the whole point of the feature, so assert the query
     * behind it rather than trusting that CLOSED "is not in the list".
     */
    it('is not counted as work in front of the storekeeper', async () => {
      prisma.tenant.materialIssueRequest.count.mockResolvedValue(0);

      await service.openCount(user);

      const where = prisma.tenant.materialIssueRequest.count.mock.calls[0][0].where;
      expect(where.status.in).toEqual(['NEW', 'PICKING', 'PARTIALLY_ISSUED']);
      expect(where.status.in).not.toContain('CLOSED');
    });

    it('reopens back to the state its lines describe, clearing who closed it', async () => {
      /*
       * STATEFUL mock, because `reopen` writes NEW and then hands over to
       * `refreshStatus`, which re-reads the row — and `refreshStatus`
       * refuses to touch a document that is still CLOSED. A mock that
       * answered "CLOSED" forever would make the second step look broken
       * when the only thing missing is the write it depends on.
       */
      let status = 'CLOSED';
      prisma.tenant.materialIssueRequest.findUnique.mockImplementation(({ select }: any) =>
        Promise.resolve(
          select
            ? { issuedById: 'uFirst', status }
            : requestWithLines({
                status,
                lines: [
                  { id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 0, issuedQty: 4, articleSnapshot: '0013', nameSnapshot: 'Болт' },
                ],
              }),
        ),
      );
      prisma.tenant.materialIssueRequest.update.mockImplementation(({ data }: any) => {
        if (typeof data.status === 'string') status = data.status;
        return Promise.resolve({ id: 'req1' });
      });
      // `refreshStatus` derives the status from the LINE table, not from
      // the lines included on the header — 4 of 10 out is the case this
      // test is about.
      prisma.tenant.materialIssueRequestLine.findMany.mockResolvedValue([
        { id: 'l1', productId: 'p1', requiredQty: 10, pickedQty: 0, issuedQty: 4 },
      ]);

      await service.reopen(user, 'req1');

      const first = prisma.tenant.materialIssueRequest.update.mock.calls[0][0].data;
      expect(first).toMatchObject({ status: 'NEW', closedById: null, closedAt: null, closeReason: null });
      // ...and then refreshStatus derives the real one from the lines,
      // rather than leaving a part-issued document sitting on NEW.
      const second = prisma.tenant.materialIssueRequest.update.mock.calls[1][0].data;
      expect(second.status).toBe('PARTIALLY_ISSUED');
    });
  });

  /**
   * Чернетка (2026-12-13 — "так потрібен крок спочатку чернетка"). The
   * point of the whole status is that the warehouse cannot see the
   * document until somebody deliberately hands it over, and that nothing
   * about it changes under the storekeeper once they can.
   */
  describe('draft step', () => {
    it('forms the document as a DRAFT, not straight into the storekeeper\'s list', async () => {
      await service.createForOrder(user, 'ord1');

      expect(prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data.status).toBe('DRAFT');
    });

    it('hides drafts from anyone who cannot form them', async () => {
      prisma.tenant.role.findUnique.mockResolvedValue({ permissions: [{ permission: { key: 'stock:read' } }] });

      await service.list(user);

      expect(prisma.tenant.materialIssueRequest.findMany.mock.calls[0][0].where.status).toEqual({ not: 'DRAFT' });
    });

    it('shows drafts to whoever may form them', async () => {
      await service.list(user);

      expect(prisma.tenant.materialIssueRequest.findMany.mock.calls[0][0].where.status).toBeUndefined();
    });

    /** A direct link must not be a way around the list filter. */
    it('answers "not found" when the storekeeper opens a draft by URL', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));
      prisma.tenant.role.findUnique.mockResolvedValue({ permissions: [{ permission: { key: 'stock:read' } }] });

      await expect(service.findOne(user, 'req1')).rejects.toMatchObject({ response: { code: 'MATERIAL_ISSUE_REQUEST_NOT_FOUND' } });
    });

    it('«Надіслати» moves it to NEW — the one moment it becomes real for the warehouse', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));

      await service.send(user, 'req1');

      expect(prisma.tenant.materialIssueRequest.update).toHaveBeenCalledWith({ where: { id: 'req1' }, data: { status: 'NEW' } });
    });

    it('refuses to send the same request twice', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'NEW' }));

      await expect(service.send(user, 'req1')).rejects.toMatchObject({
        response: { code: 'MATERIAL_ISSUE_REQUEST_ALREADY_SENT' },
      });
    });

    /**
     * Editing a draft goes through the same save path as a sent document.
     * Without the guard in refreshStatus, correcting one quantity would
     * publish the draft to the storekeeper behind the author's back.
     */
    it('editing a draft does not publish it', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));

      await service.savePicked(user, 'req1', { lines: [{ lineId: 'l1', pickedQty: 0, requiredQty: 7 }] } as any);

      const statusWrites = prisma.tenant.materialIssueRequest.update.mock.calls.filter((c: any) => c[0].data.status);
      expect(statusWrites).toHaveLength(0);
    });

    it('adds a line the requirements never produced', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));
      prisma.tenant.product.findUnique = jest.fn().mockResolvedValue({ id: 'p9', article: '9999', name: 'Ганчірка' });

      await service.addLine(user, 'req1', { productId: 'p9', requiredQty: 3 } as any);

      expect(prisma.tenant.materialIssueRequestLine.create.mock.calls[0][0].data).toMatchObject({
        productId: 'p9',
        requiredQty: 3,
        articleSnapshot: '9999',
      });
    });

    it('refuses to add or remove lines once the warehouse has it', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'PICKING' }));
      prisma.tenant.product.findUnique = jest.fn().mockResolvedValue({ id: 'p9', article: '9999', name: 'Ганчірка' });

      await expect(service.addLine(user, 'req1', { productId: 'p9', requiredQty: 3 } as any)).rejects.toMatchObject({
        response: { code: 'MATERIAL_ISSUE_REQUEST_NOT_DRAFT' },
      });
      await expect(service.removeLine(user, 'req1', 'l1')).rejects.toMatchObject({
        response: { code: 'MATERIAL_ISSUE_REQUEST_NOT_DRAFT' },
      });
    });

    it('removes a line from a draft', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(requestWithLines({ status: 'DRAFT' }));

      await service.removeLine(user, 'req1', 'l1');

      expect(prisma.tenant.materialIssueRequestLine.delete).toHaveBeenCalledWith({ where: { id: 'l1' } });
    });
  });


  /**
   * The badge the storekeeper sees in the menu. The only thing that can
   * go wrong here is counting the wrong statuses, so that is what this
   * pins down.
   */
  describe('openCount', () => {
    it('counts everything still owed — new, being gathered, and half-issued', async () => {
      const result = await service.openCount(user);

      expect(result).toEqual({ count: 3 });
      expect(prisma.tenant.materialIssueRequest.count).toHaveBeenCalledWith({
        where: { status: { in: ['NEW', 'PICKING', 'PARTIALLY_ISSUED'] } },
      });
    });

    it('never counts a draft, which the warehouse cannot even see, nor a finished or cancelled one', async () => {
      await service.openCount(user);

      const statuses = prisma.tenant.materialIssueRequest.count.mock.calls[0][0].where.status.in;
      expect(statuses).not.toContain('DRAFT');
      expect(statuses).not.toContain('ISSUED');
      expect(statuses).not.toContain('CANCELLED');
    });
  });


  /**
   * Заявка без замовлення (2026-12-13). Downstream it behaves exactly
   * like any other — the tests here are about what IS different: lines
   * come from the picker rather than a requirements pool, and nothing
   * reserved this material, so the handover has no hold to close.
   */
  describe('createAdHoc', () => {
    beforeEach(() => {
      prisma.tenant.product.findMany.mockResolvedValue([
        { id: 'p1', article: '0013', name: 'Болт' },
        { id: 'p2', article: '0020', name: 'Гайка' },
      ]);
    });

    it('creates a DRAFT with no order behind it', async () => {
      await service.createAdHoc(user, { lines: [{ productId: 'p1', requiredQty: 4 }] } as any);

      const data = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data;
      expect(data.status).toBe('DRAFT');
      expect(data.customerOrderId).toBeUndefined();
      expect(data.lines.create).toEqual([
        expect.objectContaining({ productId: 'p1', requiredQty: 4, articleSnapshot: '0013' }),
      ]);
    });

    /** Two rows for one product is a slip, and the unique index would reject it anyway. */
    it('merges a product listed twice instead of failing on the unique index', async () => {
      await service.createAdHoc(user, {
        lines: [
          { productId: 'p1', requiredQty: 4 },
          { productId: 'p1', requiredQty: 6 },
        ],
      } as any);

      const lines = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data.lines.create;
      expect(lines).toHaveLength(1);
      expect(lines[0].requiredQty).toBe(10);
    });

    it('refuses a product that does not exist rather than snapshotting a dash', async () => {
      prisma.tenant.product.findMany.mockResolvedValue([]);

      await expect(service.createAdHoc(user, { lines: [{ productId: 'ghost', requiredQty: 1 }] } as any)).rejects.toMatchObject(
        { response: { code: 'PRODUCT_NOT_FOUND' } },
      );
    });

    it('issues without touching reservations when there is no order', async () => {
      prisma.tenant.materialIssueRequest.findUnique.mockResolvedValue(
        requestWithLines({ customerOrderId: null, lines: [{ id: 'l1', productId: 'p1', requiredQty: 4, pickedQty: 4, issuedQty: 0 }] }),
      );

      await service.issue(user, 'req1', {} as any);

      expect(stockService.applyMovement).toHaveBeenCalled();
      expect(stockReservationService.consume).not.toHaveBeenCalled();
    });
  });


  /**
   * Вибір позицій (2026-12-13 — "щоб ми могли обирати що саме нам поки
   * треба з цього замовлення чи по категорії чи типу чи по
   * постачальнику"). The preview is what the chooser sees; the create
   * must agree with it, and must not quietly lose what was left out.
   */
  describe('choosing part of an order', () => {
    it('previews the outstanding lines with what the filters need, creating nothing', async () => {
      const preview = await service.previewForOrder(user, 'ord1');

      expect(prisma.tenant.materialIssueRequest.create).not.toHaveBeenCalled();
      expect(preview.lines).toEqual([
        // stockQty 10, not Product.qty's 100 — see the test below.
        expect.objectContaining({ productId: 'p1', article: '0013', category: 'комплектуючі', productGroup: 'метиз', supplierName: 'Кріпмаркет', stockQty: 10 }),
        expect.objectContaining({ productId: 'p2', article: '0020', category: null, supplierName: null }),
      ]);
      expect(preview.categories).toEqual(['комплектуючі']);
      expect(preview.productGroups).toEqual(['метиз']);
      expect(preview.suppliers).toEqual(['Кріпмаркет']);
    });

    /**
     * Audit finding, 2026-12-13. `issue()` debits the DEFAULT warehouse,
     * but the line used to show `Product.qty` — the total across every
     * warehouse. On production 5 of 252 stock rows live on a second
     * warehouse, so for those the sheet promised material the movement
     * would then take from a shelf that does not have it, driving the
     * default warehouse negative (applyMovement increments, it has no
     * floor at zero). The number and the button must agree.
     */
    it('shows what is on the shelf the issue will debit, not the company-wide total', async () => {
      const preview = await service.previewForOrder(user, 'ord1');

      expect(prisma.tenant.warehouseStock.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ warehouseId: 'wMain' }) }),
      );
      expect(preview.lines.find((l) => l.productId === 'p1')?.stockQty).toBe(10);
      expect(preview.lines.find((l) => l.productId === 'p2')?.stockQty).toBe(0);
    });

    it('falls back to the company-wide total when no default warehouse is configured — issuing refuses later, with its own error', async () => {
      prisma.tenant.warehouse.findFirst.mockResolvedValueOnce(null);

      const preview = await service.previewForOrder(user, 'ord1');

      expect(preview.lines.find((l) => l.productId === 'p1')?.stockQty).toBe(100);
    });

    it('forms the document from the chosen products only', async () => {
      await service.createForOrder(user, 'ord1', undefined, ['p2']);

      const lines = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data.lines.create;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ productId: 'p2', articleSnapshot: '0020' });
    });

    it('still forms the whole sheet when nothing was chosen', async () => {
      await service.createForOrder(user, 'ord1');

      expect(prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data.lines.create).toHaveLength(2);
    });

    /**
     * The quantities in the preview and in the document must come from
     * the same place, or somebody picks 6 and the storekeeper is asked
     * for 10.
     */
    it('carries the same quantity the preview showed, remainder and all', async () => {
      prisma.tenant.materialIssueRequestLine.groupBy.mockResolvedValue([{ productId: 'p1', _sum: { issuedQty: 4 } }]);

      const preview = await service.previewForOrder(user, 'ord1');
      await service.createForOrder(user, 'ord1', undefined, ['p1']);

      const line = prisma.tenant.materialIssueRequest.create.mock.calls[0][0].data.lines.create[0];
      expect(preview.lines.find((l) => l.productId === 'p1')?.requiredQty).toBe(6);
      expect(line.requiredQty).toBe(6);
    });
  });

});
