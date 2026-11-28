import { CallHandler, ExecutionContext } from '@nestjs/common';
import { of } from 'rxjs';
import { SourcingAppAccessLogInterceptor } from './sourcing-app-access-log.interceptor';

const IDENTITY = { userId: 'u1', companyId: 'c1', fullName: 'Іван', isAdmin: false };

function contextFor(request: any): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

/** Lets a test await the fire-and-forget insert without the interceptor itself ever awaiting it. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('SourcingAppAccessLogInterceptor (2026-11-28 — "хто коли і де користується веб додатком телеграм")', () => {
  let tx: any;
  let prisma: any;
  let next: CallHandler;
  let interceptor: SourcingAppAccessLogInterceptor;

  beforeEach(() => {
    tx = { sourcingAppAccessLog: { create: jest.fn().mockResolvedValue({ id: 'log1' }) } };
    prisma = { runInTenantTransaction: jest.fn((_ctx: any, cb: any) => cb(tx)) };
    next = { handle: jest.fn().mockReturnValue(of('payload')) };
    interceptor = new SourcingAppAccessLogInterceptor(prisma);
  });

  it('records the screen path, IP, user agent and Telegram platform for an authenticated request', async () => {
    const context = contextFor({
      sourcingIdentity: IDENTITY,
      originalUrl: '/api/v1/sourcing-app/categories/all/products?page=2&search=болт',
      ip: '31.42.165.247',
      headers: { 'user-agent': 'Mozilla/5.0 (iPhone)', 'x-telegram-platform': 'ios' },
    });

    interceptor.intercept(context, next);
    await flushMicrotasks();

    expect(prisma.runInTenantTransaction).toHaveBeenCalledWith({ companyId: 'c1', userId: 'u1' }, expect.any(Function));
    expect(tx.sourcingAppAccessLog.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        // Prefix AND query string stripped — what's stored is the screen, not the exact call.
        path: 'categories/all/products',
        ipAddress: '31.42.165.247',
        userAgent: 'Mozilla/5.0 (iPhone)',
        platform: 'ios',
      },
    });
  });

  it('stores null for a missing platform header rather than failing (older cached client build)', async () => {
    const context = contextFor({
      sourcingIdentity: IDENTITY,
      originalUrl: '/api/v1/sourcing-app/me',
      ip: '5.57.64.5',
      headers: {},
    });

    interceptor.intercept(context, next);
    await flushMicrotasks();

    expect(tx.sourcingAppAccessLog.create).toHaveBeenCalledWith({
      data: { userId: 'u1', path: 'me', ipAddress: '5.57.64.5', userAgent: null, platform: null },
    });
  });

  it('writes nothing at all when no identity was resolved — the guard rejects those before this runs', async () => {
    const context = contextFor({ originalUrl: '/api/v1/sourcing-app/me', headers: {} });

    interceptor.intercept(context, next);
    await flushMicrotasks();

    expect(prisma.runInTenantTransaction).not.toHaveBeenCalled();
  });

  /**
   * The whole point of fire-and-forget: recording that somebody opened a
   * screen must never break actually showing them that screen.
   */
  it('still serves the request normally when the access-log insert throws', async () => {
    prisma.runInTenantTransaction.mockRejectedValue(new Error('db is down'));
    const context = contextFor({ sourcingIdentity: IDENTITY, originalUrl: '/api/v1/sourcing-app/me', headers: {} });

    const result$ = interceptor.intercept(context, next);
    await flushMicrotasks();

    expect(next.handle).toHaveBeenCalled();
    await expect(new Promise((resolve) => result$.subscribe(resolve))).resolves.toBe('payload');
  });

  it('truncates an absurdly long user agent instead of storing it whole', async () => {
    const context = contextFor({
      sourcingIdentity: IDENTITY,
      originalUrl: '/api/v1/sourcing-app/me',
      headers: { 'user-agent': 'x'.repeat(5000) },
    });

    interceptor.intercept(context, next);
    await flushMicrotasks();

    expect(tx.sourcingAppAccessLog.create.mock.calls[0][0].data.userAgent).toHaveLength(512);
  });
});
