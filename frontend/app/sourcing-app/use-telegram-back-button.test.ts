/** @jest-environment jsdom */
import { renderHook } from '@testing-library/react';
import { getTelegramWebApp } from './telegram-webapp';

jest.mock('./telegram-webapp', () => ({ getTelegramWebApp: jest.fn() }));

import { useTelegramBackButton, pressBack } from './use-telegram-back-button';

/*
 * No `jest.resetModules()` here, deliberately: it resets React too, and
 * the re-required hook then runs against a different React instance than
 * `renderHook` uses ("Cannot read properties of null (reading
 * 'useEffect')"). The module's own stack empties itself between tests —
 * Testing Library unmounts every rendered hook after each case — and the
 * dispatcher is attached per claimant rather than once per page, so each
 * test sees its own `onClick`.
 */

/**
 * The bug this replaced (2026-12-15): "натискаємо показати у виробі і
 * хочемо повернутись то воно повертає на список всіх виробів". Telegram's
 * onClick ADDS handlers and fires all of them, so an overlay's close ran
 * alongside the screen's navigation — and the navigation is what the user
 * saw.
 */
describe('useTelegramBackButton', () => {
  let show: jest.Mock;
  let hide: jest.Mock;
  let onClick: jest.Mock;

  /** Whatever single dispatcher the module registered with Telegram. */
  const tapArrow = () => onClick.mock.calls[0]?.[0]();

  beforeEach(() => {
    show = jest.fn();
    hide = jest.fn();
    onClick = jest.fn();
    (getTelegramWebApp as jest.Mock).mockReturnValue({ BackButton: { show, hide, onClick, offClick: jest.fn() } });
  });

  it('shows the arrow and runs the screen handler', () => {
    const screenBack = jest.fn();
    renderHook(() => useTelegramBackButton(screenBack));

    expect(show).toHaveBeenCalled();
    tapArrow();
    expect(screenBack).toHaveBeenCalledTimes(1);
  });

  it('gives the arrow to an overlay opened on top, and ONLY to it', () => {
    const screenBack = jest.fn();
    const closeOverlay = jest.fn();
    renderHook(() => useTelegramBackButton(screenBack));
    const overlay = renderHook(({ open }) => useTelegramBackButton(closeOverlay, open), { initialProps: { open: false } });

    overlay.rerender({ open: true });
    tapArrow();

    expect(closeOverlay).toHaveBeenCalledTimes(1);
    // The whole point: the screen underneath must NOT also navigate.
    expect(screenBack).not.toHaveBeenCalled();
  });

  it('hands the arrow back to the screen once the overlay closes', () => {
    const screenBack = jest.fn();
    const closeOverlay = jest.fn();
    renderHook(() => useTelegramBackButton(screenBack));
    const overlay = renderHook(({ open }) => useTelegramBackButton(closeOverlay, open), { initialProps: { open: true } });

    overlay.rerender({ open: false });
    tapArrow();

    expect(screenBack).toHaveBeenCalledTimes(1);
    expect(closeOverlay).toHaveBeenCalledTimes(0);
  });

  it('unwinds nested overlays one at a time', () => {
    const order: string[] = [];
    renderHook(() => useTelegramBackButton(() => order.push('screen')));
    const first = renderHook(() => useTelegramBackButton(() => order.push('sheet')));
    const second = renderHook(() => useTelegramBackButton(() => order.push('viewer')));

    tapArrow();
    second.unmount();
    tapArrow();
    first.unmount();
    tapArrow();

    expect(order).toEqual(['viewer', 'sheet', 'screen']);
  });

  /* React does not promise a departing screen's cleanup runs before an arriving one's effects. */
  it('keeps the arrow visible when an unmount lands after the next screen claimed it', () => {
    const leaving = renderHook(() => useTelegramBackButton(jest.fn()));
    renderHook(() => useTelegramBackButton(jest.fn()));

    leaving.unmount();

    expect(hide).not.toHaveBeenCalled();
  });

  it('hides the arrow only when nothing is left claiming it', () => {
    const only = renderHook(() => useTelegramBackButton(jest.fn()));
    only.unmount();
    expect(hide).toHaveBeenCalledTimes(1);
  });

  it('registers exactly one dispatcher no matter how many screens claim it', () => {
    renderHook(() => useTelegramBackButton(jest.fn()));
    renderHook(() => useTelegramBackButton(jest.fn()));
    renderHook(() => useTelegramBackButton(jest.fn()));

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  describe('pressBack — the same queue, reached by the swipe gesture', () => {
    it('runs the innermost claimant and reports it did', () => {
      const closeOverlay = jest.fn();
      renderHook(() => useTelegramBackButton(jest.fn()));
      renderHook(() => useTelegramBackButton(closeOverlay));

      expect(pressBack()).toBe(true);
      expect(closeOverlay).toHaveBeenCalledTimes(1);
    });

    /* So the caller can fall back to a plain navigation rather than silently doing nothing. */
    it('reports false when nothing has claimed the arrow', () => {
      expect(pressBack()).toBe(false);
    });
  });
});
