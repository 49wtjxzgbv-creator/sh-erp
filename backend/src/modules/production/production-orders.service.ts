import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { CodedBadRequestException, CodedConflictException, CodedNotFoundException } from '../../common/api-exceptions';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { StockReservationService } from '../inventory/stock-reservation.service';
import { StockService } from '../inventory/stock.service';
import { SubAssemblyReservationService } from '../inventory/sub-assembly-reservation.service';
import {
  CreateProductionOrderDto,
  QueryProductionOrdersDto,
  SetProductionOrderStagePlanDto,
  SetProductionOrderWorkersDto,
  StartProductionOrderDto,
} from './dto/production-order.dto';
import { FinishedGoodsService } from './finished-goods.service';
import { ProductionExecutionsService } from './production-executions.service';

interface ShortageLine {
  kind: 'PRODUCT' | 'ASSEMBLY';
  productId?: string;
  subAssemblyId?: string;
  needed: number;
  available: number;
}

/**
 * The primary production workflow (ProductionOrders.gs, Phase 1 §3.3/§6.4) —
 * the full reserve → start lifecycle, distinct from BOM module's
 * reservation-free `AssembliesService.produce()` (Phase 1 §6.1's "two
 * parallel make-a-product paths", never to be collapsed into one).
 *
 * Key design point ported faithfully from the legacy behavior: when the
 * locked BOM version contains an ASSEMBLY-type line (a sub-assembly),
 * `start()` does NOT recursively expand that sub-assembly down to raw
 * materials. It consumes already-manufactured FinishedGood units of that
 * sub-assembly instead (FIFO, oldest `manufactureDate` first — the ported
 * `consumeFinishedGoods_`), exactly like the legacy system required the
 * sub-assembly to have gone through its own prior ProductionOrder first.
 * This is why no multi-level BOM flattening is needed here: each
 * FinishedGood's `unitCostLocalEur`/`unitCostGermanEur` already carries the
 * fully-recursive cost that was frozen when THAT unit was produced, so
 * summing the consumed units' stored costs is the correct materials cost
 * contribution for this line — recomputing it recursively again would
 * double-count and would also violate cost freezing (Phase 1 §6.4).
 */
@Injectable()
export class ProductionOrdersService {
  private readonly logger = new Logger(ProductionOrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly stockService: StockService,
    private readonly stockReservationService: StockReservationService,
    private readonly subAssemblyReservationService: SubAssemblyReservationService,
    private readonly finishedGoodsService: FinishedGoodsService,
    private readonly productionExecutionsService: ProductionExecutionsService,
  ) {}

  // ============================================================
  // Create / query / cancel
  // ============================================================

  /**
   * Reserve step — does NOT touch physical stock. Locks in the assembly's
   * *current* AssemblyVersion (its most recent saved BOM snapshot) so a
   * later BOM edit never retroactively changes this order (Phase 1 §6.4,
   * AssemblyVersion's own header comment).
   */
  async create(user: RequestUser, dto: CreateProductionOrderDto) {
    const assembly = await this.prisma.tenant.assembly.findUnique({ where: { id: dto.assemblyId } });
    if (!assembly) throw new CodedNotFoundException('PRODUCTION_ASSEMBLY_NOT_FOUND', 'Assembly not found.');

    const latestVersion = await this.prisma.tenant.assemblyVersion.findFirst({
      where: { assemblyId: dto.assemblyId },
      orderBy: { versionNumber: 'desc' },
    });
    if (!latestVersion) {
      throw new CodedBadRequestException(
        'PRODUCTION_NO_BOM_SAVED',
        'This assembly has no saved BOM yet — save its component list (PUT /assemblies/:id/components) before creating a production order.',
      );
    }

    if (dto.workers && dto.workers.length > 0) {
      this.assertPercentagesNormalizable(dto.workers);
    }

    const order = await this.prisma.tenant.productionOrder.create({
      data: {
        assemblyId: dto.assemblyId,
        assemblyVersionId: latestVersion.id,
        unitsPlanned: dto.unitsPlanned,
        status: 'PLANNED',
        createdById: user.userId,
        comment: dto.comment,
        scheduledStartAt: dto.scheduledStartAt,
        scheduledEndAt: dto.scheduledEndAt,
        customerOrderItemId: dto.customerOrderItemId,
        subAssemblyForItemId: dto.subAssemblyForItemId,
      } as any,
    });

    if (dto.workers && dto.workers.length > 0) {
      await this.writeWorkers(order.id, dto.workers);
    }

    await this.createStagePlanSkeleton(order.id);

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.created',
      entityType: 'ProductionOrder',
      entityId: order.id,
      after: order,
    });

    return order;
  }

  /**
   * Auto-skeleton (План-графік §2, confirmed opt-in default): one
   * ProductionOrderStagePlan row per this company's active ProductionStage,
   * dates left null. Never guesses a date/duration — the user fills them in
   * later via setStagePlan. No-op for companies with no configured stages,
   * same fallback as start()'s "completes immediately if none configured."
   */
  private async createStagePlanSkeleton(productionOrderId: string) {
    const stages = await this.prisma.tenant.productionStage.findMany({ orderBy: { sortOrder: 'asc' } });
    if (stages.length === 0) return;
    await this.prisma.tenant.productionOrderStagePlan.createMany({
      data: stages.map((s) => ({
        productionOrderId,
        productionStageId: s.id,
        sortOrder: s.sortOrder,
      })) as any,
    });
  }

  /** Plan only — stage names always resolved from ProductionStage, never touches ProductionOrderStageEvent (fact). */
  async getStagePlan(user: RequestUser, id: string) {
    await this.findOne(user, id);
    return this.prisma.tenant.productionOrderStagePlan.findMany({
      where: { productionOrderId: id },
      orderBy: { sortOrder: 'asc' },
      include: { productionStage: true },
    });
  }

  /** Full replace, mirrors setWorkers. Each stage's window is independent — never auto-divided evenly across the batch (План-графік §2). */
  async setStagePlan(user: RequestUser, id: string, dto: SetProductionOrderStagePlanDto) {
    await this.findOne(user, id);

    const stageIds = dto.stages.map((s) => s.productionStageId);
    if (new Set(stageIds).size !== stageIds.length) {
      throw new CodedBadRequestException('PRODUCTION_STAGE_PLAN_DUPLICATE_STAGE', 'Each stage can appear at most once in the plan.');
    }
    const stages = await this.prisma.tenant.productionStage.findMany({ where: { id: { in: stageIds } } });
    if (stages.length !== stageIds.length) {
      throw new CodedNotFoundException('PRODUCTION_STAGE_PLAN_UNKNOWN_STAGE', 'One or more stages do not belong to this company.');
    }
    const sortOrderByStage = new Map(stages.map((s) => [s.id, s.sortOrder]));

    await this.prisma.tenant.productionOrderStagePlan.deleteMany({ where: { productionOrderId: id } });
    if (dto.stages.length > 0) {
      await this.prisma.tenant.productionOrderStagePlan.createMany({
        data: dto.stages.map((s) => ({
          productionOrderId: id,
          productionStageId: s.productionStageId,
          plannedStartAt: s.plannedStartAt,
          plannedEndAt: s.plannedEndAt,
          sortOrder: sortOrderByStage.get(s.productionStageId)!,
        })) as any,
      });
    }

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.stage_plan_updated',
      entityType: 'ProductionOrder',
      entityId: id,
      after: { stages: dto.stages },
    });

    return this.getStagePlan(user, id);
  }

  async findOne(user: RequestUser, id: string) {
    const order = await this.prisma.tenant.productionOrder.findUnique({
      where: { id },
      include: { workers: true, pickListItems: true, stageEvents: true, finishedGoods: true },
    });
    if (!order) throw new CodedNotFoundException('PRODUCTION_ORDER_NOT_FOUND', 'Production order not found.');
    return order;
  }

  async query(user: RequestUser, query: QueryProductionOrdersDto) {
    const where: Prisma.ProductionOrderWhereInput = {};
    if (query.status) where.status = query.status as any;
    if (query.assemblyId) where.assemblyId = query.assemblyId;

    const take = query.limit ?? 50;
    const skip = query.offset ?? 0;
    const [items, total] = await Promise.all([
      this.prisma.tenant.productionOrder.findMany({ where, orderBy: { createdAt: 'desc' }, take, skip }),
      this.prisma.tenant.productionOrder.count({ where }),
    ]);
    return { items: await this.withCustomerOrderRef(items as any[]), total, limit: take, offset: skip };
  }

  /**
   * "Який продаж це замовлення?" (2026-08-27 user request) — a batch links
   * to its parent CustomerOrder only indirectly, via whichever of
   * `customerOrderItemId` (a "give to production" batch) or
   * `subAssemblyForItemId` (a sub-assembly batch — see that field's own
   * schema comment) is set, never both. Resolved here, batched to 2 extra
   * round trips regardless of page size, so the list view can show/link
   * "which sales order" without an N+1 request per row.
   */
  /**
   * Same dual-field resolution as withCustomerOrderRef's own comment
   * (`customerOrderItemId` for a "give to production" batch,
   * `subAssemblyForItemId` for a sub-assembly batch, never both) — needed
   * here too so start()'s availability check can find THIS order's own
   * stock reservation (excluding it from "otherReserved") and so a
   * cancelled sub-assembly batch's reversed consumption gets preferentially
   * re-reserved for the right customer order. Before this fix, both call
   * sites only ever checked `customerOrderItemId`, so every sub-assembly
   * production batch was treated as a plain ad-hoc order with no
   * reservation of its own — even when its raw materials were already
   * legitimately reserved for the customer order it exists to fulfill,
   * making start() falsely report a shortage (real bug, 2026-08-28).
   */
  private async resolveCustomerOrderId(order: { customerOrderItemId: string | null; subAssemblyForItemId: string | null }): Promise<string | null> {
    const itemId = order.customerOrderItemId ?? order.subAssemblyForItemId;
    if (!itemId) return null;
    const item = await this.prisma.tenant.customerOrderItem.findUnique({ where: { id: itemId } });
    return item?.customerOrderId ?? null;
  }

  private async withCustomerOrderRef(orders: any[]) {
    const itemIds = Array.from(new Set(orders.map((o) => o.customerOrderItemId ?? o.subAssemblyForItemId).filter((id): id is string => Boolean(id))));
    const orderItems = itemIds.length
      ? await this.prisma.tenant.customerOrderItem.findMany({ where: { id: { in: itemIds } }, select: { id: true, customerOrderId: true } })
      : [];
    const orderIdByItemId = new Map(orderItems.map((i) => [i.id, i.customerOrderId]));
    const customerOrderIds = Array.from(new Set(orderItems.map((i) => i.customerOrderId)));
    const customerOrders = customerOrderIds.length
      ? await this.prisma.tenant.customerOrder.findMany({ where: { id: { in: customerOrderIds } }, select: { id: true, clientName: true, orderNumber: true } })
      : [];
    const customerOrderById = new Map(customerOrders.map((c) => [c.id, c]));

    return orders.map((o) => {
      const itemId = o.customerOrderItemId ?? o.subAssemblyForItemId;
      const customerOrderId = itemId ? orderIdByItemId.get(itemId) : undefined;
      return { ...o, customerOrder: customerOrderId ? (customerOrderById.get(customerOrderId) ?? null) : null };
    });
  }

  async setWorkers(user: RequestUser, id: string, dto: SetProductionOrderWorkersDto) {
    const order = await this.findOne(user, id);
    if (order.status !== 'PLANNED') {
      throw new CodedBadRequestException('PRODUCTION_WORKERS_ONLY_WHILE_PLANNED', 'Workers can only be (re)assigned while the order is still PLANNED.');
    }
    if (dto.workers.length > 0) this.assertPercentagesNormalizable(dto.workers);

    await this.prisma.tenant.productionOrderWorker.deleteMany({ where: { productionOrderId: id } });
    if (dto.workers.length > 0) {
      await this.writeWorkers(id, dto.workers);
    }
    return this.findOne(user, id);
  }

  /** Planned-only, per Phase 1 §3.3's `cancelProductionOrder`. */
  async cancel(user: RequestUser, id: string) {
    const order = await this.findOne(user, id);
    if (order.status !== 'PLANNED') {
      throw new CodedBadRequestException('PRODUCTION_CANCEL_ONLY_PLANNED', 'Only a PLANNED production order can be cancelled.');
    }
    const cancelled = await this.prisma.tenant.productionOrder.update({
      where: { id },
      data: { status: 'CANCELLED' },
    });
    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.cancelled',
      entityType: 'ProductionOrder',
      entityId: id,
      before: order,
      after: cancelled,
    });
    return cancelled;
  }

  /**
   * Permanent hard delete — admin-only (`production-orders:delete`), and
   * only for an order that never actually started: `start()` (below)
   * physically decrements stock and generates serialized FinishedGood
   * units — none of that is undone by removing this row, and
   * FinishedGood.productionOrder is a Restrict FK (schema.prisma), so the
   * DB would reject the delete anyway once any exist. This pre-check
   * exists to give a clear, coded error instead of a raw FK-violation.
   * PLANNED and CANCELLED are both safe in the common case: neither status
   * can have any FinishedGood rows (only ever created inside `start()`),
   * and `cancel()` only ever transitions PLANNED -> CANCELLED, never
   * IN_PROGRESS -> CANCELLED. Every other child (stage plans, pick-list
   * items, stage events, worker assignments) cascades at the DB level.
   *
   * A PLANNED order CAN have ProductionExecution history if it was
   * IN_PROGRESS and got reverted (`revertStart` below) — those rows stay
   * VOIDED, compensating PayrollEntry already written, immutable-ledger
   * convention. They're explicitly hard-deleted here (never `CONFIRMED` at
   * this point — that requires IN_PROGRESS/COMPLETED, and revertStart
   * already hard-deletes any `DRAFT` ones — so only `VOIDED` rows can ever
   * reach this code path). Two real incidents on the same day (2026-08-25)
   * before landing on this: (1) a guard here originally blocked deletion
   * outright, on the mistaken belief that ProductionExecution.productionOrder
   * had no onDelete: SetNull (it always did — a real drift between the
   * migration and the Prisma schema annotation, since fixed); (2) removing
   * that guard and relying on the FK's SET NULL then hit Postgres error
   * 23514 — `production_executions_exactly_one_parent`, the CHECK
   * constraint requiring EXACTLY ONE of productionOrderId/workTaskId,
   * makes SET NULL on productionOrderId alone impossible to satisfy for a
   * row whose workTaskId is also null (every PRODUCT-parented execution).
   * Deleting the row outright is the only option left — and is safe: the
   * money ledger (PayrollEntry, already `onDelete: SetNull`) keeps its own
   * textual comment referencing the order id, so no financial audit
   * information is lost, only the now-parentless execution/allocation
   * metadata (qtyCompleted, per-employee split) goes away with it.
   */
  async remove(user: RequestUser, id: string) {
    const order = await this.findOne(user, id);
    if (order.status !== 'PLANNED' && order.status !== 'CANCELLED') {
      throw new CodedConflictException(
        'PRODUCTION_ORDER_DELETE_ALREADY_STARTED',
        'Cannot delete: this production order has already started — it has consumed stock, generated finished-good units, and/or paid out payroll. Only a planned or already-cancelled order can be deleted.',
      );
    }
    await this.prisma.tenant.productionExecution.deleteMany({ where: { productionOrderId: id } });
    await this.prisma.tenant.productionOrder.delete({ where: { id } });
    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.deleted',
      entityType: 'ProductionOrder',
      entityId: id,
      before: order,
    });
  }

  // ============================================================
  // Start — the core lifecycle transition
  // ============================================================

  /**
   * Read-only counterpart to start()'s own "Pass 1" availability check
   * (2026-10-06 — Telegram bot "🔍 Перевірити готовність замовлення", same
   * real-world question a user asked in chat about order #440172/409219.L)
   * — resolves the order's own locked version/qty/warehouse/customerOrderId
   * and runs the exact same computeShortages the real start() transition
   * uses, without consuming anything or requiring PLANNED status. Exists
   * so "is this ready to start, and if not, what's missing" can be
   * answered on demand (bot command, or a future "Перевірити" button on
   * the order detail page) without duplicating the shortage math, which is
   * genuinely non-trivial (physical stock minus OTHER orders' reservations,
   * sub-assembly FIFO availability).
   */
  async checkReadiness(
    user: RequestUser,
    id: string,
  ): Promise<{ unitsPlanned: number; ready: boolean; shortages: ShortageLine[]; forceable: boolean }> {
    const order = await this.findOne(user, id);
    if (!order.assemblyVersionId) {
      throw new CodedConflictException(
        'PRODUCTION_NO_LOCKED_BOM_VERSION',
        'This order has no locked BOM version — cannot check readiness (pre-versioning legacy data, Phase 1 §6.4).',
      );
    }
    const version = await this.prisma.tenant.assemblyVersion.findUnique({
      where: { id: order.assemblyVersionId },
      include: { components: true },
    });
    if (!version) throw new CodedNotFoundException('PRODUCTION_LOCKED_VERSION_NOT_FOUND', 'Locked assembly version not found.');

    const unitsPlanned = Number(order.unitsPlanned);
    const warehouseId = await this.resolveDefaultWarehouseId();
    const customerOrderId = await this.resolveCustomerOrderId(order);
    const { shortages } = await this.computeShortages(user, unitsPlanned, warehouseId, customerOrderId, version.components);
    // "передавати у виробництво... коли якісь деталі відсутні на складі"
    // (2026-11-10) — tells the frontend whether a "Запустити попри дефіцит"
    // override button makes sense here: only when every shortage is a raw
    // material (PRODUCT), never when a sub-assembly (ASSEMBLY) is short —
    // see start()'s own comment for why that case can never be forced.
    const forceable = shortages.length > 0 && shortages.every((s) => s.kind === 'PRODUCT');
    return { unitsPlanned, ready: shortages.length === 0, shortages, forceable };
  }

  /** Pass 1 of start() — see that method's own "Stock-reservation spec §4/§16" comments for the "available = physical minus OTHER orders' reservations" rule this implements per line. Pulled out so checkReadiness() above can run the identical check without consuming anything. */
  private async computeShortages(
    user: RequestUser,
    unitsPlanned: number,
    warehouseId: string,
    customerOrderId: string | null,
    components: Array<{ componentType: string; productId: string | null; subAssemblyId: string | null; qtyPerUnit: Prisma.Decimal | number }>,
  ): Promise<{
    shortages: ShortageLine[];
    productLines: Array<{ productId: string; needed: number }>;
    assemblyLines: Array<{ subAssemblyId: string; needed: number }>;
    myReservedByProduct: Map<string, { fromStock: number; fromPurchase: number }>;
  }> {
    const shortages: ShortageLine[] = [];
    const productLines: Array<{ productId: string; needed: number }> = [];
    const assemblyLines: Array<{ subAssemblyId: string; needed: number }> = [];
    const myReservedByProduct = new Map<string, { fromStock: number; fromPurchase: number }>();

    for (const line of components) {
      const qtyPerUnit = Number(line.qtyPerUnit);
      if (line.componentType === 'PRODUCT' && line.productId) {
        const needed = unitsPlanned * qtyPerUnit;
        productLines.push({ productId: line.productId, needed });
        const stock = await this.prisma.tenant.warehouseStock.findUnique({
          where: { companyId_productId_warehouseId: { companyId: user.companyId, productId: line.productId, warehouseId } },
        });
        const physical = Number(stock?.qty ?? 0);
        const totalReserved = Number(stock?.reservedQty ?? 0);
        const mine = customerOrderId
          ? await this.stockReservationService.getReservedForOrder(user, customerOrderId, line.productId, warehouseId)
          : { fromStock: 0, fromPurchase: 0 };
        myReservedByProduct.set(line.productId, mine);
        const otherReserved = Math.max(totalReserved - (mine.fromStock + mine.fromPurchase), 0);
        const available = physical - otherReserved;
        if (available < needed) {
          shortages.push({ kind: 'PRODUCT', productId: line.productId, needed, available });
        }
      } else if (line.componentType === 'ASSEMBLY' && line.subAssemblyId) {
        const needed = unitsPlanned * qtyPerUnit;
        assemblyLines.push({ subAssemblyId: line.subAssemblyId, needed });
        const physical = await this.prisma.tenant.finishedGood.count({
          where: { assemblyId: line.subAssemblyId, status: 'IN_STOCK' },
        });
        const otherReserved = customerOrderId
          ? await this.subAssemblyReservationService.getReservedByOthers(user, line.subAssemblyId, customerOrderId)
          : await this.subAssemblyReservationService.getReservedByOthers(user, line.subAssemblyId);
        const available = Math.max(physical - otherReserved, 0);
        if (available < Math.ceil(needed)) {
          shortages.push({ kind: 'ASSEMBLY', subAssemblyId: line.subAssemblyId, needed, available });
        }
      }
    }

    return { shortages, productLines, assemblyLines, myReservedByProduct };
  }

  async start(user: RequestUser, id: string, dto: StartProductionOrderDto) {
    const order = await this.findOne(user, id);
    if (order.status !== 'PLANNED') {
      throw new CodedBadRequestException('PRODUCTION_START_ONLY_PLANNED', 'Only a PLANNED production order can be started.');
    }
    if (!order.assemblyVersionId) {
      throw new CodedConflictException(
        'PRODUCTION_NO_LOCKED_BOM_VERSION',
        'This order has no locked BOM version — cannot start (pre-versioning legacy data, Phase 1 §6.4).',
      );
    }

    const assembly = await this.prisma.tenant.assembly.findUnique({ where: { id: order.assemblyId } });
    if (!assembly) throw new CodedNotFoundException('PRODUCTION_ASSEMBLY_NOT_FOUND', 'Assembly not found.');

    const version = await this.prisma.tenant.assemblyVersion.findUnique({
      where: { id: order.assemblyVersionId },
      include: { components: true },
    });
    if (!version) throw new CodedNotFoundException('PRODUCTION_LOCKED_VERSION_NOT_FOUND', 'Locked assembly version not found.');

    const unitsPlanned = Number(order.unitsPlanned);
    const warehouseId = dto.warehouseId ?? (await this.resolveDefaultWarehouseId());

    // Stock-reservation spec §14: this batch's own customer order (if any,
    // resolved via its order line) — its reservations are what gets closed
    // out as material is actually consumed below. Reservations are a
    // shared pool for the WHOLE order (CustomerOrderShortageService's own
    // design), so only the order id is needed, not the specific line.
    const customerOrderId = await this.resolveCustomerOrderId(order);

    // ---- Pass 1: check availability for every line before consuming anything ----
    const { shortages, myReservedByProduct, productLines, assemblyLines } = await this.computeShortages(
      user,
      unitsPlanned,
      warehouseId,
      customerOrderId,
      version.components,
    );

    /*
     * An ASSEMBLY-type (sub-assembly) shortage ALWAYS blocks: pass 2 below
     * consumes a sub-assembly by marking a specific, physically-existing
     * FinishedGood row CONSUMED, and there is no such row to mark when
     * none is IN_STOCK.
     *
     * A PRODUCT-type (raw-material) shortage no longer blocks at all
     * (2026-12-12 — "запускати в роботу вироби ми могли без складу і без
     * списання"). Starting a batch stopped taking raw material off the
     * shelf: that now happens when the storekeeper hands the kit over,
     * against a Заявка на видачу в цех formed for the WHOLE customer
     * order (see MaterialIssueRequestsService). With nothing being
     * consumed here there is nothing to be short OF, so the check is kept
     * only to record the fact on the order and to show the warning —
     * `dto.allowShortage` is therefore now accepted and ignored, left in
     * place so existing callers and the Telegram bot keep working.
     */
    const hasAssemblyShortage = shortages.some((s) => s.kind === 'ASSEMBLY');
    const hasProductShortage = shortages.some((s) => s.kind === 'PRODUCT');
    if (hasAssemblyShortage) {
      throw new CodedBadRequestException(
        'PRODUCTION_INSUFFICIENT_STOCK',
        'Insufficient finished goods (sub-assemblies) to start this production order.',
        { shortages },
      );
    }

    // ---- Pass 2: consume ----
    // `sellPriceEur` is the ONE price every calculation in this app is
    // pinned to (explicit business rule) — localPriceExclVat/
    // germanPriceExclVat are informational reference fields only, never
    // multiplied into a cost total anywhere (matches the same rule applied
    // to BOM cost in assemblies.service.ts and the valuation report in
    // reports.service.ts). `materialsLocalCost`/`materialsGermanCost` (and
    // the ProductionOrder.totalLocalCostEur/totalGermanCostEur columns they
    // feed below) are NOT being collapsed into one column — unlike BOM
    // cost, this is a real, persisted, frozen-at-start-time snapshot
    // (Phase 1 §6.4: "current prices at the moment of starting, frozen
    // permanently"), and a schema migration to consolidate them isn't
    // worth the risk against live production-order history just to remove
    // a now-redundant duplicate. Both are simply sourced from the same
    // sellPriceEur going forward, so they end up equal for every NEW order
    // — existing completed orders keep whatever their historical local vs.
    // German split actually was at the time, which is correct: a frozen
    // snapshot must never be recomputed after the fact.
    let materialsLocalCost = 0;
    let materialsGermanCost = 0;
    const pickListRows: Array<{
      productId: string | null;
      subAssemblyId: string | null;
      description: string;
      qty: number;
      unitPriceEur: number | null;
      lineTotalEur: number | null;
      consumedFinishedGoodIds: string[];
    }> = [];

    /*
     * RAW MATERIAL IS NO LONGER TAKEN HERE (2026-12-12). This loop used to
     * post a PRODUCTION_CONSUMPTION movement per line and close this
     * order's reservation — making the launch of a виріб the single
     * moment material left the warehouse, per batch, whether or not
     * anybody had physically fetched it.
     *
     * Both now happen in MaterialIssueRequestsService#issue, once per
     * CUSTOMER ORDER, when the storekeeper actually hands the kit over.
     * Keeping either side here would write the same material off twice.
     *
     * What stays is the COST snapshot: a batch still freezes what its BOM
     * is worth at the moment it starts (Phase 1 §6.4), and the pick-list
     * rows still record the composition that was frozen. They describe
     * what the batch calls for — no longer what was taken.
     */
    for (const { productId, needed } of productLines) {
      const product = await this.prisma.tenant.product.findUniqueOrThrow({ where: { id: productId } });
      const unitPrice = Number(product.sellPriceEur ?? 0);
      materialsLocalCost += unitPrice * needed;
      materialsGermanCost += unitPrice * needed;
      pickListRows.push({
        productId,
        subAssemblyId: null,
        description: `${product.article} — ${product.name}`,
        qty: needed,
        unitPriceEur: unitPrice,
        lineTotalEur: unitPrice * needed,
        consumedFinishedGoodIds: [],
      });
    }

    for (const { subAssemblyId, needed } of assemblyLines) {
      const takeCount = Math.ceil(needed);
      const consumed = await this.prisma.tenant.finishedGood.findMany({
        where: { assemblyId: subAssemblyId, status: 'IN_STOCK' },
        orderBy: { manufactureDate: 'asc' },
        take: takeCount,
      });
      // Re-checked defensively — the availability pass above already
      // guaranteed this, but stock could theoretically have moved between
      // pass 1 and pass 2 within the same transaction only if this method
      // itself raced with itself, which it cannot inside one transaction.
      if (consumed.length < takeCount) {
        throw new CodedConflictException(
          'PRODUCTION_SUBASSEMBLY_STOCK_RACE',
          `Not enough IN_STOCK finished goods for sub-assembly ${subAssemblyId}.`,
        );
      }

      const subAssembly = await this.prisma.tenant.assembly.findUnique({ where: { id: subAssemblyId } });
      const consumedIds: string[] = [];
      let lineLocalCost = 0;
      let lineGermanCost = 0;
      for (const good of consumed) {
        await this.prisma.tenant.finishedGood.update({
          where: { id: good.id },
          data: { status: 'CONSUMED', consumedInProductionOrderId: order.id },
        });
        consumedIds.push(good.id);
        lineLocalCost += Number(good.unitCostLocalEur);
        lineGermanCost += Number(good.unitCostGermanEur);
      }
      materialsLocalCost += lineLocalCost;
      materialsGermanCost += lineGermanCost;
      pickListRows.push({
        productId: null,
        subAssemblyId,
        description: `[assembly] ${subAssembly?.name ?? subAssemblyId}`,
        qty: needed,
        unitPriceEur: takeCount > 0 ? lineLocalCost / takeCount : null,
        lineTotalEur: lineLocalCost,
        consumedFinishedGoodIds: consumedIds,
      });
      // These units are now physically gone from IN_STOCK — shrink this
      // order's own "Зі складу" claim (if any) so it stops counting
      // against remaining stock for everyone else too (2026-08-27).
      if (customerOrderId && consumedIds.length > 0) {
        await this.subAssemblyReservationService.consume(user, customerOrderId, subAssemblyId, consumedIds.length);
      }
    }

    if (pickListRows.length > 0) {
      await this.prisma.tenant.productionOrderPickListItem.createMany({
        data: pickListRows.map((row) => ({ productionOrderId: order.id, ...row })) as any,
      });
    }

    // ---- Cost freezing (Phase 1 §6.4: current prices at the moment of starting, frozen permanently) ----
    const ownLabor = Number(assembly.laborCostPerUnit) * unitsPlanned;
    const ownPackaging = Number(assembly.packagingCostPerUnit) * unitsPlanned;
    const ownDelivery = Number(assembly.deliveryCostPerUnit) * unitsPlanned;
    const ownOther = Number(assembly.otherCostPerUnit) * unitsPlanned;

    const totalLocalCostEur = materialsLocalCost + ownLabor + ownPackaging + ownDelivery + ownOther;
    const totalGermanCostEur = materialsGermanCost + ownLabor + ownPackaging + ownDelivery + ownOther;
    const perUnitLocalCost = totalLocalCostEur / unitsPlanned;
    const perUnitGermanCost = totalGermanCostEur / unitsPlanned;

    // ---- Generate FinishedGoods, one per planned unit ----
    const serials = await this.finishedGoodsService.generateSerialNumbers(user.companyId, unitsPlanned);
    await this.prisma.tenant.finishedGood.createMany({
      data: serials.map((serialNumber) => ({
        serialNumber,
        assemblyId: order.assemblyId,
        productionOrderId: order.id,
        status: 'IN_STOCK',
        unitCostLocalEur: perUnitLocalCost,
        unitCostGermanEur: perUnitGermanCost,
      })) as any,
    });

    // Production-labor module (2026-08-24): piecework PayrollEntry rows are
    // no longer generated here. `laborCostEur` (frozen just below) is now
    // consumed incrementally by ProductionExecution#confirm
    // (production-executions.service.ts) instead of being paid out in one
    // shot at start() time — see that file's own header comment. The
    // ProductionOrderWorker rows saved on this order are kept as-is: they
    // remain a preset/suggestion for prefilling an execution's allocations,
    // never a source of automatic payroll.

    // ---- Stage tracking, or immediate completion if none configured ----
    const stages = await this.prisma.tenant.productionStage.findMany({ orderBy: { sortOrder: 'asc' } });
    const hasStages = stages.length > 0;

    const updated = await this.prisma.tenant.productionOrder.update({
      where: { id: order.id },
      data: {
        status: hasStages ? 'IN_PROGRESS' : 'COMPLETED',
        currentStageIndex: hasStages ? 0 : null,
        completedAt: hasStages ? null : new Date(),
        totalLocalCostEur,
        totalGermanCostEur,
        laborCostEur: ownLabor,
        packagingCostEur: ownPackaging,
        deliveryCostEur: ownDelivery,
        otherCostEur: ownOther,
        fullCostEur: totalLocalCostEur,
        startedWithShortage: hasProductShortage,
      },
    });

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.started',
      entityType: 'ProductionOrder',
      entityId: order.id,
      after: { status: updated.status, unitsPlanned, totalLocalCostEur, totalGermanCostEur, serials, startedWithShortage: hasProductShortage },
    });

    return this.findOne(user, order.id);
  }

  // ============================================================
  // Revert — undo a started (IN_PROGRESS) order back to PLANNED
  // ============================================================

  /**
   * Re-freeze this batch's labour fund at the assembly's CURRENT rate
   * (2027-01-02 — "у замовленні 442324 змінилася оцінка праці на 437144, а
   * я закрив людям по попередній ціні, зміни щоб було закрито по новій").
   *
   * `start()` freezes `laborCostEur` on purpose (Phase 1 §6.4) and that
   * stays the rule: a batch must not silently re-price itself because
   * somebody edited the assembly months later. But when the estimate was
   * simply WRONG and is corrected the same day, the frozen figure is not
   * history worth keeping — and until now the only way to re-freeze it was
   * `revertStart`, which deletes and re-serialises every finished unit and
   * un-consumes the material, for what is really a one-number correction.
   *
   * On 437144 the rate went 150 → 75 €/од. five minutes after three units
   * were confirmed, so the fund said 450 € while the estimate said 225 €.
   *
   * REFUSES while a CONFIRMED execution is attached. Money already drawn
   * against the old fund has to be voided first — adjusting the fund under
   * a paid-out execution is exactly the desync this freeze exists to
   * prevent, and doing it quietly here would hide a pay change from the
   * person whose pay changed.
   */
  async refreshLaborCost(user: RequestUser, id: string) {
    const order = await this.findOne(user, id);
    if (order.laborCostEur === null || order.laborCostEur === undefined) {
      throw new CodedBadRequestException(
        'PRODUCTION_LABOR_NOT_FROZEN',
        'This batch has not been started, so there is no frozen labour cost to refresh.',
      );
    }

    const confirmed = await this.prisma.tenant.productionExecution.count({
      where: { productionOrderId: id, status: 'CONFIRMED' },
    });
    if (confirmed > 0) {
      throw new CodedConflictException(
        'PRODUCTION_LABOR_HAS_CONFIRMED_EXECUTIONS',
        `Cannot re-price labour: ${confirmed} confirmed execution(s) have already been paid against the current fund. Void them first, then refresh, then record the work again.`,
      );
    }

    const assembly = await this.prisma.tenant.assembly.findUnique({ where: { id: order.assemblyId } });
    if (!assembly) throw new CodedNotFoundException('ASSEMBLY_NOT_FOUND', 'Assembly not found.');

    const unitsPlanned = Number(order.unitsPlanned);
    const previous = Number(order.laborCostEur);
    const next = Number(assembly.laborCostPerUnit) * unitsPlanned;
    const delta = next - previous;

    /*
     * The totals carry labour inside them, so they move by the same delta
     * — recomputing them from scratch would re-price the MATERIALS too,
     * and those are genuinely frozen history (what the parts cost on the
     * day they were consumed).
     */
    const updated = await this.prisma.tenant.productionOrder.update({
      where: { id },
      data: {
        laborCostEur: next,
        totalLocalCostEur: order.totalLocalCostEur === null ? null : Number(order.totalLocalCostEur) + delta,
        totalGermanCostEur: order.totalGermanCostEur === null ? null : Number(order.totalGermanCostEur) + delta,
        fullCostEur: order.fullCostEur === null ? null : Number(order.fullCostEur) + delta,
      },
    });

    /*
     * The units' own cost moves with it, but only those still sitting in
     * stock: a unit already shipped or consumed carries the cost it was
     * sold at, and rewriting that would change a closed transaction.
     */
    const perUnitDelta = unitsPlanned > 0 ? delta / unitsPlanned : 0;
    let repriced = 0;
    if (perUnitDelta !== 0) {
      const goods = await this.prisma.tenant.finishedGood.findMany({
        where: { productionOrderId: id, status: 'IN_STOCK', customerOrderId: null },
        select: { id: true, unitCostLocalEur: true, unitCostGermanEur: true },
      });
      for (const good of goods) {
        await this.prisma.tenant.finishedGood.update({
          where: { id: good.id },
          // Only the columns that actually hold a figure — Prisma's update
          // types reject an explicit null on a non-nullable Decimal, and a
          // unit with no recorded cost has nothing to adjust anyway.
          data: {
            ...(good.unitCostLocalEur === null ? {} : { unitCostLocalEur: Number(good.unitCostLocalEur) + perUnitDelta }),
            ...(good.unitCostGermanEur === null ? {} : { unitCostGermanEur: Number(good.unitCostGermanEur) + perUnitDelta }),
          },
        });
      }
      repriced = goods.length;
    }

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.labor_cost_refreshed',
      entityType: 'ProductionOrder',
      entityId: id,
      before: { laborCostEur: previous },
      after: { laborCostEur: next, perUnit: Number(assembly.laborCostPerUnit), finishedGoodsRepriced: repriced },
    });
    this.logger.log(
      `Production order ${id}: labour fund re-frozen ${previous} → ${next} EUR (${assembly.laborCostPerUnit} x ${unitsPlanned}); ${repriced} in-stock unit(s) re-priced.`,
    );
    return updated;
  }

  /**
   * "Скасувати виробництво, повернути все на склад" (2026-08-25 user
   * request): undoes everything `start()` did, as if it had never been
   * called — returns consumed raw-material stock and consumed sub-assembly
   * FinishedGood units, deletes the FinishedGood units THIS order itself
   * produced, reverses any labor pay already recorded against it, and
   * resets the order's own fields back to their pre-start values. The
   * order row itself is kept (transitioned to PLANNED, not deleted) —
   * FinishedGood/ProductionExecution both have Restrict-by-default FKs to
   * ProductionOrder, and a VOIDED execution's compensating PayrollEntry
   * needs a real row to keep pointing at (immutable-ledger convention).
   * `remove()` above can hard-delete the result afterward IF it has no
   * execution history left (i.e. it never had any CONFIRMED work booked).
   *
   * Deliberately IN_PROGRESS-only, never COMPLETED: a completed batch's
   * output has had a full stage-tracking lifecycle and is far more likely
   * to already be shipped/consumed downstream — the guard below would
   * reject most of those anyway, but the status check gives a clearer,
   * earlier error for the common case.
   *
   * Blocked (not silently partial) if ANY FinishedGood this order produced
   * is no longer exactly as `start()` left it — shipped, consumed as
   * someone else's sub-assembly, QC-checked, or linked to a customer
   * order. "Return everything as if nothing happened" is only actually
   * true if nothing downstream has happened yet; once it has, undoing this
   * order would have to silently undo THAT too, which this deliberately
   * never does.
   */
  async revertStart(user: RequestUser, id: string) {
    const order = await this.findOne(user, id);
    if (order.status !== 'IN_PROGRESS') {
      throw new CodedBadRequestException(
        'PRODUCTION_REVERT_ONLY_IN_PROGRESS',
        'Only an IN_PROGRESS production order can be reverted.',
      );
    }

    const ownGoods = await this.prisma.tenant.finishedGood.findMany({
      where: { productionOrderId: id },
      include: { qcChecks: true },
    });
    const touched = ownGoods.filter((g) => g.status !== 'IN_STOCK' || g.customerOrderId !== null || g.qcChecks.length > 0);
    if (touched.length > 0) {
      throw new CodedConflictException(
        'PRODUCTION_REVERT_OUTPUT_ALREADY_USED',
        `Cannot revert: ${touched.length} finished-good unit(s) from this order have already been shipped, QC-checked, or otherwise touched (${touched
          .map((g) => g.serialNumber)
          .join(', ')}). Resolve those first.`,
        { serialNumbers: touched.map((g) => g.serialNumber) },
      );
    }

    // ---- Reverse labor/payroll first (its own guards — e.g. a closed
    // payroll period — should abort before any stock is touched) ----
    const executions = await this.prisma.tenant.productionExecution.findMany({ where: { productionOrderId: id } });
    for (const execution of executions) {
      if (execution.status === 'DRAFT') {
        await this.productionExecutionsService.remove(user, execution.id);
      } else if (execution.status === 'CONFIRMED') {
        await this.productionExecutionsService.void_(user, execution.id, {
          note: 'Виробниче замовлення скасовано, залишки повернено на склад',
        });
      }
      // VOIDED: already reversed by an earlier void — nothing to do.
    }

    // ---- Reverse raw-material consumption — the StockMovement ledger is
    // the authoritative record of exactly what warehouse/qty was consumed
    // (the pick-list row doesn't carry a warehouseId), and re-crediting
    // through `applyMovement` with `preferredOrderId` re-creates this
    // batch's customer-order reservation the same way any other stock
    // increase does (StockReservationService#topUp) — no manual
    // reservation surgery needed. ----
    const customerOrderId = (await this.resolveCustomerOrderId(order)) ?? undefined;

    const consumptionMovements = await this.prisma.tenant.stockMovement.findMany({
      where: { sourceType: 'ProductionOrder', sourceId: id, type: 'PRODUCTION_CONSUMPTION' },
    });
    for (const movement of consumptionMovements) {
      if (!movement.warehouseId) continue;
      await this.stockService.applyMovement(user, {
        productId: movement.productId,
        warehouseId: movement.warehouseId,
        type: 'PRODUCTION_REVERSAL',
        qtyDelta: -Number(movement.qtyDelta),
        sourceType: 'ProductionOrder',
        sourceId: id,
        preferredOrderId: customerOrderId,
      });
    }

    // ---- Reverse sub-assembly consumption — return the exact FinishedGood
    // units this order consumed (recorded on its own pick-list rows),
    // never re-derived via a fresh FIFO pick. ----
    for (const line of order.pickListItems) {
      if (line.subAssemblyId && line.consumedFinishedGoodIds.length > 0) {
        await this.prisma.tenant.finishedGood.updateMany({
          where: { id: { in: line.consumedFinishedGoodIds } },
          data: { status: 'IN_STOCK', consumedInProductionOrderId: null },
        });
      }
    }

    // ---- Drop this order's own pick-list rows and the (confirmed-untouched)
    // output units it produced. Deliberately does NOT touch
    // ProductionOrderStageEvent: it's an immutable append-only ledger by the
    // same DB-level rule as stock_movements/payroll_entries/audit_events
    // (schema migration 20260805000000's `REVOKE UPDATE, DELETE ... FROM
    // app_user` — a real 500 the first time this ran in production,
    // "permission denied for table production_order_stage_events").
    // "Stage X was reached at time Y" stays true as a historical fact even
    // after the order is reverted, exactly like a reverted stock movement or
    // a voided execution's PayrollEntry never get deleted either. ----
    await this.prisma.tenant.productionOrderPickListItem.deleteMany({ where: { productionOrderId: id } });
    await this.prisma.tenant.finishedGood.deleteMany({ where: { productionOrderId: id } });

    // ---- Reset the order itself back to exactly its pre-start() state ----
    const reverted = await this.prisma.tenant.productionOrder.update({
      where: { id },
      data: {
        status: 'PLANNED',
        currentStageIndex: null,
        completedAt: null,
        totalLocalCostEur: null,
        totalGermanCostEur: null,
        laborCostEur: null,
        packagingCostEur: null,
        deliveryCostEur: null,
        otherCostEur: null,
        fullCostEur: null,
      },
    });

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: 'production_order.reverted',
      entityType: 'ProductionOrder',
      entityId: id,
      before: order,
      after: reverted,
    });

    return this.findOne(user, id);
  }

  // ============================================================
  // Stage advancement
  // ============================================================

  /** Records the transition, advances currentStageIndex, auto-completes on the last configured stage (ProductionStages.gs). */
  async advanceStage(user: RequestUser, id: string) {
    const order = await this.findOne(user, id);
    if (order.status !== 'IN_PROGRESS' || order.currentStageIndex === null) {
      throw new CodedBadRequestException('PRODUCTION_ADVANCE_ONLY_IN_PROGRESS', 'Only an IN_PROGRESS order with an active stage can be advanced.');
    }

    const stages = await this.prisma.tenant.productionStage.findMany({ orderBy: { sortOrder: 'asc' } });
    if (stages.length === 0) {
      throw new CodedConflictException(
        'PRODUCTION_NO_STAGES_CONFIGURED',
        'No production stages are configured — this order should already be COMPLETED.',
      );
    }

    await this.prisma.tenant.productionOrderStageEvent.create({
      data: {
        productionOrderId: id,
        stageIndex: order.currentStageIndex,
        actorUserId: user.userId,
      } as any,
    });

    const nextIndex = order.currentStageIndex + 1;
    const isLastStage = nextIndex >= stages.length;

    const updated = await this.prisma.tenant.productionOrder.update({
      where: { id },
      data: isLastStage
        ? { status: 'COMPLETED', currentStageIndex: null, completedAt: new Date() }
        : { currentStageIndex: nextIndex },
    });

    await this.auditService.record({
      companyId: user.companyId,
      actorUserId: user.userId,
      action: isLastStage ? 'production_order.completed' : 'production_order.stage_advanced',
      entityType: 'ProductionOrder',
      entityId: id,
      after: updated,
    });

    return updated;
  }

  // ============================================================
  // Internal helpers
  // ============================================================

  private async writeWorkers(productionOrderId: string, workers: Array<{ employeeId: string; percent: number }>) {
    await this.prisma.tenant.productionOrderWorker.createMany({
      data: workers.map((w) => ({ productionOrderId, employeeId: w.employeeId, percent: w.percent })) as any,
    });
  }

  /** Just validates every employeeId is distinct and every percent is non-negative — normalization to 100 happens at start() time using whatever ratios were given (Phase 1 §3.5: "normalized to sum to 100 if the input percentages don't"). */
  private assertPercentagesNormalizable(workers: Array<{ employeeId: string; percent: number }>) {
    const seen = new Set<string>();
    for (const w of workers) {
      if (seen.has(w.employeeId)) {
        throw new CodedConflictException('PRODUCTION_WORKER_DUPLICATE', `Employee ${w.employeeId} is listed more than once.`);
      }
      seen.add(w.employeeId);
      if (w.percent < 0) {
        throw new CodedBadRequestException('PRODUCTION_WORKER_PERCENT_NEGATIVE', 'percent must be non-negative.');
      }
    }
    if (workers.every((w) => w.percent === 0)) {
      throw new CodedBadRequestException('PRODUCTION_WORKER_PERCENT_ALL_ZERO', 'At least one worker must have a nonzero percent.');
    }
  }

  private async resolveDefaultWarehouseId(): Promise<string> {
    const warehouse = await this.prisma.tenant.warehouse.findFirst({ where: { isDefault: true, deletedAt: null } });
    if (!warehouse) {
      throw new CodedBadRequestException(
        'PRODUCTION_NO_DEFAULT_WAREHOUSE',
        'No default warehouse configured and none specified — cannot determine where to consume components from.',
      );
    }
    return warehouse.id;
  }
}
