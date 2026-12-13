'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * When the viewer last closed. An enclosing Dialog needs this because of
 * an ordering problem that is not obvious (2026-12-13 — "фото
 * відкривається але коли його закриваю то закривається і сама заявка"):
 * this component closes on the CAPTURE-phase document click, so by the
 * time Radix's dismissable layer evaluates that very same click, the
 * viewer's DOM node is already gone and `target.closest()` can no longer
 * recognise it. A click arriving right after a close IS that close.
 */
let lastClosedAt = 0;

/** True when an event belongs to the photo viewer — open now, or closed by this very interaction. */
export function isPhotoLightboxEvent(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest('[data-photo-lightbox]')) return true;
  return Date.now() - lastClosedAt < 350;
}

export interface PhotoLightboxProps {
  src: string;
  alt?: string;
  onClose: () => void;
}

/**
 * Full-screen photo viewer — closes on Escape or a click anywhere outside
 * the photo itself. Rendered through a portal to `document.body` so it
 * always sits above whatever container it was triggered from (table cells,
 * cards, dialogs with their own z-index/overflow), the shared building
 * block behind `Avatar`'s `zoomable` prop and `EntityDocumentsField`'s
 * image preview.
 *
 * Close-on-click is wired as a raw `document` **capture-phase** listener
 * (mirroring the Escape handler right below it, and deliberately NOT
 * React's synthetic `onClick` on the backdrop/button). Root-caused live on
 * production (2026-08-13): some always-mounted Radix primitive elsewhere
 * on every page (the header's account/theme/language menus use Radix
 * DropdownMenu) installs its own `document`-level "click after a
 * pointerdown" bookkeeping listener for its own outside-click detection —
 * confirmed via a live trace that a *bubble*-phase click listener on
 * `document` reliably stopped arriving (event only ever reached
 * `eventPhase: CAPTURING_PHASE`, never `BUBBLING_PHASE`), while a
 * *capture*-phase listener on `document` always fires, since capture runs
 * top-down before any of that later bubble-phase interference can happen.
 * `imgRef.contains(e.target)` is the only thing gating it — not which
 * specific element (button vs. backdrop) was clicked — so this one
 * listener closes on both. The button keeps its own onClick too, but is
 * effectively redundant now: this capture-phase listener already fires
 * (and closes) before the click even reaches the button.
 */
export function PhotoLightbox({ src, alt = '', onClose }: PhotoLightboxProps) {
  const imgRef = useRef<HTMLImageElement>(null);

  // Stamped on unmount, read by isPhotoLightboxEvent above.
  useEffect(() => () => {
    lastClosedAt = Date.now();
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    /*
     * Closes on POINTERDOWN, and swallows the click that gesture will
     * produce (2026-12-13 — "коли натискаєш не на хрестик а під фото і
     * потрапляє курсор на якусь кнопку чи список виробів під фото то
     * воно закриває фото але і робить дію та що під фото").
     *
     * Closing on the click itself was the bug: this element unmounts
     * during that very event, and the browser then applies the click's
     * default action against what is under the cursor NOW — the row, the
     * button, whatever the photo had been covering. Reproduced before
     * fixing: a click on the backdrop over a line both closed the photo
     * and unticked that line.
     *
     * Capture phase, as before — a bubble-phase document listener here is
     * unreliable, see the 2026-08-13 incident in this file's header.
     */
    function onDocumentPointerDown(e: PointerEvent) {
      if (imgRef.current && e.target instanceof Node && imgRef.current.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();

      // One shot: the click this pointerdown is about to produce belongs
      // to the act of closing and must reach nothing at all.
      function swallowClick(ev: Event) {
        ev.preventDefault();
        ev.stopPropagation();
        document.removeEventListener('click', swallowClick, true);
      }
      document.addEventListener('click', swallowClick, true);
      // If no click follows (a drag, a cancelled gesture), disarm quickly:
      // 150ms is far longer than the click that is already on its way and
      // far shorter than anyone's next deliberate click.
      setTimeout(() => document.removeEventListener('click', swallowClick, true), 150);

      onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      // z-[100]: deliberately above the shared Dialog's z-50 (components/ui/dialog.tsx)
      // — this can be opened by clicking a photo inside an already-open Dialog
      // (e.g. a document/photo picker), and must never end up stacked
      // underneath that dialog's own overlay.
      /*
       * `pointer-events-auto` is the load-bearing part, not decoration
       * (2026-12-13 — "натискаєш не на хрестик а під фото і потрапляє
       * курсор на якусь кнопку... воно закриває фото але і робить дію").
       *
       * A modal Radix Dialog sets `pointer-events: none` on <body> and
       * re-enables it only inside its own content. This viewer portals to
       * <body>, so it inherited that and became INVISIBLE to the mouse:
       * every click went straight through to whatever the photo was
       * covering. Traced, not guessed — a pointerdown at the very centre
       * of the photo reported the dialog's filter row as its target while
       * the image's own rect contained that exact point.
       */
      className="pointer-events-auto fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-4"
      role="dialog"
      aria-modal="true"
      // Lets an enclosing Dialog recognise clicks that belong to this
      // viewer rather than treating them as "clicked outside me"
      // (2026-12-13 — "фото відкривається але коли його закриваю то
      // закривається і сама заявка"). See components/ui/dialog.tsx.
      data-photo-lightbox=""
    >
      <button
        type="button"
        onClick={onClose}
        // Generous hit target (p-3, deliberately larger than a typical icon
        // button) — this is the one control on the whole screen with
        // nothing else to accidentally hit, so it should be impossible to
        // miss or misclick.
        className="absolute right-4 top-4 z-10 rounded-full bg-black/60 p-3 text-white transition-colors hover:bg-black/80"
        aria-label="Close"
      >
        <X className="h-7 w-7" />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element -- same cross-origin presigned-URL reasoning as Avatar */}
      <img ref={imgRef} src={src} alt={alt} className="max-h-[90vh] max-w-[90vw] rounded-md object-contain shadow-2xl" />
    </div>,
    document.body,
  );
}
