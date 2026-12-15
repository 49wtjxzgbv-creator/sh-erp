import { Suspense } from 'react';
import { act, render, screen } from '@testing-library/react';
import OrderItemsPage from './[id]/page';
import type { SourcingOrderDetail } from '../sourcing-app-client';

/*
 * "Коли відкриваємо замовлення щоб було зрозуміло що ці вироби входять до
 * замовлення" (2026-12-16).
 *
 * The screen draws assemblies that look exactly like the catalogue's, so
 * what is under test here is CONTEXT: that the order itself is stated at
 * the top, and that the list below is named as belonging to it.
 */
/** Verbatim off the live order book — the longest name on an open order, double spaces and all. */
const LONG_NAME = 'Anbaugestell_VBG  3600_3000  12grad für FTZR10, Fachbr.150_6082 (копія)';

/**
 * The same name as a query.
 *
 * Testing Library normalizes the text it reads out of the DOM but NOT the
 * string you hand it, so a matcher carrying this name's real double
 * spaces can never match. The fixture keeps the raw value — it is what
 * the API returns — and only the query is collapsed.
 */
const AS_RENDERED = LONG_NAME.replace(/\s+/g, ' ');

const detail: SourcingOrderDetail = {
  id: 'o1',
  number: '441835',
  client: 'STURTZ',
  status: 'IN_PRODUCTION',
  priority: 'NORMAL',
  salePrice: 285745.54,
  shipDate: '2026-12-04',
  shipped: false,
  percentComplete: 95,
  itemCount: 2,
  items: [
    { id: 'l1', assemblyId: 'a1', article: '452024', name: LONG_NAME, qty: 38, photoUrl: null, componentCount: 12 },
    { id: 'l2', assemblyId: 'a2', article: null, name: 'Рама', qty: 1, photoUrl: null, componentCount: 0 },
  ],
};

jest.mock('next/navigation', () => ({ useRouter: () => ({ back: jest.fn() }) }));
jest.mock('../use-sourcing-app', () => ({
  useSourcingOrder: () => ({ data: detail, isLoading: false }),
}));
jest.mock('../use-telegram-back-button', () => ({ useTelegramBackButton: () => undefined }));
jest.mock('../screen-title', () => ({ useScreenTitle: () => undefined }));

async function renderScreen() {
  // The page reads its route params with `use(params)`, which suspends on
  // the first pass — the render has to be flushed inside `act` before any
  // of the screen exists to assert on.
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <Suspense fallback={null}>
        <OrderItemsPage params={Promise.resolve({ id: 'o1' })} />
      </Suspense>,
    );
  });
  return view;
}

describe('an order’s own screen', () => {
  it('states the order above its вироби, not just in a number', async () => {
    await renderScreen();

    expect(screen.getByText(/^Замовлення · STURTZ$/)).toBeInTheDocument();
    // In words, so the relationship is read rather than inferred. No
    // count — the card above already carries it.
    expect(screen.getByText(/^Вироби в цьому замовленні$/)).toBeInTheDocument();
    expect(screen.getByText(/^2 позиції · строк минув$/)).toBeInTheDocument();
  });

  it('leads with the same card that was tapped to get here', async () => {
    await renderScreen();

    // Everything OrderCard carries on the list screen: the date block, the
    // labelled sale price and the progress figure. A field the detail
    // endpoint forgot to send would show as an em-dash here, which reads
    // as "this order has no ship date" rather than as a bug.
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('гру')).toBeInTheDocument();
    expect(screen.getByText('Ціна продажу')).toBeInTheDocument();
    expect(screen.getByText('285 746 €')).toBeInTheDocument();
    expect(screen.getByText('95%')).toBeInTheDocument();
  });

  it('still says what each quantity means — once, under the list', async () => {
    await renderScreen();

    expect(screen.getByText('38 шт')).toBeInTheDocument();
    // The per-row «НА ЗАМОВЛЕННЯ» caption was 90px wide and it was taking
    // that width from the name beside it (2026-12-16).
    expect(screen.queryByText('на замовлення')).toBeNull();
    expect(screen.getByText(/^Кількість — на це замовлення\./)).toBeInTheDocument();
  });

  /*
   * "Хай назва теж буде повністю" (2026-12-16). Names on the live order
   * book run to 71 characters and every виріб starts the same way —
   * truncated to one line they were indistinguishable, because what tells
   * them apart is the dimensions at the END.
   */
  it('prints a long name in full rather than cutting it off', async () => {
    await renderScreen();

    const title = screen.getByText(AS_RENDERED);
    expect(title.className).toContain('break-words');
    expect(title.className).not.toContain('truncate');
  });

  it('does not make the header card look tappable', async () => {
    const { container } = await renderScreen();

    // The two rows link on to their specification; the header is the order
    // you are already inside and must not offer to open anything.
    const links = container.querySelectorAll('a[href^="/sourcing-app/assemblies/"]');
    expect(links).toHaveLength(2);
    expect(container.querySelectorAll('a[href^="/sourcing-app/orders/"]')).toHaveLength(0);
  });
});
