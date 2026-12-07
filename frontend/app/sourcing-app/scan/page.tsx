'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useTelegramBackButton } from '../use-telegram-back-button';
import { ProductSheet } from '../product-sheet';
import { CandidateSheet } from '../candidate-sheet';

/**
 * "просто відкривати камеру водити по деталі камерою і щоб воно
 * розпізнавало" (2026-12-07).
 *
 * Everything happens on the phone. The catalogue's fingerprints (616 of
 * them, 308 KB) ship as a static file next to the model, so a scan costs no
 * network round trip and no server work — which is also why it cannot be
 * slowed down or taken out by load on the single-vCPU box.
 *
 * Measured on this catalogue before any of it was built: 79.7% of the time
 * the right part is the FIRST result, 91.4% within the first five. The
 * misses are almost entirely parts that look identical and differ only in
 * size — a photo of an M12 bolt and an M20 bolt are the same picture — which
 * is exactly why this shows a ranked list with sizes visible rather than one
 * confident answer. The camera cannot judge scale; the person holding the
 * part can.
 *
 * Inference is driven by a timer, NOT by a per-frame animation loop. At
 * ~270 ms a frame, looping per frame pinned the main thread and dragged the
 * preview down to 6 fps; on a timer the <video> keeps being composited
 * natively and stays smooth between scans.
 */

interface CatalogItem {
  kind: 'product' | 'assembly';
  article: string;
  name: string;
  thumb: string;
}

interface CatalogIndex {
  dims: number;
  count: number;
  refs: string[];
  items: Record<string, CatalogItem>;
}

interface Candidate {
  id: string;
  item: CatalogItem;
  score: number;
}

/** Gap between scans. Comfortably longer than one inference (~270 ms), so the UI thread is idle most of the time and the preview never stutters. */
const SCAN_INTERVAL_MS = 400;
/**
 * How many recent frames feed the displayed ranking.
 *
 * Showing each frame's own result made the list jump 2.5 times a second and
 * never settle — "без зупину щось шукає" (2026-12-07). A handheld camera
 * wobbles, catches glare and goes briefly out of focus, so single frames
 * genuinely disagree. Averaging over a short window lets the real part climb
 * and hold while momentary noise washes out, which is what makes it feel
 * like the scanner LOCKS ON rather than flails.
 */
const SMOOTHING_FRAMES = 6;
/** Below this the match means nothing — shown greyed out rather than hidden, so "it finds nothing" is visible as a number instead of a silent empty list. */
const CONFIDENT_SCORE = 0.62;
/** Top candidates this close together are visually indistinguishable — the size-variant case the measurement exposed. */
const AMBIGUOUS_DELTA = 0.02;

/**
 * Pulls the size out of a part's own name.
 *
 * The camera cannot judge scale — a photo of an M12 bolt and an M20 bolt is
 * the same picture, which is where every measured miss came from. But this
 * catalogue already writes the size into the name, consistently enough to
 * read back:
 *
 *   Sechskantschraube_M12 x 120      ->  M12 × 120
 *   ISO 4017 - M12 x 55-Nzn          ->  M12 × 55
 *   Laserteil;  6 x   50 x  400      ->  6 × 50 × 400
 *   Distanzhülse; di= 8.5 da=20 l=17 ->  ⌀8.5/20 · 17
 *   Rillenkugellager-6002-2RS        ->  6002
 *
 * So the thing the camera is blind to is already on file — surfacing it next
 * to each candidate turns an impossible visual judgement into an obvious
 * read. No model, no request, no cost.
 */
function sizeHint(name: string): string | null {
  // Bush/spacer: inner Ø, outer Ø, length — the most specific pattern, so first.
  const bush = name.match(/di\s*[=\-:]\s*([\d.]+)\D{1,6}da\s*[=\-:]\s*([\d.]+)(?:\D{1,6}l\s*[=\-:]\s*([\d.]+))?/i);
  if (bush) return `⌀${bush[1]}/${bush[2]}${bush[3] ? ` · ${bush[3]}` : ''}`;

  // Threaded fastener: M12 x 55 (and plain M20 for nuts/washers with no length).
  // NOT \bM — these names write it as `Sechskantschraube_M12`, and an
  // underscore is a word character, so \b never matches there and the size
  // fell through to the generic two-number rule as a bare "12 × 120".
  const thread = name.match(/(?:^|[^A-Za-z0-9])M(\d{1,2})\s*(?:[x×*]\s*(\d{1,4}))?/);
  if (thread) return thread[2] ? `M${thread[1]} × ${thread[2]}` : `M${thread[1]}`;

  // Sheet/profile: 6 x 50 x 2625, with the loose spacing this catalogue uses.
  const three = name.match(/(\d{1,5}(?:[.,]\d+)?)\s*[x×]\s*(\d{1,5}(?:[.,]\d+)?)\s*[x×]\s*(\d{1,5}(?:[.,]\d+)?)/);
  if (three) return `${three[1]} × ${three[2]} × ${three[3]}`;

  // Bearing designation: Rillenkugellager-6002-2RS, -608-2Z.
  const bearing = name.match(/Rillenkugellager[-\s]*(\d{3,5})/i);
  if (bearing) return bearing[1];

  const two = name.match(/(\d{2,5})\s*[x×]\s*(\d{1,5})/);
  return two ? `${two[1]} × ${two[2]}` : null;
}

export default function ScanPage() {
  const router = useRouter();
  useTelegramBackButton(() => router.back());

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  const extractorRef = useRef<((img: unknown) => Promise<{ data: Float32Array }>) | null>(null);
  const libRef = useRef<{ RawImage: { fromBlob(b: Blob): Promise<unknown> } } | null>(null);
  const vectorsRef = useRef<Int8Array | null>(null);
  const indexRef = useRef<CatalogIndex | null>(null);
  /** Last few frames' per-item scores, averaged for display — see SMOOTHING_FRAMES. */
  const historyRef = useRef<Map<string, number>[]>([]);

  const [status, setStatus] = useState<'idle' | 'preparing' | 'scanning' | 'failed'>('idle');
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [frozen, setFrozen] = useState(false);
  const [openProductId, setOpenProductId] = useState<string | null>(null);
  const [openCandidateId, setOpenCandidateId] = useState<string | null>(null);

  const stop = useCallback(() => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  async function prepare() {
    setStatus('preparing');
    setError(null);
    try {
      setProgress('Вмикаю камеру…');
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();

      setProgress('Завантажую довідник…');
      const [vecRes, idxRes] = await Promise.all([
        fetch('/models/catalog-vectors.bin'),
        fetch('/models/catalog-index.json'),
      ]);
      if (!vecRes.ok || !idxRes.ok) throw new Error('Довідник недоступний');
      vectorsRef.current = new Int8Array(await vecRes.arrayBuffer());
      indexRef.current = await idxRes.json();

      setProgress('Завантажую модель (перший раз довго)…');
      // Loaded as a plain file from our own origin and by a runtime-built URL:
      // importing the npm package let the bundler produce a broken ONNX runtime
      // that threw before any model file was even requested. See
      // scripts/fetch-recognition-model.mjs.
      const lib = await import(/* webpackIgnore: true */ `${window.location.origin}/models/transformers.min.js`);
      libRef.current = lib;
      lib.env.allowLocalModels = true;
      lib.env.allowRemoteModels = false;
      lib.env.localModelPath = '/models/';
      if (lib.env.backends?.onnx?.wasm) {
        lib.env.backends.onnx.wasm.wasmPaths = '/models/ort/';
        lib.env.backends.onnx.wasm.numThreads = 1; // no SharedArrayBuffer on iOS without COOP/COEP
      }
      extractorRef.current = await lib.pipeline('image-feature-extraction', 'Xenova/clip-vit-base-patch32', { quantized: true });

      setStatus('scanning');
      setProgress('');
      timerRef.current = window.setInterval(scanOnce, SCAN_INTERVAL_MS);
    } catch (err) {
      const e = err as Error;
      setStatus('failed');
      setError(`${e.name}: ${e.message}`);
    }
  }

  async function scanOnce() {
    if (busyRef.current || frozen) return;
    const extractor = extractorRef.current;
    const RawImage = libRef.current?.RawImage;
    const vectors = vectorsRef.current;
    const index = indexRef.current;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!extractor || !RawImage || !vectors || !index || !video || !canvas) return;

    busyRef.current = true;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      // Centre square crop: people point the middle of the camera at the part,
      // and feeding the full 9:16 frame would squash it and drag in the bench.
      const side = Math.min(video.videoWidth, video.videoHeight);
      ctx.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) return;

      const out = await extractor(await RawImage.fromBlob(blob));
      // The reference vectors are int8; normalising the query the same way
      // makes the dot product a cosine without rescaling either side.
      const q = out.data;
      let qn = 0;
      for (let i = 0; i < q.length; i++) qn += q[i] * q[i];
      qn = Math.sqrt(qn) || 1;

      const { dims, count, refs } = index;
      const bestByItem = new Map<string, number>();
      for (let row = 0; row < count; row++) {
        let dot = 0;
        const base = row * dims;
        for (let d = 0; d < dims; d++) dot += (q[d] / qn) * (vectors[base + d] / 127);
        const id = refs[row];
        // A part may have several photos; it is as good as its closest one.
        const prev = bestByItem.get(id);
        if (prev === undefined || dot > prev) bestByItem.set(id, dot);
      }

      const history = historyRef.current;
      history.push(bestByItem);
      if (history.length > SMOOTHING_FRAMES) history.shift();

      // Averaged over the window, and over the FULL window length even for an
      // item that only appeared in some frames — a part seen in 2 of 6 frames
      // should not outrank one seen steadily in all 6.
      const totals = new Map<string, number>();
      for (const frame of history) {
        for (const [id, score] of frame) totals.set(id, (totals.get(id) ?? 0) + score);
      }
      const ranked = [...totals.entries()]
        .map(([id, sum]) => ({ id, score: sum / history.length, item: index.items[id] }))
        .filter((c) => c.item)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
      setCandidates(ranked);
    } catch {
      // One bad frame is not worth interrupting a live scan over.
    } finally {
      busyRef.current = false;
    }
  }

  function openCandidate(c: Candidate) {
    setFrozen(true);
    if (c.item.kind === 'product') setOpenProductId(c.id);
    else router.push(`/sourcing-app/assemblies/${c.id}`);
  }

  const ambiguous = candidates.length >= 2 && candidates[0].score - candidates[1].score < AMBIGUOUS_DELTA;

  return (
    <div className="flex h-full flex-col">
      <div className="relative shrink-0 overflow-hidden" style={{ background: '#000' }}>
        <video ref={videoRef} playsInline muted className="h-64 w-full object-cover" />
        {status === 'scanning' && !frozen && (
          <div className="absolute left-1/2 top-1/2 h-40 w-40 -translate-x-1/2 -translate-y-1/2 rounded-lg border-2 border-white/70" />
        )}
      </div>
      <canvas ref={canvasRef} width={224} height={224} className="hidden" />

      <div className="flex-1 overflow-y-auto p-3">
        {status === 'idle' && (
          <div className="space-y-3">
            <p className="text-sm" style={{ color: 'var(--tg-hint)' }}>
              Наведіть камеру на деталь — застосунок шукатиме схожі серед ваших позицій просто на телефоні, без інтернету.
            </p>
            <Button onClick={prepare}>Увімкнути камеру</Button>
            <p className="text-xs" style={{ color: 'var(--tg-hint)' }}>
              Перший запуск завантажує модель (~89 МБ), далі вона лишається в пам’яті телефона.
            </p>
          </div>
        )}

        {status === 'preparing' && <p className="text-sm" style={{ color: 'var(--tg-hint)' }}>{progress}</p>}

        {status === 'failed' && (
          <p className="rounded-md p-2 text-xs" style={{ background: 'color-mix(in srgb, red 12%, transparent)', color: '#dc2626' }}>
            {error}
          </p>
        )}

        {status === 'scanning' && (
          <>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs" style={{ color: 'var(--tg-hint)' }}>
                {frozen ? 'Зупинено' : candidates.length === 0 ? 'Шукаю…' : 'Схожі позиції'}
              </span>
              <Button variant="outline" size="sm" className="h-7" onClick={() => { historyRef.current = []; setFrozen((f) => !f); }}>
                {frozen ? 'Продовжити' : 'Зупинити'}
              </Button>
            </div>

            {candidates.length > 0 && candidates[0].score < CONFIDENT_SCORE && (
              <p className="mb-2 rounded-md p-2 text-xs" style={{ background: 'var(--tg-secondary-bg)' }}>
                Поки невпевнено — піднесіть ближче, щоб деталь заповнила рамку, і тримайте нерухомо.
              </p>
            )}

            {/* The measurement showed near-identical scores mean a size variant, not a confident answer — say so instead of letting someone take the first row on trust. */}
            {ambiguous && candidates[0].score >= CONFIDENT_SCORE && (
              <p className="mb-2 rounded-md p-2 text-xs" style={{ background: 'var(--tg-secondary-bg)' }}>
                Однакові за формою — відрізняються лише розміром. Камера його не бачить, тому оберіть за підсвіченим розміром нижче.
              </p>
            )}

            <div className="space-y-2">
              {candidates.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => openCandidate(c)}
                  className="flex w-full items-center gap-3 rounded-lg p-2 text-left active:opacity-70"
                  style={{ background: 'var(--tg-secondary-bg)' }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- inline thumbnail from the offline catalogue artifact */}
                  <img src={`data:image/jpeg;base64,${c.item.thumb}`} alt="" className="h-12 w-12 shrink-0 rounded-md object-contain" style={{ background: 'var(--tg-bg)' }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {c.item.article ? `${c.item.article} — ` : ''}{c.item.name}
                    </span>
                    <span className="block text-xs" style={{ color: 'var(--tg-hint)' }}>
                      {c.item.kind === 'assembly' ? '🏭 виріб' : '📦 товар'} · збіг {Math.round(c.score * 100)}%{c.score < CONFIDENT_SCORE ? ' (слабкий)' : ''}
                    </span>
                    {sizeHint(c.item.name) && (
                      <span
                        className="mt-0.5 inline-block rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums"
                        style={
                          ambiguous
                            ? { background: 'var(--tg-button)', color: 'var(--tg-button-text)' }
                            : { background: 'var(--tg-bg)', color: 'var(--tg-hint)' }
                        }
                      >
                        {sizeHint(c.item.name)}
                      </span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <ProductSheet
        productId={openProductId}
        onClose={() => { setOpenProductId(null); setFrozen(false); }}
        onOpenCandidate={(id) => setOpenCandidateId(id)}
      />
      <CandidateSheet candidateId={openCandidateId} onClose={() => setOpenCandidateId(null)} />
    </div>
  );
}
