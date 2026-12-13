'use client';

import { useTranslations } from 'next-intl';
import { ArrowRight, TrendingDown, TrendingUp } from 'lucide-react';
import { useProductPriceHistory } from '@/lib/hooks/use-catalog';
import type { ProductPriceChange } from '@/lib/api-client/catalog';
import { formatEur, cn } from '@/lib/utils';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

/**
 * Історія німецьких цін (2026-12-13 — "вносимо нову ціну німецьку з пдв
 * і без пдв вона застосовується але також бачимо і стару ціну яка була
 * до цього а потім якщо знову ціни змінилисб то також бачимо попередні").
 *
 * Newest first, each line reading `було → стало` with the direction
 * coloured, because the question people actually arrive with is "did it
 * go up, and by how much". Entries appear only for real movements (see
 * ProductPriceHistoryService), so the list is short and worth reading.
 *
 * The card hides itself while there is nothing to show — on a catalogue
 * of 471 products, most of which will never change price again, an empty
 * «Історія» block on every card would be pure noise.
 */
export function ProductPriceHistory({ productId }: { productId: string }) {
  const t = useTranslations('catalog');
  const { data: history } = useProductPriceHistory(productId);

  if (!history?.length) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('priceHistoryTitle')}</CardTitle>
        <CardDescription>{t('priceHistoryDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-border">
          {history.map((change) => (
            <li key={change.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-sm text-muted-foreground">
                  {change.field === 'GERMAN_EXCL_VAT' ? t('germanPriceExclVat') : t('germanPriceInclVat')}
                </span>
                <PriceMove change={change} />
                {change.source === 'IMPORT' && <Badge variant="secondary">{t('priceHistorySourceImport')}</Badge>}
              </div>
              <span className="shrink-0 text-xs text-muted-foreground">
                {new Date(change.changedAt).toLocaleString()}
                {change.changedBy ? ` · ${change.changedBy.fullName}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function PriceMove({ change }: { change: ProductPriceChange }) {
  const t = useTranslations('catalog');
  // Up/down only makes sense between two real numbers: a first-ever
  // price is not a rise, and a cleared one is not a fall.
  const direction =
    change.oldValue !== null && change.newValue !== null ? Math.sign(change.newValue - change.oldValue) : 0;

  return (
    <span className="flex items-center gap-1.5 text-sm">
      <span className="tabular-nums text-muted-foreground line-through">
        {change.oldValue !== null ? formatEur(change.oldValue) : t('priceHistoryNoPrice')}
      </span>
      <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      <span
        className={cn(
          'font-medium tabular-nums',
          direction > 0 && 'text-destructive',
          direction < 0 && 'text-success',
        )}
      >
        {change.newValue !== null ? formatEur(change.newValue) : t('priceHistoryCleared')}
      </span>
      {direction > 0 && <TrendingUp className="h-3.5 w-3.5 text-destructive" aria-hidden="true" />}
      {direction < 0 && <TrendingDown className="h-3.5 w-3.5 text-success" aria-hidden="true" />}
    </span>
  );
}
