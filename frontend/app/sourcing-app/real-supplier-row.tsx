'use client';

import { useState } from 'react';
import { Pencil, Clock, TrendingDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatEur } from '@/lib/utils';
import { ICON_STROKE, SupplierIcon } from './icons';
import { getTelegramWebApp } from './telegram-webapp';
import { useCreatePriceProposal } from './use-sourcing-app';
import type { RealSupplierPrice } from './sourcing-app-client';

/**
 * "правка ціни щоб було тільки через підтвердження в основній erp"
 * (2026-11-10) — the ✏️ button only ever submits a PROPOSAL; the real
 * `ProductSupplier.price` never changes until someone confirms it in the
 * main ERP (`PriceProposalsService#approve`). `productId` is this
 * product's own id, needed since the proposal is keyed on
 * (productId, supplierId), not just the supplier.
 */
/** `((benchmark - ourPrice) / benchmark) * 100` — positive = potential margin if sold at the benchmark price, negative = we're already paying the supplier MORE than that benchmark. Null when either side is missing/non-positive. */
function marginVsBenchmark(ourPrice: number | null, benchmark: number | null | undefined): number | null {
  if (ourPrice === null || benchmark === null || benchmark === undefined || benchmark <= 0) return null;
  return ((benchmark - ourPrice) / benchmark) * 100;
}

function GermanMarginLine({ label, percent }: { label: string; percent: number | null }) {
  if (percent === null) return null;
  const rounded = Math.round(percent);
  return (
    <p className="sa-footnote" style={{ color: rounded >= 0 ? 'var(--tg-hint)' : '#FF3B30' }}>
      <span aria-hidden>🇩🇪</span> {label}: <span className="sa-num">{rounded >= 0 ? `маржа ${rounded}%` : `дорожче на ${Math.abs(rounded)}%`}</span>
    </p>
  );
}

export function RealSupplierRow({
  productId,
  supplier,
  canPropose,
  cheapestOurPrice,
  germanPriceExclVat,
  germanPriceInclVat,
}: {
  productId: string;
  supplier: RealSupplierPrice;
  canPropose: boolean;
  /** Lowest `ourPrice` among ALL real suppliers of this product — only passed when there are 2+ to compare, so one lone supplier never gets a meaningless "найдешевша" badge. "потрібен... аналізатор по цінах... відсоткове співвідношення" (2026-11-25). */
  cheapestOurPrice?: number | null;
  /** "має бути порівняння цін німецька з пдв без пдв ціна постачальника... кожен постачальник окремо" (2026-11-25) — Product.germanPriceExclVat/InclVat, this product's OWN German-market benchmark, compared against THIS supplier's own ourPrice (not an aggregate across suppliers). */
  germanPriceExclVat?: number | null;
  germanPriceInclVat?: number | null;
}) {
  const [proposing, setProposing] = useState(false);
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const createProposal = useCreatePriceProposal();

  async function submit() {
    const proposedPriceEur = Number(price);
    if (!Number.isFinite(proposedPriceEur) || proposedPriceEur <= 0) return;
    try {
      await createProposal.mutateAsync({ productId, supplierId: supplier.id, proposedPriceEur, note: note.trim() || undefined });
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
      setProposing(false);
      setPrice('');
      setNote('');
    } catch {
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
      getTelegramWebApp()?.showAlert('Не вдалося надіслати пропозицію ціни. Спробуйте ще раз.');
    }
  }

  return (
    <div className="rounded-[var(--sa-radius)] p-3" style={{ background: 'var(--sa-surface)' }}>
      <div className="flex items-center justify-between gap-2">
        <p className="sa-subhead flex min-w-0 items-center gap-2 font-semibold">
          <SupplierIcon className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} style={{ color: 'var(--tg-hint)' }} aria-hidden />
          <span className="truncate">{supplier.name}</span>
        </p>
        {canPropose && !proposing && !supplier.pendingProposal && (
          <button
            type="button"
            onClick={() => setProposing(true)}
            className="sa-press flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}
            aria-label="Запропонувати ціну"
          >
            <Pencil className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
          </button>
        )}
      </div>

      {/* The two prices are what this row exists for, so they are set at
          body size in tabular figures rather than as 12px grey metadata
          below the name (2026-12-08). */}
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
        {supplier.ourPrice !== null && (
          <span className="sa-body">
            <span className="sa-footnote mr-1" style={{ color: 'var(--tg-hint)' }}>наша</span>
            <span className="sa-num font-semibold">{formatEur(supplier.ourPrice)}</span>
          </span>
        )}
        {supplier.supplierOfferedPrice !== null && (
          <span className="sa-subhead">
            <span className="sa-footnote mr-1" style={{ color: 'var(--tg-hint)' }}>постачальник</span>
            <span className="sa-num">{formatEur(supplier.supplierOfferedPrice)}</span>
          </span>
        )}
      </div>

      {supplier.ourPrice !== null && cheapestOurPrice !== null && cheapestOurPrice !== undefined && (
        supplier.ourPrice <= cheapestOurPrice ? (
          <p className="sa-footnote mt-1 flex items-center gap-1 font-semibold" style={{ color: '#34C759' }}>
            <TrendingDown className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
            найдешевша
          </p>
        ) : (
          <p className="sa-footnote mt-1 font-semibold" style={{ color: '#FF9500' }}>
            <span className="sa-num">+{Math.round(((supplier.ourPrice - cheapestOurPrice) / cheapestOurPrice) * 100)}%</span> від найдешевшої
          </p>
        )
      )}

      <div className="mt-0.5">
        <GermanMarginLine label="без ПДВ" percent={marginVsBenchmark(supplier.ourPrice, germanPriceExclVat)} />
        <GermanMarginLine label="з ПДВ" percent={marginVsBenchmark(supplier.ourPrice, germanPriceInclVat)} />
      </div>

      {supplier.pendingProposal && (
        <p className="sa-footnote mt-2 flex items-start gap-1.5 rounded-[10px] p-2" style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}>
          <Clock className="mt-[2px] h-3.5 w-3.5 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
          <span>
            Запропоновано <span className="sa-num font-semibold">{formatEur(supplier.pendingProposal.proposedPriceEur)}</span> — очікує підтвердження в ERP
            {supplier.pendingProposal.note && ` (${supplier.pendingProposal.note})`}
          </span>
        </p>
      )}

      {proposing && (
        <div className="mt-2 space-y-1.5">
          <Input
            autoFocus
            type="number"
            step="0.01"
            min="0"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="Нова ціна, €"
          />
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Нотатка (необов'язково)" />
          <div className="flex gap-2">
            <Button size="sm" onClick={submit} loading={createProposal.isPending}>Надіслати</Button>
            <Button size="sm" variant="outline" onClick={() => setProposing(false)}>Скасувати</Button>
          </div>
        </div>
      )}
    </div>
  );
}
