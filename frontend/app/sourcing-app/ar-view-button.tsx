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
 * UNVERIFIED ON A REAL PHONE AT THE TIME OF WRITING: whether Telegram's
 * in-app webview permits that handoff at all. It is a native hand-off out
 * of the webview, and Telegram may simply swallow it. Hence the explicit
 * failure path below — if `activateAR()` throws or does nothing, the user
 * gets told, rather than a dead button.
 */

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

export function ArViewButton({ src, label = 'AR' }: { src: string; label?: string }) {
  const ref = useRef<ModelViewerElement | null>(null);
  const loadedSrcRef = useRef<string | null>(null);
  const [preparing, setPreparing] = useState(false);

  // AR is meaningless on a desktop browser, and this app is only ever
  // opened from a phone in practice — but the Mini App does run in
  // Telegram Desktop, where the button would just do nothing.
  if (typeof navigator !== 'undefined' && !isMobileDevice()) return null;

  async function handleClick() {
    const telegram = getTelegramWebApp();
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

      await element.activateAR();
      telegram?.HapticFeedback.impactOccurred('medium');
    } catch {
      // A device with no ARCore/ARKit, or a webview that refuses the
      // handoff. Saying so beats a button that silently does nothing.
      telegram?.showAlert('Цей телефон або Telegram не відкриває AR. Спробуйте відкрити застосунок у браузері.');
    } finally {
      setPreparing(false);
    }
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
        {preparing ? 'Готую…' : label}
      </button>
    </>
  );
}
