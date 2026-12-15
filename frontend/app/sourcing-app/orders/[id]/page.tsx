'use client';

import { use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useSourcingOrder } from '../../use-sourcing-app';
import { Section, Row } from '../../inset-list';
import { EmptyState } from '../../empty-state';
import { Thumb } from '../../thumb';
import { OrdersIcon, AssemblyIcon } from '../../icons';
import { useTelegramBackButton } from '../../use-telegram-back-button';
import { useScreenTitle } from '../../screen-title';
import { usePhotoTapHandler } from '../../photo-viewer';
import type { SourcingOrderItem } from '../../sourcing-app-client';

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
  const router = useRouter();
  const { data, isLoading } = useSourcingOrder(id);

  /*
   * Telegram's own arrow, top-left, outside the page (2026-12-15 — "коли
   * ми відкриваємо замовлення нема стрілки повернутися назад").
   *
   * Every other drill-down here already did this; this screen shipped
   * without it, and because the hook also HIDES the arrow on unmount,
   * its absence was felt one level deeper too: open a spec from an order,
   * come back, and the arrow was gone.
   */
  useTelegramBackButton(() => router.back());
  useScreenTitle(data?.number);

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
    <Section
      title={`${data.number} · ${data.client}`}
      footer="Натисніть фото, щоб роздивитись виріб, або рядок — щоб відкрити специфікацію."
    >
      {data.items.map((item) => (
        <OrderItemRow key={item.id} item={item} />
      ))}
    </Section>
  );
}

/**
 * A component of its own purely so the photo can have a hook — the tap
 * handler is per-item, and hooks cannot live inside a `.map()`.
 */
function OrderItemRow({ item }: { item: SourcingOrderItem }) {
  // Tapping the picture opens the picture (2026-12-15); tapping anywhere
  // else in the row still opens the specification.
  const openPhoto = usePhotoTapHandler(item.photoUrl, item.name);

  return (
    <Link href={`/sourcing-app/assemblies/${item.assemblyId}`} className="block">
      <Row
        media={<Thumb src={item.photoUrl} alt={item.name} onTap={openPhoto} fallback={<AssemblyIcon className="h-6 w-6" aria-hidden />} />}
        eyebrow={item.article ?? 'без артикула'}
        title={item.name}
        subtitle={item.componentCount > 0 ? `${item.componentCount} поз. у специфікації` : 'специфікація порожня'}
        trailing={
          /*
           * Labelled, not bare (2026-12-15 — "там просто цифра біля
           * виробу має бути зрозуміло що то кількість до замовлення").
           *
           * A naked number on this row had two others to be confused
           * with: the article above it and the «12 поз. у специфікації»
           * beside it. Assemblies carry no unit of their own in the
           * schema — every cost on them is `…PerUnit` — so «шт» is the
           * right word and not a guess.
           */
          <span className="flex flex-col items-end gap-px">
            <span className="sa-num text-[17px] font-semibold leading-[20px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
              {formatQty(item.qty)} шт
            </span>
            <span className="text-[10px] font-medium uppercase leading-[12px] tracking-[0.04em]" style={{ color: 'var(--tg-hint)' }}>
              на замовлення
            </span>
          </span>
        }
      />
    </Link>
  );
}

/** Quantities are Decimal(14,3) — whole units print clean, fractions keep only the digits they need. */
function formatQty(qty: number): string {
  return Number.isInteger(qty) ? String(qty) : String(Number(qty.toFixed(3)));
}
