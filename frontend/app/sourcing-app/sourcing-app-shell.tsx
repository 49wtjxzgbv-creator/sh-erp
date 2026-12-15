'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { usePathname, useRouter } from 'next/navigation';
import { getTelegramWebApp, isLargeScreenDevice } from './telegram-webapp';
import { useTelegramTheme } from './use-telegram-theme';
import { useTelegramSafeArea } from './use-telegram-safe-area';
import { useMe, isNotPairedError } from './use-sourcing-app';
import { NotPairedScreen } from './not-paired-screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Logo } from '@/components/domain/shell/logo';
import { BottomTabBar } from './bottom-tab-bar';
import { ScreenTitleProvider, useCurrentScreenTitle } from './screen-title';
import { PhotoViewerProvider } from './photo-viewer';
import { useSwipeBack } from './use-swipe-back';
import { pressBack } from './use-telegram-back-button';
import { consumeBackNavigation, navigateBack, recallScroll, rememberScroll, restoreScroll } from './scroll-restoration';

/**
 * Root shell for the whole Mini App (2026-11-10 — "веб версію як
 * застосунок"). Deliberately shares NOTHING with `(app)`'s ERP chrome
 * (sidebar/topbar) — this route tree still inherits the real root
 * `app/layout.tsx` (html/body/fonts/i18n provider), just not the ERP's own
 * nested layout, same boundary `app/supplier-portal/` already draws.
 *
 * 2026-12-08 ("преміальним та у стилі епл"): the chrome is now iOS's own
 * large-title navigation bar. See `NavBar` below for how the two states
 * work and why it is built this way rather than by animating a height.
 */

/** Route → nav-bar title, used until (or unless) a screen names itself via `useScreenTitle`. */
const ROUTE_TITLES: Array<[string, string]> = [
  // Longest-prefix-first: the bare '/sourcing-app' at the bottom matches
  // everything, so a missing entry here does not fail loudly — it
  // silently titles the screen «Каталог». That is exactly what «Замовлення»
  // did on the day it shipped (2026-12-15 — "коли ми відкриваємо вкладку
  // замовлення вгорі пише що це каталог").
  ['/sourcing-app/orders', 'Замовлення'],
  ['/sourcing-app/catalog', 'Каталог'],
  ['/sourcing-app/search', 'Пошук'],
  ['/sourcing-app/suppliers', 'Постачальники'],
  ['/sourcing-app/status', 'Статус'],
  ['/sourcing-app/assistant', 'Помічник'],
  ['/sourcing-app/categories', 'Товари'],
  ['/sourcing-app/assemblies', 'Виріб'],
  // The root is the orders list itself (2026-12-16), so it is also the
  // sensible fallback for a route nobody listed.
  ['/sourcing-app', 'Замовлення'],
];

function routeTitle(pathname: string): string {
  return ROUTE_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1] ?? 'Замовлення';
}

/** Only a TAB ROOT gets the big title; a detail screen is reached FROM one, so it keeps the compact bar — same as iOS, where a pushed screen never shows a large title. '/sourcing-app/status' dropped out when «Статус» became a segment inside Постачальники (2026-12-15). */
const LARGE_TITLE_ROUTES = new Set([
  '/sourcing-app',
  '/sourcing-app/catalog',
  '/sourcing-app/search',
  '/sourcing-app/suppliers',
  '/sourcing-app/assistant',
]);

/**
 * Past this many pixels of scroll the large title has left the viewport, so
 * the compact one takes over. Tracks the large block's real height, which
 * grew when the greeting came back as its eyebrow (2026-12-08): ~56px
 * without a greeting, ~74 with one. 48 handed over just as the title
 * started leaving, which is also when iOS does it.
 *
 * Re-tuned with the title (2026-12-15, twice as it shrank 34 → 28 → 24):
 * at 24px the block is ~46px bare and ~64 with the greeting. The
 * threshold stays at roughly six-sevenths of the bare height, the same
 * proportion the original 48/56 had — hand over as the title starts
 * leaving, not once it already has. A late handover reads as a glitch,
 * where an early one reads as intent.
 */
const COLLAPSE_AT = 38;

/**
 * iOS's large-title bar, in two states.
 *
 * Built as a FIXED-height compact bar plus a separate in-flow title block
 * that scrolls inside `<main>` — NOT as one bar whose height animates.
 * Animating the header's height would reflow every screen's sticky search
 * field on every scroll frame, and the Mini App's lists are long enough
 * that this showed up as real jank. Here the large title simply scrolls
 * away like content (because it IS content), and the only thing that
 * animates is the compact title's opacity.
 */
function NavBar({ collapsed }: { collapsed: boolean }) {
  const title = useCurrentScreenTitle();
  return (
    <header
      className={`shrink-0 transition-[background-color,box-shadow] duration-200 ${collapsed ? 'sa-material sa-hairline-bottom' : ''}`}
      style={{
        paddingTop: 'calc(max(0.5rem, env(safe-area-inset-top)) + var(--tg-content-safe-area-top, 0px))',
        background: collapsed ? undefined : 'var(--sa-grouped)',
      }}
    >
      {/*
        Brand left, screen title centred — the layout a real app's header
        uses, and the reason the brand can come back here after the second
        pass dropped it ("а як же без лого і привітання", 2026-12-08). The
        problem was never that the logo existed; it was that a 17px mark
        plus a bold wordmark floated alone on the right of a bar that was
        otherwise empty, which reads as a web page's top-right lockup.
        Anchored left at 15px, against a centred title, it reads as an app
        identifying itself.
      */}
      <div className="sa-column relative flex h-11 items-center px-4">
        <div className="flex shrink-0 items-center gap-1.5">
          <Logo size={15} className="rounded-[4px]" />
          <span className="sa-micro" style={{ opacity: 0.9 }}>
            SH ERP
          </span>
        </div>
        {/* Absolutely positioned so the brand's own width can never pull the title off centre. */}
        <span
          className="sa-headline pointer-events-none absolute inset-x-24 truncate text-center transition-opacity duration-200"
          style={{ opacity: collapsed ? 1 : 0 }}
        >
          {title}
        </span>
      </div>
    </header>
  );
}

/**
 * The big title at the top of a tab root, with the greeting as its
 * eyebrow.
 *
 * The greeting is back (2026-12-08 — "а як же без лого і привітання") but
 * as part of ONE lockup, not a second floating element: 13px, muted,
 * tight under it, so eyebrow and title read as a single block the way a
 * masthead does. Previously it sat in the nav bar, a bar away from the
 * title it belonged to, which is what made it look tacked on.
 *
 * It shows only on tab roots, and only once the name has actually
 * arrived — a greeting that pops in a beat late is worse than one that
 * was never promised.
 */
function LargeTitle({ greeting }: { greeting: string | null }) {
  const title = useCurrentScreenTitle();
  return (
    <div className="px-4 pb-3 pt-1">
      {greeting && (
        <p className="sa-footnote" style={{ color: 'var(--tg-hint)' }}>
          {greeting}
        </p>
      )}
      <h1 className="sa-large-title" style={{ color: 'var(--tg-text)' }}>
        {title}
      </h1>
    </div>
  );
}

export function SourcingAppShell({ children }: { children: React.ReactNode }) {
  const [sdkReady, setSdkReady] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();
  const router = useRouter();

  /*
   * Swipe-back from the left edge (2026-12-15), enabled only where there
   * IS a parent to return to.
   *
   * A drill-down is any route deeper than a tab root: `/sourcing-app`,
   * `/sourcing-app/orders` and the rest are roots; `/sourcing-app/orders/<id>`
   * is not. Derived from the path rather than from history length, which
   * counts every filter change as a step and would offer to "go back" to
   * the same screen with a different chip selected.
   */
  const isDrillDown = pathname.replace(/\/+$/, '').split('/').filter(Boolean).length > 2;
  useSwipeBack(
    useCallback(() => {
      // Through the same stack the arrow uses, so a swipe over an open
      // overlay closes it rather than leaving the route — the bug this
      // whole arrangement exists to prevent. `router.back()` only when
      // nothing has claimed the arrow at all.
      if (!pressBack()) navigateBack(router);
    }, [router]),
    isDrillDown,
  );

  /*
   * The scroll container is held in STATE, not a ref (fixed 2026-12-08,
   * caught by scrolling the running app and seeing the compact title never
   * arrive). On first mount this shell renders a loading skeleton and no
   * `<main>` at all, so a ref was still null when the scroll effect ran —
   * the effect bailed out, and nothing re-ran it once `<main>` finally
   * mounted, so the listener was never attached and the large title never
   * collapsed. A callback ref re-renders when the node appears, which is
   * exactly the signal the effect needs.
   */
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);

  useTelegramTheme(sdkReady);
  useTelegramSafeArea(sdkReady);

  useEffect(() => {
    // The script may already be cached/loaded from a previous Script mount this session — onLoad alone would miss that case.
    if (getTelegramWebApp()) setSdkReady(true);
  }, []);

  useEffect(() => {
    if (!sdkReady) return;
    const webApp = getTelegramWebApp();
    webApp?.ready();
    webApp?.expand();
    // See isLargeScreenDevice's doc comment — only iPad/desktop (which open
    // in a small phone-sized window without this) take on fullscreen's
    // floating-chrome overlap risk; a phone already fills the screen via
    // expand() alone.
    if (isLargeScreenDevice()) {
      // Bot API 8.0+. On an older client the method EXISTS but throws
      // ("Method requestFullscreen is not supported in version 6.0"), and
      // an uncaught throw here takes the entire Mini App down to a blank
      // error screen — found 2026-12-08 running this locally against
      // Telegram's own 6.0 stub. Fullscreen is a nicety; losing the app is
      // not.
      try {
        webApp?.requestFullscreen?.();
      } catch {
        // Older Telegram client — expand() alone already filled the window.
      }
    }
  }, [sdkReady]);

  const showLargeTitle = LARGE_TITLE_ROUTES.has(pathname);

  /*
   * Which screen the scroll listener below is recording for.
   *
   * Assigned during RENDER rather than in an effect, deliberately. A
   * child page's effects run before this shell's, and two of them scroll
   * this very container on mount; a scroll event still attributed to the
   * departing route would overwrite the position we are a frame away from
   * restoring. By the time the new route renders, the old route's content
   * is gone and no further scrolling can belong to it, so flipping the key
   * here is both correct and the earliest possible moment.
   */
  const scrollKey = useRef(pathname);
  scrollKey.current = pathname;

  /*
   * Recorded continuously, not on the way out.
   *
   * Saving in the navigation effect was the obvious shape and does not
   * work: by then the incoming screen has already rendered its skeleton,
   * the container is short, and the browser has clamped `scrollTop` to 0 —
   * so what gets saved is 0 every time. A passive listener writing a
   * number into a Map costs nothing and always has the real figure.
   */
  useEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const onScroll = () => rememberScroll(scrollKey.current, el.scrollTop);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [scrollEl]);

  /*
   * Where this screen should start. Decided once per route, before the
   * restore effect below runs, because `consumeBackNavigation` spends the
   * intent and the restore effect may re-run when `<main>` remounts.
   *
   * The title state is decided from the same number: restoring a list to
   * 400px while telling the nav bar the large title is still on screen
   * would leave the heading contradicting the list underneath it.
   */
  const restoreTo = useRef(0);
  useEffect(() => {
    restoreTo.current = consumeBackNavigation() ? recallScroll(pathname) : 0;
    setCollapsed(!showLargeTitle || restoreTo.current > COLLAPSE_AT);
  }, [pathname, showLargeTitle]);

  useEffect(() => {
    if (!scrollEl) return;
    return restoreScroll(scrollEl, restoreTo.current);
  }, [pathname, scrollEl]);

  useEffect(() => {
    const el = scrollEl;
    if (!el || !showLargeTitle) return;
    // Passive, and it only ever calls setState when the threshold is
    // actually crossed — a scroll handler that re-renders on every frame is
    // how this pattern normally ruins the scrolling it decorates.
    const onScroll = () => {
      const next = el.scrollTop > COLLAPSE_AT;
      setCollapsed((prev) => (prev === next ? prev : next));
    };
    // Sync once on attach: a screen restored mid-scroll (React Query
    // serving a warm cache) must not start with a title state that
    // contradicts where the list actually is.
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [showLargeTitle, scrollEl]);

  const { data: me, isLoading, error } = useMe(sdkReady);
  const showLoading = !sdkReady || isLoading;

  return (
    <>
      {/* `beforeInteractive` is Next.js-reserved for the ROOT layout only — this is a nested layout (see this file's own header comment), so `afterInteractive` (loads as soon as the client bundle itself finishes) is the earliest strategy actually available here. `onLoad` gates the first API call (useMe below) until `window.Telegram.WebApp.initData` actually exists — calling before then would send an empty initData and spuriously 401. */}
      <Script src="https://telegram.org/js/telegram-web-app.js" strategy="afterInteractive" onLoad={() => setSdkReady(true)} />
      <div data-sourcing-app className="fixed inset-0 flex flex-col" style={{ background: 'var(--sa-grouped)', color: 'var(--tg-text)' }}>
        {showLoading ? (
          <div className="flex-1 space-y-3 p-4 pt-[max(1rem,env(safe-area-inset-top))]">
            <Skeleton className="h-9 w-2/3 rounded-xl" />
            <Skeleton className="h-24 w-full rounded-2xl" />
            <Skeleton className="h-24 w-full rounded-2xl" />
          </div>
        ) : isNotPairedError(error) ? (
          <div className="flex-1">
            <NotPairedScreen />
          </div>
        ) : (
          <ScreenTitleProvider fallback={routeTitle(pathname)}>
            {/* One photo viewer for every list in the app — see photo-viewer.tsx for why it is a provider and not a `useState` per screen. */}
            <PhotoViewerProvider>
              <NavBar collapsed={collapsed} />
              <main id="sourcing-app-scroll" ref={setScrollEl} className="sa-scroll flex-1 overflow-y-auto">
                {/* The column lives INSIDE the scroller, so the scrollbar still belongs to the window on an iPad while the content stays readable. */}
                <div className="sa-column">
                  {showLargeTitle && <LargeTitle greeting={me?.fullName ? `Вітаємо, ${me.fullName}` : null} />}
                  {children}
                </div>
              </main>
              <BottomTabBar />
            </PhotoViewerProvider>
          </ScreenTitleProvider>
        )}
      </div>
    </>
  );
}
