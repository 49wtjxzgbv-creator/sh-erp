'use client';

import { formatEur } from '@/lib/utils';
import type { PriceEntry } from './sourcing-app-client';

/**
 * Same 🇩🇪/🇺🇦/💰 icon language the chat bot already uses
 * (sourcing-shared.ts on the backend) — kept visually consistent between
 * the two surfaces.
 *
 * 2026-12-08: the flags stay (they carry WHICH country's price a figure is,
 * which no line icon says at this size — see icons.tsx), but 💰 for "our
 * sale price" does not: it was the one chip whose emoji meant nothing the
 * label didn't already say. Our own price now reads as the accent-tinted
 * chip instead, which is also the right emphasis — it is the number this
 * company sells at.
 *
 * Figures use tabular numerals so a column of chips down a list lines up.
 */
const OUR_PRICE_FIELD = 'sellPriceEur';

export function PriceChips({ prices, compact = false }: { prices: PriceEntry[]; compact?: boolean }) {
  if (prices.length === 0) {
    return (
      <span className="sa-caption" style={{ color: 'var(--tg-hint)' }}>
        немає цін
      </span>
    );
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {prices.map((p) => {
        const ours = p.field === OUR_PRICE_FIELD;
        return (
          <span
            key={p.field}
            className={`inline-flex items-center gap-1 rounded-full font-medium ${compact ? 'sa-caption px-2 py-[3px]' : 'sa-footnote px-2.5 py-1'}`}
            style={
              ours
                ? { background: 'color-mix(in srgb, var(--tg-link) 14%, transparent)', color: 'var(--tg-link)' }
                : { background: 'var(--sa-fill)', color: 'var(--tg-text)' }
            }
          >
            {!ours && <span aria-hidden>{p.icon}</span>}
            {!compact && <span style={ours ? undefined : { color: 'var(--tg-hint)' }}>{p.label}</span>}
            <span className="sa-num">{formatEur(p.value)}</span>
          </span>
        );
      })}
    </div>
  );
}
