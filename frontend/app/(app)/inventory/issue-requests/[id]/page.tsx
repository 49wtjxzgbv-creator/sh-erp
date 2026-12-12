'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Check, Printer, Save, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { useHasPermission } from '@/lib/hooks/use-roles';
import {
  useCancelMaterialIssueRequest,
  useIssueMaterialIssueRequest,
  useMaterialIssueRequest,
  useSaveMaterialIssuePicked,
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
  const canIssue = useHasPermission('stock:adjust');
  const canCancel = useHasPermission('customer-orders:manage');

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

  const closed = request?.status === 'ISSUED' || request?.status === 'CANCELLED';

  const pickedTotal = useMemo(
    () => Object.values(picked).reduce((sum, value) => sum + (Number(value) || 0), 0),
    [picked],
  );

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
            <Link className="underline" href={`/sales/${request.customerOrder.id}`}>
              {request.customerOrder.orderNumber}
            </Link>
            {request.customerOrder.clientName ? ` · ${request.customerOrder.clientName}` : ''}
          </p>
          {request.comment && <p className="mt-1 text-sm">{request.comment}</p>}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => window.print()}>
            <Printer className="mr-1.5 h-4 w-4" />
            {t('issueRequestPrint')}
          </Button>
          {canIssue && !closed && (
            <Button type="button" variant="outline" onClick={handleSave} disabled={savePicked.isPending}>
              <Save className="mr-1.5 h-4 w-4" />
              {t('issueRequestSavePicked')}
            </Button>
          )}
          {canIssue && !closed && (
            <Button type="button" onClick={handleIssue} disabled={issue.isPending || pickedTotal <= 0}>
              <Check className="mr-1.5 h-4 w-4" />
              {t('issueRequestConfirm')}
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

      {/* Stated plainly, because the whole design rests on it. */}
      {!closed && (
        <p className="text-xs text-muted-foreground print:hidden">{t('issueRequestWriteOffHint')}</p>
      )}

      <Card>
        <CardHeader className="print:hidden">
          <CardTitle className="text-base">{t('issueRequestLinesTitle', { count: request.lines.length })}</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('issueRequestArticle')}</TableHead>
                <TableHead>{t('issueRequestName')}</TableHead>
                <TableHead numeric>{t('issueRequestRequired')}</TableHead>
                <TableHead numeric>{t('issueRequestInStock')}</TableHead>
                <TableHead numeric>{t('issueRequestIssued')}</TableHead>
                <TableHead numeric className="print:hidden">
                  {t('issueRequestPicked')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {request.lines.map((line) => {
                const outstanding = line.requiredQty - line.issuedQty;
                const short = line.stockQty + 0.0005 < outstanding;
                return (
                  <TableRow key={line.id}>
                    <TableCell className="font-medium tabular-nums">{line.article}</TableCell>
                    <TableCell>
                      {line.name}
                      {line.note && <span className="block text-xs text-muted-foreground">{line.note}</span>}
                    </TableCell>
                    <TableCell numeric>
                      {canIssue && !closed ? (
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
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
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
