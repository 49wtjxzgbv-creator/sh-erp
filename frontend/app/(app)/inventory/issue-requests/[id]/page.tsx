'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Ban, Check, Plus, RotateCcw, Save, Send, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { Avatar } from '@/components/ui/avatar';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { ProductPicker } from '@/components/domain/catalog/product-picker';
import { IssueRequestPrint } from '@/components/domain/inventory/issue-request-print';
import {
  useAddMaterialIssueLine,
  useCancelMaterialIssueRequest,
  useRemoveMaterialIssueLine,
  useSendMaterialIssueRequest,
  useIssueMaterialIssueRequest,
  useMaterialIssueRequest,
  useSaveMaterialIssuePicked,
  useCloseMaterialIssueRequest,
  useReopenMaterialIssueRequest,
} from '@/lib/hooks/use-material-issue-requests';

/**
 * Збирання за заявкою — where the storekeeper actually works
 * (2026-12-12).
 *
 * The whole screen exists to keep two acts apart, because the user drew
 * that line himself: "він передивиться можливо редагує якусь кількість,
 * збере на складі що видати, і ПІСЛЯ ТОГО аж як сам підтвердить
 * списання воно спишеться зі складу".
 *
 *  - «Зберегти зібране» writes the working copy and costs the warehouse
 *    nothing. Press it as often as the pick takes.
 *  - «Підтвердити видачу» is the irreversible one, and the only button on
 *    this page that moves stock. It confirms exactly what is in the
 *    "зібрано" column.
 *
 * A row is deliberately NOT capped at what was asked for: the storekeeper
 * can correct the requirement (they are the one at the shelf) and can
 * hand over more than the BOM claimed.
 */
export default function MaterialIssueRequestPage() {
  const params = useParams<{ id: string }>();
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();

  const { data: request, isLoading } = useMaterialIssueRequest(params.id);
  const savePicked = useSaveMaterialIssuePicked(params.id);
  const issue = useIssueMaterialIssueRequest(params.id);
  const cancel = useCancelMaterialIssueRequest(params.id);
  const close = useCloseMaterialIssueRequest(params.id);
  const reopen = useReopenMaterialIssueRequest(params.id);
  const canIssue = useHasPermission('stock:adjust');
  const canCancel = useHasPermission('customer-orders:manage');
  const canReadOrders = useHasPermission('customer-orders:read');
  // Forming the document and sending it are the same right — see the
  // controller. The draft belongs to whoever runs the order, not to the
  // warehouse, which cannot even see it yet.
  const canManageDraft = canCancel;
  const send = useSendMaterialIssueRequest(params.id);
  const addLine = useAddMaterialIssueLine(params.id);
  const removeLine = useRemoveMaterialIssueLine(params.id);
  const [newProductId, setNewProductId] = useState<string | undefined>();
  const [newQty, setNewQty] = useState('');

  const [picked, setPicked] = useState<Record<string, string>>({});
  const [required, setRequired] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  // Seeded from the server once the document arrives, and re-seeded after
  // every save/confirm — the server is the authority on what is gathered,
  // and a confirm resets the working copy to zero.
  useEffect(() => {
    if (!request) return;
    setPicked(Object.fromEntries(request.lines.map((l) => [l.id, l.pickedQty ? String(l.pickedQty) : ''])));
    setRequired(Object.fromEntries(request.lines.map((l) => [l.id, String(l.requiredQty)])));
  }, [request]);

  /*
   * Фото в самій заявці (2026-12-13 — "коли створює заявку в цех то в
   * чернетці немає фото товарів"). The chooser that forms the document
   * shows them, the printed sheet shows them — the screen in between
   * showed an article number and nothing to recognise the part by.
   */
  const productIds = useMemo(() => (request?.lines ?? []).map((line) => line.productId), [request]);
  const { data: photosByProduct } = useFilesForEntities('Product', productIds, 'PRODUCT_PHOTO');

  /*
   * Finished, by any of the three routes: everything went out, the
   * document was called off, or the storekeeper declared that no more
   * will go out (2026-12-28). All three mean the same thing to this
   * screen — no more saving, picking or confirming.
   */
  const closed = request?.status === 'ISSUED' || request?.status === 'CANCELLED' || request?.status === 'CLOSED';
  const isClosed = request?.status === 'CLOSED';
  const isDraft = request?.status === 'DRAFT';

  /*
   * What closing would leave behind — stated in the confirmation rather
   * than left to be counted off the table. This is the same test the
   * server applies, so the dialog cannot promise a different outcome.
   */
  const outstandingLines = (request?.lines ?? []).filter((line) => line.issuedQty + 0.0005 < line.requiredQty).length;
  const [closing, setClosing] = useState(false);
  const [closeReason, setCloseReason] = useState('');

  const pickedTotal = useMemo(
    () => Object.values(picked).reduce((sum, value) => sum + (Number(value) || 0), 0),
    [picked],
  );

  async function handleClose() {
    setError(null);
    try {
      await close.mutateAsync(closeReason.trim() || undefined);
      setClosing(false);
      setCloseReason('');
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  async function handleReopen() {
    setError(null);
    try {
      await reopen.mutateAsync();
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  function changedLines() {
    if (!request) return [];
    return request.lines
      .map((line) => ({
        lineId: line.id,
        pickedQty: Number(picked[line.id] ?? '') || 0,
        requiredQty: Number(required[line.id] ?? line.requiredQty) || 0,
      }))
      .filter(
        (next, index) =>
          next.pickedQty !== request.lines[index].pickedQty || next.requiredQty !== request.lines[index].requiredQty,
      );
  }

  /**
   * Sending saves first, deliberately: a quantity typed and not saved
   * would otherwise go to the storekeeper as the old number, and this is
   * the last moment anyone can change it.
   */
  async function handleSend() {
    setError(null);
    try {
      const lines = changedLines();
      if (lines.length > 0) await savePicked.mutateAsync(lines);
      await send.mutateAsync();
    } catch (e) {
      setError(apiErrorMessage(e, tc('error')));
    }
  }

  async function handleAddLine() {
    setError(null);
    const qty = Number(newQty);
    if (!newProductId || !(qty > 0)) return;
    try {
      await addLine.mutateAsync({ productId: newProductId, requiredQty: qty });
      setNewProductId(undefined);
      setNewQty('');
    } catch (e) {
      setError(apiErrorMessage(e, tc('error')));
    }
  }

  async function handleRemoveLine(lineId: string) {
    setError(null);
    try {
      await removeLine.mutateAsync(lineId);
    } catch (e) {
      setError(apiErrorMessage(e, tc('error')));
    }
  }

  async function handleSave() {
    setError(null);
    const lines = changedLines();
    if (lines.length === 0) return;
    try {
      await savePicked.mutateAsync(lines);
    } catch (e) {
      setError(apiErrorMessage(e, tc('error')));
    }
  }

  async function handleIssue() {
    setError(null);
    try {
      // Save first so the confirmation covers exactly what is on screen —
      // otherwise a number typed and not saved would silently not go out.
      const lines = changedLines();
      if (lines.length > 0) await savePicked.mutateAsync(lines);
      await issue.mutateAsync(undefined);
    } catch (e) {
      setError(apiErrorMessage(e, tc('error')));
    }
  }

  if (isLoading || !request) return <p className="text-sm text-muted-foreground">{tc('loading')}</p>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <div>
          <h2 className="text-lg font-semibold">
            {request.number}
            <Badge className="ml-2" variant={request.status === 'CANCELLED' ? 'destructive' : 'secondary'}>
              {t(`issueRequestStatus_${request.status}`)}
            </Badge>
          </h2>
          <p className="text-sm text-muted-foreground">
            {request.customerOrder ? (
              <>
                {/*
                  * A link only for whoever may actually open it (audit,
                  * 2026-12-13): the storekeeper has no `customer-orders:read`,
                  * so for her this used to be a dead end — the order page
                  * loads, the API says 403, and she is left on an error with
                  * no way back to her own sheet.
                  */}
                {canReadOrders ? (
                  <Link className="underline" href={`/sales/${request.customerOrder.id}`}>
                    {request.customerOrder.orderNumber}
                  </Link>
                ) : (
                  <span>{request.customerOrder.orderNumber}</span>
                )}
                {request.customerOrder.clientName ? ` · ${request.customerOrder.clientName}` : ''}
              </>
            ) : (
              // Raised on its own — there is no order to link to, and
              // saying so beats an empty line.
              t('issueRequestNoOrder')
            )}
          </p>
          {request.comment && <p className="mt-1 text-sm">{request.comment}</p>}
          {/* A closed document with no author is a decision nobody owns. */}
          {isClosed && request.closedAt && (
            <p className="mt-1 text-sm text-muted-foreground">
              {t('issueRequestClosedBy', {
                name: request.closedBy?.fullName ?? '—',
                date: new Date(request.closedAt).toLocaleDateString('uk-UA'),
              })}
              {request.closeReason ? ` · ${request.closeReason}` : ''}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {/* «Друкувати» + «Переглянути», both from IssueRequestPrint —
              this button used to call window.print() on a page with no
              print area at all, which the app's print CSS turns into a
              blank sheet. */}
          <IssueRequestPrint request={request} />
          {/* While it is a draft the only two buttons that make sense are
              "save my edits" and "hand it over" — issuing belongs to the
              storekeeper, who does not have this document yet. */}
          {canManageDraft && isDraft && (
            <Button type="button" variant="outline" onClick={handleSave} disabled={savePicked.isPending}>
              <Save className="mr-1.5 h-4 w-4" />
              {tc('save')}
            </Button>
          )}
          {canManageDraft && isDraft && (
            <Button type="button" onClick={handleSend} disabled={send.isPending || request.lines.length === 0}>
              <Send className="mr-1.5 h-4 w-4" />
              {t('issueRequestSend')}
            </Button>
          )}
          {canIssue && !closed && !isDraft && (
            <Button type="button" variant="outline" onClick={handleSave} disabled={savePicked.isPending}>
              <Save className="mr-1.5 h-4 w-4" />
              {t('issueRequestSavePicked')}
            </Button>
          )}
          {canIssue && !closed && !isDraft && (
            <Button type="button" onClick={handleIssue} disabled={issue.isPending || pickedTotal <= 0}>
              <Check className="mr-1.5 h-4 w-4" />
              {t('issueRequestConfirm')}
            </Button>
          )}
          {/*
            «Більше не видавати» (2026-12-28 — "якщо більше нічого не
            планується видаватись але сповіщення збоку висить").

            The storekeeper's button, not the office's: it is gated on
            `stock:adjust` like saving and confirming, because the person
            who knows nothing else is coming is the one at the shelf. It
            only appears while something is actually outstanding — with
            every line issued the document is ISSUED already.
          */}
          {canIssue && !closed && !isDraft && outstandingLines > 0 && (
            <Button type="button" variant="ghost" onClick={() => setClosing(true)} disabled={close.isPending}>
              <Ban className="mr-1.5 h-4 w-4" />
              {t('issueRequestClose')}
            </Button>
          )}
          {canIssue && isClosed && (
            <Button type="button" variant="outline" onClick={handleReopen} disabled={reopen.isPending}>
              <RotateCcw className="mr-1.5 h-4 w-4" />
              {t('issueRequestReopen')}
            </Button>
          )}
          {canCancel && !closed && (
            <Button type="button" variant="ghost" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
              <X className="mr-1.5 h-4 w-4" />
              {tc('cancel')}
            </Button>
          )}
        </div>
      </div>

      {error && <p className="text-sm text-destructive print:hidden">{error}</p>}

      {/*
        Closing is reversible (there is a «Повернути в роботу» button) but
        it is still a statement to the shop floor, so it is confirmed —
        and the confirmation names the consequence instead of asking
        «ви впевнені?»: how many lines stay unissued, and that the
        remainder can still be asked for on a new заявка.
      */}
      <Dialog open={closing} onOpenChange={(open) => { setClosing(open); if (!open) setCloseReason(''); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('issueRequestCloseTitle')}</DialogTitle>
            <DialogDescription>{t('issueRequestCloseDescription', { lines: outstandingLines })}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="close-reason">{t('issueRequestCloseReason')}</Label>
            <Textarea
              id="close-reason"
              rows={2}
              value={closeReason}
              onChange={(event) => setCloseReason(event.target.value)}
              placeholder={t('issueRequestCloseReasonPlaceholder')}
              maxLength={500}
            />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {tc('cancel')}
              </Button>
            </DialogClose>
            <Button type="button" onClick={handleClose} disabled={close.isPending}>
              {t('issueRequestCloseConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Stated plainly, because the whole design rests on it. */}
      {!closed && !isDraft && (
        <>
          <p className="text-xs text-muted-foreground print:hidden">{t('issueRequestWriteOffHint')}</p>
          {/*
           * Said out loud because the screen looks like it caps you
           * (2026-12-13 — "комірник може видати ж і більше не тільки
           * менше"). It never did: issue() has no ceiling at requiredQty
           * on purpose — see its own comment — and this input has no max.
           */}
          <p className="text-xs text-muted-foreground print:hidden">{t('issueRequestOverIssueHint')}</p>
        </>
      )}
      {isDraft && <p className="text-xs text-muted-foreground print:hidden">{t('issueRequestDraftHint')}</p>}

      <Card>
        <CardHeader className="print:hidden">
          <CardTitle className="text-base">{t('issueRequestLinesTitle', { count: request.lines.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12 print:hidden" />
                <TableHead>{t('issueRequestArticle')}</TableHead>
                <TableHead>{t('issueRequestName')}</TableHead>
                <TableHead numeric>{t('issueRequestRequired')}</TableHead>
                <TableHead numeric>{t('issueRequestInStock')}</TableHead>
                <TableHead numeric>{t('issueRequestIssued')}</TableHead>
                {!isDraft && (
                  <TableHead numeric className="print:hidden">
                    {t('issueRequestPicked')}
                  </TableHead>
                )}
                {canManageDraft && isDraft && <TableHead className="w-10 print:hidden" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {request.lines.map((line) => {
                const outstanding = line.requiredQty - line.issuedQty;
                const short = line.stockQty + 0.0005 < outstanding;
                return (
                  <TableRow key={line.id}>
                    <TableCell className="print:hidden">
                      <Avatar src={photosByProduct?.[line.productId]?.[0]?.downloadUrl} size="sm" />
                    </TableCell>
                    <TableCell className="font-medium tabular-nums">{line.article}</TableCell>
                    <TableCell>
                      {line.name}
                      {line.note && <span className="block text-xs text-muted-foreground">{line.note}</span>}
                    </TableCell>
                    <TableCell numeric>
                      {(canIssue || canManageDraft) && !closed ? (
                        <Input
                          type="number"
                          step="any"
                          min={0}
                          className="w-24 text-right print:hidden"
                          value={required[line.id] ?? ''}
                          onChange={(e) => setRequired((prev) => ({ ...prev, [line.id]: e.target.value }))}
                        />
                      ) : (
                        line.requiredQty
                      )}
                    </TableCell>
                    {/* Short lines are flagged rather than blocked — the shop may still want what there is. */}
                    <TableCell numeric className={short ? 'text-destructive' : undefined}>
                      {line.stockQty}
                      {line.unit ? ` ${line.unit}` : ''}
                    </TableCell>
                    <TableCell numeric>{line.issuedQty > 0 ? line.issuedQty : '—'}</TableCell>
                    {/* "Зібрано" is the storekeeper's column and means nothing
                        before they have the document. */}
                    {!isDraft && (
                      <TableCell numeric className="print:hidden">
                        {canIssue && !closed ? (
                          <Input
                            type="number"
                            step="any"
                            min={0}
                            className="w-24 text-right"
                            value={picked[line.id] ?? ''}
                            onChange={(e) => setPicked((prev) => ({ ...prev, [line.id]: e.target.value }))}
                          />
                        ) : (
                          line.pickedQty || '—'
                        )}
                      </TableCell>
                    )}
                    {canManageDraft && isDraft && (
                      <TableCell className="print:hidden">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={tc('delete')}
                          disabled={removeLine.isPending}
                          onClick={() => handleRemoveLine(line.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          {/* Adding is draft-only: once the storekeeper has the sheet,
              changing what it asks for behind their back is how a pick
              list and a shelf stop agreeing. */}
          {canManageDraft && isDraft && (
            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-4 print:hidden">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label>{t('issueRequestAddLineProduct')}</Label>
                <ProductPicker value={newProductId} onChange={(id) => setNewProductId(id)} />
              </div>
              <div className="w-28 space-y-1.5">
                <Label htmlFor="new-line-qty">{t('issueRequestRequired')}</Label>
                <Input
                  id="new-line-qty"
                  type="number"
                  step="any"
                  min={0}
                  className="text-right"
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddLine}
                disabled={addLine.isPending || !newProductId || !(Number(newQty) > 0)}
              >
                <Plus className="mr-1.5 h-4 w-4" />
                {t('issueRequestAddLine')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {request.issuedBy && (
        <p className="text-sm text-muted-foreground">
          {t('issueRequestIssuedBy', { name: request.issuedBy.fullName })}
        </p>
      )}
    </div>
  );
}
