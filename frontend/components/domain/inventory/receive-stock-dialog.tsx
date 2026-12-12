'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { useReceiveStock, useWarehouses } from '@/lib/hooks/use-inventory';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { ProductPicker } from '@/components/domain/catalog/product-picker';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';

/**
 * Оприбуткування вручну (2026-12-12 — "додай ще кнопку і можливість
 * оприбуткувати товари якщо не через постачальника а вручну").
 *
 * Deliberately NOT a second flavour of RecordMovementDialog. That dialog
 * is one signed correction to one product; this one is a DELIVERY — the
 * van arrives with eight positions and no paperwork to scan in. So it is
 * a document: many lines, one warehouse, one note about where it came
 * from, posted in a single request so a rejected line can never leave
 * half a receipt on the shelf.
 *
 * No "type" selector and no negative numbers: everything here is a
 * positive RECEIVE, which is the whole point of the screen.
 */
export interface ReceiveStockDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Line {
  /** Stable across re-renders so React keys survive a row being removed above. */
  key: number;
  productId?: string;
  qty: string;
}

let nextLineKey = 1;
function blankLine(): Line {
  return { key: nextLineKey++, qty: '' };
}

export function ReceiveStockDialog({ open, onOpenChange }: ReceiveStockDialogProps) {
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const { data: warehouses } = useWarehouses();
  const receive = useReceiveStock();

  const [warehouseId, setWarehouseId] = useState<string | undefined>();
  const [comment, setComment] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);

  // Pre-selects the default warehouse — in practice everything lands on
  // Основний склад, so making the storekeeper pick it every time is a
  // click that only ever has one right answer.
  useEffect(() => {
    if (warehouseId || !warehouses?.length) return;
    setWarehouseId((warehouses.find((w) => w.isDefault) ?? warehouses[0]).id);
  }, [warehouses, warehouseId]);

  function reset() {
    setComment('');
    setLines([blankLine()]);
    setError(null);
  }

  function updateLine(key: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  const filled = lines
    .map((line) => ({ productId: line.productId, qty: Number(line.qty) }))
    .filter((line): line is { productId: string; qty: number } => Boolean(line.productId) && line.qty > 0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!warehouseId || filled.length === 0) return;
    try {
      await receive.mutateAsync({ warehouseId, comment: comment.trim() || undefined, lines: filled });
      reset();
      onOpenChange(false);
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('receiveStock')}</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <p className="text-xs text-muted-foreground">{t('receiveStockHint')}</p>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>{t('warehouse')}</Label>
              <Select value={warehouseId} onValueChange={setWarehouseId}>
                <SelectTrigger>
                  <SelectValue placeholder={t('warehouse')} />
                </SelectTrigger>
                <SelectContent>
                  {warehouses?.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              {/* Stands in for the invoice number this receipt does not have. */}
              <Label htmlFor="receive-comment">{t('receiveStockSource')}</Label>
              <Input
                id="receive-comment"
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={t('receiveStockSourcePlaceholder')}
              />
            </div>
          </div>

          <div className="space-y-2">
            {lines.map((line, index) => (
              <div key={line.key} className="flex items-end gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  {index === 0 && <Label>{t('product')}</Label>}
                  <ProductPicker
                    value={line.productId}
                    onChange={(productId) => updateLine(line.key, { productId })}
                  />
                </div>
                <div className="w-28 space-y-1.5">
                  {index === 0 && <Label>{t('qty')}</Label>}
                  <Input
                    type="number"
                    step="any"
                    min={0}
                    className="text-right"
                    value={line.qty}
                    onChange={(e) => updateLine(line.key, { qty: e.target.value })}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={tc('delete')}
                  // The last remaining row is cleared, not removed — an
                  // empty dialog with no row to type into is a dead end.
                  onClick={() =>
                    setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== line.key) : [blankLine()]))
                  }
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setLines((prev) => [...prev, blankLine()])}>
              <Plus className="mr-1.5 h-4 w-4" />
              {t('receiveStockAddLine')}
            </Button>
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="submit" loading={receive.isPending} disabled={!warehouseId || filled.length === 0}>
              {t('receiveStockConfirm', { count: filled.length })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
