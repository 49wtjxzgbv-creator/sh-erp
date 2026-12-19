'use client';

import { useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { Section, Row } from './inset-list';
import { SegmentButton, SegmentTrack } from './pill-controls';
import { EmptyState } from './empty-state';
import { Thumb } from './thumb';
import { CategoriesIcon, AssemblyIcon } from './icons';
import { useStockCost } from './use-sourcing-app';
import type { StockCostGroup } from './sourcing-app-client';

/**
 * The warehouse at cost, on a phone (2026-12-19 — "додай також
 * можливість відображати у вебдодатку телеграм собівартість складу з
 * списком").
 *
 * Groups first and collapsed, because the question on a phone is "what
 * is it worth and where does it sit" — the item list is what you open
 * when one of those numbers looks wrong. The total leads, since that is
 * the figure somebody opens this for.
 */
type Lens = 'group' | 'supplier';

export function StockCostPanel() {
  const [lens, setLens] = useState<Lens>('group');
  const { data, isLoading } = useStockCost(true, lens);

  const segments = (
    <div className="px-3 pb-1 pt-2">
      <SegmentTrack>
        <SegmentButton active={lens === 'group'} onClick={() => setLens('group')}>
          Групи
        </SegmentButton>
        <SegmentButton active={lens === 'supplier'} onClick={() => setLens('supplier')}>
          Постачальники
        </SegmentButton>
      </SegmentTrack>
    </div>
  );

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[52px] rounded-2xl" />
        ))}
      </div>
    );
  }

  if (!data || data.groups.length === 0) {
    return <EmptyState icon={CategoriesIcon} text="Склад порожній" hint="Немає позицій із залишком." />;
  }

  return (
    <div className="pb-4">
      {segments}
      <div className="px-4 pb-3 pt-1">
        <div className="text-[10px] font-medium uppercase leading-[12px] tracking-[0.06em]" style={{ color: 'var(--tg-hint)' }}>
          Склад за собівартістю
        </div>
        <div className="sa-num text-[28px] font-bold leading-[32px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
          {eur(data.totalCost)}
        </div>
      </div>

      <Section title={lens === 'supplier' ? 'За постачальниками' : 'За групами'}>
        {data.groups.map((group) => (
          <GroupRow key={group.key} group={group} />
        ))}
      </Section>
    </div>
  );
}

function GroupRow({ group }: { group: StockCostGroup }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Row
        onClick={() => setOpen((v) => !v)}
        chevron={false}
        title={group.name}
        subtitle={
          group.missingPriceCount > 0
            ? `${positions(group.itemCount)} · без ціни: ${group.missingPriceCount}`
            : positions(group.itemCount)
        }
        trailing={
          <span className="sa-num text-[17px] font-semibold leading-[20px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
            {eur(group.totalCost)}
          </span>
        }
      />
      {open
        ? group.items.map((item) => (
            <Row
              key={item.productId}
              chevron={false}
              media={<Thumb src={item.photoUrl} alt={item.name} fallback={<AssemblyIcon className="h-6 w-6" aria-hidden />} />}
              eyebrow={item.article}
              title={item.name}
              subtitle={`${qty(item.qty)}${item.unit ? ` ${item.unit}` : ''} × ${item.missingPrice ? 'немає ціни' : eur(item.unitCost)}`}
              trailing={
                <span className="sa-num text-[15px] font-semibold leading-[18px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
                  {eur(item.cost)}
                </span>
              }
            />
          ))
        : null}
    </>
  );
}

/** To the cent (2026-12-19 — "щоб ціни писало також євроценти"): a unit cost of 0,11 € rounded to «0 €» read as free. */
function eur(n: number): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
}

function qty(n: number): string {
  return new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 3 }).format(n);
}

/** 1 позиція / 3 позиції / 12 позицій. */
function positions(n: number): string {
  const lastTwo = n % 100;
  const last = n % 10;
  if (lastTwo >= 11 && lastTwo <= 14) return `${n} позицій`;
  if (last === 1) return `${n} позиція`;
  if (last >= 2 && last <= 4) return `${n} позиції`;
  return `${n} позицій`;
}
