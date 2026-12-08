'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Page back/forward under a long list (2026-12-08). Replaces two
 * `⬅️ Попередні` / `Наступні ➡️` outline buttons duplicated across the
 * category and assembly screens.
 *
 * The page indicator in the middle is new and is the point: before, the
 * only way to tell which page you were on was that "Попередні" had
 * appeared. "2 / 5" costs nothing and answers it.
 */
export function Pager({
  page,
  hasMore,
  total,
  pageSize,
  onChange,
}: {
  page: number;
  hasMore: boolean;
  total: number;
  pageSize: number;
  onChange: (next: number) => void;
}) {
  if (page === 0 && !hasMore) return null;
  const pageCount = Math.max(1, Math.ceil(total / Math.max(pageSize, 1)));

  return (
    <div className="flex items-center justify-center gap-2 px-3 py-4">
      <PagerButton disabled={page === 0} onClick={() => onChange(page - 1)} label="Попередні">
        <ChevronLeft className="h-4 w-4" strokeWidth={2.25} aria-hidden />
      </PagerButton>
      <span className="sa-footnote sa-num min-w-[4.5rem] text-center" style={{ color: 'var(--tg-hint)' }}>
        {page + 1} / {pageCount}
      </span>
      <PagerButton disabled={!hasMore} onClick={() => onChange(page + 1)} label="Наступні">
        <ChevronRight className="h-4 w-4" strokeWidth={2.25} aria-hidden />
      </PagerButton>
    </div>
  );
}

function PagerButton({
  disabled,
  onClick,
  label,
  children,
}: {
  disabled: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      className="sa-press flex h-9 w-12 items-center justify-center rounded-full disabled:opacity-35"
      style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}
    >
      {children}
    </button>
  );
}
