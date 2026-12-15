import { render, screen } from '@testing-library/react';
import { OrderCard } from './order-card';
import type { SourcingOrderRow } from './sourcing-app-client';

const full: SourcingOrderRow = {
  id: 'o1',
  number: '441835',
  client: 'STURTZ',
  status: 'IN_PRODUCTION',
  priority: 'NORMAL',
  salePrice: 285745.54,
  shipDate: '2026-12-04',
  shipped: false,
  percentComplete: 95,
  itemCount: 3,
};

it('prints the figures it was given', () => {
  render(<OrderCard order={full} />);

  expect(screen.getByText('285 746 €')).toBeInTheDocument();
  expect(screen.getByText('95%')).toBeInTheDocument();
  // Spelled out, in the right plural form for the number (2026-12-16).
  expect(screen.getByText('3 позиції · строк минув')).toBeInTheDocument();
});

/*
 * The frontend ships without downtime; the backend needs a restart. For
 * the minutes between the two this card can be handed a response from the
 * older backend — which is exactly what happened when the order screen
 * started drawing this card (2026-12-16). A missing field has to read as
 * "not known", never as «undefined%».
 */
it('says «—» rather than «undefined» when a field has not arrived yet', () => {
  const old = { ...full } as Partial<SourcingOrderRow>;
  delete old.percentComplete;
  delete old.shipDate;
  delete old.shipped;
  delete old.itemCount;

  render(<OrderCard order={old as SourcingOrderRow} />);

  expect(screen.getByText('—', { selector: '.sa-footnote' })).toBeInTheDocument(); // the date block
  expect(screen.getByText('дата не вказана')).toBeInTheDocument();
  expect(screen.getAllByText('—').length).toBeGreaterThan(0);
  expect(screen.queryByText(/undefined/)).toBeNull();
});
