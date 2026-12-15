import { render, screen } from '@testing-library/react';
import { SourcingAppShell } from './sourcing-app-shell';
import { BottomTabBar } from './bottom-tab-bar';

/*
 * "Перевір чи весь цей застосунок також нормально відображається на
 * айпаді а не тільки на айфоні" (2026-12-16).
 *
 * It did not. Rendered at 820pt the app simply STRETCHED: a list row put
 * its name hard left and its chevron ~700px away hard right, and the five
 * tab items scattered into the corners. The fix is one shared centred
 * column, applied in the shell — so what these tests guard is that the
 * three places which must carry it still do. A screen is free to know
 * nothing about iPads; the chrome is not.
 */
let pathname = '/sourcing-app';

jest.mock('next/script', () => ({ __esModule: true, default: () => null }));
jest.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ back: jest.fn(), push: jest.fn() }),
}));
jest.mock('./telegram-webapp', () => ({
  getTelegramWebApp: () => ({
    ready: jest.fn(),
    expand: jest.fn(),
    BackButton: { show: jest.fn(), hide: jest.fn(), onClick: jest.fn(), offClick: jest.fn() },
    HapticFeedback: { selectionChanged: jest.fn(), impactOccurred: jest.fn() },
  }),
  isLargeScreenDevice: () => true,
}));
jest.mock('./use-telegram-theme', () => ({ useTelegramTheme: () => undefined }));
jest.mock('./use-telegram-safe-area', () => ({ useTelegramSafeArea: () => undefined }));
jest.mock('./use-sourcing-app', () => ({
  useMe: () => ({ data: { fullName: 'Ілля' }, isLoading: false, error: null }),
  isNotPairedError: () => false,
}));

describe('the readable column', () => {
  it('wraps the content, the nav bar and the tab bar', () => {
    const { container } = render(
      <SourcingAppShell>
        <div data-testid="screen" />
      </SourcingAppShell>,
    );

    expect(container.querySelector('header .sa-column')).not.toBeNull();
    expect(container.querySelector('nav .sa-column')).not.toBeNull();

    // The column sits INSIDE the scroller, so the scrollbar still belongs
    // to the window while the content stays readable.
    const scroller = container.querySelector('#sourcing-app-scroll');
    expect(scroller?.firstElementChild?.className).toContain('sa-column');
    expect(screen.getByTestId('screen').closest('.sa-column')).not.toBeNull();
  });
});

describe('the tab bar', () => {
  function renderAt(path: string) {
    pathname = path;
    return render(<BottomTabBar />);
  }

  it('opens the app on Замовлення', () => {
    const { container } = renderAt('/sourcing-app');

    const orders = container.querySelector('a[href="/sourcing-app"]');
    expect(orders?.getAttribute('aria-current')).toBe('page');
    // The catalogue moved off the root to make room for it.
    expect(container.querySelector('a[href="/sourcing-app/catalog"]')).not.toBeNull();
  });

  /*
   * The root href is a prefix of every other path, so the plain
   * startsWith rule cannot be used for it — and without `owns` an opened
   * order lit up no tab at all.
   */
  it('keeps Замовлення lit while an order is open', () => {
    const { container } = renderAt('/sourcing-app/orders/441835');

    expect(container.querySelector('a[href="/sourcing-app"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('does not light Замовлення up on another tab', () => {
    const { container } = renderAt('/sourcing-app/catalog');

    expect(container.querySelector('a[href="/sourcing-app"]')?.getAttribute('aria-current')).toBeNull();
    expect(container.querySelector('a[href="/sourcing-app/catalog"]')?.getAttribute('aria-current')).toBe('page');
  });
});
