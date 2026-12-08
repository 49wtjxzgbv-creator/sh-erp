'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import type { ModelViewerElement } from '@google/model-viewer';

/**
 * Standalone AR page (2026-12-09 — "нічого не відбувається після
 * натискання показати в цеху").
 *
 * WHY THIS EXISTS. The Mini App asks model-viewer to hand off to AR
 * directly, and inside Telegram's in-app webview that can end in nothing
 * at all: `activateAR()` is a no-op when model-viewer decides AR is
 * unavailable, and even when it isn't, the handoff is a jump OUT of the
 * webview into a system app (ARCore's Scene Viewer via `intent://`, or AR
 * Quick Look) that an embedded browser may simply swallow. Neither path
 * throws, so the button looked dead.
 *
 * So this page is the escape hatch: Telegram's `openLink` opens it in the
 * device's REAL browser — Safari or Chrome — where the same handoff is
 * ordinary and supported. One page, one model, one button.
 *
 * It is deliberately outside `/sourcing-app`: that route tree
 * authenticates every request with Telegram `initData`, which does not
 * exist once the user is in Safari. The model URL carries its own
 * authority instead — it is a presigned R2 link, time-limited and
 * unguessable, and the page refuses anything else (see `isAllowedModel`).
 */

/**
 * Where our presigned model links actually come from. MEASURED against
 * production rather than assumed (2026-12-09): the first version of this
 * guard allowed `*.r2.cloudflarestorage.com`, which is what the bucket's
 * own endpoint looks like in `.env.example` — but the signed URLs that
 * reach a browser are served from the custom domain in front of it, so
 * that guard would have rejected every single model and this page would
 * have said "посилання недійсне" for all of them, always. The bucket host
 * stays allowed for a deployment that has no custom domain in front.
 */
const MODEL_HOST = 'storage.sh-erp.pro';

/** The model must be one of our own presigned objects — never an arbitrary URL somebody put in the query string. */
function isAllowedModel(raw: string | null): raw is string {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    return url.hostname === MODEL_HOST || url.hostname.endsWith('.r2.cloudflarestorage.com');
  } catch {
    return false;
  }
}

let modelViewerReady: Promise<void> | null = null;
function ensureModelViewerRegistered(): Promise<void> {
  if (!modelViewerReady) {
    modelViewerReady = import('@google/model-viewer').then(() => undefined);
  }
  return modelViewerReady;
}

function ArViewer() {
  const params = useSearchParams();
  const src = params.get('src');
  const title = params.get('title') ?? 'Модель';
  const ref = useRef<ModelViewerElement | null>(null);
  const [ready, setReady] = useState(false);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    let cancelled = false;
    ensureModelViewerRegistered().then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!isAllowedModel(src)) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-center">
        <p className="text-sm text-neutral-600">Посилання на модель недійсне або застаріле. Відкрийте AR знову із застосунку.</p>
      </main>
    );
  }

  async function activate() {
    const element = ref.current;
    if (!element) return;
    if (!element.canActivateAR) {
      setUnsupported(true);
      return;
    }
    await element.activateAR();
  }

  return (
    <main className="flex min-h-screen flex-col bg-neutral-50">
      <header className="px-5 pt-6">
        <h1 className="text-lg font-semibold text-neutral-900">{title}</h1>
        <p className="mt-1 text-sm text-neutral-600">Наведіть камеру на підлогу — виріб стане в натуральну величину.</p>
      </header>

      {ready && (
        /*
         * Visible here, unlike the Mini App's hidden element: in a real
         * browser this page IS the viewer, and model-viewer draws its own
         * AR button in the corner as a second way in if the big button
         * below ever stops working.
         */
        <model-viewer
          ref={ref}
          src={src}
          ar
          ar-modes="webxr scene-viewer quick-look"
          ar-scale="fixed"
          ar-placement="floor"
          camera-controls
          touch-action="pan-y"
          style={{ flex: 1, width: '100%', minHeight: 320, backgroundColor: 'transparent' }}
        />
      )}

      <div className="px-5 pb-8 pt-4">
        {unsupported && (
          <p className="mb-3 text-sm text-neutral-600">
            Цей пристрій не підтримує доповнену реальність. Модель вище можна крутити пальцем.
          </p>
        )}
        <button
          type="button"
          onClick={activate}
          disabled={!ready}
          className="w-full rounded-xl bg-neutral-900 px-4 py-3.5 text-base font-semibold text-white disabled:opacity-50"
        >
          {ready ? 'Показати в цеху' : 'Готую модель…'}
        </button>
      </div>
    </main>
  );
}

/**
 * `useSearchParams` forces this route to render on the client; without a
 * Suspense boundary Next refuses to build it at all. The fallback is the
 * same shell as the loading state below, so there is no flash of nothing.
 */
export default function ArPage() {
  return (
    <Suspense fallback={<main className="flex min-h-screen items-center justify-center p-6 text-sm text-neutral-600">Готую модель…</main>}>
      <ArViewer />
    </Suspense>
  );
}
