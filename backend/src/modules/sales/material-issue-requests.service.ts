import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { CodedBadRequestException, CodedConflictException, CodedNotFoundException } from '../../common/api-exceptions';
import { StockService } from '../inventory/stock.service';
import { StockReservationService } from '../inventory/stock-reservation.service';
import { CustomerOrderShortageService } from './customer-order-shortage.service';
import { AddIssueLineDto, CreateAdHocIssueRequestDto, IssueMaterialDto, SavePickedDto } from './dto/material-issue-request.dto';

/**
 * Заявка на видачу в цех (2026-12-12 — "коли ми беремо якесь замовлення в
 * роботу щоб ми могли формувати заявку на потреби для виробництва
 * комірнику і він складав та віддавав в цех все що нам потрібно для
 * роботи на це замовлення, бо він не буде для кожного вироба окремо
 * збирати і віддавати зі склада а зразу на все замовлення").
 *
 * WHY THIS EXISTS AT ALL. Material used to leave the warehouse in exactly
 * one place — `ProductionOrdersService#start` — unconditionally, per
 * batch, the moment a виріб was launched. That is why launching needed
 * stock to exist (and why `allowShortage`, used on 24 of this company's
 * 64 batches, had to). It also meant the storekeeper was implicitly
 * picking per виріб, which is not how anybody works: one real order here
 * needs 100–143 distinct products, measured.
 *
 * So issuing moved here. One document per CUSTOMER ORDER, picked once,
 * handed over in as many trips as it takes, and THAT is where stock is
 * written off.
 *
 * WHY IT LIVES IN SalesModule, not InventoryModule, even though the
 * storekeeper is its user: SalesModule already imports InventoryModule
 * (reservations at order creation). The reverse import would be a cycle.
 * The route path and the screens are free to say "Склад" regardless.
 */
@Injectable()
export class MaterialIssueRequestsService {
  private readonly logger = new Logger(MaterialIssueRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stockService: StockService,
    private readonly stockReservationService: StockReservationService,
    private readonly shortageService: CustomerOrderShortageService,
  ) {}

  /**
   * Same atomic per-company counter as PurchaseOrder.number — inlined for
   * the same reason that one is (importing DocumentNumberingService from
   * here would close a module cycle).
   */
  private async nextNumber(user: RequestUser): Promise<string> {
    const year = new Date().getFullYear();
    const rows = await this.prisma.tenant.$queryRaw<Array<{ lastValue: number }>>(
      Prisma.sql`
        INSERT INTO company_document_counters ("companyId", "counterKey", "lastValue", "updatedAt")
        VALUES (${user.companyId}::uuid, ${`MATERIAL_ISSUE_REQUEST_${year}`}, 1, now())
        ON CONFLICT ("companyId", "counterKey")
        DO UPDATE SET "lastValue" = company_document_counters."lastValue" + 1, "updatedAt" = now()
        RETURNING "lastValue"
      `,
    );
    return `ВЦ-${year}-${String(Number(rows[0].lastValue)).padStart(4, '0')}`;
  }

  /**
   * Forms the document for one customer order.
   *
   * Quantities come from `CustomerOrderShortageService#getOrderProductRequirements`
   * — the order-wide pool, never a fresh BOM walk — and are then frozen
   * into the lines. What is ALREADY issued on earlier requests for the
   * same order is subtracted, so re-forming after a partial handover asks
   * for the remainder rather than for everything again.
   */
  /**
   * What this order still owes the shop, with everything needed to
   * decide what to send NOW (2026-12-13 — "щоб ми могли обирати що саме
   * нам поки треба з цього замовлення чи по категорії чи типу чи по
   * постачальнику").
   *
   * Creates nothing. The quantities are exactly what `createForOrder`
   * would freeze into the lines — same pool, same subtraction of what
   * earlier заявки already issued — so what the picker shows and what
   * the document gets cannot drift apart.
   */
  async previewForOrder(user: RequestUser, customerOrderId: string) {
    const lines = await this.buildOrderLines(user, customerOrderId);
    return {
      lines,
      // The values actually present on these lines, so the filters can
      // never offer a category that would return nothing.
      categories: [...new Set(lines.map((l) => l.category).filter(Boolean))].sort((a, b) => a!.localeCompare(b!, 'uk')),
      productGroups: [...new Set(lines.map((l) => l.productGroup).filter(Boolean))].sort((a, b) => a!.localeCompare(b!, 'uk')),
      suppliers: [...new Set(lines.map((l) => l.supplierName).filter(Boolean))].sort((a, b) => a!.localeCompare(b!, 'uk')),
    };
  }

  /**
   * The order's outstanding requirement, one row per product. Shared by
   * the preview above and by `createForOrder` below — one source, so the
   * sheet somebody chose from is the sheet they get.
   */
  private async buildOrderLines(user: RequestUser, customerOrderId: string) {
    const order = await this.prisma.tenant.customerOrder.findUnique({ where: { id: customerOrderId } });
    if (!order) throw new CodedNotFoundException('CUSTOMER_ORDER_NOT_FOUND', 'Customer order not found.');

    const required = await this.shortageService.getOrderProductRequirements(user, customerOrderId);
    if (required.size === 0) {
      throw new CodedBadRequestException(
        'MATERIAL_ISSUE_REQUEST_EMPTY',
        'This order needs no materials — nothing to issue.',
      );
    }

    // Everything already handed over for this order, on any earlier
    // request. Without this, forming a second document after a partial
    // pick would ask the storekeeper for the full quantity twice.
    const previous = await this.prisma.tenant.materialIssueRequestLine.groupBy({
      by: ['productId'],
      where: { request: { customerOrderId, status: { not: 'CANCELLED' } } },
      _sum: { issuedQty: true },
    });
    const alreadyIssued = new Map(previous.map((row) => [row.productId, Number(row._sum.issuedQty ?? 0)]));

    const products = await this.prisma.tenant.product.findMany({
      where: { id: { in: [...required.keys()] } },
      select: {
        id: true,
        article: true,
        name: true,
        category: true,
        productGroup: true,
        qty: true,
        unit: { select: { name: true } },
        // One supplier per row is what a filter can work with: the
        // default one if somebody marked it, otherwise whichever is
        // there. Products with several are the exception here.
        suppliers: { select: { isDefault: true, supplier: { select: { name: true } } } },
      },
    });
    const productById = new Map(products.map((p) => [p.id, p]));
    // Same "what can actually go out" number the заявка itself shows —
    // see issuableStockByProduct.
    const onHand = await this.issuableStockByProduct([...required.keys()]);

    return [...required.entries()]
      .map(([productId, requiredQty]) => ({ productId, outstanding: requiredQty - (alreadyIssued.get(productId) ?? 0) }))
      .filter((line) => line.outstanding > 0.0005)
      .map((line) => {
        const product = productById.get(line.productId);
        const supplier = product?.suppliers.find((s) => s.isDefault) ?? product?.suppliers[0];
        return {
          productId: line.productId,
          requiredQty: line.outstanding,
          article: product?.article ?? '—',
          name: product?.name ?? '—',
          category: product?.category?.trim() || null,
          productGroup: product?.productGroup?.trim() || null,
          supplierName: supplier?.supplier.name ?? null,
          stockQty: onHand.get(line.productId) ?? 0,
          unit: product?.unit?.name ?? null,
        };
      })
      .sort((a, b) => a.article.localeCompare(b.article, 'uk'));
  }

  async createForOrder(user: RequestUser, customerOrderId: string, comment?: string, productIds?: string[]) {
    const order = await this.prisma.tenant.customerOrder.findUnique({ where: { id: customerOrderId } });
    if (!order) throw new CodedNotFoundException('CUSTOMER_ORDER_NOT_FOUND', 'Customer order not found.');

    const all = await this.buildOrderLines(user, customerOrderId);
    /*
     * An explicit selection means "this is what the shop needs now"
     * (2026-12-13). Leaving it out still forms the whole sheet, which is
     * what the button on the order page does. What is NOT sent stays
     * outstanding and comes back in the next заявка for this order —
     * the already-issued subtraction above is per product, so nothing is
     * lost by sending part of it today.
     */
    const wanted = productIds?.length ? new Set(productIds) : null;
    const lines = (wanted ? all.filter((line) => wanted.has(line.productId)) : all).map((line) => ({
      productId: line.productId,
      requiredQty: line.requiredQty,
      articleSnapshot: line.article,
      nameSnapshot: line.name,
    }));

    if (lines.length === 0) {
      throw new CodedBadRequestException(
        'MATERIAL_ISSUE_REQUEST_NOTHING_OUTSTANDING',
        'Everything this order needs has already been issued.',
      );
    }

    const number = await this.nextNumber(user);
    const request = await this.prisma.tenant.materialIssueRequest.create({
      data: {
        customerOrderId,
        number,
        // Чернетка (2026-12-13): the document is formed, but the
        // storekeeper does not see it until somebody presses «Надіслати».
        status: 'DRAFT',
        comment: comment ?? null,
        createdById: user.userId,
        /*
         * No `companyId` on the nested lines, and that is not an
         * oversight (2026-12-13 — the button threw
         * `Unknown argument 'companyId'` for everyone, so no заявка
         * could ever be created).
         *
         * MaterialIssueRequestLine reaches its request through the
         * composite relation `[companyId, requestId]`, so in a nested
         * create Prisma takes BOTH of those from the parent row and
         * rejects the generated type that would let you pass them
         * yourself. Stamping companyId here — which every other create
         * in this codebase does, because the tenant extension only
         * stamps the TOP-LEVEL payload — is what made Prisma fall back
         * to the checked input variant and reject the tenant
         * extension's own, perfectly valid, top-level companyId.
         *
         * The row still gets the right companyId: it comes from the
         * parent request. There is a test on exactly that below.
         */
        lines: { create: lines },
      } as never,
      include: { lines: true },
    });

    this.logger.log(`Material issue request ${number}: ${lines.length} line(s) for order ${order.orderNumber}.`);
    return this.findOne(user, request.id);
  }

  /**
   * Чернетка must be invisible to the warehouse (2026-12-13 — "так
   * потрібен крок спочатку чернетка"). Whoever may form and send the
   * document is whoever may see it before it is sent, and that is the
   * same key the create/send routes already require.
   *
   * Read from the role rather than carried on RequestUser because the
   * token only holds `roleId` — the same lookup TenantScopeInterceptor
   * does for `@RequirePermissions`, which cannot help here: this is a
   * filter inside one route, not a gate on the whole route.
   */
  private async canSeeDrafts(user: RequestUser): Promise<boolean> {
    const role = await this.prisma.tenant.role.findUnique({
      where: { id: user.roleId },
      include: { permissions: { include: { permission: true } } },
    });
    return Boolean(role?.permissions.some((rp) => rp.permission.key === 'customer-orders:manage'));
  }

  /**
   * Заявка без замовлення (2026-12-13 — "щоб адміністратор міг
   * відправляти заявку комірнику не тільки з замовлень а й просто
   * вибираючи те що потрібно").
   *
   * Everything downstream is identical to an order-based request —
   * draft, edit, send, pick, issue — and the handover posts the same
   * PRODUCTION_CONSUMPTION movement. The two differences are structural,
   * not procedural: the lines are whatever was chosen rather than what a
   * requirements pool produced, and there is no reservation to close
   * when the material goes out.
   */
  async createAdHoc(user: RequestUser, dto: CreateAdHocIssueRequestDto) {
    const productIds = [...new Set(dto.lines.map((l) => l.productId))];
    const products = await this.prisma.tenant.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, article: true, name: true },
    });
    const productById = new Map(products.map((p) => [p.id, p]));
    const missing = productIds.filter((id) => !productById.has(id));
    if (missing.length > 0) {
      throw new CodedBadRequestException('PRODUCT_NOT_FOUND', `Product ${missing[0]} not found.`);
    }

    // The same product twice in one sheet is a slip, not two requests —
    // and the (requestId, productId) unique index would reject it anyway.
    const merged = new Map<string, number>();
    for (const line of dto.lines) {
      merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.requiredQty);
    }

    const lines = [...merged.entries()]
      .map(([productId, requiredQty]) => {
        const product = productById.get(productId)!;
        return { productId, requiredQty, articleSnapshot: product.article, nameSnapshot: product.name };
      })
      .sort((a, b) => a.articleSnapshot.localeCompare(b.articleSnapshot, 'uk'));

    const number = await this.nextNumber(user);
    const request = await this.prisma.tenant.materialIssueRequest.create({
      data: {
        number,
        status: 'DRAFT',
        comment: dto.comment ?? null,
        createdById: user.userId,
        // No companyId on the nested lines — see createForOrder.
        lines: { create: lines },
      } as never,
    });

    this.logger.log(`Material issue request ${number} (no order): ${lines.length} line(s).`);
    return this.findOne(user, request.id);
  }

  async list(user: RequestUser, filters: { status?: string; customerOrderId?: string } = {}) {
    const seesDrafts = await this.canSeeDrafts(user);
    const requests = await this.prisma.tenant.materialIssueRequest.findMany({
      where: {
        ...(filters.status ? { status: filters.status as never } : {}),
        ...(filters.customerOrderId ? { customerOrderId: filters.customerOrderId } : {}),
        ...(seesDrafts ? {} : { status: { not: 'DRAFT' as never } }),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        customerOrder: { select: { id: true, orderNumber: true, clientName: true, deadline: true } },
        lines: { select: { requiredQty: true, issuedQty: true } },
      },
    });

    return requests.map((request) => {
      const lines = request.lines as Array<{ requiredQty: unknown; issuedQty: unknown }>;
      const outstanding = lines.filter((l) => Number(l.issuedQty) + 0.0005 < Number(l.requiredQty)).length;
      return {
        id: request.id,
        number: request.number,
        status: request.status,
        createdAt: request.createdAt,
        issuedAt: request.issuedAt,
        closedAt: request.closedAt,
        customerOrder: request.customerOrder,
        lineCount: lines.length,
        outstandingLineCount: outstanding,
      };
    });
  }

  /**
   * How many заявки the warehouse still owes something on — the number
   * the sidebar badges (2026-12-13 — "в меню буде підсвічуватись
   * кількість заявок поки вона не обробить і не видасть").
   *
   * PICKING and PARTIALLY_ISSUED count exactly like NEW: a half-gathered
   * sheet is still work in front of the storekeeper, and that is the
   * question the badge answers. DRAFT never counts — the warehouse
   * cannot see those at all — and ISSUED/CLOSED/CANCELLED are done.
   *
   * A dedicated count rather than the list: this runs on every screen,
   * every minute, for every storekeeper, and it has no business pulling
   * every document and its lines to end up with one integer.
   */
  async openCount(user: RequestUser): Promise<{ count: number }> {
    const count = await this.prisma.tenant.materialIssueRequest.count({
      where: { status: { in: ['NEW', 'PICKING', 'PARTIALLY_ISSUED'] } },
    });
    return { count };
  }

  async findOne(user: RequestUser, id: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({
      where: { id },
      include: {
        customerOrder: { select: { id: true, orderNumber: true, clientName: true, deadline: true } },
        createdBy: { select: { id: true, fullName: true } },
        issuedBy: { select: { id: true, fullName: true } },
        closedBy: { select: { id: true, fullName: true } },
        lines: { orderBy: { articleSnapshot: 'asc' } },
      },
    });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    // A draft is not found rather than forbidden, for the same reason the
    // list hides it: as far as the warehouse is concerned it does not
    // exist yet, and a 403 would say otherwise.
    if (request.status === 'DRAFT' && !(await this.canSeeDrafts(user))) {
      throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    }

    // Stock beside every line: the storekeeper is standing at the shelf
    // deciding what can actually go, and "скільки є" is the one number
    // that question needs.
    const lines = request.lines as Array<{ productId: string; requiredQty: unknown; issuedQty: unknown; [k: string]: unknown }>;
    const productIds = lines.map((l) => l.productId);
    const products = await this.prisma.tenant.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, qty: true, unit: { select: { name: true } } },
    });
    const stockById = new Map(products.map((p) => [p.id, p]));
    const onHandById = await this.issuableStockByProduct(productIds);

    return {
      id: request.id,
      number: request.number,
      status: request.status,
      comment: request.comment,
      createdAt: request.createdAt,
      issuedAt: request.issuedAt,
      customerOrder: request.customerOrder,
      createdBy: request.createdBy,
      issuedBy: request.issuedBy,
      // Who said "that is all of it", when, and why — shown next to the
      // status, because a closed document with no author is a decision
      // nobody owns.
      closedBy: request.closedBy,
      closedAt: request.closedAt,
      closeReason: request.closeReason,
      lines: lines.map((line) => ({
        id: line.id as string,
        productId: line.productId,
        article: line.articleSnapshot as string,
        name: line.nameSnapshot as string,
        requiredQty: Number(line.requiredQty),
        pickedQty: Number(line.pickedQty),
        issuedQty: Number(line.issuedQty),
        note: (line.note as string | null) ?? null,
        stockQty: onHandById.get(line.productId) ?? 0,
        unit: stockById.get(line.productId)?.unit?.name ?? null,
      })),
    };
  }

  /**
   * Hands the draft over to the warehouse. The one moment the document
   * becomes real for the storekeeper — before this it is not in their
   * list at all.
   */
  async send(user: RequestUser, id: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id }, include: { lines: true } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    if (request.status !== 'DRAFT') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_ALREADY_SENT', 'This request has already been sent to the warehouse.');
    }
    if (request.lines.length === 0) {
      throw new CodedBadRequestException('MATERIAL_ISSUE_REQUEST_EMPTY', 'An empty request cannot be sent — add at least one line.');
    }

    await this.prisma.tenant.materialIssueRequest.update({ where: { id }, data: { status: 'NEW' } });
    this.logger.log(`Material issue request ${request.number} sent to the warehouse: ${request.lines.length} line(s).`);
    return this.findOne(user, id);
  }

  /**
   * A line the requirements did not produce — consumables, something the
   * BOM does not carry, a replacement the shop asked for by phone. Only
   * while the document is still a draft: once the storekeeper has it,
   * changing what was asked for behind their back is how a pick list and
   * a shelf stop agreeing.
   */
  async addLine(user: RequestUser, id: string, dto: AddIssueLineDto) {
    const request = await this.requireDraft(id);

    const product = await this.prisma.tenant.product.findUnique({
      where: { id: dto.productId },
      select: { id: true, article: true, name: true },
    });
    if (!product) throw new CodedNotFoundException('PRODUCT_NOT_FOUND', 'Product not found.');

    const existing = await this.prisma.tenant.materialIssueRequestLine.findFirst({
      where: { requestId: id, productId: dto.productId },
    });
    if (existing) {
      // Adding the same product twice would hit the (requestId, productId)
      // unique index anyway — adding to the line that is already there is
      // what the person meant.
      await this.prisma.tenant.materialIssueRequestLine.update({
        where: { id: existing.id },
        data: { requiredQty: { increment: dto.requiredQty } },
      });
      return this.findOne(user, id);
    }

    await this.prisma.tenant.materialIssueRequestLine.create({
      data: {
        requestId: request.id,
        productId: product.id,
        requiredQty: dto.requiredQty,
        articleSnapshot: product.article,
        nameSnapshot: product.name,
        note: dto.note ?? null,
      } as never,
    });
    return this.findOne(user, id);
  }

  /** Same draft-only rule as `addLine`, and for the same reason. */
  async removeLine(user: RequestUser, id: string, lineId: string) {
    await this.requireDraft(id);
    const line = await this.prisma.tenant.materialIssueRequestLine.findUnique({ where: { id: lineId } });
    if (!line || line.requestId !== id) {
      throw new CodedBadRequestException('MATERIAL_ISSUE_LINE_NOT_FOUND', `Line ${lineId} does not belong to this request.`);
    }
    await this.prisma.tenant.materialIssueRequestLine.delete({ where: { id: lineId } });
    return this.findOne(user, id);
  }

  private async requireDraft(id: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    if (request.status !== 'DRAFT') {
      throw new CodedConflictException(
        'MATERIAL_ISSUE_REQUEST_NOT_DRAFT',
        'This request is already with the warehouse — its lines can no longer be added or removed.',
      );
    }
    return request;
  }

  /**
   * The storekeeper's working copy: what they have gathered, their
   * corrections to the asked-for quantity, and their notes.
   *
   * TOUCHES NO STOCK, deliberately (2026-12-12 — "він передивиться
   * можливо редагує якусь кількість, збере на складі що видати, і після
   * того аж як сам підтвердить списання воно спишеться зі складу"). The
   * first cut of this feature wrote material off on every submit, which
   * made "save my progress" and "hand it over" the same irreversible
   * act. Saving can now be done as many times as the pick takes.
   */
  async savePicked(user: RequestUser, id: string, dto: SavePickedDto) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id }, include: { lines: true } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    if (request.status === 'CANCELLED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CANCELLED', 'This request was cancelled.');
    }
    if (request.status === 'CLOSED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CLOSED', 'This request is closed — reopen it to gather anything else.');
    }

    const known = new Set((request.lines as Array<{ id: string }>).map((l) => l.id));
    for (const line of dto.lines) {
      if (!known.has(line.lineId)) {
        throw new CodedBadRequestException('MATERIAL_ISSUE_LINE_NOT_FOUND', `Line ${line.lineId} does not belong to this request.`);
      }
      await this.prisma.tenant.materialIssueRequestLine.update({
        where: { id: line.lineId },
        data: {
          pickedQty: line.pickedQty,
          ...(line.requiredQty !== undefined ? { requiredQty: line.requiredQty } : {}),
          ...(line.note !== undefined ? { note: line.note || null } : {}),
        },
      });
    }

    return this.refreshStatus(user, id);
  }

  /**
   * Hands material over — the ONE place raw material now leaves the
   * warehouse for production.
   *
   * Posts a PRODUCTION_CONSUMPTION movement per line and closes this
   * order's reservation for the same quantity, exactly as
   * `ProductionOrdersService#start` used to do per batch. Partial by
   * design: the storekeeper sends what they actually carried.
   */
  async issue(user: RequestUser, id: string, dto: IssueMaterialDto) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id }, include: { lines: true } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    if (request.status === 'CANCELLED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CANCELLED', 'This request was cancelled — nothing more can be issued against it.');
    }
    if (request.status === 'CLOSED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CLOSED', 'This request is closed — reopen it before issuing anything else.');
    }

    const lines = request.lines as Array<{ id: string; productId: string; requiredQty: unknown; pickedQty: unknown; issuedQty: unknown }>;
    const lineById = new Map(lines.map((l) => [l.id, l]));
    const warehouseId = dto.warehouseId ?? (await this.resolveDefaultWarehouseId());

    // No explicit lines means "confirm what I gathered" — the button the
    // storekeeper actually presses. Explicit lines stay supported for
    // handing over something other than the saved figure.
    const entries = dto.lines ?? lines.filter((l) => Number(l.pickedQty) > 0).map((l) => ({ lineId: l.id, qty: Number(l.pickedQty) }));
    if (entries.length === 0) {
      throw new CodedBadRequestException('MATERIAL_ISSUE_NOTHING_TO_ISSUE', 'Nothing has been gathered to issue.');
    }

    let issuedAnything = false;
    for (const entry of entries) {
      const line = lineById.get(entry.lineId);
      if (!line) {
        throw new CodedBadRequestException('MATERIAL_ISSUE_LINE_NOT_FOUND', `Line ${entry.lineId} does not belong to this request.`);
      }
      if (entry.qty <= 0) continue;

      // No ceiling at requiredQty on purpose: a fitter who needs three
      // more bolts than the BOM says should not need a new document, and
      // the ledger records what physically left either way.
      await this.stockService.applyMovement(user, {
        productId: line.productId,
        warehouseId,
        type: 'PRODUCTION_CONSUMPTION',
        qtyDelta: -entry.qty,
        comment: `Видача в цех ${request.number}`,
        sourceType: 'MaterialIssueRequest',
        sourceId: request.id,
      });

      // Close this order's hold for what just went out. STOCK first, then
      // whatever was being held against an incoming purchase — same order
      // production start used.
      //
      // An order-less заявка (2026-12-13) has no hold to close: nothing
      // ever reserved this material for anything, so the movement above
      // is the whole story.
      if (request.customerOrderId) {
        let remaining = entry.qty;
        for (const source of ['STOCK', 'PURCHASE'] as const) {
          if (remaining <= 0) break;
          const consumed = await this.stockReservationService.consume(
            user,
            { productId: line.productId, warehouseId, customerOrderId: request.customerOrderId, source },
            remaining,
          );
          remaining -= consumed;
        }
      }

      await this.prisma.tenant.materialIssueRequestLine.update({
        where: { id: line.id },
        // The working copy is spent once it is confirmed, so a second
        // confirmation cannot hand the same material over twice.
        data: { issuedQty: { increment: entry.qty }, pickedQty: 0 },
      });
      issuedAnything = true;
    }

    if (!issuedAnything) {
      throw new CodedBadRequestException('MATERIAL_ISSUE_NOTHING_TO_ISSUE', 'No quantity was given to issue.');
    }

    return this.refreshStatus(user, request.id);
  }

  /**
   * Recomputes the header status from the lines. Called after every
   * issue, so the status can never drift from what the lines say — the
   * sort of thing that silently rots when two places maintain it.
   */
  private async refreshStatus(user: RequestUser, id: string) {
    const lines = await this.prisma.tenant.materialIssueRequestLine.findMany({ where: { requestId: id } });
    const anyIssued = lines.some((l) => Number(l.issuedQty) > 0);
    const anyPicked = lines.some((l) => Number(l.pickedQty) > 0);
    const allIssued = lines.every((l) => Number(l.issuedQty) + 0.0005 >= Number(l.requiredQty));
    // PICKING is the state that makes the two steps visible from the
    // list: somebody is gathering this, and the warehouse has not moved.
    const status = allIssued ? 'ISSUED' : anyIssued ? 'PARTIALLY_ISSUED' : anyPicked ? 'PICKING' : 'NEW';

    const current = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id }, select: { issuedById: true, status: true } });
    // Editing a draft (quantities, lines) runs through the same save path
    // as a sent document, so without this a single edit would publish it
    // to the storekeeper behind the author's back.
    if (current?.status === 'DRAFT') return this.findOne(user, id);
    /*
     * A closed or cancelled document stays that way (2026-12-28). Both
     * guards above already refuse the write paths that lead here, but
     * this is the function that OWNS the header status, and leaving it
     * able to recompute PARTIALLY_ISSUED over a closed request is how
     * the badge would quietly come back.
     */
    if (current?.status === 'CLOSED' || current?.status === 'CANCELLED') return this.findOne(user, id);
    await this.prisma.tenant.materialIssueRequest.update({
      where: { id },
      data: {
        status: status as never,
        // Stamped on the FIRST handover, not the last: the person the
        // shop floor asks about this material is whoever started the pick.
        issuedById: current?.issuedById ?? (anyIssued ? user.userId : null),
        issuedAt: allIssued ? new Date() : null,
      },
    });
    return this.findOne(user, id);
  }

  /**
   * «Більше не видаватиметься» (2026-12-28 — "комірник ... видав частково
   * а не все що в запиті, якщо більше нічого не планується видаватись але
   * сповіщення збоку висить, але фактично видачі більше не буде").
   *
   * The заявка that prompted this, ВЦ-2026-0013, had 18 of its 58 lines
   * issued in full, 6 part-issued and 34 untouched, and had been sitting
   * in the storekeeper's badge since 21 December because nothing in the
   * flow could say "that is all of it". The only terminal state on offer
   * was «Скасовано», which over 18 genuinely issued lines would have been
   * a false record.
   *
   * So this is its own status. What it does NOT do matters as much:
   *  - nothing is written off or returned — the ledger already records
   *    every handover, and closing is a statement about the FUTURE;
   *  - the unissued remainder is not forfeited. `buildOrderLines`
   *    subtracts `issuedQty` only, so a later заявка for the same order
   *    asks for exactly what never went out.
   */
  async close(user: RequestUser, id: string, reason?: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({
      where: { id },
      include: { lines: { select: { requiredQty: true, issuedQty: true } } },
    });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    // A draft was never handed to the warehouse, so there is nothing to
    // declare finished — that one is deleted or sent, not closed.
    if (request.status === 'DRAFT') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_DRAFT', 'A draft cannot be closed — send it or delete it.');
    }
    if (request.status === 'CLOSED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CLOSED', 'This request is already closed.');
    }
    if (request.status === 'CANCELLED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_CANCELLED', 'This request was cancelled.');
    }
    /*
     * Fully issued means ISSUED, and that is already a finished state —
     * closing it would replace a precise word with a vaguer one. The
     * button is hidden there too; this is the server saying the same.
     */
    const lines = request.lines as Array<{ requiredQty: unknown; issuedQty: unknown }>;
    if (lines.length > 0 && lines.every((l) => Number(l.issuedQty) + 0.0005 >= Number(l.requiredQty))) {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_FULLY_ISSUED', 'Everything on this request was issued — it is already finished.');
    }

    await this.prisma.tenant.materialIssueRequest.update({
      where: { id },
      data: {
        status: 'CLOSED',
        closedById: user.userId,
        closedAt: new Date(),
        closeReason: reason?.trim() || null,
      },
    });
    const outstanding = lines.filter((l) => Number(l.issuedQty) + 0.0005 < Number(l.requiredQty)).length;
    this.logger.log(`Material issue request ${request.number} closed by ${user.userId} with ${outstanding}/${lines.length} line(s) unissued.`);
    return this.findOne(user, id);
  }

  /**
   * Undo (2026-12-28). Closing is a judgement call made at a shelf, and
   * the shop changing its mind the next morning must not require a new
   * 58-line document — the picked quantities and notes on this one are
   * still the state of play.
   *
   * Hands the status back to `refreshStatus`, which derives it from the
   * lines, so a reopened request lands on exactly the state its lines
   * describe rather than on whatever it was before it closed.
   */
  async reopen(user: RequestUser, id: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    if (request.status !== 'CLOSED') {
      throw new CodedConflictException('MATERIAL_ISSUE_REQUEST_NOT_CLOSED', 'Only a closed request can be reopened.');
    }
    await this.prisma.tenant.materialIssueRequest.update({
      where: { id },
      // Cleared, not kept: a reopened document is open, and a stale
      // «закрив такий-то» next to it reads as still closed.
      data: { status: 'NEW', closedById: null, closedAt: null, closeReason: null },
    });
    return this.refreshStatus(user, id);
  }

  /** Calling the document off. Already-issued quantities stay issued — the material is physically in the shop, and pretending otherwise would be a lie to the ledger. */
  async cancel(user: RequestUser, id: string) {
    const request = await this.prisma.tenant.materialIssueRequest.findUnique({ where: { id } });
    if (!request) throw new CodedNotFoundException('MATERIAL_ISSUE_REQUEST_NOT_FOUND', 'Material issue request not found.');
    await this.prisma.tenant.materialIssueRequest.update({ where: { id }, data: { status: 'CANCELLED' } });
    return this.findOne(user, id);
  }

  /**
   * Скільки є САМЕ ТАМ, звідки видача спише (2026-12-13 audit).
   *
   * The line used to show `Product.qty`, which is the denormalized total
   * across every warehouse, while `issue()` debits the default one. On
   * production that is 247 rows on «Основний склад» and 5 on «Склад
   * інструментів» — so for those five the sheet promised stock that the
   * movement would then take from a shelf that does not have it, driving
   * the default warehouse negative (applyMovement increments, it does not
   * guard). Showing the issuable quantity makes the number and the button
   * agree.
   *
   * No default warehouse configured: fall back to the company-wide total
   * rather than showing zeroes everywhere — issuing will refuse with its
   * own clear error long before anything moves.
   */
  private async issuableStockByProduct(productIds: string[]): Promise<Map<string, number>> {
    if (productIds.length === 0) return new Map();
    const warehouse = await this.prisma.tenant.warehouse.findFirst({ where: { isDefault: true, deletedAt: null } });
    if (!warehouse) {
      const products = await this.prisma.tenant.product.findMany({
        where: { id: { in: productIds } },
        select: { id: true, qty: true },
      });
      return new Map(products.map((p) => [p.id, Number(p.qty ?? 0)]));
    }
    const rows = await this.prisma.tenant.warehouseStock.findMany({
      where: { warehouseId: warehouse.id, productId: { in: productIds } },
      select: { productId: true, qty: true },
    });
    return new Map(rows.map((row) => [row.productId, Number(row.qty)]));
  }

  private async resolveDefaultWarehouseId(): Promise<string> {
    const warehouse = await this.prisma.tenant.warehouse.findFirst({ where: { isDefault: true, deletedAt: null } });
    if (!warehouse) {
      throw new CodedBadRequestException('MATERIAL_ISSUE_NO_DEFAULT_WAREHOUSE', 'No default warehouse configured — cannot determine where to issue from.');
    }
    return warehouse.id;
  }
}
