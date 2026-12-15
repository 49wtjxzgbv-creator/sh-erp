'use client';

import { use } from 'react';
import Link from 'next/link';
import { Skeleton } from '@/components/ui/skeleton';
import { useSourcingOrder } from '../../use-sourcing-app';
import { Section, Row } from '../../inset-list';
import { EmptyState } from '../../empty-state';
import { Thumb } from '../../thumb';
import { OrdersIcon, AssemblyIcon } from '../../icons';

/**
 * One order's lines (2026-12-15 — "список позицій які в цьому замовленні
 * з фото артикулом і кількістю на це замовлення").
 *
 * Each row opens `/sourcing-app/assemblies/[assemblyId]` — the
 * specification screen that already exists and is by some distance the
 * most-used screen in this app (456 requests in 45 days, against 179 for
 * the catalogue). Building a second parts list here would have meant two
 * screens drifting apart over the same data.
 */
export default function OrderItemsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data, isLoading } = useSourcingOrder(id);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-4">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[76px] rounded-2xl" />
        ))}
      </div>
    );
  }

  if (!data) {
    return <EmptyState icon={OrdersIcon} text="Замовлення не знайдено" />;
  }

  if (data.items.length === 0) {
    return <EmptyState icon={OrdersIcon} text={data.number} hint="У цьому замовленні ще немає жодної позиції." />;
  }

  return (
    <Section title={`${data.number} · ${data.client}`} footer="Натисніть позицію, щоб відкрити її специфікацію.">
      {data.items.map((item) => (
        <Link key={item.id} href={`/sourcing-app/assemblies/${item.assemblyId}`} className="block">
          <Row
            media={<Thumb src={item.photoUrl} alt={item.name} fallback={<AssemblyIcon className="h-6 w-6" aria-hidden />} />}
            eyebrow={item.article ?? 'без артикула'}
            title={item.name}
            subtitle={item.componentCount > 0 ? `${item.componentCount} поз. у специфікації` : 'специфікація порожня'}
            trailing={
              <span className="sa-num text-[17px] font-semibold tabular-nums" style={{ color: 'var(--sa-ink)' }}>
                {/* The quantity THIS order needs — the number people came to this screen for, so it gets the weight. */}
                {formatQty(item.qty)}
              </span>
            }
          />
        </Link>
      ))}
    </Section>
  );
}

/** Quantities are Decimal(14,3) — whole units print clean, fractions keep only the digits they need. */
function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(Number(qty.toFixed(3)));
}
