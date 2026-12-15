import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';
import { flattenAssemblyProductQty } from './flatten-assembly';

/**
 * What the assistant can see of the business beyond the catalogue
 * (2026-12-15 — "хочу щоб він був такий розумний як ти").
 *
 * The assistant had six tools, all about the catalogue, so a question
 * like "що горить по 442324" could not be answered at all — not because
 * the model failed to reason, but because nothing let it look at an
 * order. These are those missing doors: orders and their deadlines, what
 * an order is short of, what is on its way from suppliers, what is being
 * built right now, and what has actually been paid.
 *
 * TWO RULES SHAPE EVERY METHOD HERE.
 *
 * 1. PERMISSIONS. Each tool names the same permission key its ERP screen
 *    uses, and `SourcingAssistantService` only declares the tools this
 *    identity holds. The check is repeated inside each method anyway —
 *    declaration filtering is an optimisation, not a boundary, and a
 *    model that hallucinates a tool name must not get data from it.
 *    Without this a storekeeper paired with the bot would read the
 *    company's margins through a chat window while the finance screen
 *    stayed shut to them.
 *
 * 2. SMALL ANSWERS. Every result is paid for twice — once as output here,
 *    then again as input on the next round of the tool loop. So these
 *    return the few fields a person actually asks about, never a row
 *    dump. The caps are deliberate and the response says when it
 *    truncated, so the model can say "показую перші 20" instead of
 *    quietly implying it saw everything.
 *
 * Reads Prisma directly inside `runInTenantTransaction`, exactly as
 * `MorningAuditService` does, rather than importing the main ERP's
 * services: this runs in the standalone sourcing-bot process, whose
 * module tree is deliberately tiny (see `SourcingBotModule`), and
 * pulling in `CustomerOrdersService` would drag half the ERP in behind
 * it.
 */
@Injectable()
export class AssistantBusinessToolsService {
  private readonly logger = new Logger(AssistantBusinessToolsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Tool name → the permission it needs. Exported through
   * `permissionFor` so the assistant can filter its declarations from the
   * same table the methods enforce — one list, so the two can never
   * disagree about who may call what.
   */
  private static readonly PERMISSIONS: Record<string, string> = {
    listOrders: 'customer-orders:read',
    getOrder: 'customer-orders:read',
    getOrderShortages: 'customer-orders:read',
    listPurchaseOrders: 'purchase-orders:read',
    getProductionStatus: 'production-orders:read',
    getOrderMoney: 'finance:read',
  };

  static permissionFor(toolName: string): string | undefined {
    return AssistantBusinessToolsService.PERMISSIONS[toolName];
  }

  static allToolNames(): string[] {
    return Object.keys(AssistantBusinessToolsService.PERMISSIONS);
  }

  /**
   * Returns a refusal the model can simply relay, rather than throwing.
   * A thrown error would end the whole answer; this way the assistant
   * finishes the parts it CAN see and says plainly which part it cannot.
   */
  private denied(identity: ResolvedSourcingIdentity, tool: string): { error: string } | null {
    const needed = AssistantBusinessToolsService.PERMISSIONS[tool];
    if (!needed || identity.permissions.has(needed)) return null;
    this.logger.warn(`${identity.fullName} asked for ${tool} without ${needed} — refused.`);
    return { error: `Немає доступу: ця інформація потребує права «${needed}». Зверніться до адміністратора.` };
  }

  // ---------------------------------------------------------------- orders

  /**
   * The order book. `onlyOpen` defaults true because "які в нас
   * замовлення" nearly always means the ones still to be delivered;
   * COMPLETED/CANCELLED rows would bury them.
   */
  async listOrders(identity: ResolvedSourcingIdentity, args: { onlyOpen?: boolean } = {}) {
    const refusal = this.denied(identity, 'listOrders');
    if (refusal) return refusal;
    const onlyOpen = args.onlyOpen ?? true;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const orders = await tx.customerOrder.findMany({
        where: onlyOpen ? { status: { notIn: ['COMPLETED', 'CANCELLED'] } } : {},
        select: { orderNumber: true, clientName: true, status: true, deadline: true, priority: true, _count: { select: { items: true } } },
        orderBy: [{ deadline: { sort: 'asc', nulls: 'last' } }],
        take: LIST_CAP,
      });

      return {
        orders: orders.map((o) => ({
          number: (o.orderNumber ?? '').trim() || '(без номера)',
          client: o.clientName,
          status: o.status,
          priority: o.priority,
          deadline: isoDate(o.deadline),
          daysLeft: daysUntil(o.deadline),
          itemCount: o._count.items,
        })),
        note: orders.length === LIST_CAP ? `Показано перші ${LIST_CAP}; у списку може бути більше.` : undefined,
      };
    });
  }

  /** One order in detail: which assemblies, how many, and how far production has got. */
  async getOrder(identity: ResolvedSourcingIdentity, args: { order: string }) {
    const refusal = this.denied(identity, 'getOrder');
    if (refusal) return refusal;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const order = await this.resolveOrder(tx, args.order);
      if ('error' in order) return order;

      const items = await tx.customerOrderItem.findMany({
        where: { customerOrderId: order.id },
        select: {
          qty: true,
          itemDeadline: true,
          // An Assembly has no `nameUk` of its own — unlike Product,
          // only its components were ever translated.
          assembly: { select: { article: true, name: true } },
          productionOrders: { select: { status: true, unitsPlanned: true } },
        },
      });

      return {
        number: (order.orderNumber ?? '').trim() || '(без номера)',
        client: order.clientName,
        status: order.status,
        priority: order.priority,
        deadline: isoDate(order.deadline),
        daysLeft: daysUntil(order.deadline),
        comment: order.comment ?? undefined,
        items: items.map((item) => ({
          // `Assembly.article` is nullable in this schema — a BOM may
          // exist before anyone assigns it a number.
          article: item.assembly.article ?? undefined,
          name: item.assembly.name,
          qty: Number(item.qty),
          itemDeadline: isoDate(item.itemDeadline),
          // Batches already launched for this line. Nothing here means
          // production has not started, which is itself the answer to
          // "чи запустили" — so it is reported as 0, never omitted.
          inProduction: item.productionOrders
            .filter((p) => p.status !== 'CANCELLED')
            .reduce((sum, p) => sum + Number(p.unitsPlanned), 0),
        })),
      };
    });
  }

  /**
   * Everything this order is short of, worst gap first — the full list,
   * unlike the morning audit's single worst line, because here somebody
   * asked on purpose and wants to act on it.
   *
   * `incoming` is the nearest open purchase order that would bring the
   * part in. A shortage with a date before the deadline is not really a
   * problem, and saying so is the difference between a useful answer and
   * a panic.
   */
  async getOrderShortages(identity: ResolvedSourcingIdentity, args: { order: string }) {
    const refusal = this.denied(identity, 'getOrderShortages');
    if (refusal) return refusal;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const order = await this.resolveOrder(tx, args.order);
      if ('error' in order) return order;

      const items = await tx.customerOrderItem.findMany({ where: { customerOrderId: order.id }, select: { assemblyId: true, qty: true } });

      const needByProductId = new Map<string, number>();
      for (const item of items) {
        const perUnit = await flattenAssemblyProductQty(tx, item.assemblyId);
        for (const [productId, qtyPerUnit] of perUnit) {
          needByProductId.set(productId, (needByProductId.get(productId) ?? 0) + qtyPerUnit * Number(item.qty));
        }
      }
      if (needByProductId.size === 0) {
        return { order: (order.orderNumber ?? '').trim(), shortages: [], note: 'У специфікаціях цього замовлення немає жодної деталі.' };
      }

      const products = await tx.product.findMany({
        where: { id: { in: [...needByProductId.keys()] } },
        select: { id: true, article: true, name: true, nameUk: true, qty: true },
      });

      const short = products
        .map((p) => ({ product: p, needed: needByProductId.get(p.id) ?? 0, inStock: Number(p.qty) }))
        .filter((row) => row.needed > row.inStock)
        .sort((a, b) => b.needed - b.inStock - (a.needed - a.inStock))
        .slice(0, SHORTAGE_CAP);

      const shortages = [];
      for (const row of short) {
        const incoming = await this.earliestIncoming(tx, row.product.id);
        /*
         * A date alone does not mean the part is coming.
         *
         * Found on the live order book (2026-12-15): part 293022 sits on
         * ЗАМ-2026-0005, which was expected 20.11, is still ORDERED, and
         * has received 0 of 90. The first version of this compared that
         * date against the deadline (02.12), found it earlier, and
         * reported "covered in time" — about a delivery already 25 days
         * late with nothing in the building. That is worse than saying
         * nothing: it tells someone to stop worrying about the exact part
         * holding the order up.
         *
         * So coverage now requires the date to still be AHEAD of us, and
         * a date behind us is reported for what it is — overdue.
         */
        const overdue = incoming !== null && incoming.getTime() < Date.now();
        shortages.push({
          article: row.product.article,
          name: row.product.nameUk || row.product.name,
          needed: round3(row.needed),
          inStock: round3(row.inStock),
          missing: round3(row.needed - row.inStock),
          incoming: isoDate(incoming),
          incomingOverdue: overdue,
          coveredInTime: incoming !== null && !overdue && order.deadline !== null && incoming.getTime() <= order.deadline.getTime(),
        });
      }

      return {
        order: (order.orderNumber ?? '').trim() || '(без номера)',
        deadline: isoDate(order.deadline),
        partsChecked: needByProductId.size,
        shortages,
      };
    });
  }

  // ------------------------------------------------------------- purchases

  /** What is on order from suppliers and when it is expected. */
  async listPurchaseOrders(identity: ResolvedSourcingIdentity, args: { onlyOpen?: boolean } = {}) {
    const refusal = this.denied(identity, 'listPurchaseOrders');
    if (refusal) return refusal;
    const onlyOpen = args.onlyOpen ?? true;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const orders = await tx.purchaseOrder.findMany({
        // PurchaseOrderStatus is ORDERED | PARTIAL | DELIVERED — there
        // is no CANCELLED on a purchase order in this schema.
        where: onlyOpen ? { status: { not: 'DELIVERED' } } : {},
        select: {
          number: true,
          supplierNameSnapshot: true,
          status: true,
          orderDate: true,
          expectedDeliveryDate: true,
          supplierConfirmedDeliveryDate: true,
          _count: { select: { items: true } },
        },
        orderBy: [{ expectedDeliveryDate: { sort: 'asc', nulls: 'last' } }],
        take: LIST_CAP,
      });

      return {
        purchaseOrders: orders.map((po) => ({
          number: po.number,
          supplier: po.supplierNameSnapshot,
          status: po.status,
          ordered: isoDate(po.orderDate),
          expected: isoDate(po.expectedDeliveryDate),
          // The supplier's own committed date, when they gave one through
          // the portal. Kept separate from `expected` on purpose: that
          // one is what we asked for, this is what they promised, and
          // conflating them hides a slip.
          supplierPromised: isoDate(po.supplierConfirmedDeliveryDate),
          itemCount: po._count.items,
        })),
        note: orders.length === LIST_CAP ? `Показано перші ${LIST_CAP}; у списку може бути більше.` : undefined,
      };
    });
  }

  // ------------------------------------------------------------ production

  /** What is on the shop floor right now. */
  async getProductionStatus(identity: ResolvedSourcingIdentity) {
    const refusal = this.denied(identity, 'getProductionStatus');
    if (refusal) return refusal;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const batches = await tx.productionOrder.findMany({
        where: { status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        select: {
          status: true,
          unitsPlanned: true,
          scheduledStartAt: true,
          scheduledEndAt: true,
          currentStageIndex: true,
          assembly: { select: { article: true, name: true } },
        },
        orderBy: [{ scheduledEndAt: { sort: 'asc', nulls: 'last' } }],
        take: LIST_CAP,
      });

      return {
        batches: batches.map((b) => ({
          article: b.assembly.article ?? undefined,
          name: b.assembly.name,
          units: Number(b.unitsPlanned),
          status: b.status,
          stageIndex: b.currentStageIndex ?? undefined,
          start: isoDate(b.scheduledStartAt),
          end: isoDate(b.scheduledEndAt),
        })),
        note: batches.length === LIST_CAP ? `Показано перші ${LIST_CAP}; у списку може бути більше.` : undefined,
      };
    });
  }

  // --------------------------------------------------------------- money

  /**
   * What this order is worth and what has landed against it.
   *
   * Deliberately narrow: one order's sale price, its payments and the
   * balance. Not margin, not cost — those are a different permission
   * (`customer-orders:view-profit`) and a different conversation, and a
   * chat window is the wrong place to leak them by accident.
   */
  async getOrderMoney(identity: ResolvedSourcingIdentity, args: { order: string }) {
    const refusal = this.denied(identity, 'getOrderMoney');
    if (refusal) return refusal;

    return this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, async (tx) => {
      const order = await this.resolveOrder(tx, args.order);
      if ('error' in order) return order;

      const payments = await tx.customerOrderPayment.findMany({
        where: { documentId: order.id },
        select: { amount: true, currency: true, paidAt: true, method: true },
        orderBy: { paidAt: 'asc' },
      });

      const salePrice = order.salePrice === null ? null : Number(order.salePrice);
      const paid = payments.reduce((sum, p) => sum + Number(p.amount), 0);

      return {
        order: (order.orderNumber ?? '').trim() || '(без номера)',
        client: order.clientName,
        salePrice,
        paid: round2(paid),
        balance: salePrice === null ? null : round2(salePrice - paid),
        payments: payments.map((p) => ({ amount: Number(p.amount), currency: p.currency, paidAt: isoDate(p.paidAt), method: p.method ?? undefined })),
        note: salePrice === null ? 'Ціна продажу в замовленні не вказана, тому залишок порахувати неможливо.' : undefined,
      };
    });
  }

  // --------------------------------------------------------------- shared

  /**
   * Finds an order the way a person names it.
   *
   * Real `orderNumber`s on this installation are free text and messy —
   * "441639", "442581 " with a trailing space, "eilige Bestellung 444004
   * Megrame", "Вікно3600х400шт" — so an exact match would fail on half
   * of them. Matches a case-insensitive substring of the number or the
   * client, newest deadline last, and says plainly when a query hits
   * several so the model asks instead of guessing.
   */
  private async resolveOrder(tx: any, query: string) {
    const trimmed = (query ?? '').trim();
    if (!trimmed) return { error: 'Не вказано, яке саме замовлення шукати.' } as const;

    const matches = await tx.customerOrder.findMany({
      where: { OR: [{ orderNumber: { contains: trimmed, mode: 'insensitive' } }, { clientName: { contains: trimmed, mode: 'insensitive' } }] },
      select: {
        id: true,
        orderNumber: true,
        clientName: true,
        status: true,
        priority: true,
        deadline: true,
        comment: true,
        salePrice: true,
      },
      orderBy: [{ deadline: { sort: 'asc', nulls: 'last' } }],
      take: AMBIGUOUS_CAP,
    });

    if (matches.length === 0) return { error: `Замовлення «${trimmed}» не знайдено.` } as const;
    if (matches.length > 1) {
      const list = matches.map((m: { orderNumber: string | null; clientName: string }) => `${(m.orderNumber ?? '').trim() || '(без номера)'} — ${m.clientName}`);
      return { error: `За запитом «${trimmed}» знайдено кілька замовлень: ${list.join('; ')}. Уточніть, яке саме.` } as const;
    }
    return matches[0];
  }

  /** The nearest open purchase order that would bring this part in, if any. */
  private async earliestIncoming(tx: any, productId: string): Promise<Date | null> {
    const item = await tx.purchaseOrderItem.findFirst({
      where: { productId, purchaseOrder: { status: { not: 'DELIVERED' }, expectedDeliveryDate: { not: null } } },
      select: { purchaseOrder: { select: { expectedDeliveryDate: true } } },
      orderBy: { purchaseOrder: { expectedDeliveryDate: 'asc' } },
    });
    return item?.purchaseOrder?.expectedDeliveryDate ?? null;
  }
}

/** Rows per list. Twenty fits a phone screen and a tool result the model re-reads on every later round. */
const LIST_CAP = 20;
/** Shortages are the one list people genuinely scroll, so it runs longer — but still bounded, since a 300-part answer is unreadable and expensive. */
const SHORTAGE_CAP = 30;
/** Enough matches to name them all back to the user when a query is ambiguous, without pasting the whole order book. */
const AMBIGUOUS_CAP = 6;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Dates go to the model as plain `YYYY-MM-DD`: unambiguous, and a third the tokens of an ISO timestamp. */
function isoDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

function daysUntil(deadline: Date | null | undefined): number | null {
  return deadline ? Math.floor((deadline.getTime() - Date.now()) / MS_PER_DAY) : null;
}

/** Quantities are Decimal(14,3) in the database; this keeps 0.1 + 0.2 out of the answer. */
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
