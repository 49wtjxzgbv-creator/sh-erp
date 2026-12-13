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

  /**
   * "в друці там де різниця в ціні також хай буде червоним та зеленим так
   * як і в передперегляді" (2026-12-14). Same sign convention as the
   * dialog's own table — a price that went UP is green — and nothing is
   * coloured where there is no previous price to compare against.
   */
  it('colours the difference the same way the on-screen table does', () => {
    renderSheet();
    const rows = screen.getAllByRole('row').slice(1);
    const diffCell = (row: HTMLElement) => row.querySelectorAll('td')[6];

    expect(diffCell(rows[0]).className).toContain('text-success');
    expect(diffCell(rows[0]).className).not.toContain('text-destructive');
    // No previous price → no direction, so no colour at all.
    expect(diffCell(rows[1]).className).not.toMatch(/text-(success|destructive)/);
  });

  it('colours a price that went down red', () => {
    render(
      <GermanPriceImportPrintContent
        preview={{
          matched: [{ article: 'A-3', productId: 'p3', productName: 'Вал', recognizedPrice: 7, currentPrice: 10, diff: -3 }],
          unmatched: [],
          ambiguous: [],
        }}
        excluded={new Set()}
      />,
    );

    const diffCell = screen.getAllByRole('row')[1].querySelectorAll('td')[6];
    expect(diffCell.className).toContain('text-destructive');
    expect(diffCell).toHaveTextContent('-3.00');
  });

  /**
   * "галочку щоб можна було друкувати тільки те де ціна змінилася"
   * (2026-12-14). Re-importing a file the catalogue already matches is how
   * you get 50 pages of rows that all say "+0.00"; this is the switch that
   * drops exactly those, and nothing else.
   */
  describe('onlyChanged', () => {
    const withUnchanged: GermanPricePreviewResult = {
      matched: [
        { article: 'MOVED', productId: 'p1', productName: 'Ролик', recognizedPrice: 12.5, currentPrice: 10, diff: 2.5 },
        { article: 'SAME', productId: 'p2', productName: 'Профіль', recognizedPrice: 8, currentPrice: 8, diff: 0 },
        { article: 'FIRST', productId: 'p3', productName: 'Вал', recognizedPrice: 4, currentPrice: null, diff: null },
      ],
      unmatched: [{ article: 'X-9', recognizedPrice: 4.2 }],
      ambiguous: [{ article: 'Z-3', prices: [1.5, 1.75] }],
    };

    const renderFiltered = (onlyChanged: boolean) =>
      render(<GermanPriceImportPrintContent preview={withUnchanged} excluded={new Set()} onlyChanged={onlyChanged} />);

    it('drops a row the document repeats at exactly the stored price', () => {
      renderFiltered(true);
      expect(screen.queryByText('SAME')).not.toBeInTheDocument();
      expect(screen.getByText('MOVED')).toBeInTheDocument();
    });

    it('keeps a first-ever price — going from nothing to something is a change', () => {
      renderFiltered(true);
      expect(screen.getByText('FIRST')).toBeInTheDocument();
    });

    it('says on the sheet how many rows it is hiding, so the printout cannot mislead', () => {
      renderFiltered(true);
      expect(screen.getByText('germanPriceImportOnlyChangedNote:{"shown":2,"total":3}')).toBeInTheDocument();
    });

    it('still prints the unmatched and ambiguous sections — those are not price changes to filter', () => {
      renderFiltered(true);
      expect(screen.getByText(/X-9/)).toBeInTheDocument();
      expect(screen.getByText(/Z-3/)).toBeInTheDocument();
    });

    it('prints every row and no note when the box is unticked', () => {
      renderFiltered(false);
      expect(screen.getByText('SAME')).toBeInTheDocument();
      expect(screen.queryByText(/germanPriceImportOnlyChangedNote/)).not.toBeInTheDocument();
    });
  });

  it('prints an em dash where there was no previous price, not a zero', () => {
    renderSheet();
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows[1]).toHaveTextContent('—');
    expect(rows[1]).not.toHaveTextContent('0.00');
  });
});
