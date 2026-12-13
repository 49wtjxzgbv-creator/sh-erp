'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  usePreviewInvoiceStockImport,
  usePreviewInvoiceStockImportFromFile,
  useApplyInvoiceStockImport,
} from '@/lib/hooks/use-invoice-stock-import';
import { useSetIncomingDocumentProcessed } from '@/lib/hooks/use-incoming-documents';
import { useWarehouses } from '@/lib/hooks/use-inventory';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import type { InvoiceImportPreviewResult } from '@/lib/api-client/invoice-stock-import';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/components/ui/avatar';
import { Tag } from 'lucide-react';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { CreateProductDialog } from '@/components/domain/catalog/create-product-dialog';
import { ProductLabelsDialog } from '@/components/domain/catalog/product-labels-dialog';
import type { SelectedLabel } from '@/components/domain/catalog/product-labels';
import { useProductsByIds } from '@/lib/hooks/use-catalog';

/**
 * "а якось воно ж без аі розпізнавалось" (2026-10-27): upload a supplier
 * invoice PDF → preview {product, qty} rows (fast known-article parser,
 * AI vision fallback when nothing is found — see
 * InvoiceStockImportService's own header comment) → confirm into a chosen
 * warehouse as additive RECEIVE stock movements. Same preview/apply shape
 * as GermanPriceImportDialog, but as its own page (not a dialog) per the
 * user's own choice, and with a per-row EDITABLE qty — the fast parser's
 * quantity extraction is a heuristic, this is its safety net before
 * anything is actually written to stock.
 *
 * `?fileId=&documentId=` (2026-12-13): the same screen, but recognizing a
 * накладна the admin already sent to the warehouse — the storekeeper
 * opens it from Вхідні документи instead of hunting for the PDF on their
 * own machine. Applying it also closes that document, because receiving
 * against it IS what "опрацьовано" means.
 */
export default function InvoiceStockImportPage() {
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const canAdjustStock = useHasPermission('stock:adjust');
  const canCreateProduct = useHasPermission('products:write');
  const { data: warehouses } = useWarehouses();
  const previewMutation = usePreviewInvoiceStockImport();
  const previewFromFileMutation = usePreviewInvoiceStockImportFromFile();
  const applyMutation = useApplyInvoiceStockImport();
  const setProcessedMutation = useSetIncomingDocumentProcessed();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchParams = useSearchParams();
  const sentFileId = searchParams.get('fileId');
  const sentDocumentId = searchParams.get('documentId');

  const [file, setFile] = useState<File | null>(null);
  const [warehouseId, setWarehouseId] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<InvoiceImportPreviewResult | null>(null);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [editedQty, setEditedQty] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [createLineIndex, setCreateLineIndex] = useState<number | null>(null);
  const [labelsOpen, setLabelsOpen] = useState(false);

  useEffect(() => {
    if (!warehouseId && warehouses?.length) {
      setWarehouseId(warehouses.find((w) => w.isDefault)?.id ?? warehouses[0].id);
    }
  }, [warehouses, warehouseId]);

  /*
   * Recognize the sent накладна as soon as the screen opens — the
   * storekeeper arrived here by pressing «Оприбуткувати» on it, so asking
   * them to press another button first would be asking twice. Guarded on
   * the mutation's own state so React's double-invoked effects in dev (and
   * any re-render) cannot fire the recognition twice.
   */
  const sentPreviewStarted = useRef(false);
  useEffect(() => {
    if (!sentFileId || sentPreviewStarted.current) return;
    sentPreviewStarted.current = true;
    (async () => {
      setError(null);
      try {
        const result = await previewFromFileMutation.mutateAsync(sentFileId);
        setPreview(result);
        setEditedQty(Object.fromEntries(result.matched.map((m) => [m.productId, m.qty])));
      } catch (err) {
        setError(apiErrorMessage(err, tc('error')));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentFileId]);

  function reset() {
    setFile(null);
    setPreview(null);
    setExcluded(new Set());
    setEditedQty({});
    setError(null);
    setApplied(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handlePreview() {
    if (!file) return;
    setError(null);
    try {
      const result = await previewMutation.mutateAsync(file);
      setPreview(result);
      setEditedQty(Object.fromEntries(result.matched.map((m) => [m.productId, m.qty])));
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  async function handleApply() {
    if (!preview || !warehouseId) return;
    setError(null);
    const lines = preview.matched
      .filter((m) => !excluded.has(m.productId))
      .map((m) => ({ productId: m.productId, qty: editedQty[m.productId] ?? m.qty }));
    try {
      const res = await applyMutation.mutateAsync({ warehouseId, lines });
      setApplied(res.applied);
      // Receiving against a sent document is what closes it. Best-effort:
      // the stock движение already happened, so a failure here must not
      // read as "nothing was received".
      if (sentDocumentId) {
        try {
          await setProcessedMutation.mutateAsync({ id: sentDocumentId, processed: true });
        } catch {
          /* leave it in the new pile; the storekeeper can close it by hand */
        }
      }
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  function toggle(productId: string) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }

  const matchedProductIds = preview?.matched.map((m) => m.productId) ?? [];
  const { data: photosByProduct } = useFilesForEntities('Product', matchedProductIds, 'PRODUCT_PHOTO');

  /*
   * Етикетки на те, що щойно оприбуткували (2026-12-13 — "ми будемо
   * оприходувати те на склад тай зразу роздрукуємо на них етикетки").
   *
   * The preview row knows the article and the name, but a label also
   * carries the code and the bin — hence the batch lookup rather than
   * reusing the recognizer's own row. One label per position, not per
   * unit: a delivery of 500 screws needs one sticker on one box, and the
   * count is editable in the dialog anyway.
   */
  const { data: productsById } = useProductsByIds(matchedProductIds);
  const labelSelection: SelectedLabel[] = (preview?.matched ?? [])
    .filter((m) => !excluded.has(m.productId))
    .map((m) => {
      const product = productsById?.get(m.productId);
      return {
        productId: m.productId,
        article: m.article,
        code: product?.code ?? null,
        name: product?.name ?? m.productName,
        cell: product?.cell ?? null,
        copies: 1,
      };
    });

  if (!canAdjustStock) return null;

  const includedCount = preview ? preview.matched.filter((m) => !excluded.has(m.productId)).length : 0;

  return (
    <div className="max-w-3xl space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('invoiceImportTitle')}</CardTitle>
          <CardDescription>{t('invoiceImportDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {/* Arrived from Вхідні документи — the paper is already in the system, there is nothing to pick. */}
          {sentFileId ? (
            <p className="text-sm text-muted-foreground">{t('invoiceImportFromSentDocument')}</p>
          ) : (
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setPreview(null);
                setApplied(null);
                setError(null);
              }}
              className="text-sm file:mr-2 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm"
            />
          )}
          <Select value={warehouseId} onValueChange={setWarehouseId}>
            <SelectTrigger className="max-w-xs">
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
          <div className="flex gap-2">
            {!sentFileId && (
              <Button onClick={handlePreview} loading={previewMutation.isPending} disabled={!file || !warehouseId}>
                {t('invoiceImportRecognize')}
              </Button>
            )}
            {sentFileId && previewFromFileMutation.isPending && (
              <span className="text-sm text-muted-foreground">{t('invoiceImportRecognizing')}</span>
            )}
            {!sentFileId && (file || preview) && (
              <Button variant="outline" onClick={reset}>
                {tc('cancel')}
              </Button>
            )}
            {sentFileId && (
              <Button asChild variant="outline">
                <Link href="/inventory/incoming-documents">{t('incomingDocumentsBack')}</Link>
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {applied !== null && (
        <div className="space-y-2">
          <p className="text-sm">{t('invoiceImportApplied', { count: applied })}</p>
          {sentDocumentId && <p className="text-sm text-muted-foreground">{t('incomingDocumentClosedByReceipt')}</p>}
          {/* The natural next step once it is on the shelf. */}
          {labelSelection.length > 0 && (
            <Button variant="outline" onClick={() => setLabelsOpen(true)}>
              <Tag className="mr-1.5 h-4 w-4" />
              {t('invoiceImportPrintLabels', { count: labelSelection.length })}
            </Button>
          )}
        </div>
      )}

      {preview && applied === null && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <Badge variant={preview.method === 'fast' ? 'success' : 'secondary'}>
              {preview.method === 'fast' ? t('invoiceImportMethodFast') : t('invoiceImportMethodAi')}
            </Badge>
            <span className="text-sm text-muted-foreground">
              {t('invoiceImportPreviewSummary', { matched: preview.matched.length, unmatched: preview.unmatched.length })}
            </span>
          </div>

          {preview.matched.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead className="w-32">{t('qty')}</TableHead>
                  <TableHead className="w-10" />
                  <TableHead>{t('product')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.matched.map((m) => (
                  <TableRow key={m.productId}>
                    <TableCell>
                      <input
                        type="checkbox"
                        checked={!excluded.has(m.productId)}
                        onChange={() => toggle(m.productId)}
                        aria-label={m.article}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={0}
                        step="any"
                        value={editedQty[m.productId] ?? m.qty}
                        onChange={(e) => setEditedQty((prev) => ({ ...prev, [m.productId]: Number(e.target.value) }))}
                        disabled={excluded.has(m.productId)}
                        className="w-24"
                      />
                    </TableCell>
                    <TableCell>
                      <Avatar src={photosByProduct?.[m.productId]?.[0]?.downloadUrl} size="sm" />
                    </TableCell>
                    <TableCell title={m.rawText}>
                      {m.article} — {m.productName}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}

          {preview.unmatched.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t('invoiceImportUnmatched', { count: preview.unmatched.length })}</p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('invoiceImportRawName')}</TableHead>
                    <TableHead className="w-24">{t('qty')}</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.unmatched.map((u, i) => (
                    <TableRow key={i}>
                      <TableCell>{u.rawName}</TableCell>
                      <TableCell>{u.qty}</TableCell>
                      <TableCell>
                        {canCreateProduct && (
                          <Button variant="outline" size="sm" onClick={() => setCreateLineIndex(i)}>
                            {t('invoiceImportCreateProduct')}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button onClick={handleApply} loading={applyMutation.isPending} disabled={includedCount === 0}>
              {t('invoiceImportApply', { count: includedCount })}
            </Button>
            <Button variant="outline" onClick={() => setLabelsOpen(true)} disabled={labelSelection.length === 0}>
              <Tag className="mr-1.5 h-4 w-4" />
              {t('invoiceImportPrintLabels', { count: labelSelection.length })}
            </Button>
          </div>
        </div>
      )}

      <ProductLabelsDialog open={labelsOpen} onOpenChange={setLabelsOpen} initialSelection={labelSelection} />

      {createLineIndex !== null && preview && (
        <CreateProductDialog
          open={createLineIndex !== null}
          onOpenChange={(open) => !open && setCreateLineIndex(null)}
          initialValues={{ name: preview.unmatched[createLineIndex].rawName, initialQty: preview.unmatched[createLineIndex].qty }}
          onCreated={(product) => {
            setPreview((prev) => {
              if (!prev) return prev;
              const line = prev.unmatched[createLineIndex];
              return {
                ...prev,
                unmatched: prev.unmatched.filter((_, i) => i !== createLineIndex),
                matched: [...prev.matched, { productId: product.id, article: product.article, productName: product.name, qty: line.qty, rawText: line.rawName }],
              };
            });
            setEditedQty((prev) => ({ ...prev, [product.id]: preview.unmatched[createLineIndex].qty }));
            setCreateLineIndex(null);
          }}
        />
      )}
    </div>
  );
}
