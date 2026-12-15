'use client';

import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { PhotoLightbox } from './photo-lightbox';
import { useTelegramBackButton } from './use-telegram-back-button';

/**
 * One photo viewer for the whole Mini App (2026-12-15 — "щоб можна в
 * замовленні та й в каталозі було відкривати фото виробу у списку не
 * відкриваючи його склад специфікацію").
 *
 * A provider rather than a `useState` on each screen. The thumbnails that
 * want this live in `ProductRow` and the order-items list, which appear
 * across six screens between them — threading an `onOpenPhoto` prop down
 * to each would mean six screens learning about a lightbox they
 * otherwise have no interest in, and the seventh forgetting.
 *
 * It also means the viewer claims Telegram's back arrow in exactly one
 * place: open a photo, press back, the photo closes and the list is
 * still there. Done per screen that would have been six chances to get
 * it wrong.
 */
const PhotoViewerContext = createContext<((src: string, alt?: string) => void) | null>(null);

export function PhotoViewerProvider({ children }: { children: React.ReactNode }) {
  const [photo, setPhoto] = useState<{ src: string; alt: string } | null>(null);

  const openPhoto = useCallback((src: string, alt = '') => setPhoto({ src, alt }), []);
  const close = useCallback(() => setPhoto(null), []);

  // Back closes the photo rather than leaving the screen — the stack in
  // `useTelegramBackButton` puts this on top while it is open.
  useTelegramBackButton(close, photo !== null);

  return (
    <PhotoViewerContext.Provider value={openPhoto}>
      {children}
      {photo && <PhotoLightbox src={photo.src} alt={photo.alt} onClose={close} />}
    </PhotoViewerContext.Provider>
  );
}

/**
 * Opens a photo full-screen.
 *
 * Returns null outside the provider rather than throwing — a row is a
 * leaf component that may well be rendered in a test or a sheet that was
 * never wrapped, and a missing viewer should mean "the thumbnail is not
 * tappable here", not a crash.
 */
export function usePhotoViewer(): ((src: string, alt?: string) => void) | null {
  return useContext(PhotoViewerContext);
}

/**
 * The tap target itself: a thumbnail that opens its own photo and lets
 * nothing else happen.
 *
 * `stopPropagation` AND `preventDefault`, because these sit inside rows
 * that are themselves a `<Link>` or an `onClick` — without both, tapping
 * the picture would also open the specification, which is the exact
 * thing this exists to avoid.
 */
export function usePhotoTapHandler(src: string | null, alt: string): ((event: React.MouseEvent) => void) | undefined {
  const openPhoto = usePhotoViewer();
  return useMemo(() => {
    if (!src || !openPhoto) return undefined;
    return (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      openPhoto(src, alt);
    };
  }, [src, alt, openPhoto]);
}
