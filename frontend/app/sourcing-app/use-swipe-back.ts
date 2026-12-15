'use client';

import { useEffect } from 'react';

/**
 * Edge-swipe to go back (2026-12-15 — "зручно б було яби ми могли
 * повернутись назад свайпом пальця як на айфоні").
 *
 * A Mini App runs inside a webview with no browser chrome, so the
 * system's own back-swipe never reaches it — the gesture everyone's
 * thumb already knows simply does nothing here. This is that gesture,
 * reimplemented.
 *
 * THREE CONDITIONS, each there to stop a false positive:
 *
 *  - The touch must START within `EDGE_PX` of the left edge, the way iOS
 *    scopes it. Anywhere else and a horizontal drag belongs to whatever
 *    is under the finger.
 *  - The travel must be mostly horizontal (`HORIZONTAL_RATIO`). Without
 *    it, a diagonal flick while scrolling a long parts list would fire
 *    back and throw the screen away mid-read.
 *  - Nothing horizontally scrollable may sit under the starting point —
 *    the filter chips and the segmented controls are exactly that, and
 *    on narrow phones they reach the left edge.
 *
 * Deliberately NOT animated. A half-finished interactive transition that
 * can be cancelled is a large amount of machinery, and getting it
 * slightly wrong feels worse than a clean instant pop.
 */
export function useSwipeBack(onBack: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;

    let startX = 0;
    let startY = 0;
    let tracking = false;

    function onTouchStart(event: TouchEvent) {
      // Two fingers is a pinch or a system gesture, never a back swipe.
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (touch.clientX > EDGE_PX) return;
      if (hasHorizontalScrollAncestor(event.target)) return;
      startX = touch.clientX;
      startY = touch.clientY;
      tracking = true;
    }

    function onTouchMove(event: TouchEvent) {
      if (!tracking || event.touches.length !== 1) return;
      const touch = event.touches[0];
      const dx = touch.clientX - startX;
      const dy = Math.abs(touch.clientY - startY);
      if (dx < MIN_TRAVEL_PX) return;
      if (dx < dy * HORIZONTAL_RATIO) {
        // Turned into a vertical scroll — give up rather than keep
        // waiting, or a long scroll that happens to drift right would
        // eventually trip the threshold.
        tracking = false;
        return;
      }
      tracking = false;
      onBack();
    }

    function stop() {
      tracking = false;
    }

    // Passive: this never calls preventDefault, so the browser is free to
    // keep scrolling at full speed while the gesture is being watched.
    const options: AddEventListenerOptions = { passive: true };
    document.addEventListener('touchstart', onTouchStart, options);
    document.addEventListener('touchmove', onTouchMove, options);
    document.addEventListener('touchend', stop, options);
    document.addEventListener('touchcancel', stop, options);
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('touchend', stop);
      document.removeEventListener('touchcancel', stop);
    };
  }, [onBack, enabled]);
}

/** iOS scopes its own back-swipe to roughly this much of the left edge; matching it keeps the gesture where thumbs already expect it. */
const EDGE_PX = 28;
/** Far enough that a tap with a shaky finger is never mistaken for a swipe. */
const MIN_TRAVEL_PX = 56;
/** Horizontal travel must beat vertical by this much — 1.4 tolerates the natural arc of a thumb without accepting a diagonal scroll. */
const HORIZONTAL_RATIO = 1.4;

/**
 * True when the touch began inside something that scrolls sideways — a
 * chip row, a segmented control, a wide table.
 *
 * Checked on the real element rather than by maintaining a list of
 * selectors: a list would need updating every time someone adds another
 * `overflow-x-auto`, and nobody would remember.
 */
function hasHorizontalScrollAncestor(target: EventTarget | null): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== document.body) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX = getComputedStyle(node).overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') return true;
    }
    node = node.parentElement;
  }
  return false;
}
