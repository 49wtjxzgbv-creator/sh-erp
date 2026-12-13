'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SERVICE_UNAVAILABLE_EVENT } from '@/lib/service-status';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:3000/api/v1';
const POLL_MS = 3000;

/**
 * The in-app half of the deploy заглушка (2026-12-13). Nginx shows
 * ops/nginx/maintenance.html to anyone who LOADS a page while the app is
 * restarting; this covers the tab that was already open, whose next
 * request hits those same ten seconds.
 *
 * Deliberately not a toast: during a restart several queries fail at once,
 * and a pile of red toasts reads as "something is broken" rather than
 * "wait a moment". One overlay, one sentence, and it clears itself.
 *
 * Recovery is detected by asking the API rather than by counting down:
 * anything other than another 503 means the backend is answering again, at
 * which point every cached query is refetched so the screen is not left
 * showing whatever it managed to load mid-deploy.
 */
export function MaintenanceOverlay() {
  const [down, setDown] = useState(false);
  const queryClient = useQueryClient();
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const recover = useCallback(() => {
    setDown(false);
    void queryClient.invalidateQueries();
  }, [queryClient]);

  useEffect(() => {
    const onUnavailable = () => setDown(true);
    window.addEventListener(SERVICE_UNAVAILABLE_EVENT, onUnavailable);
    return () => window.removeEventListener(SERVICE_UNAVAILABLE_EVENT, onUnavailable);
  }, []);

  useEffect(() => {
    if (!down) return;

    let cancelled = false;
    const probe = async () => {
      try {
        // Any path on the API host does: while the upstream is down Nginx
        // answers 503 for all of them, and once it is back the backend's
        // own 401/404 is just as good a sign of life as a 200 — without
        // needing an endpoint that is public.
        const res = await fetch(`${API_BASE_URL.replace(/\/?$/, '/')}health`, { method: 'GET', cache: 'no-store' });
        if (cancelled) return;
        if (res.status !== 503) {
          recover();
          return;
        }
      } catch {
        // Still unreachable — fall through and try again.
      }
      if (!cancelled) pollRef.current = setTimeout(probe, POLL_MS);
    };

    pollRef.current = setTimeout(probe, POLL_MS);
    return () => {
      cancelled = true;
      if (pollRef.current) clearTimeout(pollRef.current);
    };
  }, [down, recover]);

  if (!down) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background/90 p-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-8 text-center shadow-lg">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">SH ERP</p>
        <h2 className="mt-4 text-xl font-semibold">Технічні роботи</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Оновлюємо систему — це займає кілька секунд. Усе продовжить працювати саме, нічого робити не треба.
        </p>
        <div className="mx-auto mt-6 h-7 w-7 animate-spin rounded-full border-[3px] border-border border-t-primary motion-reduce:[animation-duration:3s]" />
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-6 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          Оновити сторінку
        </button>
      </div>
    </div>
  );
}
