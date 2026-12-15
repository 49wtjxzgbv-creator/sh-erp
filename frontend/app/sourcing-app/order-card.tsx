'use client';

import type { SourcingOrderRow } from './sourcing-app-client';
import { positions } from './plural';

/**
 * One order, built around the date (2026-12-15 — "якось перепиши картку
 * замовлень бо виглядає не гарно і запутано").
 *
 * The first version stacked four pieces of text and a badge into the
 * generic list Row: an eyebrow reading «Планове відвантаження
 * 04.12.2026», then the number, then the client, then the price, then a
 * percentage. Five things competing at the same weight, and the longest
 * string on the card — the eyebrow — was the least important one.
 *
 * This is sorted by ship date, so the date leads: a calendar block on the
 * left gives the eye a single column to run down, the way a diary works.
 * Everything else is subordinate to it — number and price on one line,
 * progress as a bar that is read without being read.
 *
 * The client is gone entirely. Every order in this book is STURTZ now
 * that the TEST rows are filtered out, so printing it on every card cost
 * a line and said nothing.
 */
export function OrderCard({ order }: { order: SourcingOrderRow }) {
  /*
   * Every optional field is read with a LOOSE null check, so a payload
   * that simply lacks it renders as «—» rather than as "undefined%".
   * That is not hypothetical: the frontend ships without downtime while
   * the backend needs a restart, so for the minutes between the two this
   * card can be handed an older response than the one it was written for.
   */
  const date = order.shipDate ? parseIsoDate(order.shipDate) : null;
  const overdue = date !== null && !order.shipped && date.getTime() < startOfToday();

  return (
    <article className="flex items-stretch gap-3 px-3.5 py-3">
      <DateBlock date={date} shipped={order.shipped} overdue={overdue} />

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
        <div className="flex items-start gap-2">
          <span className="sa-headline min-w-0 flex-1 truncate pt-[11px] font-semibold" style={{ color: 'var(--sa-ink)' }}>
            {order.number}
          </span>
          {/*
            Labelled (2026-12-15 — "має бути зрозуміло що там вказана саме
            ціна продажу"). A bare figure on this card sat beside a
            percentage and a day number with nothing to say which of the
            three it was, and "ціна продажу" is not a guess anyone should
            have to make about money. Same caption-over-value shape the
            items screen uses for «на замовлення», so the two read as one
            idea.
          */}
          <span className="flex shrink-0 flex-col items-end gap-px">
            <span className="text-[10px] font-medium uppercase leading-[12px] tracking-[0.04em]" style={{ color: 'var(--tg-hint)' }}>
              Ціна продажу
            </span>
            <span className="sa-num text-[15px] font-semibold leading-[18px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
              {priceLabel(order.salePrice)}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          <ProgressBar value={order.percentComplete} />
          <span className="sa-num w-10 shrink-0 text-right text-[13px] font-semibold tabular-nums" style={{ color: 'var(--tg-hint)' }}>
            {order.percentComplete == null ? '—' : `${order.percentComplete}%`}
          </span>
        </div>

        <p className="sa-footnote" style={{ color: overdue ? 'var(--sa-danger, #e5484d)' : 'var(--tg-hint)' }}>
          {statusLine(order, overdue)}
        </p>
      </div>
    </article>
  );
}

/**
 * The calendar chip. Day large, month beneath — the shape people already
 * read on every phone, so it needs no label saying it is a date.
 *
 * Shipped is a fact and gets ink; a plan is a promise and gets the muted
 * tone; a plan already in the past gets the warning colour, because that
 * is the one case on this screen worth interrupting someone for.
 */
function DateBlock({ date, shipped, overdue }: { date: Date | null; shipped: boolean; overdue: boolean }) {
  const tone = overdue ? 'var(--sa-danger, #e5484d)' : shipped ? 'var(--sa-ink)' : 'var(--sa-ink-muted)';
  return (
    <div
      className="flex h-[52px] w-[52px] shrink-0 flex-col items-center justify-center rounded-[13px]"
      style={{ background: overdue ? 'color-mix(in srgb, var(--sa-danger, #e5484d) 12%, transparent)' : 'var(--sa-fill)' }}
    >
      {date === null ? (
        <span className="sa-footnote" style={{ color: 'var(--tg-hint)' }}>
          —
        </span>
      ) : (
        <>
          <span className="sa-num text-[19px] font-bold leading-[21px] tabular-nums" style={{ color: tone }}>
            {date.getDate()}
          </span>
          <span className="text-[10px] font-medium uppercase leading-[12px] tracking-[0.04em]" style={{ color: tone, opacity: 0.75 }}>
            {MONTHS_SHORT[date.getMonth()]}
          </span>
        </>
      )}
    </div>
  );
}

/** A hairline track, not a chunky bar — it sits under a line of text and must not out-shout it. Full-width green at 100 % is the one moment it earns attention. */
function ProgressBar({ value }: { value: number | null }) {
  const pct = value ?? 0;
  const done = pct >= 100;
  return (
    <span className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-full" style={{ background: 'var(--sa-fill-strong)' }}>
      <span
        className="block h-full rounded-full"
        style={{
          // A sliver at 0 % would read as "a little progress" when the
          // truth is none — so nothing is drawn at all until there is
          // something to draw.
          width: `${pct}%`,
          background: done ? 'var(--sa-success, #30b06a)' : 'var(--sa-ink-muted)',
        }}
      />
    </span>
  );
}

function statusLine(order: SourcingOrderRow, overdue: boolean): string {
  // Spelled out, with the real plural (2026-12-16 — "там є ж місце щоб не
  // скорочувати це слово"). There is: this line is the shortest on the
  // card and had room to spare.
  const count = order.itemCount == null ? '' : `${positions(order.itemCount)} · `;
  if (!order.shipDate) return `${count}дата не вказана`;
  if (order.shipped) return `${count}відвантажено`;
  if (overdue) return `${count}строк минув`;
  return `${count}за планом`;
}

const MONTHS_SHORT = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];

/** Parsed as LOCAL midnight, not UTC — `new Date('2026-12-30')` is UTC midnight, which is the 29th on any timezone behind Greenwich and would show the wrong day. */
function parseIsoDate(iso: string): Date {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function startOfToday(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function priceLabel(salePrice: number | null): string {
  if (salePrice == null) return '—';
  // No decimals: these run to six figures, and "285 746 €" is read at a
  // glance where "285 745,54 €" has to be parsed.
  return `${new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 }).format(salePrice)} €`;
}
