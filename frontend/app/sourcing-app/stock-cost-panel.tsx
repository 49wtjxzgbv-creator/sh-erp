'use client';

import { useState } from 'react';
import { Check, Printer } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { Section, Row } from './inset-list';
import { SegmentButton, SegmentTrack } from './pill-controls';
import { EmptyState } from './empty-state';
import { Thumb } from './thumb';
import { CategoriesIcon, AssemblyIcon, ICON_STROKE } from './icons';
import { getTelegramWebApp } from './telegram-webapp';
import { useStockCost, useSendStockCostPdf } from './use-sourcing-app';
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
  const sendPdf = useSendStockCostPdf();

  /*
   * Printing (2026-12-27 — "зроби можливість друкувати пдф оцінку складу
   * в додатку телеграм так я і є така можливість на сайті").
   *
   * `null` means "everything", exactly as the web report models it — so
   * printing the whole warehouse sends no id list at all rather than
   * enumerating 251 of them over mobile data. A Set only appears once
   * somebody unticks something.
   *
   * `picking` is a MODE rather than permanently-visible checkboxes: this
   * list is read far more often than it is printed, and a checkbox on
   * every row would tax every reading to serve the rarer case. On entry
   * nothing is unticked, so the common "print all of it" path is two
   * taps and still says what it is about to send.
   */
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<Set<string> | null>(null);

  const allIds = (data?.groups ?? []).flatMap((g) => g.items.map((i) => i.productId));
  const chosenCount = selected ? allIds.filter((id) => selected.has(id)).length : allIds.length;

  function toggleProducts(ids: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev ?? allIds);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      // Back to "everything" rather than a Set that happens to hold every
      // id — that is what keeps the request body empty in the common case.
      return next.size === allIds.length ? null : next;
    });
  }

  async function handlePrint() {
    if (chosenCount === 0) return;
    try {
      const result = await sendPdf.mutateAsync({
        groupBy: lens,
        productIds: selected ? allIds.filter((id) => selected.has(id)) : undefined,
      });
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
      setPicking(false);
      setSelected(null);
      /*
       * An alert, not a toast: Telegram puts the file in the CHAT, which
       * is behind the Mini App, so without a sentence saying where it
       * went the tap looks like it did nothing. Says the filename too,
       * because that is what the person will be looking for in the chat.
       */
      getTelegramWebApp()?.showAlert(`PDF надіслано в чат з ботом: ${result.filename}`);
    } catch (err) {
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
      const message = err instanceof Error ? err.message : 'Не вдалося сформувати PDF. Спробуйте ще раз.';
      getTelegramWebApp()?.showAlert(message);
    }
  }

  const header = (
    <div className="flex items-center gap-2 px-3 pb-1 pt-2">
      <SegmentTrack>
        <SegmentButton active={lens === 'group'} onClick={() => setLens('group')}>
          Групи
        </SegmentButton>
        <SegmentButton active={lens === 'supplier'} onClick={() => setLens('supplier')}>
          Постачальники
        </SegmentButton>
      </SegmentTrack>
      <button
        type="button"
        onClick={() => {
          setPicking((v) => !v);
          setSelected(null);
        }}
        aria-pressed={picking}
        className="sa-footnote sa-press flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 font-medium"
        style={{
          background: picking ? 'var(--tg-button)' : 'var(--sa-fill)',
          color: picking ? 'var(--tg-button-text)' : 'var(--sa-ink)',
        }}
      >
        <Printer className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
        {picking ? 'Скасувати' : 'Друк'}
      </button>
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
      {header}
      <div className="px-4 pb-3 pt-1">
        <div className="text-[10px] font-medium uppercase leading-[12px] tracking-[0.06em]" style={{ color: 'var(--tg-hint)' }}>
          Склад за собівартістю
        </div>
        <div className="sa-num text-[28px] font-bold leading-[32px] tabular-nums" style={{ color: 'var(--sa-ink)' }}>
          {eur(data.totalCost)}
        </div>
      </div>

      {picking ? (
        <div className="px-3 pb-3">
          <button
            type="button"
            onClick={handlePrint}
            disabled={sendPdf.isPending || chosenCount === 0}
            className="sa-press flex h-11 w-full items-center justify-center gap-2 rounded-[13px] text-[16px] font-semibold disabled:opacity-60"
            style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)' }}
          >
            {sendPdf.isPending ? (
              'Формуємо PDF…'
            ) : (
              <>
                <Printer className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
                {/* States the scope, so nobody has to count the ticks. */}
                Надіслати PDF · {chosenCount === allIds.length ? 'весь склад' : positions(chosenCount)}
              </>
            )}
          </button>
          <div className="sa-footnote px-1 pt-2" style={{ color: 'var(--tg-hint)' }}>
            Файл прийде в чат із ботом — звідти його можна роздрукувати, зберегти або переслати. Зніміть позначки з того, що не потрібно друкувати.
          </div>
        </div>
      ) : null}

      <Section title={lens === 'supplier' ? 'За постачальниками' : 'За групами'}>
        {data.groups.map((group) => (
          <GroupRow
            key={group.key}
            group={group}
            picking={picking}
            selected={selected}
            onToggle={toggleProducts}
          />
        ))}
      </Section>
    </div>
  );
}

function GroupRow({
  group,
  picking,
  selected,
  onToggle,
}: {
  group: StockCostGroup;
  picking: boolean;
  /** `null` = every product is in. */
  selected: Set<string> | null;
  onToggle: (ids: string[], on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const ids = group.items.map((i) => i.productId);
  const chosen = selected ? ids.filter((id) => selected.has(id)).length : ids.length;

  return (
    <>
      <Row
        onClick={() => setOpen((v) => !v)}
        chevron={false}
        // The whole group in or out in one tap, same as the web report's
        // group checkbox — on a phone that is the control that actually
        // gets used, since untangling 40 rows of метизи by hand is not
        // something anyone does standing in a workshop.
        media={picking ? <Tick checked={chosen > 0} partial={chosen > 0 && chosen < ids.length} onTap={() => onToggle(ids, chosen === 0)} /> : undefined}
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
              media={
                picking ? (
                  <Tick
                    checked={!selected || selected.has(item.productId)}
                    onTap={() => onToggle([item.productId], !(!selected || selected.has(item.productId)))}
                  />
                ) : (
                  <Thumb src={item.photoUrl} alt={item.name} fallback={<AssemblyIcon className="h-6 w-6" aria-hidden />} />
                )
              }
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

/**
 * The checkbox, sized for a thumb and sitting in the row's media slot so
 * it replaces the photo rather than squeezing the name.
 *
 * A span with `role="checkbox"`, not a real `<input>` or `<button>`:
 * `Row` renders itself as a `<button>` when it is clickable, and nesting
 * an interactive element inside one is invalid HTML — WebKit can skip
 * the inner one entirely. Same reason `Thumb` is built this way.
 */
function Tick({ checked, partial = false, onTap }: { checked: boolean; partial?: boolean; onTap: () => void }) {
  const fire = (event: React.MouseEvent | React.KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
    onTap();
  };

  return (
    <span
      role="checkbox"
      aria-checked={partial ? 'mixed' : checked}
      tabIndex={0}
      onClick={fire}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        fire(event);
      }}
      className="flex h-14 w-14 items-center justify-center"
    >
      <span
        className="flex h-[26px] w-[26px] items-center justify-center rounded-full"
        style={{
          background: checked ? 'var(--tg-button)' : 'transparent',
          boxShadow: checked ? 'none' : 'inset 0 0 0 1.5px color-mix(in srgb, var(--tg-text) 25%, transparent)',
          color: 'var(--tg-button-text)',
        }}
      >
        {partial ? (
          <span className="h-[2px] w-3 rounded-full" style={{ background: 'var(--tg-button-text)' }} />
        ) : checked ? (
          <Check className="h-4 w-4" strokeWidth={2.5} aria-hidden />
        ) : null}
      </span>
    </span>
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
