import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { PrismaService } from '../../prisma/prisma.service';
import { ResolvedSourcingIdentity } from './sourcing-identity.service';

/** Postgres TEXT has no length limit, but a hostile or buggy client shouldn't be able to grow this table a megabyte at a time either. */
const MAX_FIELD_LENGTH = 512;

function truncate(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return value.length > MAX_FIELD_LENGTH ? value.slice(0, MAX_FIELD_LENGTH) : value;
}

/**
 * "я можу відслідковувати і дивитись хто коли і де користується веб
 * додатком телеграм хто коли в нього заходить" (2026-11-28) — appends one
 * `SourcingAppAccessLog` row per authenticated Mini App request.
 *
 * Interceptors run AFTER guards in Nest's pipeline, so
 * `request.sourcingIdentity` (set by `TelegramWebAppAuthGuard`) is always
 * populated by the time this runs — which is exactly the point: an
 * unpaired or forged request is rejected by the guard and never reaches
 * here, so this table only ever contains real, named, verified access.
 *
 * Deliberately fire-and-forget: the insert is NOT awaited and its failures
 * are swallowed (logged at warn, never rethrown). Recording that somebody
 * opened a screen must never slow down, nor break, actually showing them
 * that screen — an access log is strictly less important than the feature
 * it observes. Logging happens on REQUEST (not on response) for the same
 * reason: a user who opens a screen and immediately swipes the app away
 * still counts as having been there.
 */
@Injectable()
export class SourcingAppAccessLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(SourcingAppAccessLogInterceptor.name);

  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    const identity: ResolvedSourcingIdentity | undefined = request.sourcingIdentity;

    if (identity) {
      // Only this process's own global prefix is stripped. The query string
      // is deliberately KEPT ("там де графа екран має конкретно писати що
      // робиться", 2026-11-28) — `search?q=болт` is the difference between
      // "шукав" and "шукав «болт»" on the ERP's activity page, which parses
      // it at read time.
      const rawPath: string = request.originalUrl ?? request.url ?? '';
      const path = rawPath.replace(/^\/?api\/v1\/sourcing-app\/?/, '');

      void this.record(identity, {
        method: truncate(request.method),
        path: truncate(path) ?? '/',
        // `trust proxy` is set in this process's own main.ts, so `request.ip`
        // is the real client address from X-Forwarded-For, not Nginx's.
        ipAddress: truncate(request.ip),
        userAgent: truncate(request.headers?.['user-agent']),
        platform: truncate(request.headers?.['x-telegram-platform']),
      });
    }

    return next.handle();
  }

  private async record(
    identity: ResolvedSourcingIdentity,
    data: { method: string | null; path: string; ipAddress: string | null; userAgent: string | null; platform: string | null },
  ): Promise<void> {
    try {
      await this.prisma.runInTenantTransaction({ companyId: identity.companyId, userId: identity.userId }, (tx) =>
        // `as any`: the tenant extension stamps `companyId` at runtime, which
        // the generated type can't see (it insists on a nested `company`
        // connect) — same cast, same reason, as every other company-scoped
        // create in this module, e.g. `SourcingAppService#createPriceProposal`.
        tx.sourcingAppAccessLog.create({ data: { userId: identity.userId, ...data } as any }),
      );
    } catch (err) {
      this.logger.warn(`Failed to record Mini App access for user ${identity.userId}: ${err instanceof Error ? err.message : err}`);
    }
  }
}
