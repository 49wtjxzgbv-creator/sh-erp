'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { useCreateAdHocMaterialIssueRequest, useCreateMaterialIssueRequest } from '@/lib/hooks/use-material-issue-requests';
import { CustomerOrderPicker } from '@/components/domain/sales/customer-order-picker';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { ProductPicker } from '@/components/domain/catalog/product-picker';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

/**
 * Нова заявка в цех — both ways of raising one, in one place
 * (2026-12-13 — "щоб там було типу створити заявку з замовлення, або
 * просто заявку без привязки").
 *
 *  - «З замовлення»: pick the order and the lines come from its
 *    requirements pool, minus whatever earlier заявки already issued.
 *    This is the same thing the button on the order page does; it is
 *    here too because the person deciding to send something to the shop
 *    is standing on this screen, not on an order.
 *  - «Без замовлення»: choose the products by hand.
 *
 * Either way the result is a DRAFT and the caller is handed its id,
 * because the draft screen is where this continues — the same editing,
 * the same «Надіслати». This dialog only gets the first lines in.
 */
export interface NewIssueRequestDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (requestId: string) => void;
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

export function NewIssueRequestDialog({ open, onOpenChange, onCreated }: NewIssueRequestDialogProps) {
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const create = useCreateAdHocMaterialIssueRequest();

  const [mode, setMode] = useState<'order' | 'adhoc'>('order');
  const [orderId, setOrderId] = useState<string | undefined>();
  // Bound to the id currently on screen; mutateAsync is only ever called
  // after that state has settled, so the closure is always the right one.
  const createFromOrder = useCreateMaterialIssueRequest(orderId ?? '');
  const [comment, setComment] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setMode('order');
    setOrderId(undefined);
    setComment('');
    setLines([blankLine()]);
    setError(null);
  }

  function updateLine(key: number, patch: Partial<Line>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  const filled = lines
    .map((line) => ({ productId: line.productId, requiredQty: Number(line.qty) }))
    .filter((line): line is { productId: string; requiredQty: number } => Boolean(line.productId) && line.requiredQty > 0);

  const canSubmit = mode === 'order' ? Boolean(orderId) : filled.length > 0;
  const busy = create.isPending || createFromOrder.isPending;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!canSubmit) return;
    try {
      const request =
        mode === 'order'
          ? await createFromOrder.mutateAsync(comment.trim() || undefined)
          : await create.mutateAsync({ comment: comment.trim() || undefined, lines: filled });
      reset();
      onOpenChange(false);
      onCreated(request.id);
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
          <DialogTitle>{t('issueRequestNew')}</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="flex flex-wrap gap-1.5">
            {(['order', 'adhoc'] as const).map((value) => (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={mode === value ? 'default' : 'outline'}
                aria-pressed={mode === value}
                onClick={() => {
                  setMode(value);
                  setError(null);
                }}
              >
                {value === 'order' ? t('issueRequestFromOrder') : t('issueRequestWithoutOrder')}
              </Button>
            ))}
          </div>

          <p className="text-xs text-muted-foreground">
            {mode === 'order' ? t('issueRequestFromOrderHint') : t('issueRequestNewHint')}
          </p>

          {mode === 'order' && (
            <div className="space-y-1.5">
              <Label>{t('issueRequestOrder')}</Label>
              <CustomerOrderPicker value={orderId} onChange={(id) => setOrderId(id)} />
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="issue-request-comment">{t('issueRequestCommentLabel')}</Label>
            <Input
              id="issue-request-comment"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('issueRequestCommentPlaceholder')}
            />
          </div>

          {/* Lines are only chosen by hand in the standalone mode — from
              an order they come from its requirements, and inventing them
              here would quietly disagree with what the order needs. */}
          {mode === 'adhoc' && (
          <div className="space-y-2">
            {lines.map((line, index) => (
              <div key={line.key} className="flex items-end gap-2">
                <div className="min-w-0 flex-1 space-y-1.5">
                  {index === 0 && <Label>{t('product')}</Label>}
                  <ProductPicker value={line.productId} onChange={(productId) => updateLine(line.key, { productId })} />
                </div>
                <div className="w-28 space-y-1.5">
                  {index === 0 && <Label>{t('issueRequestRequired')}</Label>}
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
                  // The last row is cleared rather than removed — a dialog
                  // with nowhere to type is a dead end.
                  onClick={() => setLines((prev) => (prev.length > 1 ? prev.filter((l) => l.key !== line.key) : [blankLine()]))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setLines((prev) => [...prev, blankLine()])}>
              <Plus className="mr-1.5 h-4 w-4" />
              {t('issueRequestAddLine')}
            </Button>
          </div>
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="submit" loading={busy} disabled={!canSubmit}>
              {mode === 'order' ? t('issueRequestCreateDraftFromOrder') : t('issueRequestCreateDraft', { count: filled.length })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
