'use client';

import { useRef, useState } from 'react';
import { Loader2, Scan } from 'lucide-react';
import type { ModelViewerElement } from '@google/model-viewer';
import { getTelegramWebApp } from './telegram-webapp';

/**
 * "поставити виріб у цеху в натуральну величину" (2026-12-09).
 *
 * The Mini App's own AR handoff. The main ERP has had one since 2026-10-10
 * (components/domain/files/ar-view-button.tsx) and this deliberately
 * repeats its mechanics rather than importing it: that one is built on the
 * ERP's toast/i18n/Button stack, none of which exists in this route tree,
 * and the hard-won parts are the three properties and the load handshake,
 * not the markup. Its header comment is the reference for WHY each:
 *
 *  - the `<model-viewer>` element stays mounted and invisible, because
 *    swapping `.src` on a mounted element is the only reliable way to await
 *    its own `load` event;
 *  - it needs a real, non-degenerate pixel size (a 1×1 box stalls
 *    model-viewer's internal render loop);
 *  - `ar-scale="fixed"` + `ar-placement="floor"` are what "1:1" means.
 *
 * iOS gets AR Quick Look (model-viewer converts the .glb to .usdz in the
 * browser), Android gets Scene Viewer through an `intent://` handoff.
 *
 * IT DOES NOT WORK INSIDE TELEGRAM — reported on a real phone the day
 * this shipped ("нічого не відбувається після натискання показати в
 * цеху"), and the silence is the giveaway: nothing threw, nothing opened.
 * Two ways that happens, and neither raises an error:
 *
 *  - `activateAR()` is a no-op whenever `canActivateAR` is false, which
 *    is how model-viewer reports "this browser cannot do AR";
 *  - the handoff itself is a jump OUT of the webview into a system app
 *    (Scene Viewer through `intent://`, or AR Quick Look), which an
 *    embedded browser is free to swallow.
 *
 * CONFIRMED on the user's own phone: inside Telegram it never launches,
 * and /ar opened in Safari launches it fine. So inside Telegram the
 * button no longer tries at all — it goes straight out to the browser.
 * Trying first cost a model download, a 2.5 s wait and a dialog, to
 * arrive at an answer already known. The label says where the tap leads,
 * so leaving the app is expected rather than abrupt.
 *
 * The in-page attempt is kept for the Mini App opened OUTSIDE Telegram
 * (a plain mobile browser), where it is the better path and does work:
 * check `canActivateAR` first, then confirm the page actually went to the
 * background, since AR launching backgrounds it.
 */

/** How long to wait before concluding that AR never launched. Generous: Scene Viewer takes a moment to come up on a mid-range phone, and a false "did not work" is worse than a slow one. */
const HANDOFF_GRACE_MS = 2500;

/** Bounds the wait even if NEITHER `load` nor `error` ever fires — the ERP button hit exactly that with a stalled fetch. */
const LOAD_TIMEOUT_MS = 25_000;

function isMobileDevice(): boolean {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

let modelViewerReady: Promise<void> | null = null;
function ensureModelViewerRegistered(): Promise<void> {
  if (!modelViewerReady) {
    modelViewerReady = import('@google/model-viewer').then(() => undefined);
  }
  return modelViewerReady;
}

export function ArViewButton({ src, label = 'AR', title }: { src: string; label?: string; title?: string }) {
  const ref = useRef<ModelViewerElement | null>(null);
  const loadedSrcRef = useRef<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  // AR is meaningless on a desktop browser, and this app is only ever
  // opened from a phone in practice — but the Mini App does run in
  // Telegram Desktop, where the button would just do nothing.
  if (typeof navigator !== 'undefined' && !isMobileDevice()) return null;

  const insideTelegram = Boolean(getTelegramWebApp()?.initData);

  async function handleClick() {
    const telegram = getTelegramWebApp();
    // Known not to work in here — see the header comment. One tap out.
    if (insideTelegram) {
      openInBrowser();
      return;
    }
    setPreparing(true);
    try {
      await ensureModelViewerRegistered();
      const element = ref.current;
      if (!element) return;

      if (loadedSrcRef.current !== src) {
        const loaded = await new Promise<boolean>((resolve) => {
          const cleanup = () => {
            element.removeEventListener('load', onLoad);
            element.removeEventListener('error', onError);
            clearTimeout(timer);
          };
          const onLoad = () => {
            cleanup();
            loadedSrcRef.current = src;
            resolve(true);
          };
          const onError = () => {
            cleanup();
            resolve(false);
          };
          const timer = setTimeout(() => {
            cleanup();
            resolve(false);
          }, LOAD_TIMEOUT_MS);
          element.addEventListener('load', onLoad);
          element.addEventListener('error', onError);
          element.src = src;
        });
        if (!loaded) {
          telegram?.showAlert('Не вдалося підготувати модель для AR.');
          return;
        }
      }

      if (!element.canActivateAR) {
        openInBrowser();
        return;
      }

      await element.activateAR();
      telegram?.HapticFeedback.impactOccurred('medium');

      // AR launching means this page goes to the background. Still being
      // the visible document after the grace period means the handoff was
      // swallowed — Telegram's webview does exactly that.
      await new Promise((resolve) => setTimeout(resolve, HANDOFF_GRACE_MS));
      if (document.visibilityState === 'visible') openInBrowser();
    } catch {
      openInBrowser();
    } finally {
      setPreparing(false);
    }
  }

  /** Telegram's `openLink` leaves the Mini App for the system browser, which is the one place this reliably works. */
  function openInBrowser() {
    const telegram = getTelegramWebApp();
    const target = `${window.location.origin}/ar?src=${encodeURIComponent(src)}${title ? `&title=${encodeURIComponent(title)}` : ''}`;
    telegram?.HapticFeedback.impactOccurred('light');
    if (telegram?.openLink) {
      telegram.openLink(target);
      return;
    }
    window.open(target, '_blank', 'noopener');
  }

  return (
    <>
      <model-viewer
        ref={ref}
        ar
        ar-modes="webxr scene-viewer quick-look"
        ar-scale="fixed"
        ar-placement="floor"
        style={{ position: 'fixed', top: 0, left: 0, width: 256, height: 256, opacity: 0, pointerEvents: 'none', zIndex: -1 }}
      />
      <button
        type="button"
        onClick={handleClick}
        disabled={preparing}
        className="sa-press flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold disabled:opacity-60"
        style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-text)', boxShadow: '0 2px 8px rgba(0,0,0,0.18)' }}
      >
        {preparing ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <Scan className="h-3 w-3" strokeWidth={2.25} aria-hidden />}
        {/* Inside Telegram this leaves the app, so the label says so — a surprise jump to Safari reads as a bug. */}
        {preparing ? 'Готую…' : insideTelegram ? `${label} — у браузері` : label}
      </button>
    </>
  );
}
