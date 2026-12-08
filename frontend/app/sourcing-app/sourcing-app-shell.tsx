'use client';

import { useEffect, useRef, useState } from 'react';
import Script from 'next/script';
import { usePathname } from 'next/navigation';
import { getTelegramWebApp, isLargeScreenDevice } from './telegram-webapp';
import { useTelegramTheme } from './use-telegram-theme';
import { useTelegramSafeArea } from './use-telegram-safe-area';
import { useMe, isNotPairedError } from './use-sourcing-app';
import { NotPairedScreen } from './not-paired-screen';
import { Skeleton } from '@/components/ui/skeleton';
import { Logo } from '@/components/domain/shell/logo';
import { BottomTabBar } from './bottom-tab-bar';
import { ScreenTitleProvider, useCurrentScreenTitle } from './screen-title';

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
  ['/sourcing-app/search', 'Пошук'],
  ['/sourcing-app/suppliers', 'Постачальники'],
  ['/sourcing-app/status', 'Статус'],
  ['/sourcing-app/assistant', 'Помічник'],
  ['/sourcing-app/scan', 'Камера'],
  ['/sourcing-app/camera-check', 'Перевірка камери'],
  ['/sourcing-app/categories', 'Товари'],
  ['/sourcing-app/assemblies', 'Виріб'],
  ['/sourcing-app', 'Каталог'],
];

function routeTitle(pathname: string): string {
  return ROUTE_TITLES.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1] ?? 'Каталог';
}

/** Only the four tab roots get the big title; a detail screen is reached FROM one, so it keeps the compact bar — same as iOS, where a pushed screen never shows a large title. */
const LARGE_TITLE_ROUTES = new Set(['/sourcing-app', '/sourcing-app/search', '/sourcing-app/suppliers', '/sourcing-app/status', '/sourcing-app/assistant']);

/** Past this many pixels of scroll the large title has left the viewport, so the compact one takes over. Matches the large block's own height. */
const COLLAPSE_AT = 34;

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
function NavBar({ greeting, collapsed }: { greeting: string | null; collapsed: boolean }) {
  const title = useCurrentScreenTitle();
  return (
    <header
      className={`shrink-0 transition-[background-color,box-shadow] duration-200 ${collapsed ? 'sa-material sa-hairline-bottom' : ''}`}
      style={{
        paddingTop: 'calc(max(0.5rem, env(safe-area-inset-top)) + var(--tg-content-safe-area-top, 0px))',
        background: collapsed ? undefined : 'var(--sa-grouped)',
      }}
    >
      <div className="relative flex h-11 items-center px-4">
        {/* Centred, like a real nav bar — and absolutely positioned so the
            title's own width can never push the trailing logo around. */}
        <div
          className="pointer-events-none absolute inset-x-14 flex justify-center transition-opacity duration-200"
          style={{ opacity: collapsed ? 1 : 0 }}
        >
          <span className="sa-headline truncate">{title}</span>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5" style={{ opacity: 0.55 }}>
          <Logo size={17} />
          <span className="sa-caption font-semibold tracking-wide">SH ERP</span>
        </div>
      </div>
      {greeting && !collapsed && (
        <p className="sa-footnote px-4 pb-0.5" style={{ color: 'var(--tg-hint)' }}>
          {greeting}
        </p>
      )}
    </header>
  );
}

function LargeTitle() {
  const title = useCurrentScreenTitle();
  return (
    <h1 className="sa-large-title px-4 pb-2.5 pt-1" style={{ color: 'var(--tg-text)' }}>
      {title}
    </h1>
  );
}

export function SourcingAppShell({ children }: { children: React.ReactNode }) {
  const [sdkReady, setSdkReady] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const pathname = usePathname();
  const scrollRef = useRef<HTMLElement>(null);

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

  // A screen without a large title starts collapsed, so its compact title is
  // there immediately rather than fading in after the first scroll.
  useEffect(() => {
    setCollapsed(!showLargeTitle);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [pathname, showLargeTitle]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !showLargeTitle) return;
    // Passive, and it only ever calls setState when the threshold is
    // actually crossed — a scroll handler that re-renders on every frame is
    // how this pattern normally ruins the scrolling it decorates.
    const onScroll = () => {
      const next = el.scrollTop > COLLAPSE_AT;
      setCollapsed((prev) => (prev === next ? prev : next));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [showLargeTitle]);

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
            <NavBar greeting={me?.fullName ? `Вітаємо, ${me.fullName}` : null} collapsed={collapsed} />
            <main id="sourcing-app-scroll" ref={scrollRef} className="sa-scroll flex-1 overflow-y-auto">
              {showLargeTitle && <LargeTitle />}
              {children}
            </main>
            <BottomTabBar />
          </ScreenTitleProvider>
        )}
      </div>
    </>
  );
}
