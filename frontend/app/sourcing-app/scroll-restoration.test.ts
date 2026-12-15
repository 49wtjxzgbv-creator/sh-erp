import {
  RESTORE_FRAME_BUDGET,
  consumeBackNavigation,
  markBackNavigation,
  navigateBack,
  recallScroll,
  rememberScroll,
  resetScrollMemory,
  restoreScroll,
} from './scroll-restoration';

describe('scroll memory', () => {
  beforeEach(() => resetScrollMemory());

  it('gives back the position it was told', () => {
    rememberScroll('/sourcing-app', 412.4);
    expect(recallScroll('/sourcing-app')).toBe(412);
  });

  it('knows nothing about a screen that was never scrolled', () => {
    expect(recallScroll('/sourcing-app/orders')).toBe(0);
  });

  it('forgets a screen scrolled back to the top', () => {
    rememberScroll('/sourcing-app', 300);
    rememberScroll('/sourcing-app', 0);
    expect(recallScroll('/sourcing-app')).toBe(0);
  });

  it('keeps each screen separate', () => {
    rememberScroll('/sourcing-app', 300);
    rememberScroll('/sourcing-app/orders', 90);
    expect(recallScroll('/sourcing-app')).toBe(300);
    expect(recallScroll('/sourcing-app/orders')).toBe(90);
  });
});

describe('back intent', () => {
  beforeEach(() => resetScrollMemory());

  it('is off until something marks it', () => {
    expect(consumeBackNavigation()).toBe(false);
  });

  it('is spent by exactly one navigation', () => {
    markBackNavigation();
    expect(consumeBackNavigation()).toBe(true);
    // The forward navigation that follows must NOT restore.
    expect(consumeBackNavigation()).toBe(false);
  });

  it('navigateBack marks before it navigates', () => {
    const seen: boolean[] = [];
    navigateBack({ back: () => seen.push(consumeBackNavigation()) });
    // Read from inside router.back() — ordering the other way round would
    // leave the flag set until the NEXT navigation, restoring the wrong one.
    expect(seen).toEqual([true]);
  });
});

describe('restoreScroll', () => {
  /** The real container is 56px of skeleton on mount and only grows once React Query answers, so a fake that can lie about its height is the point of the test. */
  function fakeEl(maxScroll: number) {
    const listeners = new Map<string, EventListener>();
    const el = {
      _top: 0,
      get scrollTop() {
        return this._top;
      },
      set scrollTop(value: number) {
        // Exactly what a browser does: clamps to what the content allows.
        this._top = Math.min(value, el.maxScroll);
      },
      maxScroll,
      addEventListener: (type: string, fn: EventListener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
      listeners,
    };
    return el;
  }

  function runFrames(n: number) {
    for (let i = 0; i < n; i++) jest.advanceTimersByTime(16);
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('restores immediately when the content is already tall enough', () => {
    const el = fakeEl(2000);
    restoreScroll(el as unknown as HTMLElement, 400);
    expect(el.scrollTop).toBe(400);
  });

  it('keeps asking until the list has finished loading', () => {
    const el = fakeEl(100); // only a skeleton so far
    restoreScroll(el as unknown as HTMLElement, 400);
    expect(el.scrollTop).toBe(100); // clamped — this is the bug if we stopped here

    el.maxScroll = 2000; // React Query answered
    runFrames(2);
    expect(el.scrollTop).toBe(400);
  });

  it('gives up rather than retrying forever on a list that really did get shorter', () => {
    const el = fakeEl(100);
    restoreScroll(el as unknown as HTMLElement, 400);
    runFrames(RESTORE_FRAME_BUDGET + 5);
    expect(el.listeners.size).toBe(0); // stopped and cleaned up after itself
  });

  it('hands the list back the moment a finger lands on it', () => {
    const el = fakeEl(100);
    restoreScroll(el as unknown as HTMLElement, 400);
    el.listeners.get('touchstart')!(new Event('touchstart'));

    el.maxScroll = 2000;
    runFrames(5);
    // The user is scrolling now; yanking them to a remembered position
    // mid-gesture is worse than simply leaving them where they are.
    expect(el.scrollTop).toBe(100);
    expect(el.listeners.size).toBe(0);
  });

  it('does not install a loop when there is nothing to restore', () => {
    const el = fakeEl(2000);
    el.scrollTop = 900;
    restoreScroll(el as unknown as HTMLElement, 0);
    expect(el.scrollTop).toBe(0);
    expect(el.listeners.size).toBe(0);
  });
});
