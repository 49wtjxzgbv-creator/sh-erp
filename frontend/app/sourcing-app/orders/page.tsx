'use client';

import Link from 'next/link';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/api-client/types';
import { useSourcingOrders } from '../use-sourcing-app';
import { Section } from '../inset-list';
import { EmptyState } from '../empty-state';
import { OrdersIcon } from '../icons';
import { OrderCard } from '../order-card';

/**
 * «Замовлення» — what ships next, soonest at the top.
 *
 * The list is already filtered and ordered by the backend: finished and
 * cancelled orders are out, the scratch TEST client is out, and the sort
 * key is the EFFECTIVE ship date (the real one where a shipment exists,
 * the plan otherwise). None of that is re-done here — a screen that
 * re-sorts what the API already sorted is a second rule waiting to
 * disagree with the first.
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
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-[84px] rounded-2xl" />
        ))}
      </div>
    );
  }

  const orders = data?.orders ?? [];
  if (orders.length === 0) {
    return <EmptyState icon={OrdersIcon} text="Активних замовлень немає" hint="Виконані та скасовані замовлення сюди не потрапляють." />;
  }

  return (
    <Section title="За датою відвантаження">
      {orders.map((order) => (
        <Link key={order.id} href={`/sourcing-app/orders/${order.id}`} className="sa-press block">
          <OrderCard order={order} />
        </Link>
      ))}
    </Section>
  );
}
