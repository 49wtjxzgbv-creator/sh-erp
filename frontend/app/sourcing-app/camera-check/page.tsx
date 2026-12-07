'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useTelegramBackButton } from '../use-telegram-back-button';
import { getTelegramWebApp } from '../telegram-webapp';

/**
 * TEMPORARY diagnostic screen (2026-12-07 — "просто відкривати камеру
 * водити по деталі камерою і щоб воно розпізнавало").
 *
 * Before any recognition work is worth starting, one question has to be
 * answered on a REAL device: does `getUserMedia` actually work inside
 * Telegram's iOS WebView? Telegram ships its own NATIVE scanner
 * (`showScanQrPopup`) precisely because raw web camera access there has
 * historically been unreliable — and a native QR popup cannot give us
 * video frames to match against anything. If live video is blocked here,
 * the whole "point the camera and it recognises the part" idea is dead
 * regardless of which model or architecture sits behind it.
 *
 * Deliberately has ZERO new dependencies and does NO recognition: it only
 * proves camera + frame-grab + achievable frame rate. The recognition
 * model is only worth adding (and only worth its download size) once this
 * screen reports green on the devices the team actually uses.
 *
 * Delete this route once the question is settled either way.
 */

interface Line {
  label: string;
  value: string;
  ok: boolean | null;
}

export default function CameraCheckPage() {
  const router = useRouter();
  useTelegramBackButton(() => router.back());

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const frameTimes = useRef<number[]>([]);

  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [fps, setFps] = useState(0);
  const [grabMs, setGrabMs] = useState(0);

  const push = useCallback((label: string, value: string, ok: boolean | null = null) => {
    setLines((prev) => [...prev, { label, value, ok }]);
  }, []);

  // Everything knowable WITHOUT asking for permission — reported up front so
  // a flat "no" further down can be told apart from "the API isn't even here".
  useEffect(() => {
    const tg = getTelegramWebApp();
    push('Telegram SDK', tg ? 'є' : 'немає', Boolean(tg));
    push('Платформа', tg?.platform ?? 'невідомо');
    push('Захищене з’єднання (HTTPS)', String(window.isSecureContext), window.isSecureContext);
    const hasApi = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
    push('API камери доступний', hasApi ? 'так' : 'НІ', hasApi);
    push('Пристрій', navigator.userAgent.slice(0, 80));
  }, [push]);

  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setRunning(false);
  }, []);

  useEffect(() => stop, [stop]);

  async function start() {
    setError(null);
    try {
      // `environment` = rear camera, which is what anyone pointing at a part
      // on a bench would expect; `ideal` rather than `exact` so a device
      // without one still gives us something instead of refusing outright.
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();

      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings();
      push('Дозвіл на камеру', 'надано', true);
      push('Камера', track.label || 'без назви');
      push('Роздільність', `${settings.width ?? '?'}×${settings.height ?? '?'}`);
      setRunning(true);
      loop();
    } catch (err) {
      const e = err as DOMException;
      // The error NAME is the useful part: NotAllowedError = the user or
      // Telegram refused, NotFoundError = no camera, NotSupportedError /
      // TypeError = the WebView does not expose the API at all.
      push('Дозвіл на камеру', `ВІДМОВА — ${e.name}`, false);
      setError(`${e.name}: ${e.message}`);
    }
  }

  /**
   * Grabs each frame into a canvas and downscales it — exactly what a
   * recognition model would be fed. Measures both the achievable frame rate
   * and how long one grab costs, since that is the budget any on-device
   * model has to fit inside to still feel like live scanning.
   */
  function loop() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const t0 = performance.now();
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    ctx.getImageData(0, 0, canvas.width, canvas.height);
    const cost = performance.now() - t0;

    const now = performance.now();
    frameTimes.current.push(now);
    while (frameTimes.current.length > 0 && now - frameTimes.current[0] > 1000) frameTimes.current.shift();
    setFps(frameTimes.current.length);
    setGrabMs(Math.round(cost * 10) / 10);

    rafRef.current = requestAnimationFrame(loop);
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <h1 className="text-sm font-semibold">Перевірка камери</h1>
      <p className="text-xs" style={{ color: 'var(--tg-hint)' }}>
        Тимчасовий екран. Нічого не розпізнає — лише перевіряє, чи Telegram на цьому телефоні пускає до камери і з якою швидкістю вдається брати кадри.
      </p>

      <div className="overflow-hidden rounded-lg" style={{ background: 'var(--tg-secondary-bg)' }}>
        {/* playsInline is required on iOS — without it the video hijacks the screen into the native fullscreen player instead of rendering inline. */}
        <video ref={videoRef} playsInline muted className="h-56 w-full object-cover" />
      </div>
      <canvas ref={canvasRef} width={224} height={224} className="hidden" />

      {!running ? (
        <Button onClick={start}>Увімкнути камеру</Button>
      ) : (
        <>
          <div className="flex gap-3 text-sm">
            <span className="font-semibold" style={{ color: 'var(--tg-link)' }}>{fps} кадрів/с</span>
            <span style={{ color: 'var(--tg-hint)' }}>захоплення кадру: {grabMs} мс</span>
          </div>
          <Button variant="outline" onClick={stop}>Зупинити</Button>
        </>
      )}

      {error && (
        <p className="rounded-md p-2 text-xs" style={{ background: 'color-mix(in srgb, red 12%, transparent)', color: '#dc2626' }}>
          {error}
        </p>
      )}

      <div className="space-y-1 text-xs">
        {lines.map((l, i) => (
          <div key={i} className="flex items-start justify-between gap-3">
            <span style={{ color: 'var(--tg-hint)' }}>{l.label}</span>
            <span className="text-right font-medium" style={{ color: l.ok === null ? undefined : l.ok ? 'var(--tg-link)' : '#dc2626' }}>
              {l.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
