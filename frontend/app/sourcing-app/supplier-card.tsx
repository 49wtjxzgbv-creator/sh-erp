'use client';

import { formatEur } from '@/lib/utils';
import { ChevronRight } from 'lucide-react';
import { ContactLinks } from './contact-links';
import { ICON_STROKE, SupplierIcon } from './icons';
import { IconTile } from './inset-list';
import type { RealSupplier } from './sourcing-app-client';

/** Ukrainian plural for "товар" — 1 товар, 2–4 товари, 5+ товарів. */
function productCountLabel(n: number): string {
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod10 === 1 && mod100 !== 11) return `${n} товар`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} товари`;
  return `${n} товарів`;
}

/**
 * "коли ми натискаємо на якогось то відкривався список товарів які вони
 * постачають" (2026-11-10) — the whole card is a button opening the full
 * product list in `SupplierSheet`; this preview keeps showing just the
 * first 5.
 *
 * Stays a standalone card rather than becoming an inset row (2026-12-08):
 * unlike every other list in the app, each entry here carries a nested
 * preview list of its own, and nesting rows inside rows loses the one
 * hairline grid that makes the pattern readable. It gets the card
 * treatment instead — raised surface, press-scale, generous radius.
 *
 * The card is a DIV wrapping two tappable regions, not one big `<button>`
 * (fixed 2026-12-08, found by actually rendering the page): `ContactLinks`
 * puts a `tel:`/`mailto:` anchor and a copy button inside, and an `<a>` or
 * `<button>` nested in a `<button>` is invalid HTML — React reports it as
 * a hydration error, and the browser's own behaviour for the inner control
 * is undefined. The contact rows now sit OUTSIDE the button, so tapping a
 * phone number dials instead of racing the card's own open handler.
 */
export function SupplierCard({ supplier, onClick }: { supplier: RealSupplier; onClick: () => void }) {
  return (
    <div className="rounded-[var(--sa-radius)] p-3.5" style={{ background: 'var(--sa-surface)' }}>
      <button type="button" onClick={onClick} className="sa-press flex w-full items-center gap-3 text-left">
        <IconTile>
          <SupplierIcon className="h-[22px] w-[22px]" strokeWidth={ICON_STROKE} aria-hidden />
        </IconTile>
        <div className="min-w-0 flex-1">
          <p className="sa-headline truncate">{supplier.name}</p>
          <p className="sa-footnote" style={{ color: 'var(--tg-hint)' }}>
            {productCountLabel(supplier.products.length)}
          </p>
        </div>
        <ChevronRight className="h-4 w-4 shrink-0" strokeWidth={2.25} style={{ color: 'var(--tg-hint)', opacity: 0.55 }} aria-hidden />
      </button>

      <ContactLinks phone={supplier.phone} email={supplier.email} website={null} />

      {supplier.products.length > 0 && (
        <button
          type="button"
          onClick={onClick}
          className="sa-press mt-3 w-full space-y-1 border-t pt-2.5 text-left"
          style={{ borderColor: 'var(--sa-separator)' }}
        >
          {supplier.products.slice(0, 5).map((p) => (
            <span key={p.id} className="sa-footnote flex items-baseline gap-2" style={{ color: 'var(--tg-hint)' }}>
              <span className="sa-num shrink-0">{p.article}</span>
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {p.ourPrice !== null && <span className="sa-num shrink-0" style={{ color: 'var(--tg-text)' }}>{formatEur(p.ourPrice)}</span>}
            </span>
          ))}
          {supplier.products.length > 5 && (
            <span className="sa-footnote block" style={{ color: 'var(--tg-link)' }}>і ще {supplier.products.length - 5}…</span>
          )}
        </button>
      )}
    </div>
  );
}
