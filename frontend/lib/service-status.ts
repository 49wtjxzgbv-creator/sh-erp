/**
 * "Застосунок зараз оновлюється" as a signal the whole app can see
 * (2026-12-13 — "щоб була якась заглушка на сайт типу технічні роботи").
 *
 * Nginx covers the case where someone loads a page mid-deploy: it serves
 * ops/nginx/maintenance.html instead of a bare 502. This covers the other,
 * commoner case — an app already open in a tab, whose next request lands
 * in the ~10 seconds the backend is restarting. Without it the user gets a
 * scatter of red error messages that say nothing about what happened.
 *
 * A plain window event rather than a store: the API client is a singleton
 * class instantiated outside React, and this keeps it from importing any
 * React state at all.
 */
export const SERVICE_UNAVAILABLE_EVENT = 'sh-erp:service-unavailable';

/**
 * 502/504 is Nginx failing to reach a restarting upstream; 503 is the
 * JSON body Nginx returns in its place (`SERVICE_MAINTENANCE`, see the
 * `@api_maintenance` block in ops/nginx/app.conf.template). A 500 is NOT
 * in here — that is the app itself failing and deserves its real error.
 */
export function isServiceUnavailableStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

export function reportServiceUnavailable(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(SERVICE_UNAVAILABLE_EVENT));
}
