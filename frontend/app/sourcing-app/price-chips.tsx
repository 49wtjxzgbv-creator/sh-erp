'use client';

import { formatEur } from '@/lib/utils';
import type { PriceEntry } from './sourcing-app-client';

/**
 * How a price is shown (rewritten 2026-12-08, second design pass — "не
 * достатньо професійно та дорого виглядає").
 *
 * It used to be filled pills with a 🇩🇪/🇺🇦 emoji in each. Both were wrong
 * for the same reason: a coloured sticker beside finely-set type always
 * reads cheap, and a pill is dashboard language. A flag emoji is also a
 * full-colour bitmap from a different design system at a different optical
 * weight than every glyph around it.
 *
 * The replacement is typographic: a tiny wide-tracked uppercase label over
 * the figure itself. The country still reads instantly ("DE"), the figure
 * gets to be the biggest thing, and nothing on screen is decoration.
 *
 * `compact` (inside a list row) shows ONE price — the one that screen is
 * about — because a row that lists every price is a spreadsheet; the full
 * set belongs in the product sheet where there is room to compare.
 */

/**
 * Backend field → the micro-label above the figure. Falls back to the
 * backend's own label for anything unmapped.
 *
 * Deliberately terse: these are set in 10px caps, and "НАША ЦІНА ПРОДАЖУ"
 * at that size is a wall. The label only has to disambiguate the figure
 * under it, and in a list of our own catalogue "ЦІНА" unqualified is ours.
 */
const PRICE_LABEL: Record<string, string> = {
  germanPriceExclVat: 'DE',
  germanPriceInclVat: 'DE з ПДВ',
  localPriceExclVat: 'UA',
  localPriceInclVat: 'UA з ПДВ',
  sellPriceEur: 'Ціна',
};

/** Which figure a list row leads with, best first: our own selling price, else the German benchmark, else whatever exists. */
const COMPACT_PRIORITY = ['sellPriceEur', 'germanPriceExclVat', 'germanPriceInclVat', 'localPriceExclVat', 'localPriceInclVat'];

function label(entry: PriceEntry): string {
  return PRICE_LABEL[entry.field] ?? entry.label;
}

export function PriceChips({ prices, compact = false }: { prices: PriceEntry[]; compact?: boolean }) {
  if (prices.length === 0) {
    return (
      <span className="sa-micro" style={{ opacity: 0.6 }}>
        без ціни
      </span>
    );
  }

  if (compact) {
    const lead = COMPACT_PRIORITY.map((f) => prices.find((p) => p.field === f)).find(Boolean) ?? prices[0];
    return (
      <div className="text-right">
        <div className="sa-micro">{label(lead)}</div>
        <div className="sa-headline sa-num" style={{ color: 'var(--sa-ink)' }}>
          {formatEur(lead.value)}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-x-7 gap-y-3">
      {prices.map((p) => (
        <div key={p.field}>
          <div className="sa-micro">{label(p)}</div>
          <div className="sa-title3 sa-num" style={{ color: 'var(--sa-ink)' }}>
            {formatEur(p.value)}
          </div>
        </div>
      ))}
    </div>
  );
}
