'use client';

import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * iOS grouped-inset list primitives (2026-12-08 — "преміальним та у стилі
 * епл"). Before this, every screen hand-rolled its own card: a `rounded-xl`
 * with its own padding and its own `border-b`, which is why the app read as
 * a collection of web lists rather than one app — the spacing and the
 * hairlines never quite matched between screens.
 *
 * The visual rules live in ios-design.css (`.sa-group`, `.sa-row`); these
 * components exist so a screen expresses STRUCTURE — "a titled section
 * containing rows" — and cannot accidentally invent a fourth row height.
 */

/** A titled group of rows. The title is optional: some sections read better unlabelled, and an empty uppercase line is worse than none. */
export function Section({
  title,
  footer,
  children,
  className,
}: {
  title?: string;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('px-3', className)}>
      {title && <h2 className="sa-section-title">{title}</h2>}
      <div className="sa-group">{children}</div>
      {footer && (
        <p className="sa-footnote px-4 pt-2" style={{ color: 'var(--tg-hint)' }}>
          {footer}
        </p>
      )}
    </section>
  );
}

/**
 * One tappable row. `media` is the leading 48px slot (thumbnail or icon
 * tile) — passing it also shifts this row's hairline to start after it, so
 * the separator aligns with the text the way iOS does.
 */
export function Row({
  media,
  eyebrow,
  title,
  subtitle,
  detail,
  trailing,
  chevron = true,
  wrapTitle = false,
  onClick,
  className,
}: {
  media?: React.ReactNode;
  /** A quiet micro-label above the title — an article number, a code. Labels the row without competing with its name. */
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Extra line under the subtitle — prices, chips, anything richer than text. */
  detail?: React.ReactNode;
  /** Right-aligned content before the chevron (counts, weights, a status pill). */
  trailing?: React.ReactNode;
  chevron?: boolean;
  /**
   * Let a long title run onto as many lines as it needs instead of
   * ending in an ellipsis (2026-12-16 — "хай назва теж буде повністю").
   *
   * Opt-IN, because the two are genuinely different lists. A catalogue of
   * 800 products is scanned, and a uniform row height is what makes
   * scanning possible; an order has three or eleven lines and every one
   * of them is read.
   */
  wrapTitle?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const content = (
    <>
      {media && <div className="h-14 w-14 shrink-0">{media}</div>}
      <div className="min-w-0 flex-1">
        {eyebrow && <div className="sa-micro truncate">{eyebrow}</div>}
        <div className={cn('text-[16px] font-semibold leading-[21px] tracking-[-0.2px]', wrapTitle ? 'break-words' : 'truncate')}>
          {title}
        </div>
        {subtitle && (
          <div className="sa-footnote mt-0.5 truncate" style={{ color: 'var(--tg-hint)' }}>
            {subtitle}
          </div>
        )}
        {detail && <div className="mt-2">{detail}</div>}
      </div>
      {trailing && <div className="shrink-0 text-right">{trailing}</div>}
      {chevron && onClick && (
        <ChevronRight className="h-4 w-4 shrink-0" strokeWidth={2.25} style={{ color: 'var(--tg-hint)', opacity: 0.55 }} aria-hidden />
      )}
    </>
  );

  if (!onClick) {
    return <div className={cn('sa-row-static', media && 'sa-row--media', className)}>{content}</div>;
  }

  return (
    <button type="button" onClick={onClick} className={cn('sa-row', media && 'sa-row--media', className)}>
      {content}
    </button>
  );
}

/**
 * The rounded tile an icon sits in on a category/supplier row.
 *
 * Monochrome since the 2026-12-08 second pass. Ten accent-blue tinted
 * tiles down the Категорії screen made the accent the loudest thing on a
 * screen where nothing was being emphasised — and an accent spent on
 * everything emphasises nothing. The tiles are now neutral; colour is left
 * for photographs and status.
 */
export function IconTile({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="flex h-14 w-14 items-center justify-center rounded-[13px]"
      style={{ background: 'var(--sa-fill)', color: 'var(--sa-ink-muted)' }}
    >
      {children}
    </span>
  );
}

/**
 * A form row: label on the left, borderless field filling the rest
 * (2026-12-08). This is iOS's own form idiom, and the reason to use it is
 * density — `AddCandidateSheet` was eight stacked label-above-input pairs,
 * which on a phone is a column of boxes taller than the screen for what is
 * really one short form. As rows in one grouped card it fits, and the
 * labels line up.
 *
 * The field is passed in rather than rendered here so the same row works
 * for an input, a select, or a read-only value.
 */
export function FieldRow({ label, htmlFor, children }: { label: React.ReactNode; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div className="sa-row-static">
      <label htmlFor={htmlFor} className="sa-subhead w-[7.5rem] shrink-0" style={{ color: 'var(--tg-hint)' }}>
        {label}
      </label>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** The borderless input used inside a `FieldRow` — the card already provides the surface, so a second border would box a box. */
export const FIELD_INPUT_CLASS = 'sa-subhead w-full bg-transparent text-right outline-none placeholder:opacity-60';
