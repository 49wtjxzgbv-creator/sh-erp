'use client';

import Link from 'next/link';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api-client/types';
import { useSourcingOrders } from '../use-sourcing-app';
import { Section, Row } from '../inset-list';
import { EmptyState } from '../empty-state';
import { OrdersIcon } from '../icons';
import type { SourcingOrderRow } from '../sourcing-app-client';

/**
 * «Замовлення» (2026-12-15 — "зроби в веб додатку телеграм вкладку
 * замовлення ... номер замовлення дата відвантаження і ціна продажу
 * замовлення та % виконання").
 *
 * Four facts per row and nothing else. The temptation on a screen like
 * this is to also show the client, the status, the deadline — but there
 * is one client on nearly every order in this book (STURTZ), and a phone
 * row that tries to carry six things carries none of them legibly.
 */
export default function OrdersPage() {
  const { data, isLoading, error } = useSourcingOrders();

  // Orders live behind `customer-orders:read`, unlike the catalogue
  // screens around them. Someone paired to the bot without that key gets
  // a sentence naming what they lack, not a blank screen that reads as
  // breakage.
  if (error instanceof ApiError && error.status === 403) {
    return (
      <EmptyState
        icon={OrdersIcon}
        text="Немає доступу"
        hint="Замовлення клієнтів відкриті тим, хто має право «customer-orders:read». Зверніться до адміністратора."
      />
    );
  }

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[72px] rounded-2xl" />
        ))}
      </div>
    );
  }

  const orders = data?.orders ?? [];
  if (orders.length === 0) {
    return <EmptyState icon={OrdersIcon} text="Замовлень немає" hint="Тут зʼявляться замовлення клієнтів." />;
  }

  return (
    <Section title={`Замовлення · ${orders.length}`}>
      {orders.map((order) => (
        <Link key={order.id} href={`/sourcing-app/orders/${order.id}`} className="block">
          <Row
            eyebrow={shipLabel(order)}
            title={order.number}
            subtitle={order.client}
            detail={priceLabel(order.salePrice)}
            trailing={<ProgressBadge value={order.percentComplete} />}
          />
        </Link>
      ))}
    </Section>
  );
}

/**
 * Says whether the date already happened.
 *
 * Measured on the live book: where both a planned and a real ship date
 * exist they disagree (441835 — planned 04.12, actually shipped 15.12).
 * A bare date would quietly present a plan as a fact.
 */
function shipLabel(order: SourcingOrderRow): string {
  if (!order.shipDate) return 'Дата відвантаження не вказана';
  return `${order.shipped ? 'Відвантажено' : 'Планове відвантаження'} ${formatDate(order.shipDate)}`;
}

/** `YYYY-MM-DD` from the API to the DD.MM.YYYY people here read. Hand-sliced rather than `toLocaleDateString`, which would bend to the phone's locale and show 12/15/2026 on an English handset. */
function formatDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}.${month}.${year}`;
}

function priceLabel(salePrice: number | null): string {
  if (salePrice === null) return 'Ціну не вказано';
  // No decimals: these run to six figures, and "285 746 €" is read at a
  // glance where "285 745,54 €" has to be parsed.
  return `${new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 0 }).format(salePrice)} €`;
}

/**
 * The completion figure, coloured only at the two ends.
 *
 * 100 % earns green and nothing else does — an order that is 95 % done is
 * not nearly-done, it is unfinished, and on the live book that last 5 %
 * was seven units nobody had confirmed. Amber would have made it look
 * like a rounding artefact.
 */
function ProgressBadge({ value }: { value: number | null }) {
  if (value === null) return <span className="sa-footnote" style={{ color: 'var(--tg-hint)' }}>—</span>;
  const done = value >= 100;
  return (
    <span
      className="sa-num rounded-full px-2 py-1 text-[13px] font-semibold tabular-nums"
      style={{
        background: done ? 'color-mix(in srgb, var(--sa-success, #30b06a) 16%, transparent)' : 'var(--sa-fill-strong)',
        color: done ? 'var(--sa-success, #30b06a)' : 'var(--sa-ink)',
      }}
    >
      {value}%
    </span>
  );
}
