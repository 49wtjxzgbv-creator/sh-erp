import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { SourcingBotApiClient } from './sourcing-bot-api.client';

/**
 * Ранковий аудит (2026-12-14 — "він реально має бути корисним казати де
 * дублікати артикулів де не вистачає чого в бум специфікації аналізувати
 * коли що запустити в роботу щоб встигнути по графіку").
 *
 * An earlier proposal for this was data hygiene — "three products with no
 * Ukrainian name" — and the user rejected it in one sentence: "та якась
 * така собі перевірка і звіт". They were right. What follows reports only
 * things that cost money or miss a deadline, and every section below was
 * prototyped against the live database before it was written, so the
 * thresholds are tuned to real data rather than guessed.
 *
 * No AI here on purpose. Every number is a query plus arithmetic — adding
 * a model would make the report slower, costlier, and less trustworthy
 * without answering anything it cannot already answer. (The 40 questions
 * asked of the chat assistant in September cost a million tokens; a daily
 * job has no business spending that to say "all clear".)
 *
 * Runs in the sourcing-bot process because that is where the bot token
 * lives AND where a recursive BOM walk already exists
 * (`SourcingAppService#flattenAssemblyProductIds`) — the main backend has
 * neither, and bridging the two processes would need either a shared
 * secret or an env change for no gain.
 */

/** Same "who is procurement staff" proxy StaleOutreachReminderService uses — one rule, not two. */
const ADMIN_PERMISSION_KEY = 'purchase-orders:manage';
const SYSTEM_ACTOR = 'sourcing-bot-morning-audit';
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * How long a part realistically takes to arrive once somebody orders it.
 * Deliberately a stated assumption rather than a measured number: with
 * `PurchaseOrderItem.actualPrice` empty on all 111 rows there is no
 * reliable ordered→received history to derive it from yet. Conservative
 * on purpose — better to raise an order one week early than one late.
 */
const URGENT_HORIZON_DAYS = 21;

/**
 * A normalised product name, used to spot the same thing filed under two
 * articles. Measured on the real catalogue (2026-12-14): stripping
 * non-alphanumerics while KEEPING Cyrillic finds the one genuine
 * duplicate (288452 / 452021 — U-Blech 3x98x173x4191, 30 and 0 in stock)
 * with zero false positives. An earlier version dropped Cyrillic and
 * collapsed eleven unrelated Ukrainian-named products into one empty key,
 * which is why the minimum length below is not optional.
 */
const MIN_DUPLICATE_KEY_LENGTH = 8;

function normaliseName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9а-яіїєґё.]/gi, '');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtDate(date: Date): string {
  return date.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
}

function fmtQty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface OrderRisk {
  clientName: string;
  deadline: Date;
  daysLeft: number;
  /** Units still to be handed to production across this order's lines. */
  unitsRemaining: number;
  /** The single worst shortage blocking this order, if any. */
  worstShortage: { article: string; name: string; needed: number; inStock: number } | null;
  /** When the earliest open purchase order covering that part is expected, if one exists. */
  incomingDate: Date | null;
  verdict: 'overdue' | 'blocked' | 'at-risk' | 'on-track';
}

export interface MorningAuditResult {
  generatedAt: Date;
  /** Median production days per completed batch, derived from real stage history — not a configured number. */
  medianProductionDays: number | null;
  productionSamples: number;
  orders: OrderRisk[];
  /**
   * One part, every order it holds up. Added after the first live run
   * (2026-12-14) showed article 263853 repeated under four of six orders:
   * the repetition buried the actual message, which is that ordering ONE
   * part unblocks four deadlines at once.
   */
  blockers: Array<{ article: string; name: string; orderCount: number; totalNeeded: number; inStock: number }>;
  duplicates: Array<{ name: string; entries: Array<{ article: string; qty: number }> }>;
  bomGaps: {
    assembliesWithoutComponents: Array<{ article: string | null; name: string }>;
    componentsWithoutPrice: number;
    componentsWithoutSupplier: number;
  };
}

@Injectable()
export class MorningAuditService {
  private readonly logger = new Logger(MorningAuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly telegram: SourcingBotApiClient,
  ) {}

  /**
   * 07:30 Europe/Kyiv, stated as a real timezone rather than a UTC
   * approximation: @nestjs/schedule 4.x supports it, so the report does
   * not drift an hour when the clocks change. (The older reminder in this
   * same module uses bare UTC and lands at 09:00 Kyiv in winter — left
   * alone here rather than changed under cover of an unrelated feature.)
   */
  @Cron('30 7 * * *', { timeZone: 'Europe/Kyiv' })
  async sendMorningAudit(): Promise<void> {
    const companyId = process.env.SOURCING_BOT_COMPANY_ID ?? null;
    if (!companyId || !process.env.SOURCING_BOT_TELEGRAM_TOKEN) return;

    try {
      const result = await this.analyse(companyId);
      const chatIds = await this.recipients(companyId);
      if (chatIds.length === 0) {
        this.logger.warn('Morning audit: nobody with purchase-orders:manage has the sourcing bot paired — nothing sent.');
        return;
      }

      const message = this.render(result);
      for (const chatId of chatIds) {
        await this.telegram.sendMessage(chatId, message);
      }
      this.logger.log(`Morning audit sent to ${chatIds.length} recipient(s).`);
    } catch (err) {
      // A failed audit must never take the bot down with it — the chat
      // flow and the Mini App API live in this same process.
      this.logger.warn(`sendMorningAudit failed: ${String(err)}`);
    }
  }

  private async recipients(companyId: string): Promise<string[]> {
    return this.prisma.runInTenantTransaction({ companyId, userId: SYSTEM_ACTOR }, async (tx) => {
      const memberships = await tx.companyMembership.findMany({
        where: { companyId },
        include: { user: true, role: { include: { permissions: { include: { permission: true } } } } },
      });
      return memberships
        .filter(
          (m: any) =>
            m.user.sourcingBotChatId && m.role.permissions.some((rp: any) => rp.permission.key === ADMIN_PERMISSION_KEY),
        )
        .map((m: any) => m.user.sourcingBotChatId as string);
    });
  }

  /** Exposed separately from the cron so it can be tested, and later called on demand. */
  async analyse(companyId: string): Promise<MorningAuditResult> {
    return this.prisma.runInTenantTransaction({ companyId, userId: SYSTEM_ACTOR }, async (tx) => {
      const [medianProductionDays, productionSamples] = await this.productionLeadTime(tx);
      const orders = await this.orderRisks(tx, medianProductionDays);
      const duplicates = await this.duplicateArticles(tx);
      const bomGaps = await this.bomGaps(tx);

      const blockers = this.summariseBlockers(orders);
      return { generatedAt: new Date(), medianProductionDays, productionSamples, orders, blockers, duplicates, bomGaps };
    });
  }

  /**
   * How long a batch actually takes, learned from `ProductionOrderStageEvent`
   * rather than asked of anyone: `ProductionStage` carries a name and a sort
   * order and nothing else, so there is no configured duration to read.
   *
   * The median, deliberately, not the mean. Measured on production
   * (2026-12-14): per-stage mean was 10.6 days against a median of 2.0 on
   * Комплектація — a handful of batches that sat waiting for parts drag the
   * mean so far that it describes no real batch at all.
   */
  private async productionLeadTime(tx: any): Promise<[number | null, number]> {
    const completed = await tx.productionOrder.findMany({
      where: { status: 'COMPLETED' },
      select: { id: true, stageEvents: { select: { createdAt: true }, orderBy: { createdAt: 'asc' } } },
    });

    const spans = completed
      .filter((o: any) => o.stageEvents.length >= 2)
      .map((o: any) => {
        const first = o.stageEvents[0].createdAt.getTime();
        const last = o.stageEvents[o.stageEvents.length - 1].createdAt.getTime();
        return (last - first) / MS_PER_DAY;
      })
      .sort((a: number, b: number) => a - b);

    if (spans.length === 0) return [null, 0];
    const mid = Math.floor(spans.length / 2);
    const median = spans.length % 2 === 0 ? (spans[mid - 1] + spans[mid]) / 2 : spans[mid];
    return [Math.round(median * 10) / 10, spans.length];
  }

  private async orderRisks(tx: any, medianProductionDays: number | null): Promise<OrderRisk[]> {
    const orders = await tx.customerOrder.findMany({
      where: { status: { notIn: ['COMPLETED', 'CANCELLED'] }, deadline: { not: null } },
      include: { items: true },
      orderBy: { deadline: 'asc' },
    });

    const risks: OrderRisk[] = [];
    for (const order of orders) {
      const daysLeft = Math.floor((order.deadline.getTime() - Date.now()) / MS_PER_DAY);
      const unitsRemaining = order.items.reduce(
        (sum: number, item: any) => sum + Math.max(0, Number(item.qty) - Number(item.qtyInProduction ?? 0)),
        0,
      );

      const worstShortage = await this.worstShortageForOrder(tx, order.items);
      const incomingDate = worstShortage ? await this.earliestIncoming(tx, worstShortage.productId) : null;

      /*
       * Calibrated against the real order book (2026-12-14): a first pass
       * marked ALL SIX open orders red, because this shop buys parts per
       * order rather than holding stock — "short, nothing on order" is its
       * normal state five months before a deadline, not an emergency. A
       * report where everything is red is a report nobody reads.
       *
       * So a shortage only raises the alarm once the deadline is close
       * enough that procurement plus production no longer fit:
       * `URGENT_HORIZON_DAYS` is the procurement half (how long a part
       * takes to arrive once ordered) and the measured production median
       * is the other. Anything further out is listed as a quiet one-liner.
       */
      const horizon = URGENT_HORIZON_DAYS + (medianProductionDays ?? 0);
      // A shortage already covered by a purchase order arriving before the
      // deadline is not a problem at all — flagging it anyway would mean
      // the report never clears an order once a part dipped below need.
      const covered = incomingDate !== null && incomingDate.getTime() <= order.deadline.getTime();

      let verdict: OrderRisk['verdict'] = 'on-track';
      if (daysLeft < 0) verdict = 'overdue';
      else if (worstShortage && !covered) verdict = daysLeft <= horizon ? 'blocked' : 'at-risk';

      risks.push({
        clientName: order.clientName,
        deadline: order.deadline,
        daysLeft,
        unitsRemaining,
        worstShortage: worstShortage
          ? { article: worstShortage.article, name: worstShortage.name, needed: worstShortage.needed, inStock: worstShortage.inStock }
          : null,
        incomingDate,
        verdict,
      });
    }
    return risks;
  }

  /**
   * The single biggest gap between what this order's assemblies need and
   * what is on the shelf. One line, not the whole shortage list: the full
   * breakdown already has a screen («Аналіз дефіциту»), and a morning
   * message that lists 40 parts gets skimmed and then ignored.
   */
  private async worstShortageForOrder(
    tx: any,
    items: Array<{ assemblyId: string; qty: unknown }>,
  ): Promise<{ productId: string; article: string; name: string; needed: number; inStock: number } | null> {
    const needByProductId = new Map<string, number>();

    for (const item of items) {
      const perUnit = await this.flattenAssembly(tx, item.assemblyId);
      for (const [productId, qtyPerUnit] of perUnit) {
        needByProductId.set(productId, (needByProductId.get(productId) ?? 0) + qtyPerUnit * Number(item.qty));
      }
    }
    if (needByProductId.size === 0) return null;

    const products = await tx.product.findMany({
      where: { id: { in: [...needByProductId.keys()] } },
      select: { id: true, article: true, name: true, nameUk: true, qty: true },
    });

    let worst: { productId: string; article: string; name: string; needed: number; inStock: number } | null = null;
    for (const product of products) {
      const needed = needByProductId.get(product.id) ?? 0;
      const inStock = Number(product.qty);
      const gap = needed - inStock;
      if (gap <= 0) continue;
      if (!worst || gap > worst.needed - worst.inStock) {
        worst = { productId: product.id, article: product.article, name: product.nameUk ?? product.name, needed, inStock };
      }
    }
    return worst;
  }

  /**
   * Same walk as `SourcingAppService#flattenAssemblyProductIds` — breadth
   * first, one query per level, `visited` guarding against a BOM that
   * references itself. Duplicated rather than imported because that method
   * is private to a service with a different job; if a third caller ever
   * appears, that is the moment to extract it rather than now.
   */
  private async flattenAssembly(tx: any, rootAssemblyId: string): Promise<Map<string, number>> {
    const productQty = new Map<string, number>();
    const visited = new Set<string>([rootAssemblyId]);
    let multiplier = new Map<string, number>([[rootAssemblyId, 1]]);
    let frontier = [rootAssemblyId];

    while (frontier.length > 0) {
      const components = await tx.assemblyComponent.findMany({ where: { assemblyId: { in: frontier } } });
      const next = new Map<string, number>();
      for (const line of components) {
        const contribution = (multiplier.get(line.assemblyId) ?? 0) * Number(line.qtyPerUnit);
        if (line.componentType === 'PRODUCT' && line.productId) {
          productQty.set(line.productId, (productQty.get(line.productId) ?? 0) + contribution);
        } else if (line.componentType === 'ASSEMBLY' && line.subAssemblyId && !visited.has(line.subAssemblyId)) {
          next.set(line.subAssemblyId, (next.get(line.subAssemblyId) ?? 0) + contribution);
        }
      }
      for (const id of next.keys()) visited.add(id);
      multiplier = next;
      frontier = [...next.keys()];
    }
    return productQty;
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

  /** Groups the per-order shortages by part, biggest blast radius first. */
  private summariseBlockers(orders: OrderRisk[]): MorningAuditResult['blockers'] {
    const byArticle = new Map<string, { article: string; name: string; orderCount: number; totalNeeded: number; inStock: number }>();
    for (const order of orders) {
      const shortage = order.worstShortage;
      if (!shortage || order.verdict === 'on-track') continue;
      const existing = byArticle.get(shortage.article);
      if (existing) {
        existing.orderCount += 1;
        existing.totalNeeded += shortage.needed;
      } else {
        byArticle.set(shortage.article, {
          article: shortage.article,
          name: shortage.name,
          orderCount: 1,
          totalNeeded: shortage.needed,
          inStock: shortage.inStock,
        });
      }
    }
    return [...byArticle.values()].filter((b) => b.orderCount > 1).sort((a, b) => b.orderCount - a.orderCount);
  }

  private async duplicateArticles(tx: any): Promise<MorningAuditResult['duplicates']> {
    const products = await tx.product.findMany({
      where: { deletedAt: null },
      select: { article: true, name: true, qty: true },
    });

    const byKey = new Map<string, Array<{ article: string; qty: number; name: string }>>();
    for (const product of products) {
      const key = normaliseName(product.name);
      if (key.length < MIN_DUPLICATE_KEY_LENGTH) continue;
      const bucket = byKey.get(key) ?? [];
      bucket.push({ article: product.article, qty: Number(product.qty), name: product.name });
      byKey.set(key, bucket);
    }

    return [...byKey.values()]
      .filter((bucket) => bucket.length > 1)
      .map((bucket) => ({
        name: bucket[0].name,
        entries: bucket
          .map(({ article, qty }) => ({ article, qty }))
          .sort((a, b) => a.article.localeCompare(b.article)),
      }));
  }

  private async bomGaps(tx: any): Promise<MorningAuditResult['bomGaps']> {
    const assemblies = await tx.assembly.findMany({
      where: { deletedAt: null },
      select: { article: true, name: true, _count: { select: { components: true } } },
    });

    const componentProductIds = new Set<string>(
      (await tx.assemblyComponent.findMany({ where: { componentType: 'PRODUCT' }, select: { productId: true } }))
        .map((c: any) => c.productId)
        .filter(Boolean),
    );

    const [withoutPrice, withoutSupplier] = componentProductIds.size
      ? await Promise.all([
          tx.product.count({ where: { id: { in: [...componentProductIds] }, sellPriceEur: null } }),
          tx.product.count({ where: { id: { in: [...componentProductIds] }, suppliers: { none: {} } } }),
        ])
      : [0, 0];

    return {
      assembliesWithoutComponents: assemblies
        .filter((a: any) => a._count.components === 0)
        .map((a: any) => ({ article: a.article, name: a.name })),
      componentsWithoutPrice: withoutPrice,
      componentsWithoutSupplier: withoutSupplier,
    };
  }

  /**
   * Silence is indistinguishable from a broken job, so a clean run still
   * sends one line. Everything else appears only when there is something
   * to say.
   */
  render(result: MorningAuditResult): string {
    const blocks: string[] = [`<b>Аудит ${fmtDate(result.generatedAt)}</b>`];

    /*
     * Only the orders that need a decision TODAY get a block of their own.
     * The rest are one quiet line: the first live run printed six full
     * blocks, four of them for deadlines two to three months out, and the
     * two genuinely overdue ones drowned in them.
     */
    const urgent = result.orders.filter((o) => o.verdict === 'overdue' || o.verdict === 'blocked');
    const later = result.orders.filter((o) => o.verdict === 'at-risk');
    if (urgent.length > 0) {
      const lines = urgent.map((order) => {
        const head =
          order.verdict === 'overdue'
            ? `🔴 <b>${escapeHtml(order.clientName)}</b> — дедлайн ${fmtDate(order.deadline)} минув ${Math.abs(order.daysLeft)} дн. тому`
            : order.verdict === 'blocked'
              ? `🔴 <b>${escapeHtml(order.clientName)}</b> — ${fmtDate(order.deadline)}, через ${order.daysLeft} дн.`
              : `🟡 <b>${escapeHtml(order.clientName)}</b> — ${fmtDate(order.deadline)}, через ${order.daysLeft} дн.`;

        const detail: string[] = [];
        if (order.unitsRemaining > 0) detail.push(`   не передано у виробництво: ${fmtQty(order.unitsRemaining)} од.`);
        if (order.worstShortage) {
          const s = order.worstShortage;
          detail.push(`   блокує ${escapeHtml(s.article)} — треба ${fmtQty(s.needed)}, є ${fmtQty(s.inStock)}`);
          detail.push(order.incomingDate ? `   приїде ${fmtDate(order.incomingDate)}` : '   нічого не замовлено');
        }
        return [head, ...detail].join('\n');
      });
      blocks.push(`<b>Строки</b>\n${lines.join('\n')}`);
    }

    if (later.length > 0) {
      blocks.push(
        `<i>Ще ${later.length} замовл. з дефіцитом, але дедлайни далі ніж ${URGENT_HORIZON_DAYS}+${result.medianProductionDays ?? 0} дн. — поки не горить.</i>`,
      );
    }

    if (result.blockers.length > 0) {
      const lines = result.blockers.map(
        (b) =>
          `• <b>${escapeHtml(b.article)}</b> ${escapeHtml(b.name)} — тримає ${b.orderCount} замовл., разом треба ${fmtQty(b.totalNeeded)}, є ${fmtQty(b.inStock)}`,
      );
      blocks.push(`<b>Одна деталь — кілька замовлень</b>\n${lines.join('\n')}`);
    }

    if (result.duplicates.length > 0) {
      const lines = result.duplicates.map(
        (d) =>
          `• ${escapeHtml(d.name)}\n   ${d.entries.map((e) => `${escapeHtml(e.article)} (${fmtQty(e.qty)} шт)`).join('  +  ')}`,
      );
      blocks.push(`<b>Дублікати артикулів</b>\n${lines.join('\n')}`);
    }

    const gaps = result.bomGaps;
    const gapLines: string[] = [];
    if (gaps.assembliesWithoutComponents.length > 0) {
      /*
       * De-duplicated because the first live run printed "401117, 456925,
       * 289284, 401117" — two DIFFERENT assemblies carrying the same
       * article, which is a finding of its own rather than a display bug,
       * so it is called out instead of being quietly collapsed.
       */
      const labels = gaps.assembliesWithoutComponents.map((a) => a.article ?? a.name);
      const unique = [...new Set(labels)];
      const repeated = unique.filter((label) => labels.filter((l) => l === label).length > 1);
      gapLines.push(
        `• без жодного компонента: ${gaps.assembliesWithoutComponents.length} — ${unique.slice(0, 6).map(escapeHtml).join(', ')}`,
      );
      if (repeated.length > 0) {
        gapLines.push(`• ⚠ однаковий артикул у двох виробів: ${repeated.map(escapeHtml).join(', ')}`);
      }
    }
    if (gaps.componentsWithoutPrice > 0) gapLines.push(`• компонентів без ціни: ${gaps.componentsWithoutPrice}`);
    if (gaps.componentsWithoutSupplier > 0) gapLines.push(`• компонентів без постачальника: ${gaps.componentsWithoutSupplier}`);
    if (gapLines.length > 0) blocks.push(`<b>Специфікації</b>\n${gapLines.join('\n')}`);

    if (blocks.length === 1) blocks.push('✅ Усе чисто — прострочень, дублікатів і дірок у специфікаціях немає.');

    if (result.medianProductionDays !== null) {
      blocks.push(
        `<i>Виробництво: медіана ${result.medianProductionDays} дн. на партію (${result.productionSamples} вимірів із історії).</i>`,
      );
    }
    return blocks.join('\n\n');
  }
}
