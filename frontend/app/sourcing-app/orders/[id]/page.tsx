'use client';

import { use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useSourcingOrder } from '../../use-sourcing-app';
import { Section, Row } from '../../inset-list';
import { EmptyState } from '../../empty-state';
import { Thumb } from '../../thumb';
import { OrderCard } from '../../order-card';
import { positions } from '../../plural';
import { OrdersIcon, AssemblyIcon } from '../../icons';
import { useTelegramBackButton } from '../../use-telegram-back-button';
import { navigateBack } from '../../scroll-restoration';
import { useScreenTitle } from '../../screen-title';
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
  useTelegramBackButton(() => navigateBack(router));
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

  /*
   * The order first, its вироби second (2026-12-16 — "коли відкриваємо
   * замовлення щоб було зрозуміло що ці вироби входять до замовлення").
   *
   * The complaint was about context, not about the rows: these assemblies
   * are drawn exactly like the catalogue's, so the screen read as a list
   * of products that happened to be somewhere. All it said about the
   * order was «ЗАМ-2026-0005 · STURTZ» in a 11px uppercase label — a
   * number, not a statement that the list below belongs to it.
   *
   * So the summary is now a real header, and it is the SAME `OrderCard`
   * component that was tapped to get here, with the same date block, the
   * same «Ціна продажу» and the same progress bar. Repeating the card
   * someone just pressed is the clearest possible way to say "you are
   * inside this one" — and the section title under it names the
   * relationship in words rather than leaving it to be inferred.
   */
  return (
    <div className="flex flex-col gap-4">
      <Section title={`Замовлення · ${data.client}`}>
        {/* Not wrapped in a Link — this IS the order, there is nowhere to go. */}
        <OrderCard order={data} />
      </Section>

      <Section
        // No count here: the card directly above already ends «3 поз. ·
        // строк минув», and the same figure twice within 40 vertical
        // pixels is the kind of clutter that got this screen's card
        // redesigned in the first place ("виглядає не гарно і запутано").
        title="Вироби в цьому замовленні"
        footer="Натисніть фото, щоб роздивитись виріб, або рядок — щоб відкрити специфікацію."
      >
        {data.items.map((item) => (
          <OrderItemRow key={item.id} item={item} />
        ))}
      </Section>
    </div>
  );
}

/**
 * Kept as its own component for readability; the photo tap now lives
 * inside `Thumb` itself, so no hook is needed here.
 */
function OrderItemRow({ item }: { item: SourcingOrderItem }) {
  return (
    <Link href={`/sourcing-app/assemblies/${item.assemblyId}`} className="block">
      <Row
        media={<Thumb src={item.photoUrl} alt={item.name} fallback={<AssemblyIcon className="h-6 w-6" aria-hidden />} />}
        eyebrow={item.article ?? 'без артикула'}
        title={item.name}
        /*
         * «12 позицій», not «12 поз. у специфікації» (2026-12-16 — "не
         * скорочувати це слово").
         *
         * The word is written out and the PHRASE is what gives way
         * instead. Measured at 390px: this row already spends 56px on the
         * thumbnail and ~90px on the quantity column, and the full
         * sentence truncated to «12 позицій у специфіка…». Dropping «у
         * специфікації» costs nothing — the row opens the specification,
         * so the words only repeated where the tap goes.
         */
        subtitle={item.componentCount > 0 ? positions(item.componentCount) : 'специфікація порожня'}
        trailing={
          /*
           * Labelled, not bare (2026-12-15 — "там просто цифра біля
           * виробу має бути зрозуміло що то кількість до замовлення").
           *
           * A naked number on this row had two others to be confused
           * with: the article above it and the «12 позицій у специфікації»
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
