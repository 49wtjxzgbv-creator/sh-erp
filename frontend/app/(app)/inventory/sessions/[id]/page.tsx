'use client';

import { useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import {
  useInventorySessions,
  useInventorySessionItems,
  useRecordInventoryCount,
  useCompleteInventorySession,
} from '@/lib/hooks/use-inventory';
import { useProductsByIds } from '@/lib/hooks/use-catalog';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Avatar } from '@/components/ui/avatar';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog';
import { RequirePermission } from '@/components/domain/auth/require-permission';
import { cn } from '@/lib/utils';

/**
 * Один сеанс інвентаризації — the counting sheet itself.
 *
 * Rebuilt 2026-12-13 ("у інвентаризації не розумію пунктів фактично і
 * пораховано, там пробіли, і пункт дії він редагується"). It had three
 * columns describing one fact: «Фактично» showed the saved number,
 * «Пораховано» showed a tick that meant nothing more than "Фактично is
 * filled in", and the field you actually typed into lived under
 * «Дії» — so the column you read and the column you wrote were
 * different ones, and two of the three were blank until you got there.
 *
 * Now there is one «Фактично» column, and it IS the input — the same
 * type-and-leave editing as Комірка and Кількість on Залишки. What the
 * sheet gains instead is the number nobody could see before:
 * «Розходження», фактично minus очікувано, which is the entire reason
 * the count exists and what the closing movement will be.
 */
export default function InventorySessionDetailPage() {
  const params = useParams<{ id: string }>();
  const t = useTranslations('inventory');
  const tCatalog = useTranslations('catalog');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();

  const { data: sessions } = useInventorySessions();
  const session = sessions?.find((s) => s.id === params.id);
  const { data: items, isLoading } = useInventorySessionItems(params.id);
  const recordCount = useRecordInventoryCount(params.id);
  const completeSession = useCompleteInventorySession(params.id);

  // InventorySessionItem is a thin count-ledger row (no Product join) —
  // same productId-resolution shape as Stock Levels' own list.
  const productIds = useMemo(() => Array.from(new Set((items ?? []).map((i) => i.productId))), [items]);
  const { data: productsById } = useProductsByIds(productIds);
  const { data: photosByProduct } = useFilesForEntities('Product', productIds, 'PRODUCT_PHOTO');

  const [savingProductId, setSavingProductId] = useState<string | null>(null);
  /*
   * Which rows the person actually touched (2026-12-13 — "зроби щоб
   * графа фактично була автоматично заповнена кількістю очікувано але
   * було можна редагувати").
   *
   * The pre-filled number is a SUGGESTION, so simply tabbing past a row
   * must not record a count: otherwise running the cursor down a
   * 143-row sheet would mark everything as counted-and-matching without
   * anybody looking at a shelf, and завершення would then reconcile
   * nothing while claiming the stock was verified. A row is saved when
   * it is edited, or when Enter confirms it as it stands.
   */
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [completeResult, setCompleteResult] = useState<number | null>(null);

  const isOpen = session?.status === 'IN_PROGRESS';

  /** Counted vs. left to count, and how many disagree with the shelf. */
  const progress = useMemo(() => {
    const rows = items ?? [];
    const counted = rows.filter((i) => i.counted).length;
    const discrepancies = rows.filter((i) => i.counted && Number(i.actualQty ?? 0) !== Number(i.expectedQty)).length;
    return { total: rows.length, counted, discrepancies };
  }, [items]);

  async function handleCount(productId: string, raw: string) {
    const value = raw.trim();
    if (value === '') return;
    const actualQty = Number(value);
    if (!Number.isFinite(actualQty) || actualQty < 0) {
      setError(tc('error'));
      return;
    }
    setError(null);
    setSavingProductId(productId);
    try {
      await recordCount.mutateAsync({ productId, actualQty });
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    } finally {
      setSavingProductId(null);
    }
  }

  async function handleComplete() {
    setError(null);
    try {
      const result = await completeSession.mutateAsync();
      setCompleteResult(result.discrepanciesReconciled);
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  return (
    <RequirePermission permission="inventory-sessions:manage" redirectTo="/inventory">
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">{session?.name ?? '…'}</h1>
          {session && (
            <Badge variant={session.status === 'COMPLETED' ? 'success' : 'outline'} className="mt-1">
              {session.status === 'COMPLETED' ? t('statusCompleted') : t('statusInProgress')}
            </Badge>
          )}
        </div>
        {isOpen && (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="destructive">{t('completeSession')}</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('completeSession')}</DialogTitle>
                <DialogDescription>{t('completeSessionConfirm')}</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">{tc('cancel')}</Button>
                </DialogClose>
                <Button variant="destructive" loading={completeSession.isPending} onClick={handleComplete}>
                  {tc('confirm')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>

      {items && items.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('sessionProgress', { counted: progress.counted, total: progress.total })}
          {progress.discrepancies > 0 && (
            <span className="ml-2 font-medium text-destructive">
              {t('sessionDiscrepancies', { count: progress.discrepancies })}
            </span>
          )}
        </p>
      )}

      {isOpen && items && items.length > 0 && <p className="text-xs text-muted-foreground">{t('sessionCountHint')}</p>}

      {completeResult !== null && (
        <p className="text-sm text-success">
          {t('discrepanciesReconciled')}: {completeResult}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10 text-right">{tc('rowNumber')}</TableHead>
            <TableHead>{tCatalog('photo')}</TableHead>
            <TableHead>{tCatalog('article')}</TableHead>
            <TableHead>{tCatalog('name')}</TableHead>
            <TableHead numeric>{t('expectedQty')}</TableHead>
            <TableHead numeric>{t('actualQty')}</TableHead>
            <TableHead numeric>{t('varianceQty')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading ? (
            <TableRow>
              <TableCell colSpan={7} className="py-6 text-center text-muted-foreground">
                {tc('loading')}
              </TableCell>
            </TableRow>
          ) : !items || items.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="py-6 text-center text-muted-foreground">
                {tc('noResults')}
              </TableCell>
            </TableRow>
          ) : (
            items.map((item, rowIndex) => {
              const product = productsById?.get(item.productId);
              return (
              <TableRow key={item.id}>
                <TableCell className="text-right text-muted-foreground">{rowIndex + 1}</TableCell>
                <TableCell>
                  <Avatar src={photosByProduct?.[item.productId]?.[0]?.downloadUrl} size="sm" />
                </TableCell>
                <TableCell>{product?.article ?? '—'}</TableCell>
                <TableCell>{product?.name ?? item.productId}</TableCell>
                <TableCell numeric className="tabular-nums">{item.expectedQty}</TableCell>
                <TableCell numeric>
                  {isOpen ? (
                    <Input
                      // Uncontrolled and keyed on the SAVED value: after a
                      // save + refetch a defaultValue input would otherwise
                      // keep showing whatever was typed over it. Same
                      // pattern as the Комірка cell on Залишки.
                      key={`${item.productId}-${item.actualQty ?? ''}`}
                      type="number"
                      step="any"
                      min={0}
                      // Pre-filled with what the system expects, so the
                      // common case — it matches — needs no typing at
                      // all, and the uncommon one is a correction rather
                      // than an entry from scratch.
                      defaultValue={item.actualQty ?? item.expectedQty}
                      className={cn(
                        'h-8 w-24 text-right',
                        // Until the row is actually counted the number in
                        // the box is the system's guess, not a fact, and
                        // it should not read like one.
                        !item.counted && !touched.has(item.productId) && 'text-muted-foreground',
                        savingProductId === item.productId && 'opacity-50',
                      )}
                      onChange={() => setTouched((prev) => (prev.has(item.productId) ? prev : new Set(prev).add(item.productId)))}
                      onBlur={(e) => {
                        if (!touched.has(item.productId)) return;
                        if (e.target.value.trim() === String(item.actualQty ?? '')) return;
                        handleCount(item.productId, e.target.value);
                      }}
                      // Enter confirms the row as it stands — the way to
                      // accept the pre-filled number without retyping it.
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        setTouched((prev) => new Set(prev).add(item.productId));
                        handleCount(item.productId, (e.target as HTMLInputElement).value);
                        (e.target as HTMLInputElement).blur();
                      }}
                    />
                  ) : (
                    <span className="tabular-nums">{item.actualQty ?? '—'}</span>
                  )}
                </TableCell>
                <TableCell numeric>
                  {item.counted ? (
                    (() => {
                      const variance = Number(item.actualQty ?? 0) - Number(item.expectedQty);
                      if (variance === 0) return <span className="text-muted-foreground">0</span>;
                      return (
                        <span className={cn('font-medium tabular-nums', variance > 0 ? 'text-success' : 'text-destructive')}>
                          {variance > 0 ? `+${variance}` : variance}
                        </span>
                      );
                    })()
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
    </div>
    </RequirePermission>
  );
}
