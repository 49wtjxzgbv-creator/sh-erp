'use client';

/**
 * Remembers where each screen was scrolled to, and puts it back when you
 * return (2026-12-16 — "коли ми прогорнули список виробів зайшли в якийсь
 * і повернулись назад то воно повертає на початок списку а не на місце де
 * ми були").
 *
 * Nothing in the platform does this for us. Next's own scroll restoration
 * acts on the WINDOW, and this app does not scroll the window at all — the
 * shell's `<main id="sourcing-app-scroll">` is the scroll container, with
 * the nav bar and the tab bar pinned outside it. So the browser's own
 * popstate restoration has nothing to restore.
 *
 * Keyed by pathname, kept in a module-level Map rather than
 * sessionStorage: a Mini App session ends when the sheet is dismissed, and
 * a position recalled days later against a list that has since changed is
 * worse than no memory at all.
 */
const positions = new Map<string, number>();

/**
 * Set by the back arrow and the edge swipe, read by the next navigation.
 *
 * ONLY a backward navigation restores. Going forward — tapping a tab,
 * opening a product — starts at the top, which is what both iOS and the
 * web do, and what someone who just tapped «Замовлення» expects to see.
 * Restoring unconditionally would have been less code and would have
 * dropped people mid-list on a screen they thought they were opening
 * fresh.
 */
let goingBack = false;

/** Call immediately BEFORE the navigation itself, never after. */
export function markBackNavigation(): void {
  goingBack = true;
}

/**
 * Reads the flag and clears it in one go, so an intent is spent by exactly
 * one navigation. If `router.back()` found no history and nothing moved,
 * the flag is simply consumed by whatever navigation comes next — one
 * screen restoring when it meant to start at the top, rather than a flag
 * stuck on forever.
 */
export function consumeBackNavigation(): boolean {
  const was = goingBack;
  goingBack = false;
  return was;
}

/** Zero is stored as "forget it" — a screen at the top has nothing to restore, and the absence keeps the Map to the few screens that actually scrolled. */
export function rememberScroll(key: string, top: number): void {
  if (top > 0) positions.set(key, Math.round(top));
  else positions.delete(key);
}

export function recallScroll(key: string): number {
  return positions.get(key) ?? 0;
}

/** Tests only — the Map is module state and would otherwise leak between cases. */
export function resetScrollMemory(): void {
  positions.clear();
  goingBack = false;
}

/**
 * The one way to go back, so the intent is recorded wherever it starts:
 * Telegram's arrow, the edge swipe, or a screen's own handler. Four call
 * sites ran a bare `router.back()` before this existed, and an opt-in prop
 * failing at exactly one forgotten call site is a mistake this app has
 * already made once this week.
 */
export function navigateBack(router: { back: () => void }): void {
  markBackNavigation();
  router.back();
}

/**
 * How many frames to keep trying before giving up: ~0.65s at 60Hz.
 *
 * Needed because the list is not there yet when we are asked to restore.
 * The screen mounts with a skeleton, React Query then fills it — often
 * from a warm cache within a frame or two, but a cold fetch over a phone
 * network takes longer, and a container 300px tall cannot be scrolled to
 * 1200. So we ask every frame until the element is finally tall enough to
 * honour it.
 */
export const RESTORE_FRAME_BUDGET = 40;

/**
 * Puts `el` back at `top`, retrying until the content is tall enough.
 *
 * @returns a cancel function — call it on unmount, or the loop outlives
 *   the screen it was restoring.
 */
export function restoreScroll(el: HTMLElement, top: number): () => void {
  if (top <= 0) {
    el.scrollTop = 0;
    return () => {};
  }

  let frames = 0;
  let raf = 0;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    el.removeEventListener('touchstart', stop);
    el.removeEventListener('wheel', stop);
  };

  const step = () => {
    el.scrollTop = top;
    // Reached it, or out of patience. Reading back is the only way to know:
    // the browser clamps the assignment to whatever the content allows.
    if (Math.abs(el.scrollTop - top) <= 1 || ++frames >= RESTORE_FRAME_BUDGET) {
      stop();
      return;
    }
    raf = requestAnimationFrame(step);
  };

  // Hands the list straight back the moment a finger lands on it. Being
  // yanked out of a scroll you started yourself is far worse than simply
  // landing at the top, and on a slow fetch this loop is still running
  // while the screen is already usable.
  el.addEventListener('touchstart', stop, { passive: true });
  el.addEventListener('wheel', stop, { passive: true });
  step();
  return stop;
}
