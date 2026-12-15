'use client';

import { usePhotoTapHandler } from './photo-viewer';

/**
 * The 56px square a list row leads with.
 *
 * `object-contain`, never `cover`: these are catalogue shots from a
 * supplier catalogue, and cropping a bolt to fill a square hides the shape
 * that identifies it.
 *
 * TAPPING IT OPENS THE PHOTO (2026-12-15 — "відкривати фото виробу у
 * списку не відкриваючи його склад специфікацію"), and that behaviour
 * lives HERE rather than at each call site. The first version took an
 * `onTap` prop, and the result was predictable: `ProductRow` and the
 * order list got it, the виробі catalogue did not, and the user found
 * the gap within the hour. Every thumbnail in the app passes through this
 * component, so this is the one place the rule cannot be forgotten.
 */
export function Thumb({
  src,
  alt,
  fallback,
  interactive = true,
}: {
  src: string | null;
  alt: string;
  fallback: React.ReactNode;
  /** Opt OUT, for a thumbnail that is purely decorative or already sits inside its own photo viewer. */
  interactive?: boolean;
}) {
  const openPhoto = usePhotoTapHandler(interactive ? src : null, alt);

  /*
   * A span with `role="button"`, NOT a real `<button>`.
   *
   * `Row` renders itself as a `<button>` whenever it is clickable, and a
   * button inside a button is invalid HTML — browsers disagree about
   * which one receives the tap, and on WebKit the inner one can be
   * skipped entirely. (Shipped that way first; caught before anyone
   * reported it.) `role` + `tabIndex` + a key handler is the standard
   * way out, and it keeps the control reachable from a keyboard and
   * announced by VoiceOver.
   */
  const interactiveProps = openPhoto
    ? {
        role: 'button' as const,
        tabIndex: 0,
        'aria-label': `Відкрити фото: ${alt}`,
        onClick: openPhoto,
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          event.stopPropagation();
          openPhoto(event as unknown as React.MouseEvent);
        },
      }
    : {};

  return (
    <span
      {...interactiveProps}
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
    </span>
  );
}
