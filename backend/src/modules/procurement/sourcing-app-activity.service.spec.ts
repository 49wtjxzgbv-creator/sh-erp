import { SourcingAppActivityService } from './sourcing-app-activity.service';

const USER: any = { userId: 'admin1', companyId: 'c1' };

/** Minutes before "now", so every fixture sits comfortably inside the 30-day window without hardcoding dates. */
function minutesAgo(minutes: number): Date {
  return new Date(Date.now() - minutes * 60 * 1000);
}

function log(overrides: { userId?: string; minutesAgo: number; path?: string; platform?: string | null; ipAddress?: string | null; id?: string }) {
  return {
    id: overrides.id ?? `log-${overrides.minutesAgo}-${overrides.userId ?? 'u1'}`,
    userId: overrides.userId ?? 'u1',
    path: overrides.path ?? 'me',
    platform: overrides.platform ?? 'ios',
    ipAddress: overrides.ipAddress ?? '31.42.165.247',
    createdAt: minutesAgo(overrides.minutesAgo),
  };
}

describe('SourcingAppActivityService (2026-11-28 — "хто коли і де користується веб додатком телеграм хто коли в нього заходить")', () => {
  let tenant: any;
  let service: SourcingAppActivityService;

  beforeEach(() => {
    tenant = {
      sourcingAppAccessLog: { findMany: jest.fn().mockResolvedValue([]) },
      companyMembership: {
        findMany: jest.fn().mockResolvedValue([
          { userId: 'u1', user: { fullName: 'Іван Петренко' } },
          { userId: 'u2', user: { fullName: 'Олена Коваль' } },
        ]),
      },
    };
    service = new SourcingAppActivityService({ tenant } as any);
  });

  it('only reads the last 30 days, oldest first', async () => {
    await service.query(USER);

    const args = tenant.sourcingAppAccessLog.findMany.mock.calls[0][0];
    expect(args.orderBy).toEqual({ createdAt: 'asc' });
    const since: Date = args.where.createdAt.gte;
    const daysBack = (Date.now() - since.getTime()) / (24 * 60 * 60 * 1000);
    expect(daysBack).toBeCloseTo(30, 1);
  });

  it('resolves each userId to a real name through CompanyMembership', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([log({ userId: 'u2', minutesAgo: 5 })]);

    const result = await service.query(USER);

    expect(result.users[0]).toMatchObject({ userId: 'u2', fullName: 'Олена Коваль' });
    expect(result.recent[0].fullName).toBe('Олена Коваль');
  });

  /** The core rule this service exists to implement — see SESSION_GAP_MINUTES. */
  it('counts requests less than 30 minutes apart as ONE visit', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([
      log({ minutesAgo: 40, path: 'me' }),
      log({ minutesAgo: 38, path: 'categories' }),
      log({ minutesAgo: 35, path: 'categories/all/products' }),
    ]);

    const result = await service.query(USER);

    expect(result.users[0]).toMatchObject({ visits30d: 1, requests30d: 3 });
  });

  it('counts a gap of more than 30 minutes as a separate visit', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([
      log({ minutesAgo: 300 }),
      log({ minutesAgo: 295 }),
      // 4+ hours later — a different sitting entirely.
      log({ minutesAgo: 20 }),
      log({ minutesAgo: 18 }),
    ]);

    const result = await service.query(USER);

    expect(result.users[0]).toMatchObject({ visits30d: 2, requests30d: 4 });
  });

  it('counts visits7d over only the last 7 days while visits30d covers the whole window', async () => {
    const twentyDaysAgo = 20 * 24 * 60;
    const twoDaysAgo = 2 * 24 * 60;
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([
      log({ minutesAgo: twentyDaysAgo }),
      log({ minutesAgo: twoDaysAgo }),
      log({ minutesAgo: 10 }),
    ]);

    const result = await service.query(USER);

    expect(result.users[0]).toMatchObject({ visits7d: 2, visits30d: 3 });
  });

  it('reports each person\'s most recent platform/IP and sorts the most recently active first', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([
      log({ userId: 'u1', minutesAgo: 500, platform: 'android', ipAddress: '1.1.1.1' }),
      log({ userId: 'u1', minutesAgo: 400, platform: 'ios', ipAddress: '2.2.2.2' }),
      log({ userId: 'u2', minutesAgo: 5, platform: 'tdesktop', ipAddress: '3.3.3.3' }),
    ]);

    const result = await service.query(USER);

    expect(result.users.map((u) => u.userId)).toEqual(['u2', 'u1']);
    // u1's LAST row wins, not their first.
    const u1 = result.users.find((u) => u.userId === 'u1')!;
    expect(u1).toMatchObject({ lastPlatform: 'ios', lastIpAddress: '2.2.2.2' });
  });

  it('returns the recent feed newest-first even though the query is oldest-first', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([
      log({ minutesAgo: 30, path: 'oldest' }),
      log({ minutesAgo: 20, path: 'middle' }),
      log({ minutesAgo: 10, path: 'newest' }),
    ]);

    const result = await service.query(USER);

    expect(result.recent.map((e) => e.path)).toEqual(['newest', 'middle', 'oldest']);
  });

  it('falls back to a placeholder name when a log belongs to someone no longer a member', async () => {
    tenant.sourcingAppAccessLog.findMany.mockResolvedValue([log({ userId: 'departed', minutesAgo: 5 })]);

    const result = await service.query(USER);

    expect(result.users[0].fullName).toBe('Невідомий користувач');
  });

  it('returns empty lists, not an error, when nobody has used the app yet', async () => {
    const result = await service.query(USER);
    expect(result).toMatchObject({ users: [], recent: [], windowDays: 30 });
  });
});
