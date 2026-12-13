'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSessionStore } from '@/lib/auth/session-store';
import { restoreSession } from '@/lib/auth/actions';

/**
 * Bridges the gap between proxy.ts's cookie-presence check (which only
 * proves a refresh cookie exists, not that it's valid, and doesn't put an
 * access token anywhere the client can use) and the in-memory
 * session store that lib/api-client/http.ts actually reads from. On mount,
 * if the store hasn't been hydrated yet in this tab, it silently exchanges
 * the httpOnly refresh cookie for a fresh access token via
 * restoreSession(). If that fails (cookie missing/expired/revoked), it
 * redirects to /login — a client-side fallback for the case middleware
 * already handles server-side, but necessary here too since a client-side
 * navigation (router.push) doesn't always re-run middleware against a
 * still-protected cookie edge case.
 */
export function SessionBoundary({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const isHydrated = useSessionStore((s) => s.isHydrated);
  const accessToken = useSessionStore((s) => s.accessToken);

  /*
   * A failed restore is NOT automatically a dead session (2026-12-13 —
   * "був просто білий екран" after a deploy). While the backend is
   * restarting, restoreSession() returns 'unavailable': the refresh
   * cookie is still good, so this keeps retrying and the app comes back
   * on its own. MaintenanceOverlay, mounted above this boundary, is what
   * explains the wait; without it this was a blank screen on the way to
   * a /login nobody asked for.
   */
  useEffect(() => {
    if (isHydrated) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const attempt = () => {
      restoreSession().then((outcome) => {
        if (cancelled) return;
        if (outcome === 'unauthenticated') router.replace('/login');
        else if (outcome === 'unavailable') timer = setTimeout(attempt, 3000);
      });
    };
    attempt();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHydrated]);

  // Covers the session getting cleared well AFTER the initial mount (e.g.
  // restoreSession()'s own cross-tab identity-swap guard firing from a
  // mid-session 401-retry) — the effect above only ever runs once, on the
  // first !isHydrated render, so without this a cleared-mid-session tab
  // would just render blank forever instead of sending the user back to
  // /login.
  useEffect(() => {
    if (isHydrated && !accessToken) router.replace('/login');
  }, [isHydrated, accessToken, router]);

  if (!isHydrated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  if (!accessToken) {
    // Mid-redirect (the effect above already fired router.replace) — render
    // nothing rather than flashing authenticated chrome.
    return null;
  }

  return <>{children}</>;
}
