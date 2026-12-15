/** @jest-environment jsdom */
import { render, screen, fireEvent } from '@testing-library/react';
import { PhotoViewerProvider, usePhotoTapHandler } from './photo-viewer';
import { Thumb } from './thumb';

jest.mock('./telegram-webapp', () => ({ getTelegramWebApp: () => null }));

/**
 * "Щоб можна ... було відкривати фото виробу у списку не відкриваючи
 * його склад специфікацію" (2026-12-15). The thumbnail lives inside a
 * row that is itself a link, so the whole feature rests on the tap NOT
 * reaching the thing around it.
 */
describe('tapping a thumbnail in a list', () => {
  function Row({ onRowClick, src = 'https://example.test/a.jpg' }: { onRowClick: () => void; src?: string | null }) {
    const onTap = usePhotoTapHandler(src, 'Опорний ролик');
    return (
      <a href="/spec" onClick={onRowClick}>
        <Thumb src={src} alt="Опорний ролик" onTap={onTap} fallback={<span>нема фото</span>} />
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
});
