'use client';

/**
 * The 56px product/assembly thumbnail (2026-12-08; 48 → 56 in the second
 * design pass — a catalogue of physical parts should lead with the part).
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
export function Thumb({
  src,
  alt,
  fallback,
  onTap,
}: {
  src: string | null;
  alt: string;
  fallback: React.ReactNode;
  /**
   * Makes the picture its own tap target (2026-12-15 — open the photo
   * "не відкриваючи його склад специфікацію"). Supplied by
   * `usePhotoTapHandler`, which is also where the event is stopped from
   * reaching the row around it.
   *
   * A `<button>` rather than a span with a handler: these sit inside
   * rows that are links, and a nested clickable needs to be a real
   * control for the keyboard and for VoiceOver.
   */
  onTap?: (event: React.MouseEvent) => void;
}) {
  const Tag = onTap ? 'button' : 'span';
  return (
    <Tag
      type={onTap ? 'button' : undefined}
      onClick={onTap}
      aria-label={onTap ? `Відкрити фото: ${alt}` : undefined}
      className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-[13px]"
      style={{
        background: 'var(--sa-fill)',
        color: 'var(--sa-ink-muted)',
        // A hairline ring so a photo on a white background still has an
        // edge — without it, product shots (which are almost all shot on
        // white) dissolve into the card and the row loses its left margin.
        boxShadow: 'inset 0 0 0 0.5px color-mix(in srgb, var(--tg-text) 8%, transparent)',
      }}
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL, not an optimizable local/static asset
        <img src={src} alt={alt} className="h-full w-full object-contain" loading="lazy" />
      ) : (
        fallback
      )}
    </Tag>
  );
}
