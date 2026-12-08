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
  title,
  subtitle,
  detail,
  trailing,
  chevron = true,
  onClick,
  className,
}: {
  media?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Extra line under the subtitle — prices, chips, anything richer than text. */
  detail?: React.ReactNode;
  /** Right-aligned content before the chevron (counts, weights, a status pill). */
  trailing?: React.ReactNode;
  chevron?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const content = (
    <>
      {media && <div className="h-12 w-12 shrink-0">{media}</div>}
      <div className="min-w-0 flex-1">
        <div className="sa-subhead truncate font-medium">{title}</div>
        {subtitle && (
          <div className="sa-footnote truncate" style={{ color: 'var(--tg-hint)' }}>
            {subtitle}
          </div>
        )}
        {detail && <div className="mt-1.5">{detail}</div>}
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

/** The rounded tile an icon sits in on a category/supplier row — iOS's own "icon in a coloured square" idiom, tinted from the accent rather than a random palette. */
export function IconTile({ children, tint }: { children: React.ReactNode; tint?: string }) {
  return (
    <span
      className="flex h-12 w-12 items-center justify-center rounded-[11px]"
      style={{
        background: tint ?? 'color-mix(in srgb, var(--tg-link) 14%, transparent)',
        color: tint ? 'var(--tg-text)' : 'var(--tg-link)',
      }}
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
