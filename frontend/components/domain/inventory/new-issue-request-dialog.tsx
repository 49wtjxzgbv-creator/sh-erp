'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2 } from 'lucide-react';
import {
  useCreateAdHocMaterialIssueRequest,
  useCreateMaterialIssueRequest,
  useOrderIssuePreview,
} from '@/lib/hooks/use-material-issue-requests';
import { CustomerOrderPicker } from '@/components/domain/sales/customer-order-picker';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { ProductPicker } from '@/components/domain/catalog/product-picker';
import { Avatar } from '@/components/ui/avatar';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { ALL } from '@/components/domain/inventory/facet-filter';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { cn } from '@/lib/utils';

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
  const { data: preview, isLoading: previewLoading } = useOrderIssuePreview(mode === 'order' ? orderId : undefined);

  /*
   * Choosing part of an order (2026-12-13 — "щоб ми могли обирати що
   * саме нам поки треба з цього замовлення чи по категорії чи типу чи
   * по постачальнику"). `excluded` rather than `selected`: a fresh
   * preview means the whole sheet, and unticking is the exception —
   * so nothing has to be re-ticked when the list loads or the filters
   * move.
   */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState(ALL);
  const [productGroup, setProductGroup] = useState(ALL);
  const [supplier, setSupplier] = useState(ALL);

  const orderLines = preview?.lines ?? [];
  /*
   * Photos beside the lines (2026-12-13 — "також потрібно щоб у цьому
   * списку були і фото товарів"). One batch call for the whole sheet,
   * the same shape Залишки uses — a метиз is recognised by sight long
   * before anybody reads its article.
   */
  const { data: photosByProduct } = useFilesForEntities(
    'Product',
    orderLines.map((line) => line.productId),
    'PRODUCT_PHOTO',
  );
  const visibleOrderLines = orderLines.filter((line) => {
    const q = search.trim().toLowerCase();
    if (q && !line.article.toLowerCase().includes(q) && !line.name.toLowerCase().includes(q)) return false;
    if (category !== ALL && (line.category ?? '') !== category) return false;
    if (productGroup !== ALL && (line.productGroup ?? '') !== productGroup) return false;
    if (supplier !== ALL && (line.supplierName ?? '') !== supplier) return false;
    return true;
  });
  const chosen = orderLines.filter((line) => !excluded.has(line.productId));

  function toggle(productId: string) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }

  /**
   * "Only these" — the move the filters exist for: narrow to a supplier
   * or a category, then send just that. Without it, keeping 12 of 143
   * lines means unticking 131.
   */
  function keepOnlyVisible() {
    const keep = new Set(visibleOrderLines.map((line) => line.productId));
    setExcluded(new Set(orderLines.filter((line) => !keep.has(line.productId)).map((line) => line.productId)));
  }

  /** Works on what the filters currently show — that is the whole point of filtering first. */
  function setVisibleChosen(chosenNow: boolean) {
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const line of visibleOrderLines) {
        if (chosenNow) next.delete(line.productId);
        else next.add(line.productId);
      }
      return next;
    });
  }
  const [comment, setComment] = useState('');
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setMode('order');
    setOrderId(undefined);
    setExcluded(new Set());
    setSearch('');
    setCategory(ALL);
    setProductGroup(ALL);
    setSupplier(ALL);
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

  const canSubmit = mode === 'order' ? Boolean(orderId) && chosen.length > 0 : filled.length > 0;
  const busy = create.isPending || createFromOrder.isPending;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!canSubmit) return;
    try {
      const request =
        mode === 'order'
          ? await createFromOrder.mutateAsync({
              comment: comment.trim() || undefined,
              // Everything ticked means the whole sheet — let the backend
              // build it rather than echoing 143 ids back at it.
              productIds: excluded.size === 0 ? undefined : chosen.map((line) => line.productId),
            })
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
              <CustomerOrderPicker
                value={orderId}
                onChange={(id) => {
                  setOrderId(id);
                  // A different order is a different sheet — nothing
                  // unticked on the old one means anything here.
                  setExcluded(new Set());
                }}
              />
            </div>
          )}

          {/* The chooser: what this order still owes, filtered down to what the shop needs now. */}
          {mode === 'order' && orderId && (
            <div className="space-y-2">
              {previewLoading && <p className="text-sm text-muted-foreground">{tc('loading')}</p>}
              {!previewLoading && orderLines.length > 0 && (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="h-8 w-44"
                      placeholder={t('issueRequestSearchLines')}
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                    />
                    {preview!.categories.length > 0 && (
                      <Select value={category} onValueChange={setCategory}>
                        <SelectTrigger className="h-8 w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL}>{t('allCategories')}</SelectItem>
                          {preview!.categories.map((value) => (
                            <SelectItem key={value} value={value}>
                              {value}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {preview!.productGroups.length > 0 && (
                      <Select value={productGroup} onValueChange={setProductGroup}>
                        <SelectTrigger className="h-8 w-40">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL}>{t('allProductGroups')}</SelectItem>
                          {preview!.productGroups.map((value) => (
                            <SelectItem key={value} value={value}>
                              {value}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {preview!.suppliers.length > 0 && (
                      <Select value={supplier} onValueChange={setSupplier}>
                        <SelectTrigger className="h-8 w-44">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL}>{t('allSuppliers')}</SelectItem>
                          {preview!.suppliers.map((value) => (
                            <SelectItem key={value} value={value}>
                              {value}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {t('issueRequestChosenCount', { chosen: chosen.length, total: orderLines.length })}
                    </span>
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={keepOnlyVisible}>
                      {t('issueRequestOnlyShown')}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setVisibleChosen(true)}>
                      {t('issueRequestSelectShown')}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setVisibleChosen(false)}>
                      {t('issueRequestClearShown')}
                    </Button>
                  </div>
                  {/* 2026-12-13 — "що таке лише показані обрати показані
                      і зняти показані": the labels cannot carry the one
                      fact that makes them make sense. */}
                  <p className="text-xs text-muted-foreground">{t('issueRequestBulkHint')}</p>

                  <div className="max-h-64 overflow-auto rounded-md border border-border">
                    {visibleOrderLines.map((line) => {
                      const isChosen = !excluded.has(line.productId);
                      const short = line.stockQty + 0.0005 < line.requiredQty;
                      return (
                        <label
                          key={line.productId}
                          className={cn(
                            'flex cursor-pointer items-center gap-3 border-b border-border px-3 py-2 text-sm last:border-b-0 hover:bg-secondary/50',
                            !isChosen && 'opacity-50',
                          )}
                        >
                          <input type="checkbox" checked={isChosen} onChange={() => toggle(line.productId)} className="h-4 w-4" />
                          {/*
                            * The row is one big <label>, so a click on the
                            * photo toggled the tick instead of opening it
                            * (2026-12-13 — "коли натискаю на фото щоб
                            * збільшити то забирається галочка"). Avatar
                            * already opens a lightbox and already stops
                            * propagation; what it cannot stop is the
                            * browser's own label behaviour, which is a
                            * DEFAULT action, not bubbling. Cancelling it
                            * in the capture phase runs before Avatar's own
                            * handler, so the photo opens and the tick
                            * stays put.
                            */}
                          <span onClickCapture={(e) => e.preventDefault()} className="shrink-0">
                            <Avatar src={photosByProduct?.[line.productId]?.[0]?.downloadUrl} size="sm" />
                          </span>
                          <span className="w-20 shrink-0 font-medium tabular-nums">{line.article}</span>
                          <span className="min-w-0 flex-1 truncate">
                            {line.name}
                            {(line.category || line.supplierName) && (
                              <span className="block truncate text-xs text-muted-foreground">
                                {[line.category, line.productGroup, line.supplierName].filter(Boolean).join(' · ')}
                              </span>
                            )}
                          </span>
                          <span className="shrink-0 tabular-nums">{line.requiredQty}</span>
                          {/* Short lines are flagged, never hidden — the shop may still want what there is. */}
                          <span className={cn('w-20 shrink-0 text-right text-xs tabular-nums', short ? 'text-destructive' : 'text-muted-foreground')}>
                            {t('issueRequestInStockShort', { qty: line.stockQty })}
                          </span>
                        </label>
                      );
                    })}
                    {visibleOrderLines.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{tc('noResults')}</p>}
                  </div>
                </>
              )}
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
              {mode === 'order'
                ? t('issueRequestCreateDraft', { count: chosen.length })
                : t('issueRequestCreateDraft', { count: filled.length })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
