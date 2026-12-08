'use client';

/**
 * The 48px product/assembly thumbnail (2026-12-08).
 *
 * One component because the empty state is the common one here: plenty of
 * catalogue items have no photo, and three screens each had their own idea
 * of what to show instead (📦, 🏭, nothing). An inset list with mismatched
 * leading slots loses the vertical line the whole layout hangs on, so the
 * placeholder has to be exactly the same size and shape as a real photo.
 *
 * `object-contain`, not `cover`: these are parts on white backgrounds from a
 * supplier catalogue, and cropping a bolt to fill a square hides the shape
 * that identifies it.
 */
export function Thumb({ src, alt, fallback }: { src: string | null; alt: string; fallback: React.ReactNode }) {
  return (
    <span
      className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-[11px]"
      style={{ background: 'var(--sa-fill)', color: 'var(--tg-hint)' }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL, not an optimizable local/static asset
        <img src={src} alt={alt} className="h-full w-full object-contain" loading="lazy" />
      ) : (
        fallback
      )}
    </span>
  );
}
