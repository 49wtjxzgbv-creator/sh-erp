'use client';

/**
 * Shared "active pill" building blocks (2026-11-11) — `ProductFilterChips`,
 * the Постачальники page's Наші/Можливі segment + region chips, and the
 * home page's Категорії/Виробами segment each used to reimplement the same
 * active/inactive pill styling separately, risking the three drifting
 * apart on any future tweak. One definition, reused everywhere.
 *
 * 2026-12-08: `SegmentButton` became a real iOS segmented control. It used
 * to paint the selected half in the full accent colour, which at
 * half-screen width is a slab of solid blue — the loudest thing on the
 * screen, for a control that merely says which list you are looking at.
 * iOS instead sinks the whole control into a grey track and lifts the
 * selected segment out of it on a white thumb: the selection reads from
 * elevation, and the accent stays reserved for things you can act on.
 */
export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="sa-press sa-footnote shrink-0 rounded-full px-3 py-1.5 font-medium"
      style={
        // Ink fill, not the accent: a selected filter is a state, and
        // states should not shout louder than the content they filter.
        active
          ? { background: 'var(--sa-ink)', color: 'var(--tg-bg)' }
          : { background: 'var(--sa-fill)', color: 'var(--sa-ink-muted)' }
      }
    >
      {children}
    </button>
  );
}

/** The grey track the segments sit in. Wrap `SegmentButton`s in this. */
export function SegmentTrack({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-0.5 rounded-[10px] p-0.5" style={{ background: 'var(--sa-fill)' }}>
      {children}
    </div>
  );
}

export function SegmentButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="sa-subhead flex flex-1 items-center justify-center gap-1.5 rounded-[8px] py-1.5 font-medium transition-[background-color,box-shadow,opacity] duration-150"
      style={
        active
          ? {
              background: 'var(--sa-surface)',
              color: 'var(--tg-text)',
              // The one shadow in the whole app: it is what makes the
              // selected segment read as lifted out of the track.
              boxShadow: '0 1px 3px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.04)',
            }
          : { color: 'var(--tg-hint)' }
      }
    >
      {children}
    </button>
  );
}
