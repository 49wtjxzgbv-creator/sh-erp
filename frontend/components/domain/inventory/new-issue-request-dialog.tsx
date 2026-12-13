'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import { useCreateAdHocMaterialIssueRequest } from '@/lib/hooks/use-material-issue-requests';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { ProductPicker } from '@/components/domain/catalog/product-picker';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';

/**
 * Нова заявка в цех без замовлення (2026-12-13 — "щоб адміністратор міг
 * відправляти заявку комірнику не тільки з замовлень а й просто
 * вибираючи те що потрібно").
 *
 * Creates a DRAFT and hands the caller its id, because the draft screen
 * is where this continues: the same editing, the same «Надіслати». This
 * dialog is only the fastest way to get the first lines in — not a
 * second, parallel way to raise a request.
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

  const [comment, setComment] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);

  function reset() {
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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (filled.length === 0) return;
    try {
      const request = await create.mutateAsync({ comment: comment.trim() || undefined, lines: filled });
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
          <p className="text-xs text-muted-foreground">{t('issueRequestNewHint')}</p>

          <div className="space-y-1.5">
            <Label htmlFor="issue-request-comment">{t('issueRequestCommentLabel')}</Label>
            <Input
              id="issue-request-comment"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('issueRequestCommentPlaceholder')}
            />
          </div>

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

          {error && <p className="text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="submit" loading={create.isPending} disabled={filled.length === 0}>
              {t('issueRequestCreateDraft', { count: filled.length })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
