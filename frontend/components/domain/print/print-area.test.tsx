import { render, screen } from '@testing-library/react';
import { PrintArea } from './print-area';

jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
jest.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
jest.mock('./pdf-branding', () => ({ PdfBranding: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

/**
 * "кнопка друкувати там не працює" (2026-12-13): the заявка's print
 * buttons live in the page header, the header is `print:hidden`, and a
 * print area inside a `display: none` ancestor prints nothing at all.
 */
describe('PrintArea', () => {
  it('renders in place by default', () => {
    render(
      <div data-testid="hidden-at-print" className="print:hidden">
        <PrintArea printAreaId="plain">sheet</PrintArea>
      </div>,
    );

    const area = document.querySelector('[data-print-area-id="plain"]');
    expect(area).not.toBeNull();
    expect(screen.getByTestId('hidden-at-print').contains(area)).toBe(true);
  });

  it('escapes an ancestor that print hides, when asked to', () => {
    render(
      <div data-testid="hidden-at-print" className="print:hidden">
        <PrintArea portal printAreaId="portaled">sheet</PrintArea>
      </div>,
    );

    const area = document.querySelector('[data-print-area-id="portaled"]');
    expect(area).not.toBeNull();
    expect(screen.getByTestId('hidden-at-print').contains(area)).toBe(false);
    expect(area?.parentElement).toBe(document.body);
  });
});
