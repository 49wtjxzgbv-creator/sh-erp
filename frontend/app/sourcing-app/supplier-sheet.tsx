'use client';

import { useState } from 'react';
import { MobileSheet } from './mobile-sheet';
import { ContactLinks } from './contact-links';
import { NoteEditor } from './note-editor';
import { Pencil, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatEur } from '@/lib/utils';
import { Thumb } from './thumb';
import { ICON_STROKE, ProductIcon } from './icons';
import { getTelegramWebApp } from './telegram-webapp';
import { useCreatePriceProposal } from './use-sourcing-app';
import type { RealSupplier } from './sourcing-app-client';

/**
 * "у вкладці постачальники наші потрібно щоб коли ми натискаємо на якогось
 * то відкривався список товарів які вони постачають" (2026-11-10) —
 * `SupplierCard` on the list only ever showed the first 5 products as a
 * preview; this is the full, untruncated list, each row opening the real
 * `ProductSheet` (via `onOpenProduct`) for full detail/photos/documents.
 */
export function SupplierSheet({
  supplier,
  onClose,
  onOpenProduct,
  canPropose,
}: {
  supplier: RealSupplier | null;
  onClose: () => void;
  onOpenProduct: (productId: string) => void;
  canPropose: boolean;
}) {
  return (
    <MobileSheet open={Boolean(supplier)} onOpenChange={(open) => !open && onClose()} title={supplier ? supplier.name : 'Постачальник'}>
      {supplier && (
        <div className="space-y-4">
          <div className="px-4">
            <ContactLinks phone={supplier.phone} email={supplier.email} website={null} />
            <div className="mt-3">
              <NoteEditor entityType="Supplier" entityId={supplier.id} note={supplier.note} />
            </div>
          </div>

          <div>
            <h2 className="sa-section-title">Постачає {supplier.products.length}</h2>
            <div className="space-y-2 px-3">
              {supplier.products.map((p) => (
                <SupplierProductRow key={p.id} supplierId={supplier.id} product={p} canPropose={canPropose} onOpenProduct={onOpenProduct} />
              ))}
            </div>
          </div>
        </div>
      )}
    </MobileSheet>
  );
}

/**
 * "правка ціни щоб було тільки через підтвердження в основній erp"
 * (2026-11-10) — `ProductSheet`'s own `RealSupplierRow` already let an
 * admin propose a price from the product's side; this is the same
 * capability from the SUPPLIER's side (2026-11-11 — browsing a supplier's
 * product list used to be a dead end for that, forcing an extra hop
 * through the product's own card just to propose a price). A plain
 * `<button>` can't nest the price-propose form's own inputs/buttons, so
 * the navigate-to-product affordance and the propose-price affordance are
 * two separate controls sharing one row, not one button wrapping both.
 */
function SupplierProductRow({
  supplierId,
  product,
  canPropose,
  onOpenProduct,
}: {
  supplierId: string;
  product: RealSupplier['products'][number];
  canPropose: boolean;
  onOpenProduct: (productId: string) => void;
}) {
  const [proposing, setProposing] = useState(false);
  const [price, setPrice] = useState('');
  const [note, setNote] = useState('');
  const createProposal = useCreatePriceProposal();

  async function submit() {
    const proposedPriceEur = Number(price);
    if (!Number.isFinite(proposedPriceEur) || proposedPriceEur <= 0) return;
    try {
      await createProposal.mutateAsync({ productId: product.id, supplierId, proposedPriceEur, note: note.trim() || undefined });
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
    <div className="rounded-[var(--sa-radius)] p-2.5" style={{ background: 'var(--sa-surface)' }}>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenProduct(product.id)}
          className="sa-press flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <Thumb src={product.photoUrl} alt={product.name} fallback={<ProductIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />} />
          <span className="sa-subhead min-w-0 flex-1 truncate">
            <span className="sa-num font-semibold">{product.article}</span>
            <span className="ml-1.5">{product.name}</span>
          </span>
          {product.ourPrice !== null && <span className="sa-subhead sa-num shrink-0 font-semibold">{formatEur(product.ourPrice)}</span>}
        </button>
        {canPropose && !proposing && !product.pendingProposal && (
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

      {product.pendingProposal && (
        <p className="sa-footnote mt-2 flex items-start gap-1.5 rounded-[10px] p-2" style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}>
          <Clock className="mt-[2px] h-3.5 w-3.5 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
          <span>
            Запропоновано <span className="sa-num font-semibold">{formatEur(product.pendingProposal.proposedPriceEur)}</span> — очікує підтвердження в ERP
            {product.pendingProposal.note && ` (${product.pendingProposal.note})`}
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
