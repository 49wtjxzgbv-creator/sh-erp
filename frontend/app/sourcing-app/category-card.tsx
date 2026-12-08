'use client';

import { ICON_STROKE, categoryIcon } from './icons';
import { Row, IconTile } from './inset-list';
import type { SourcingCategorySummary } from './sourcing-app-client';

/**
 * One category, as an iOS inset-list row (2026-12-08). Was a standalone
 * `rounded-xl` card per category, which at ten categories produced ten
 * floating cards with ten gaps — visually busy, and nothing like how iOS
 * presents a list of destinations. Now they stack into a single grouped
 * card with hairlines, and the icon sits in an accent-tinted tile.
 *
 * Icons: see icons.tsx's own header for why these stopped being emoji.
 */
export function CategoryCard({ category, onClick }: { category: SourcingCategorySummary; onClick: () => void }) {
  const Icon = categoryIcon(category.code);
  return (
    <Row
      onClick={onClick}
      media={
        <IconTile>
          <Icon className="h-[22px] w-[22px]" strokeWidth={ICON_STROKE} aria-hidden />
        </IconTile>
      }
      title={category.name}
      trailing={
        <span className="sa-subhead sa-num" style={{ color: 'var(--tg-hint)' }}>
          {category.productCount}
        </span>
      }
    />
  );
}
