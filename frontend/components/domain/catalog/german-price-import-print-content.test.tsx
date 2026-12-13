import { render, screen } from '@testing-library/react';
import { GermanPriceImportPrintContent } from './german-price-import-print-content';
import type { GermanPricePreviewResult } from '@/lib/api-client/catalog';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${JSON.stringify(values)}` : key,
}));
jest.mock('@/components/domain/print/print-area', () => ({
  PrintDocumentHeader: ({ title, subtitle }: { title: string; subtitle?: string }) => (
    <div>
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  ),
}));

/**
 * "щоб можна було роздрукувати те що він розпізнав" (2026-12-13). The
 * sheet exists to be checked against the supplier's own document by hand,
 * so the two things it must not do are hide a recognized row and disagree
 * with the screen about which rows will be written.
 */
describe('GermanPriceImportPrintContent', () => {
  const preview: GermanPricePreviewResult = {
    matched: [
      { article: 'A-1', productId: 'p1', productName: 'Ролик', recognizedPrice: 12.5, currentPrice: 10, diff: 2.5 },
      { article: 'A-2', productId: 'p2', productName: 'Профіль', recognizedPrice: 8, currentPrice: null, diff: null },
    ],
    unmatched: [{ article: 'X-9', recognizedPrice: 4.2 }],
    ambiguous: [{ article: 'Z-3', prices: [1.5, 1.75] }],
  };

  const renderSheet = (excluded: string[] = []) =>
    render(
      <GermanPriceImportPrintContent
        preview={preview}
        excluded={new Set(excluded)}
        photoUrls={{ p1: 'https://example.test/p1.jpg' }}
        fileName="stuertz-2026-12.pdf"
      />,
    );

  it('prints the file it recognized, so the sheet says which document it describes', () => {
    renderSheet();
    expect(screen.getByText('stuertz-2026-12.pdf')).toBeInTheDocument();
  });

  it('prints the rows that did NOT match and the ambiguous ones — those are the lines needing a human', () => {
    renderSheet();
    expect(screen.getByText(/X-9/)).toBeInTheDocument();
    expect(screen.getByText(/Z-3 — 1\.50 \/ 1\.75/)).toBeInTheDocument();
  });

  it('shows the photo next to a matched article, and nothing where there is none', () => {
    const { container } = renderSheet();
    const images = container.querySelectorAll('img');
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute('src')).toBe('https://example.test/p1.jpg');
  });

  it('marks an unticked row as not being updated instead of dropping it', () => {
    renderSheet(['p2']);
    const rows = screen.getAllByRole('row').slice(1); // drop the header
    expect(rows[0]).toHaveTextContent(/yes$/);
    expect(rows[1]).toHaveTextContent(/no$/);
    // ...and the printed count agrees with the screen's own count.
    expect(screen.getByText('germanPriceImportApply:{"count":1}')).toBeInTheDocument();
  });

  it('prints an em dash where there was no previous price, not a zero', () => {
    renderSheet();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[1]).toHaveTextContent('—');
    expect(rows[1]).not.toHaveTextContent('0.00');
  });
});
