'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, X } from 'lucide-react';
import { useProducts } from '@/lib/hooks/use-catalog';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { PrintArea, PrintButton, openInPopup } from '@/components/domain/print/print-area';
import { ProductLabelsPrintContent } from './product-labels-print-content';
import {
  expandLabelCopies,
  LABEL_LAYOUTS,
  DEFAULT_LABEL_SIZE,
  labelsPerPage,
  labelDimensions,
  type LabelSizeId,
  type SelectedLabel,
} from './product-labels';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Avatar } from '@/components/ui/avatar';

export interface ProductLabelsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Pre-filled selection (2026-12-13 — "ми будемо оприходувати те на
   * склад тай зразу роздрукуємо на них етикетки"). Seeded each time the
   * dialog opens, not once at mount, because the caller's list changes
   * between openings — a different накладна has different lines. The
   * picker stays fully usable on top of it: add, drop, change counts.
   */
  initialSelection?: SelectedLabel[];
}

/**
 * Product article label printing ("Друк артикулів" in legacy — file name
 * `Labels.gs` is misleading, it used to be QR-code generation and was fully
 * replaced with plain-text article printing after in-browser QR scanning
 * proved unreliable, see that file's own header comment). No real barcode
 * symbology (Code128/EAN) exists anywhere in the legacy system either — this
 * preserves the exact same plain-text-article convention, a deliberate
 * product decision carried forward, not a v2 simplification.
 *
 * Search + add-with-copy-count, independent of the main Catalog DataTable
 * (which has no row-selection support — adding it there would touch every
 * other list page using DataTable; this is a self-contained picker instead,
 * same reasoning as ProductPicker/AssemblyPicker/etc.).
 *
 * 2026-12-13 ("пропрацюй друк етикеток щоб працював нормально") — three
 * things were wrong, all of them in how it PRINTED rather than in the
 * picking:
 *
 *  1. `<PrintArea>` sat INSIDE `<DialogContent>`, which is
 *     `position: fixed`, translated, `max-h-[85vh] overflow-y-auto`. The
 *     print CSS makes the active print area `position: absolute; inset: 0`
 *     — resolved against that dialog box, not the page — so the sheet came
 *     out as a small block in the middle of the paper with everything past
 *     the dialog's own height clipped off. It now renders as a sibling of
 *     the dialog, in the ordinary page flow.
 *  2. Labels were sized in CSS pixels, so their real size depended on the
 *     printer and the scale setting. They are millimetres now, picked from
 *     real sticker sizes, and no label may be split by a page break.
 *  3. Printing with nothing selected produced a blank page.
 */
export function ProductLabelsDialog({ open, onOpenChange, initialSelection }: ProductLabelsDialogProps) {
  const t = useTranslations('catalog');
  const tp = useTranslations('print');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<SelectedLabel[]>([]);
  // Keyed on `open` alone: re-seeding mid-session would throw away edits
  // the moment the caller's own list refetched.
  useEffect(() => {
    if (open && initialSelection?.length) setSelected(initialSelection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const [size, setSize] = useState<LabelSizeId>(DEFAULT_LABEL_SIZE);
  const [withPhoto, setWithPhoto] = useState(true);
  const [withQr, setWithQr] = useState(true);
  const { data } = useProducts({ search, limit: 20 });

  /*
   * Фото і в списку, і на етикетці (2026-12-13). One batched request for
   * everything on screen — the search results AND what is already picked,
   * because the two lists rarely overlap once you have searched again.
   */
  const photoProductIds = useMemo(
    () => Array.from(new Set([...(data?.items ?? []).map((p) => p.id), ...selected.map((s) => s.productId)])),
    [data, selected],
  );
  const { data: photosByProduct } = useFilesForEntities('Product', photoProductIds, 'PRODUCT_PHOTO');
  const photoUrls = useMemo(
    () =>
      Object.fromEntries(
        photoProductIds.map((id) => [id, photosByProduct?.[id]?.[0]?.downloadUrl]),
      ) as Record<string, string | undefined>,
    [photoProductIds, photosByProduct],
  );

  function addProduct(p: { id: string; article: string; code: string | null; name: string; cell: string | null }) {
    setSelected((prev) =>
      prev.some((s) => s.productId === p.id)
        ? prev
        : [...prev, { productId: p.id, article: p.article, code: p.code, name: p.name, cell: p.cell, copies: 1 }],
    );
  }

  function updateCopies(productId: string, copies: number) {
    setSelected((prev) => prev.map((s) => (s.productId === productId ? { ...s, copies: Math.max(1, copies) } : s)));
  }

  function removeProduct(productId: string) {
    setSelected((prev) => prev.filter((s) => s.productId !== productId));
  }

  function reset() {
    setSearch('');
    setSelected([]);
  }

  /*
   * The QR points at this very deployment's own product page, so the
   * origin has to come from the browser — on the server there is none,
   * and a label printed with a hard-coded host would scan into the wrong
   * system the day this runs anywhere else.
   */
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  useEffect(() => setOrigin(window.location.origin), []);

  const labelInstances = expandLabelCopies(selected);
  const perPage = labelsPerPage(size);
  const pages = Math.ceil(labelInstances.length / perPage);

  /**
   * Unlike every other print entry point, this dialog's selection (which
   * products, how many copies each, which size) lives only in local React
   * state, not a URL a fresh tab could reload — so the preview serializes
   * it into the URL itself (`productId:copies`, comma-separated) instead of
   * just reopening the current route with `?print=1` the way PreviewButton
   * does. catalog/page.tsx's own `?print=1&labels=...` branch decodes this
   * and renders ProductLabelsPrintContent from real product data.
   */
  function openPreview() {
    const payload = selected.map((s) => `${s.productId}:${s.copies}`).join(',');
    const url = new URL(window.location.origin + '/catalog');
    url.searchParams.set('print', '1');
    url.searchParams.set('labels', payload);
    url.searchParams.set('labelSize', size);
    url.searchParams.set('labelPhoto', withPhoto ? '1' : '0');
    url.searchParams.set('labelQr', withQr ? '1' : '0');
    openInPopup(url.toString());
  }

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => { if (!o) reset(); onOpenChange(o); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('printLabelsTitle')}</DialogTitle>
          </DialogHeader>

          <div className="no-print space-y-4">
            <Input placeholder={t('searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />
            {search && (
              <div className="max-h-40 overflow-auto rounded-md border border-border">
                {data?.items.length ? (
                  data.items.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProduct(p)}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-secondary"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar src={photoUrls[p.id]} size="sm" zoomable={false} />
                        <span className="truncate">{p.article} — {p.name}</span>
                      </span>
                      <span className="text-xs text-muted-foreground">+</span>
                    </button>
                  ))
                ) : (
                  <div className="px-3 py-2 text-sm text-muted-foreground">—</div>
                )}
              </div>
            )}

            {selected.length > 0 && (
              <div className="space-y-2">
                {selected.map((s) => (
                  <div key={s.productId} className="flex items-center justify-between gap-2 rounded-md border border-border p-2">
                    <Avatar src={photoUrls[s.productId]} size="sm" zoomable={false} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{s.article}</p>
                      <p className="truncate text-xs text-muted-foreground">{s.name}</p>
                    </div>
                    <Input
                      type="number"
                      min={1}
                      value={s.copies}
                      onChange={(e) => updateCopies(s.productId, Number(e.target.value))}
                      className="w-20"
                      aria-label={t('labelCopies')}
                    />
                    <Button type="button" variant="ghost" size="sm" onClick={() => removeProduct(s.productId)}>
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5">
              <Label>{t('labelSize')}</Label>
              <Select value={size} onValueChange={(next) => setSize(next as LabelSizeId)}>
                <SelectTrigger className="max-w-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(LABEL_LAYOUTS) as LabelSizeId[]).map((id) => {
                    const { width, height } = labelDimensions(id);
                    return (
                      <SelectItem key={id} value={id}>
                        {t('labelsPerPage', { count: labelsPerPage(id) })} · {width.toFixed(0)}×{height.toFixed(0)}{' '}
                        {t('labelSizeMm')}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={withPhoto} onChange={(e) => setWithPhoto(e.target.checked)} />
                {t('labelWithPhoto')}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={withQr} onChange={(e) => setWithQr(e.target.checked)} />
                {t('labelWithQr')}
              </label>
            </div>

            {labelInstances.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('labelsTotal', { labels: labelInstances.length, pages })}
                {' · '}
                {t('labelsScaleHint')}
              </p>
            )}
          </div>

          <DialogFooter className="no-print">
            <PrintButton label={tp('printLabels')} disabled={labelInstances.length === 0} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={openPreview}
              disabled={selected.length === 0}
            >
              <ExternalLink className="mr-2 h-4 w-4" />
              {tp('previewAction')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/*
       * OUTSIDE the dialog on purpose — see this component's own header
       * comment. The dialog is fixed/translated and scroll-clipped; a print
       * area inside it prints clipped too.
       */}
      {open && labelInstances.length > 0 && (
        <PrintArea className="print-area--labels">
          <ProductLabelsPrintContent
            labelInstances={labelInstances}
            size={size}
            photoUrls={photoUrls}
            withPhoto={withPhoto}
            withQr={withQr}
            origin={origin}
          />
        </PrintArea>
      )}
    </>
  );
}
