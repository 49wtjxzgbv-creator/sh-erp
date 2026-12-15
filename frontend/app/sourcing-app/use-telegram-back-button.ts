'use client';

import { useEffect } from 'react';
import { getTelegramWebApp } from './telegram-webapp';

/**
 * Claims Telegram's own back arrow (top-left, outside the page content)
 * for as long as this component is mounted and `active`.
 *
 * A STACK, not a single handler (2026-12-15 — "обираємо деталь та
 * натискаємо показати у виробі і хочемо повернутись то воно повертає на
 * список всіх виробів"). The screen underneath an overlay is still
 * mounted, so both wanted the arrow at once:
 *
 *  - Telegram's `onClick` ADDS a handler and fires every one that is
 *    registered. With the screen's `router.back()` still attached, the
 *    arrow both closed the 3D explorer AND left the route — and the
 *    navigation is what the user saw.
 *  - Hiding the arrow on unmount also raced: React does not promise a
 *    departing screen's cleanup runs before an arriving one's effects,
 *    so the arrow could be switched off right after being switched on.
 *
 * Both disappear with a stack. Exactly ONE dispatcher is ever registered
 * with Telegram; it calls whatever sits on top. Pushing is how an
 * overlay takes the arrow, popping is how it gives it back, and the
 * screen below never has to know an overlay existed.
 *
 * @param active pass `false` while an overlay is closed — a mounted-but-
 *   hidden sheet must not hold the arrow.
 */
export function useTelegramBackButton(onBack: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const webApp = getTelegramWebApp();
    if (!webApp) return;

    const entry: Entry = { onBack };
    if (stack.length === 0) webApp.BackButton.onClick(dispatch);
    stack.push(entry);
    webApp.BackButton.show();

    return () => {
      const at = stack.lastIndexOf(entry);
      if (at !== -1) stack.splice(at, 1);
      if (stack.length > 0) return;
      // Last claimant gone: take the handler off with the arrow, so no
      // listener outlives the button it belongs to.
      webApp.BackButton.offClick(dispatch);
      webApp.BackButton.hide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onBack is expected to be stable per mount; re-subscribing on every render would churn the stack
  }, [active]);
}

interface Entry {
  onBack: () => void;
}

/** Innermost claimant last. */
const stack: Entry[] = [];

/**
 * The single handler Telegram ever sees. One stable reference, because
 * `offClick` matches by identity — an inline arrow would be impossible to
 * remove. Attached when the first claimant arrives and detached when the
 * last one leaves, so no listener outlives the arrow it belongs to.
 */
function dispatch(): void {
  stack[stack.length - 1]?.onBack();
}

/**
 * Runs whatever the back arrow would run, for callers that are not the
 * arrow — today the edge-swipe gesture (2026-12-15).
 *
 * Without this the swipe kept its own `router.back()` and reproduced the
 * exact bug the stack exists to fix: swiping with the 3D explorer open
 * left the route instead of closing it. One queue, two ways to reach it.
 *
 * @returns false when nothing has claimed the arrow, so the caller can
 *   decide whether a plain navigation is appropriate.
 */
export function pressBack(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.onBack();
  return true;
}
