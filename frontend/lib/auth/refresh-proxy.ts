import { NextResponse } from 'next/server';

/**
 * Shared by all three refresh route handlers under `app/api` (main app,
 * super-admin, supplier-portal).
 *
 * Why it exists (2026-12-13): every one of them treated ANY failed
 * backend call as "the session is gone" and cleared the httpOnly refresh
 * cookie. During a deploy the backend is simply restarting for ~10
 * seconds — and that was enough to destroy the refresh cookie of every
 * open tab, log everyone out for real, and leave a white screen behind
 * (the boundary renders nothing while it redirects to /login). Reported
 * as "був просто білий екран" after watching a deploy.
 *
 * So the two cases must be told apart:
 *   - the backend ANSWERED and said no (401/403) — the session really is
 *     gone, drop the cookie, same as before;
 *   - the backend did not answer at all, or answered 5xx — that says
 *     nothing about the session. Keep the cookie, report a temporary
 *     outage, and let the caller wait it out.
 */
export const SERVICE_MAINTENANCE_BODY = {
  statusCode: 503,
  code: 'SERVICE_MAINTENANCE',
  message: 'Оновлення системи. Спробуйте за кілька секунд.',
};

export type RefreshOutcome =
  | { kind: 'ok'; data: unknown }
  /** The backend answered and refused — the refresh token is dead. */
  | { kind: 'rejected'; status: number; data: unknown }
  /** No answer, or a 5xx — the backend is down, not the session. */
  | { kind: 'unavailable' };

export async function callBackendRefresh(url: string, init: RequestInit): Promise<RefreshOutcome> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    // ECONNREFUSED while systemd restarts the unit — the commonest shape
    // of this, since these calls go straight to 127.0.0.1, not via Nginx.
    return { kind: 'unavailable' };
  }

  const data = await res.json().catch(() => undefined);
  if (res.ok) return { kind: 'ok', data };
  // 502/503/504 from Nginx, or a 500 from a half-started backend — none of
  // which is a statement about this refresh token.
  if (res.status >= 500) return { kind: 'unavailable' };
  return { kind: 'rejected', status: res.status, data };
}

export function serviceUnavailableResponse(): NextResponse {
  const response = NextResponse.json(SERVICE_MAINTENANCE_BODY, { status: 503 });
  response.headers.set('Retry-After', '10');
  return response;
}
