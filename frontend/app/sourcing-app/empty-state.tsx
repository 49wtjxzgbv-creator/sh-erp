'use client';

import type { LucideIcon } from 'lucide-react';
import { ICON_STROKE } from './icons';

/**
 * The "nothing here" state (2026-12-08). Every screen had its own one-line
 * `<p className="p-6 text-center text-sm">`, which on a phone reads as a
 * page that failed to load rather than a list that is legitimately empty.
 *
 * iOS gives an empty state real vertical presence: a large, very quiet
 * glyph, a short headline, and an optional line of guidance. The point is
 * for it to look deliberate.
 */
export function EmptyState({ icon, text, hint }: { icon?: LucideIcon; text: string; hint?: string }) {
  const Icon = icon;
  return (
    <div className="flex flex-col items-center px-8 py-14 text-center">
      {Icon && (
        <Icon className="mb-3 h-12 w-12" strokeWidth={ICON_STROKE} style={{ color: 'var(--tg-hint)', opacity: 0.35 }} aria-hidden />
      )}
      <p className="sa-headline" style={{ color: 'var(--tg-hint)' }}>
        {text}
      </p>
      {hint && (
        <p className="sa-footnote mt-1.5 max-w-[28ch]" style={{ color: 'var(--tg-hint)', opacity: 0.8 }}>
          {hint}
        </p>
      )}
    </div>
  );
}
