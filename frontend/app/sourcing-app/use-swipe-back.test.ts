/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { useSwipeBack } from './use-swipe-back';

/**
 * The gesture has to be generous enough that a thumb finds it and strict
 * enough that it never steals a scroll. Both halves are tested, because
 * the failure modes are opposite and equally bad: a swipe that does
 * nothing is invisible, a swipe that fires while someone reads a parts
 * list throws the screen away mid-sentence.
 */
describe('useSwipeBack', () => {
  let onBack: jest.Mock;

  const touch = (x: number, y: number) => ({ clientX: x, clientY: y }) as unknown as Touch;

  /**
   * `Event.target` is read-only and is set by dispatch, so the event is
   * fired ON the element rather than having a target pinned to it — the
   * listener is on `document` and sees it by bubbling, exactly as in a
   * browser.
   */
  function fire(type: string, point: [number, number], target: Element | Document) {
    const event = new Event(type, { bubbles: true });
    Object.defineProperty(event, 'touches', { value: [touch(...point)] });
    target.dispatchEvent(event);
  }

  function gesture(from: [number, number], to: [number, number], target: Element | Document = document.body) {
    fire('touchstart', from, target);
    fire('touchmove', to, target);
  }

  beforeEach(() => {
    onBack = jest.fn();
    document.body.innerHTML = '';
  });

  it('goes back on a firm swipe from the left edge', () => {
    renderHook(() => useSwipeBack(onBack, true));
    gesture([8, 300], [100, 304]);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('ignores a swipe that starts away from the edge', () => {
    renderHook(() => useSwipeBack(onBack, true));
    gesture([180, 300], [280, 300]);
    expect(onBack).not.toHaveBeenCalled();
  });

  /* A thumb resting near the edge while scrolling must not pop the screen. */
  it('ignores a mostly-vertical drag even if it drifts right', () => {
    renderHook(() => useSwipeBack(onBack, true));
    gesture([10, 400], [80, 180]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('ignores a nudge too short to be a swipe', () => {
    renderHook(() => useSwipeBack(onBack, true));
    gesture([6, 300], [40, 300]);
    expect(onBack).not.toHaveBeenCalled();
  });

  /*
   * Chip rows and segmented controls scroll sideways and on a narrow
   * phone they reach the left edge — dragging one must move it, not
   * leave the screen.
   */
  it('leaves a horizontally scrollable element to do its own scrolling', () => {
    const chips = document.createElement('div');
    Object.defineProperty(chips, 'scrollWidth', { value: 600 });
    Object.defineProperty(chips, 'clientWidth', { value: 300 });
    chips.style.overflowX = 'auto';
    document.body.appendChild(chips);

    renderHook(() => useSwipeBack(onBack, true));
    gesture([8, 300], [120, 300], chips);

    expect(onBack).not.toHaveBeenCalled();
  });

  it('still fires over an element that merely sits inside a scrollable page', () => {
    const plain = document.createElement('div');
    Object.defineProperty(plain, 'scrollWidth', { value: 300 });
    Object.defineProperty(plain, 'clientWidth', { value: 300 });
    document.body.appendChild(plain);

    renderHook(() => useSwipeBack(onBack, true));
    gesture([8, 300], [120, 300], plain);

    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('fires once per gesture, not once per move event', () => {
    renderHook(() => useSwipeBack(onBack, true));
    fire('touchstart', [8, 300], document.body);
    for (const x of [90, 150, 220]) fire('touchmove', [x, 300], document.body);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  /* Tab roots have no parent — the gesture must be inert there, not pop to whatever happens to be in history. */
  it('does nothing at all when disabled', () => {
    renderHook(() => useSwipeBack(onBack, false));
    gesture([8, 300], [120, 300]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('stops listening once unmounted', () => {
    const { unmount } = renderHook(() => useSwipeBack(onBack, true));
    unmount();
    gesture([8, 300], [120, 300]);
    expect(onBack).not.toHaveBeenCalled();
  });
});
