'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

/**
 * A bottom-sheet variant of the ERP's own `Dialog` (components/ui/dialog.tsx)
 * — that one is a centered modal, which doesn't read as "native" inside a
 * Telegram Mini App (research before building this: sheet-style modals that
 * slide up from the bottom are the expected pattern there). Built directly
 * on the same Radix primitive rather than wrapping the ERP's `Dialog`, since
 * the positioning/animation is fundamentally different, not just a style
 * override.
 *
 * 2026-12-08 ("преміальним та у стилі епл"), three changes that are all the
 * same idea — a sheet should feel like a physical card being lifted:
 *
 *  - It no longer reaches the screen edges: iOS insets a sheet slightly and
 *    rounds all four top corners generously (`--sa-radius-lg`), so the page
 *    behind stays visible as context rather than being replaced.
 *  - The motion curve is decelerating (`cubic-bezier(.32,.72,0,1)` — close
 *    to UIKit's own sheet curve) instead of linear `ease`, which is the
 *    difference between "slid" and "thrown".
 *  - The close button sits in a filled circle, the iOS idiom, instead of
 *    being a bare glyph that hovers over whatever is beneath it.
 */
export function MobileSheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/45 transition-opacity duration-300 data-[state=closed]:opacity-0 data-[state=open]:opacity-100" />
        <DialogPrimitive.Content
          data-sourcing-app
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90vh] flex-col rounded-t-[var(--sa-radius-lg)] pb-[env(safe-area-inset-bottom)] transition-transform duration-[320ms] ease-[cubic-bezier(.32,.72,0,1)] data-[state=closed]:translate-y-full data-[state=open]:translate-y-0"
          style={{
            background: 'var(--sa-grouped)',
            color: 'var(--tg-text)',
            boxShadow: '0 -1px 0 0 var(--sa-separator), 0 -16px 48px rgba(0, 0, 0, 0.28)',
          }}
        >
          {/* The grab handle — iOS draws it INSIDE the sheet's top padding, centered, as the affordance for the drag-to-dismiss gesture Telegram itself provides. */}
          <div className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full" style={{ background: 'var(--tg-hint)', opacity: 0.35 }} />
          <div className="flex shrink-0 items-start justify-between gap-3 px-4 pb-3 pt-3">
            <DialogPrimitive.Title className="sa-title3 min-w-0 flex-1 pt-0.5">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close
              className="sa-press flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
              style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }}
            >
              <X className="h-4 w-4" strokeWidth={2.5} />
              <span className="sr-only">Закрити</span>
            </DialogPrimitive.Close>
          </div>
          <div className="sa-scroll flex-1 overflow-y-auto pb-5">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
