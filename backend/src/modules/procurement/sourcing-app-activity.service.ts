import { Injectable } from '@nestjs/common';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { parseActivityPath, type ActivityEntityType, type ParsedActivity } from './sourcing-app-activity.parser';

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_DAY = 24 * 60 * MS_PER_MINUTE;

/** How far back the page looks. Deliberately bounded: the table is append-only and grows forever, but nobody is asking "who used the app last spring". */
const WINDOW_DAYS = 30;

/**
 * A Telegram Mini App has no reliable "closed" signal — a user just swipes
 * it away — so "один захід" can't be recorded at write time; it's derived
 * here instead. Two consecutive requests from the same person more than
 * this far apart count as two separate visits. 30 minutes is long enough
 * that reading through a few screens stays ONE visit, short enough that
 * morning and afternoon use don't merge into one.
 */
const SESSION_GAP_MINUTES = 30;

/** How many individual requests the "recent activity" feed shows. Enough to scroll through a day or two of real use without shipping the whole window to the browser. */
const RECENT_EVENTS_LIMIT = 200;

export interface SourcingAppUserActivity {
  userId: string;
  fullName: string;
  lastSeenAt: Date;
  /** Derived visits (see SESSION_GAP_MINUTES), not raw request counts — "скільки разів заходив". */
  visits7d: number;
  visits30d: number;
  requests30d: number;
  lastPlatform: string | null;
  lastIpAddress: string | null;
}

export interface SourcingAppActivityEvent {
  id: string;
  userId: string;
  fullName: string;
  /**
   * Stable i18n key for what the person did (see `parseActivityPath`) —
   * "там де графа екран має конкретно писати що робиться" (2026-11-28). The
   * frontend translates this; `detail` names the specific record or search
   * term it concerned, already resolved to something readable.
   */
  action: string;
  detail: string | null;
  /** The raw logged path, still returned so an unmapped/`unknown` action can be diagnosed from the page itself. */
  path: string;
  platform: string | null;
  ipAddress: string | null;
  createdAt: Date;
}

/**
 * "я можу відслідковувати і дивитись хто коли і де користується веб
 * додатком телеграм хто коли в нього заходить" (2026-11-28) — the read
 * side of `SourcingAppAccessLog`. The Mini App's own process
 * (`SourcingAppAccessLogInterceptor`) is the only writer; this service
 * never writes, and the table's grant is SELECT+INSERT only so it cannot.
 *
 * Aggregated in-app rather than in SQL: one company's 30-day window is a
 * few thousand rows at this company's real usage (~60 requests/day across
 * 3 people when this was built), small enough that grouping in memory is
 * simpler and fast enough — the same "simple over clever" call made
 * elsewhere in this module's sourcing code, and it keeps the
 * session-gap rule readable instead of hiding it in a window function.
 */
@Injectable()
export class SourcingAppActivityService {
  constructor(private readonly prisma: PrismaService) {}

  /** `user` unused: `prisma.tenant` is already request-scoped to the current tenant by the interceptor, same as every other plain tenant-scoped list query here. */
  async query(_user: RequestUser): Promise<{ users: SourcingAppUserActivity[]; recent: SourcingAppActivityEvent[]; windowDays: number }> {
    const since = new Date(Date.now() - WINDOW_DAYS * MS_PER_DAY);

    const [logs, memberships] = await Promise.all([
      this.prisma.tenant.sourcingAppAccessLog.findMany({
        where: { createdAt: { gte: since } },
        orderBy: { createdAt: 'asc' },
      }),
      // Names live on `User`, which is NOT tenant-scoped (it's global, with
      // per-company membership) — so they're resolved through
      // `CompanyMembership`, which is, rather than by giving this
      // high-write log table its own FK/relation to users.
      this.prisma.tenant.companyMembership.findMany({ select: { userId: true, user: { select: { fullName: true } } } }),
    ]);

    const nameByUserId = new Map(memberships.map((m) => [m.userId, m.user.fullName]));
    const nameOf = (userId: string) => nameByUserId.get(userId) ?? 'Невідомий користувач';

    const sevenDaysAgo = new Date(Date.now() - 7 * MS_PER_DAY);
    const byUser = new Map<string, typeof logs>();
    for (const log of logs) {
      const existing = byUser.get(log.userId);
      if (existing) existing.push(log);
      else byUser.set(log.userId, [log]);
    }

    const users: SourcingAppUserActivity[] = [...byUser.entries()]
      .map(([userId, userLogs]) => {
        // `logs` came back createdAt-ascending, so each per-user slice is too.
        const last = userLogs[userLogs.length - 1];
        return {
          userId,
          fullName: nameOf(userId),
          lastSeenAt: last.createdAt,
          visits7d: countVisits(userLogs.filter((l) => l.createdAt >= sevenDaysAgo)),
          visits30d: countVisits(userLogs),
          requests30d: userLogs.length,
          lastPlatform: last.platform,
          lastIpAddress: last.ipAddress,
        };
      })
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());

    const recentLogs = logs.slice(-RECENT_EVENTS_LIMIT).reverse();
    const parsedByLogId = new Map(recentLogs.map((l) => [l.id, parseActivityPath(l.method, l.path)]));
    const detailByKey = await this.resolveEntityNames([...parsedByLogId.values()]);

    const recent: SourcingAppActivityEvent[] = recentLogs.map((l) => {
      const parsed = parsedByLogId.get(l.id)!;
      const resolved = parsed.entityType && parsed.entityId ? detailByKey.get(`${parsed.entityType}:${parsed.entityId}`) : undefined;
      return {
        id: l.id,
        userId: l.userId,
        fullName: nameOf(l.userId),
        action: parsed.action,
        detail: parsed.literalDetail ?? resolved ?? null,
        path: l.path,
        platform: l.platform,
        ipAddress: l.ipAddress,
        createdAt: l.createdAt,
      };
    });

    return { users, recent, windowDays: WINDOW_DAYS };
  }

  /**
   * One batched query per entity kind for the whole recent feed — four
   * queries total regardless of how many rows mention how many products, so
   * this can never degrade into an N+1 as the feed fills up. Returns a
   * `"<type>:<id>"`-keyed map of display names; an id that no longer exists
   * (deleted product, removed candidate) is simply absent, and the event
   * then renders with no detail rather than a dangling uuid.
   */
  private async resolveEntityNames(parsed: ParsedActivity[]): Promise<Map<string, string>> {
    const idsByType = new Map<ActivityEntityType, Set<string>>();
    for (const p of parsed) {
      if (!p.entityType || !p.entityId) continue;
      const set = idsByType.get(p.entityType) ?? new Set<string>();
      set.add(p.entityId);
      idsByType.set(p.entityType, set);
    }
    if (idsByType.size === 0) return new Map();

    const ids = (type: ActivityEntityType) => [...(idsByType.get(type) ?? [])];
    const [products, assemblies, categories, candidates] = await Promise.all([
      ids('product').length
        ? this.prisma.tenant.product.findMany({ where: { id: { in: ids('product') } }, select: { id: true, article: true, name: true } })
        : Promise.resolve([]),
      ids('assembly').length
        ? this.prisma.tenant.assembly.findMany({ where: { id: { in: ids('assembly') } }, select: { id: true, article: true, name: true } })
        : Promise.resolve([]),
      ids('category').length
        ? this.prisma.tenant.sourcingCategory.findMany({ where: { id: { in: ids('category') } }, select: { id: true, name: true } })
        : Promise.resolve([]),
      ids('candidate').length
        ? this.prisma.tenant.sourcingCandidateSupplier.findMany({ where: { id: { in: ids('candidate') } }, select: { id: true, name: true } })
        : Promise.resolve([]),
    ]);

    const map = new Map<string, string>();
    for (const p of products) map.set(`product:${p.id}`, withArticle(p.article, p.name));
    for (const a of assemblies) map.set(`assembly:${a.id}`, withArticle(a.article, a.name));
    for (const c of categories) map.set(`category:${c.id}`, c.name);
    for (const c of candidates) map.set(`candidate:${c.id}`, c.name);
    return map;
  }
}

/** "457243 — Профіль" when there's an article, just the name otherwise — the article is how this company's staff actually refer to parts. */
function withArticle(article: string | null, name: string): string {
  return article ? `${article} — ${name}` : name;
}

/** Counts distinct visits in a createdAt-ASCENDING run of one user's rows — see SESSION_GAP_MINUTES for why a visit is defined by a gap rather than recorded directly. */
function countVisits(sortedLogs: Array<{ createdAt: Date }>): number {
  if (sortedLogs.length === 0) return 0;
  let visits = 1;
  for (let i = 1; i < sortedLogs.length; i++) {
    const gap = sortedLogs[i].createdAt.getTime() - sortedLogs[i - 1].createdAt.getTime();
    if (gap > SESSION_GAP_MINUTES * MS_PER_MINUTE) visits++;
  }
  return visits;
}
