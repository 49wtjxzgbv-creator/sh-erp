// `user-event` is not a dependency here — `fireEvent` is what the rest
// of this suite uses, and a click is a click.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import InvoiceSummaryPage from './page';

/*
 * "І не працює кнопка сформувати" (2026-12-19).
 *
 * It was disabled, waiting for a name the screen never asked for — a
 * dead end with no explanation on it. The server log settled it: the
 * orders were fetched four times and a POST was never sent, so the
 * failure was entirely in front of the request.
 */
const ORDERS = {
  items: [
    { id: '11111111-1111-4111-8111-111111111111', orderNumber: '441639', clientName: 'STURTZ' },
    { id: '22222222-2222-4222-8222-222222222222', orderNumber: '440172', clientName: 'STURTZ' },
  ],
};

const createMock = jest.fn().mockResolvedValue({ id: 'rep1' });

jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('@/lib/hooks/use-sales', () => ({ useCustomerOrders: () => ({ data: ORDERS }) }));
jest.mock('@/lib/hooks/use-reports', () => ({
  useInvoiceReports: () => ({ data: [], isLoading: false }),
  useInvoiceReport: () => ({ data: null }),
  useCreateInvoiceReport: () => ({ mutateAsync: createMock, isPending: false }),
  useUpdateInvoiceReport: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useRefreshInvoiceReport: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useDeleteInvoiceReport: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock('@/lib/api-client/reports', () => ({ getInvoiceReportPdf: jest.fn() }));

describe('building an invoice report', () => {
  beforeEach(() => createMock.mockClear());

  it('builds without making the user invent a name', async () => {
    render(<InvoiceSummaryPage />);

    fireEvent.click(screen.getByRole('button', { name: 'newReport' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /441639/ }));
    fireEvent.click(screen.getByRole('button', { name: 'buildReport' }));

    await waitFor(() => expect(createMock).toHaveBeenCalled());
    const [input] = createMock.mock.calls[0];
    expect(input.orderIds).toEqual([ORDERS.items[0].id]);
    // Named from what was picked, rather than refusing to proceed.
    expect(input.name).toContain('441639');
  });

  it('sends the orders in the sequence they were picked', async () => {
    render(<InvoiceSummaryPage />);

    fireEvent.click(screen.getByRole('button', { name: 'newReport' }));
    // Second one first — the sheet prints in THIS order, not in the
    // list's ("441639 поміняй це з цим 440172 місцями", 2026-12-17).
    fireEvent.click(screen.getByRole('checkbox', { name: /440172/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /441639/ }));
    fireEvent.click(screen.getByRole('button', { name: 'buildReport' }));

    await waitFor(() => expect(createMock).toHaveBeenCalled());
    expect(createMock.mock.calls[0][0].orderIds).toEqual([ORDERS.items[1].id, ORDERS.items[0].id]);
  });

  it('says what it is waiting for while nothing is picked', async () => {
    render(<InvoiceSummaryPage />);

    fireEvent.click(screen.getByRole('button', { name: 'newReport' }));

    expect(screen.getByRole('button', { name: 'buildReport' })).toBeDisabled();
    expect(screen.getByText('pickAtLeastOneOrder')).toBeInTheDocument();
  });
});
