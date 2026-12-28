import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { flattenAssemblyProductQty } from './flatten-assembly';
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
 * (`flattenAssemblyProductQty`) — the main backend has
 * neither, and bridging the two processes would need either a shared
 * secret or an env change for no gain.
 */

/** Who counts as procurement staff — the same permission the Mini App gates purchasing on. */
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

/**
 * «444689 фарбування рамки», not «444689 444689 фарбування рамки»
 * (2026-12-28, caught on the first rewritten run). A fair number of
 * imported names carry their own article as a prefix — 272320, 430335,
 * 435881 and others — so printing article + name blindly stutters.
 */
function partLabel(article: string, name: string): string {
  const trimmed = name.trim();
  if (trimmed.toLowerCase().startsWith(article.toLowerCase())) return escapeHtml(trimmed);
  return `${escapeHtml(article)} ${escapeHtml(trimmed)}`;
}

function fmtQty(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface OrderRisk {
  /**
   * The number people actually say out loud — «441835» (2026-12-28 —
   * "не зрозуміло на що дедлайни просто назва клієнта а не замовлення
   * номер"). Every open order in this shop is for the same client, so a
   * report keyed on the client name said «STURTZ» four times and
   * identified nothing.
   */
  orderNumber: string;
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
    /**
     * Named, and only for parts the OPEN orders actually need
     * (2026-12-28 — "яких компонентів без ціни, без постачальника не
     * зрозуміло що то і до чого").
     *
     * The previous version printed «компонентів без ціни: 60» — a count
     * over every component in the catalogue, including parts of
     * assemblies nobody has ordered for a year. Unactionable twice over:
     * it named nothing, and most of it did not matter.
     */
    componentsWithoutPrice: Array<{ article: string; name: string }>;
    componentsWithoutSupplier: Array<{ article: string; name: string }>;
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
      const { risks: orders, neededProductIds } = await this.orderRisks(tx, medianProductionDays);
      const duplicates = await this.duplicateArticles(tx);
      // Scoped to what the open orders need — see `bomGaps`' own comment.
      const bomGaps = await this.bomGaps(tx, neededProductIds);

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

  private async orderRisks(
    tx: any,
    medianProductionDays: number | null,
  ): Promise<{ risks: OrderRisk[]; neededProductIds: Set<string> }> {
    const orders = await tx.customerOrder.findMany({
      where: { status: { notIn: ['COMPLETED', 'CANCELLED'] }, deadline: { not: null } },
      include: { items: true },
      orderBy: { deadline: 'asc' },
    });

    const risks: OrderRisk[] = [];
    /*
     * Every part the open orders need, accumulated while the shortages
     * are being worked out rather than by walking the BOMs a second time.
     * This is what makes «без ціни / без постачальника» mean "on work we
     * have actually taken on".
     */
    const neededProductIds = new Set<string>();
    for (const order of orders) {
      const daysLeft = Math.floor((order.deadline.getTime() - Date.now()) / MS_PER_DAY);
      const unitsRemaining = order.items.reduce(
        (sum: number, item: any) => sum + Math.max(0, Number(item.qty) - Number(item.qtyInProduction ?? 0)),
        0,
      );

      const worstShortage = await this.worstShortageForOrder(tx, order.items, neededProductIds);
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
      /*
       * A shortage already covered by a purchase order arriving before the
       * deadline is not a problem at all — flagging it anyway would mean
       * the report never clears an order once a part dipped below need.
       *
       * But the date has to still be AHEAD of us (fixed 2026-12-15, found
       * while checking the assistant's shortage tool against the live
       * order book). Part 293022 is on ЗАМ-2026-0005: expected 20.11,
       * still ORDERED, 0 of 90 received. Comparing that stale date
       * against the 02.12 deadline said "covered", so this report has
       * been quietly clearing orders whose parts are a month late — the
       * exact case it exists to shout about.
       */
      const incomingStillAhead = incomingDate !== null && incomingDate.getTime() >= Date.now();
      const covered = incomingStillAhead && incomingDate!.getTime() <= order.deadline.getTime();

      let verdict: OrderRisk['verdict'] = 'on-track';
      if (daysLeft < 0) verdict = 'overdue';
      else if (worstShortage && !covered) verdict = daysLeft <= horizon ? 'blocked' : 'at-risk';

      risks.push({
        orderNumber: (order.orderNumber ?? '').trim() || '(без номера)',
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
    return { risks, neededProductIds };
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
    /** Filled as a side effect: every part this order needs, for the BOM-gap section. */
    collectNeeded?: Set<string>,
  ): Promise<{ productId: string; article: string; name: string; needed: number; inStock: number } | null> {
    const needByProductId = new Map<string, number>();

    for (const item of items) {
      const perUnit = await flattenAssemblyProductQty(tx, item.assemblyId);
      for (const [productId, qtyPerUnit] of perUnit) {
        needByProductId.set(productId, (needByProductId.get(productId) ?? 0) + qtyPerUnit * Number(item.qty));
        collectNeeded?.add(productId);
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

  /**
   * Gaps that will bite, named.
   *
   * `neededProductIds` is the whole point (2026-12-28): the gap is only
   * reported for parts the OPEN orders need. Over the full catalogue the
   * same query said «60 без ціни, 88 без постачальника» — true, and
   * useless: most of those sit in assemblies nobody has ordered, and the
   * message named none of them, so there was nothing to go and fix.
   */
  private async bomGaps(tx: any, neededProductIds: Set<string>): Promise<MorningAuditResult['bomGaps']> {
    const assemblies = await tx.assembly.findMany({
      where: { deletedAt: null },
      select: { article: true, name: true, _count: { select: { components: true } } },
    });

    const ids = [...neededProductIds];
    const [withoutPrice, withoutSupplier] = ids.length
      ? await Promise.all([
          tx.product.findMany({
            where: { id: { in: ids }, sellPriceEur: null },
            select: { article: true, name: true, nameUk: true },
            orderBy: { article: 'asc' },
          }),
          tx.product.findMany({
            where: { id: { in: ids }, suppliers: { none: {} } },
            select: { article: true, name: true, nameUk: true },
            orderBy: { article: 'asc' },
          }),
        ])
      : [[], []];

    const label = (p: any) => ({ article: p.article as string, name: (p.nameUk as string | null) ?? (p.name as string) });

    return {
      assembliesWithoutComponents: assemblies
        .filter((a: any) => a._count.components === 0)
        .map((a: any) => ({ article: a.article, name: a.name })),
      componentsWithoutPrice: withoutPrice.map(label),
      componentsWithoutSupplier: withoutSupplier.map(label),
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
        /*
         * NUMBER first, client second (2026-12-28 — "просто назва клієнта
         * а не замовлення номер"), and the deadline says what it is a
         * deadline FOR. Every open order here is STURTZ, so the client
         * name alone identified nothing — four lines of «STURTZ» is why
         * this section read as noise.
         */
        const who = `<b>${escapeHtml(order.orderNumber)}</b> · ${escapeHtml(order.clientName)}`;
        const head =
          order.verdict === 'overdue'
            ? `🔴 ${who}\n   відвантаження ${fmtDate(order.deadline)} — прострочено на ${Math.abs(order.daysLeft)} дн.`
            : `🔴 ${who}\n   відвантаження ${fmtDate(order.deadline)} — лишилось ${order.daysLeft} дн.`;

        const detail: string[] = [];
        if (order.unitsRemaining > 0) detail.push(`   ще не в роботі: ${fmtQty(order.unitsRemaining)} од.`);
        if (order.worstShortage) {
          const s = order.worstShortage;
          detail.push(
            `   бракує ${partLabel(s.article, s.name)}: треба ${fmtQty(s.needed)}, на складі ${fmtQty(s.inStock)}`,
          );
          detail.push(
            order.incomingDate
              ? `   замовлено, очікується ${fmtDate(order.incomingDate)}`
              : '   ❗ постачальнику не замовлено',
          );
        }
        return [head, ...detail].join('\n');
      });
      blocks.push(`<b>Горить</b>\n${lines.join('\n\n')}`);
    }

    if (later.length > 0) {
      /*
       * Plain words, not «21+4.7 дн.» (2026-12-28 — "що таке медіана на
       * парті"). The horizon is still computed from measured data; what
       * changed is that the arithmetic stays inside the service instead
       * of being shown to somebody drinking their morning coffee.
       */
      const numbers = later.map((o) => escapeHtml(o.orderNumber)).join(', ');
      blocks.push(
        `<i>Ще з дефіцитом, але час поки є: ${numbers}. Встигаємо замовити й виготовити до дедлайну.</i>`,
      );
    }

    if (result.blockers.length > 0) {
      const lines = result.blockers.map(
        (b) =>
          `• ${partLabel(b.article, b.name)}\n   тримає ${b.orderCount} замовлення, разом треба ${fmtQty(b.totalNeeded)}, на складі ${fmtQty(b.inStock)}`,
      );
      blocks.push(`<b>Замовити в першу чергу</b>\n<i>Ці деталі блокують кілька замовлень одразу — одне замовлення постачальнику розблокує кілька дедлайнів.</i>\n${lines.join('\n')}`);
    }

    if (result.duplicates.length > 0) {
      /*
       * Spelled out (2026-12-28 — "дублікати артикулів взагалі не
       * зрозуміло що то і що мається на увазі"). The old heading named
       * the symptom and left the reader to guess both the problem and
       * what to do about it.
       */
      const lines = result.duplicates.map(
        (d) =>
          `• ${escapeHtml(d.name)}\n   ${d.entries.map((e) => `<b>${escapeHtml(e.article)}</b> (на складі ${fmtQty(e.qty)})`).join(' і ')}`,
      );
      blocks.push(
        `<b>Схоже на один товар під двома артикулами</b>\n<i>Однакова назва, різні артикули. Якщо це справді та сама деталь — лишіть один артикул, інакше залишки й потреба рахуються окремо по кожному.</i>\n${lines.join('\n')}`,
      );
    }

    const gaps = result.bomGaps;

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
      const lines = [
        `<i>Порожня специфікація — по цих виробах неможливо порахувати ні потребу в деталях, ні собівартість.</i>`,
        `• ${unique.slice(0, 8).map(escapeHtml).join(', ')}${unique.length > 8 ? ` і ще ${unique.length - 8}` : ''}`,
      ];
      if (repeated.length > 0) {
        lines.push(`• ⚠ один артикул на два різні вироби: ${repeated.map(escapeHtml).join(', ')} — перевірте, котрий із них правильний`);
      }
      blocks.push(`<b>Вироби без специфікації</b>\n${lines.join('\n')}`);
    }

    /*
     * Named and scoped (2026-12-28 — "яких компонентів без ціни, без
     * постачальника не зрозуміло що то і до чого"). Only parts the open
     * orders need, each with its article, and each section says what the
     * gap actually costs.
     */
    if (gaps.componentsWithoutSupplier.length > 0) {
      blocks.push(
        `<b>Нема в кого замовити</b>\n<i>Ці деталі потрібні відкритим замовленням, але в них не вказано жодного постачальника.</i>\n${this.listParts(gaps.componentsWithoutSupplier)}`,
      );
    }
    if (gaps.componentsWithoutPrice.length > 0) {
      blocks.push(
        `<b>Нема ціни</b>\n<i>Потрібні відкритим замовленням, але без ціни — собівартість цих замовлень порахована не повністю.</i>\n${this.listParts(gaps.componentsWithoutPrice)}`,
      );
    }

    if (blocks.length === 1) blocks.push('✅ Усе чисто — прострочень, дефіциту під дедлайни й дірок у специфікаціях немає.');

    return blocks.join('\n\n');
  }

  /**
   * At most eight articles, then a count. A Telegram message is read on a
   * phone: eight lines is a glance, forty is a wall nobody scrolls — and
   * the full list already has a screen in the ERP.
   */
  private listParts(parts: Array<{ article: string; name: string }>): string {
    const shown = parts.slice(0, 8).map((p) => `• ${partLabel(p.article, p.name)}`);
    if (parts.length > 8) shown.push(`• …і ще ${parts.length - 8}`);
    return shown.join('\n');
  }
}
