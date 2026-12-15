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
    { id: 'l1', assemblyId: 'a1', article: '452024', name: 'Förderband/VBG', qty: 38, photoUrl: null, componentCount: 12 },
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

  it('still says what each quantity means', async () => {
    await renderScreen();

    expect(screen.getByText('38 шт')).toBeInTheDocument();
    expect(screen.getAllByText('на замовлення')).toHaveLength(2);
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
