'use client';

import { Languages } from 'lucide-react';
import { ICON_STROKE } from './icons';

/**
 * "перекласти всі" (2026-11-10), extracted 2026-12-08. The Пошук page, the
 * category page and the assembly page each had their own copy of this
 * button with its own ad-hoc progress label; they are now one control, so
 * the busy state and the hit area can't drift between the three.
 *
 * While running it shows done/total rather than a spinner: a bulk translate
 * over 30 names takes a few seconds per batch, and a progress figure is the
 * difference between waiting and wondering.
 */
export function TranslateAllButton({ progress, onClick }: { progress: { done: number; total: number } | null; onClick: () => void }) {
  const busy = Boolean(progress);
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="sa-footnote sa-press flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 font-medium disabled:opacity-60"
      style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}
    >
      <Languages className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
      {progress ? <span className="sa-num">{progress.done}/{progress.total}</span> : 'Переклад'}
    </button>
  );
}
