/** @jest-environment jsdom */
import { render, screen, fireEvent } from '@testing-library/react';
import { PhotoViewerProvider } from './photo-viewer';
import { Thumb } from './thumb';

jest.mock('./telegram-webapp', () => ({ getTelegramWebApp: () => null }));

/**
 * "Щоб можна ... було відкривати фото виробу у списку не відкриваючи
 * його склад специфікацію" (2026-12-15). The thumbnail lives inside a
 * row that is itself a link, so the whole feature rests on the tap NOT
 * reaching the thing around it.
 *
 * The behaviour is tested through `Thumb` with no extra props, because
 * that is how every call site uses it — the first version took an
 * `onTap` prop and the виробі catalogue was simply never given one.
 */
describe('tapping a thumbnail in a list', () => {
  /** A list row the way the app builds one: the thumbnail nested inside the thing that navigates. */
  function Row({ onRowClick, src = 'https://example.test/a.jpg' }: { onRowClick: () => void; src?: string | null }) {
    return (
      <a href="/spec" onClick={onRowClick}>
        <Thumb src={src} alt="Опорний ролик" fallback={<span>нема фото</span>} />
        <span>рядок</span>
      </a>
    );
  }

  it('opens the photo', () => {
    render(
      <PhotoViewerProvider>
        <Row onRowClick={jest.fn()} />
      </PhotoViewerProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Відкрити фото/ }));

    // The lightbox renders the same source, full-screen.
    expect(screen.getAllByAltText('Опорний ролик').length).toBeGreaterThan(1);
  });

  /* The whole point: the specification must not open underneath. */
  it('does not also trigger the row around it', () => {
    const onRowClick = jest.fn();
    render(
      <PhotoViewerProvider>
        <Row onRowClick={onRowClick} />
      </PhotoViewerProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Відкрити фото/ }));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('leaves the row clickable everywhere else', () => {
    const onRowClick = jest.fn();
    render(
      <PhotoViewerProvider>
        <Row onRowClick={onRowClick} />
      </PhotoViewerProvider>,
    );

    fireEvent.click(screen.getByText('рядок'));

    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  /* A product with no photo has nothing to open — the placeholder must stay inert, not a dead button. */
  it('is not a button at all when there is no photo', () => {
    render(
      <PhotoViewerProvider>
        <Row onRowClick={jest.fn()} src={null} />
      </PhotoViewerProvider>,
    );

    expect(screen.queryByRole('button', { name: /Відкрити фото/ })).toBeNull();
    expect(screen.getByText('нема фото')).toBeInTheDocument();
  });

  /* A row rendered outside the provider — in a sheet nobody wrapped, or a test — must degrade, not crash. */
  it('degrades to a plain thumbnail outside the provider', () => {
    const onRowClick = jest.fn();
    render(<Row onRowClick={onRowClick} />);

    expect(screen.queryByRole('button', { name: /Відкрити фото/ })).toBeNull();
  });

  /*
   * `Row` renders itself as a <button> whenever it is clickable, and the
   * thumbnail sits inside it. A <button> within a <button> is invalid
   * HTML — browsers disagree about which receives the tap, and WebKit
   * can skip the inner one entirely. Shipped that way first; this pins
   * the fix.
   */
  it('is not a nested <button> when the row itself is one', () => {
    render(
      <PhotoViewerProvider>
        <button type="button" onClick={jest.fn()}>
          <Thumb src="https://example.test/a.jpg" alt="Опорний ролик" fallback={<span>нема фото</span>} />
        </button>
      </PhotoViewerProvider>,
    );

    expect(document.querySelectorAll('button button')).toHaveLength(0);
    // Still reachable and announced, via role + tabIndex.
    const thumb = screen.getByRole('button', { name: /Відкрити фото/ });
    expect(thumb.tagName).toBe('SPAN');
    expect(thumb).toHaveAttribute('tabindex', '0');
  });

  it('opens the photo from the keyboard too', () => {
    render(
      <PhotoViewerProvider>
        <Row onRowClick={jest.fn()} />
      </PhotoViewerProvider>,
    );

    fireEvent.keyDown(screen.getByRole('button', { name: /Відкрити фото/ }), { key: 'Enter' });

    expect(screen.getAllByAltText('Опорний ролик').length).toBeGreaterThan(1);
  });
});
