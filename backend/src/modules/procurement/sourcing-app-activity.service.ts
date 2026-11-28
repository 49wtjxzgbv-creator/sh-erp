import { Injectable } from '@nestjs/common';
import { RequestUser } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../prisma/prisma.service';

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

    const recent: SourcingAppActivityEvent[] = logs
      .slice(-RECENT_EVENTS_LIMIT)
      .reverse()
      .map((l) => ({
        id: l.id,
        userId: l.userId,
        fullName: nameOf(l.userId),
        path: l.path,
        platform: l.platform,
        ipAddress: l.ipAddress,
        createdAt: l.createdAt,
      }));

    return { users, recent, windowDays: WINDOW_DAYS };
  }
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
