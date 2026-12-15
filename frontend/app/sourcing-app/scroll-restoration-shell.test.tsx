import { render } from '@testing-library/react';
import { SourcingAppShell } from './sourcing-app-shell';
import { markBackNavigation, resetScrollMemory } from './scroll-restoration';

/*
 * The real shell, not a re-implementation of its effects.
 *
 * The bug this covers was never in the arithmetic — it was in WHEN things
 * run: a child page's mount effect scrolling the shared container to 0, a
 * save that reads `scrollTop` after the next screen has already shortened
 * it, an intent flag spent by the wrong navigation. Only the real
 * component in the real effect order can catch that, so everything
 * external is stubbed and the shell itself is left alone.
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
  }),
  isLargeScreenDevice: () => false,
}));
jest.mock('./use-telegram-theme', () => ({ useTelegramTheme: () => undefined }));
jest.mock('./use-telegram-safe-area', () => ({ useTelegramSafeArea: () => undefined }));
jest.mock('./use-sourcing-app', () => ({
  useMe: () => ({ data: { fullName: 'Тест' }, isLoading: false, error: null }),
  isNotPairedError: () => false,
}));
jest.mock('./bottom-tab-bar', () => ({ BottomTabBar: () => null }));
jest.mock('@/components/domain/shell/logo', () => ({ Logo: () => null }));

/**
 * jsdom performs no layout, so `scrollTop` there is a plain number with no
 * notion of content height. The restore loop exists precisely BECAUSE a
 * browser clamps the assignment, so the container is given that behaviour
 * back — otherwise the test would pass on code that cannot work on a phone.
 */
function installScrollBox(el: HTMLElement, maxScroll: number) {
  let top = 0;
  const box = {
    set max(value: number) {
      maxScroll = value;
    },
    get top() {
      return top;
    },
    /** What a finger does: move it, then the browser fires `scroll`. */
    userScrollTo(value: number) {
      top = Math.min(value, maxScroll);
      el.dispatchEvent(new Event('scroll'));
    },
  };
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.min(value, maxScroll);
    },
  });
  return box;
}

/** The nav bar's compact title — `collapsed` only ever reaches the DOM as its opacity. */
function compactTitleOpacity(): string {
  const title = document.querySelector<HTMLElement>('header .sa-headline.absolute');
  if (!title) throw new Error('the nav bar rendered no compact title');
  return title.style.opacity;
}

function renderShell() {
  const view = render(
    <SourcingAppShell>
      <div data-testid="screen" />
    </SourcingAppShell>,
  );
  const main = document.getElementById('sourcing-app-scroll');
  if (!main) throw new Error('the shell did not render its scroll container');
  return { view, main };
}

function navigateTo(view: ReturnType<typeof renderShell>['view'], to: string) {
  pathname = to;
  view.rerender(
    <SourcingAppShell>
      <div data-testid="screen" />
    </SourcingAppShell>,
  );
}

describe('SourcingAppShell scroll position', () => {
  beforeEach(() => {
    pathname = '/sourcing-app';
    resetScrollMemory();
  });

  it('puts the list back where it was when you come back to it', () => {
    const { view, main } = renderShell();
    const box = installScrollBox(main, 3000);

    box.userScrollTo(640); // down the виробі list
    navigateTo(view, '/sourcing-app/assemblies/abc'); // tap a виріб
    expect(box.top).toBe(0); // a screen opened forward starts at its top

    markBackNavigation(); // the arrow, or the edge swipe
    navigateTo(view, '/sourcing-app');

    expect(box.top).toBe(640);
  });

  it('starts at the top when you arrive forward, even on a screen you have scrolled before', () => {
    const { view, main } = renderShell();
    const box = installScrollBox(main, 3000);

    box.userScrollTo(640);
    markBackNavigation();
    navigateTo(view, '/sourcing-app/orders');
    markBackNavigation();
    navigateTo(view, '/sourcing-app');
    expect(box.top).toBe(640);

    // Now reach it by tapping its tab rather than by going back.
    navigateTo(view, '/sourcing-app/orders');
    navigateTo(view, '/sourcing-app');
    expect(box.top).toBe(0);
  });

  it('does not credit the departing screen with the arriving one’s scroll', () => {
    const { view, main } = renderShell();
    const box = installScrollBox(main, 3000);

    box.userScrollTo(500);
    navigateTo(view, '/sourcing-app/assemblies/abc');
    // Exactly what `assemblies/[id]` and `categories/[id]` do on mount, and
    // what used to wipe the position we are about to need.
    box.userScrollTo(0);

    markBackNavigation();
    navigateTo(view, '/sourcing-app');
    expect(box.top).toBe(500);
  });

  it('remembers each screen separately', () => {
    const { view, main } = renderShell();
    const box = installScrollBox(main, 3000);

    box.userScrollTo(300);
    markBackNavigation();
    navigateTo(view, '/sourcing-app/orders');
    box.userScrollTo(900);

    markBackNavigation();
    navigateTo(view, '/sourcing-app');
    expect(box.top).toBe(300);

    markBackNavigation();
    navigateTo(view, '/sourcing-app/orders');
    expect(box.top).toBe(900);
  });

  it('keeps the compact title on when it restores a scrolled list', () => {
    const { view, main } = renderShell();
    const box = installScrollBox(main, 3000);

    box.userScrollTo(640);
    navigateTo(view, '/sourcing-app/assemblies/abc');
    markBackNavigation();
    navigateTo(view, '/sourcing-app');

    // '/sourcing-app' is a large-title route, so the shell's own rule is
    // "expanded nav bar until you scroll past 38px". Restored at 640, that
    // rule is already satisfied and the compact title must be showing — the
    // first version of this set `collapsed` purely from the route and left
    // an empty nav bar above a list scrolled two screens down.
    expect(main.scrollTop).toBe(640);
    expect(compactTitleOpacity()).toBe('1');
  });
});
