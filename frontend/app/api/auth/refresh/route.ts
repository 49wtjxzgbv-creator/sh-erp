import { NextRequest, NextResponse } from 'next/server';
import { setSessionCookies, clearSessionCookies } from '@/lib/auth/server-cookies';
import { callBackendRefresh, serviceUnavailableResponse } from '@/lib/auth/refresh-proxy';
import { forwardClientMetaHeaders } from '@/lib/auth/forward-client-meta';
import {
  REFRESH_COOKIE_NAME,
  USER_ID_COOKIE_NAME,
  COMPANY_ID_COOKIE_NAME,
  COMPANY_SLUG_COOKIE_NAME,
} from '@/lib/auth/cookie-names';

/**
 * Proxies to backend POST /api/v1/auth/refresh. Called two ways: on app
 * load (lib/auth/actions.ts#restoreSession, to silently re-derive an
 * access token from the httpOnly cookie after a page refresh/new tab) and
 * from lib/api-client/http.ts's 401-retry interceptor.
 *
 * auth.service.ts#refresh() returns only {accessToken, refreshToken,
 * expiresIn} — no identity fields — so userId/companyId/companySlug are
 * read back from the sibling cookies set at login (see cookie-names.ts).
 */
const API_BASE = (process.env.INTERNAL_API_BASE_URL ?? process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3000/api/v1').replace(/\/$/, '');

export async function POST(request: NextRequest) {
  const refreshToken = request.cookies.get(REFRESH_COOKIE_NAME)?.value;
  const userId = request.cookies.get(USER_ID_COOKIE_NAME)?.value;
  const companyId = request.cookies.get(COMPANY_ID_COOKIE_NAME)?.value;
  const companySlug = request.cookies.get(COMPANY_SLUG_COOKIE_NAME)?.value;

  if (!refreshToken || !userId || !companyId) {
    const response = NextResponse.json({ statusCode: 401, message: 'No active session.' }, { status: 401 });
    clearSessionCookies(response);
    return response;
  }

  const outcome = await callBackendRefresh(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...forwardClientMetaHeaders(request) },
    body: JSON.stringify({ refreshToken }),
    cache: 'no-store',
  });

  // The backend is restarting, not refusing us. Cookies MUST survive this
  // — see lib/auth/refresh-proxy.ts for the incident that taught us.
  if (outcome.kind === 'unavailable') return serviceUnavailableResponse();

  if (outcome.kind === 'rejected') {
    // Expired, revoked, or reused-and-family-revoked (auth.service.ts's
    // reuse-detection) — either way, the session is gone, so drop cookies
    // rather than leaving a dead refresh token sitting in the browser.
    const response = NextResponse.json(outcome.data ?? { statusCode: outcome.status, message: 'Refresh failed.' }, {
      status: outcome.status,
    });
    clearSessionCookies(response);
    return response;
  }

  const data = outcome.data;

  const { accessToken, refreshToken: newRefreshToken, impersonatedBy } = data as {
    accessToken: string;
    refreshToken: string;
    impersonatedBy?: string | null;
  };

  const response = NextResponse.json({
    accessToken,
    userId,
    companyId,
    companySlug: companySlug ?? '',
    impersonatedBy: impersonatedBy ?? null,
  });
  setSessionCookies(response, { refreshToken: newRefreshToken, userId, companyId, companySlug: companySlug ?? '' });
  return response;
}
