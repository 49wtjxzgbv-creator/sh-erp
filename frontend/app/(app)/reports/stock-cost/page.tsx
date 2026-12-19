'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, TriangleAlert } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LoadingBlock } from '@/components/ui/loading-block';
import { useStockCost } from '@/lib/hooks/use-reports';
import type { StockCostGroup } from '@/lib/api-client/reports';

/**
 * What the warehouse is worth at cost, and what makes it up (2026-12-19
 * — "детально бачити що скільки коштує по собівартості ... і коли цікаво
 * натискати наприклад на короба бачити які є яка кількість по кожному
 * коробу і яка їх собівартість").
 *
 * Groups collapsed by default, because the question this page answers
 * first is "what is the warehouse worth and where does it sit" — the
 * detail is what you open when one of the figures surprises you.
 */
export default function StockCostPage() {
  const t = useTranslations('reports');
  const [groupBy, setGroupBy] = useState<'group' | 'supplier'>('group');
  const { data, isLoading } = useStockCost(groupBy);

  if (isLoading) return <LoadingBlock />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={groupBy} onValueChange={(v) => setGroupBy(v as 'group' | 'supplier')}>
          <TabsList>
            <TabsTrigger value="group">{t('byStockGroup')}</TabsTrigger>
            <TabsTrigger value="supplier">{t('bySupplier')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="text-right">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">{t('stockAtCost')}</div>
          <div className="text-2xl font-semibold tabular-nums">{eur(data?.totalCost ?? 0)}</div>
        </div>
      </div>

      <Card className="divide-y">
        {(data?.groups ?? []).map((group) => (
          <GroupRow key={group.key} group={group} />
        ))}
      </Card>

      {data && data.finishedGoods.units > 0 ? (
        <Card className="space-y-2 p-4">
          <div className="flex items-baseline justify-between">
            <h2 className="font-semibold">{t('finishedGoodsInStock')}</h2>
            <span className="text-lg font-semibold tabular-nums">{eur(data.finishedGoods.totalCost)}</span>
          </div>
          {/*
            Kept out of the total above on purpose: these carry the cost
            actually recorded when they were produced, while every product
            line is a current price times a quantity. Adding the two
            together would sum a fact and an estimate.
          */}
          <p className="text-xs text-muted-foreground">{t('finishedGoodsHint', { units: data.finishedGoods.units })}</p>
          <Table>
            <TableBody>
              {data.finishedGoods.items.map((i) => (
                <TableRow key={i.assemblyId}>
                  <TableCell className="w-28 font-medium">{i.article ?? '—'}</TableCell>
                  <TableCell>{i.name}</TableCell>
                  <TableCell className="w-24 text-right tabular-nums">{i.units}</TableCell>
                  <TableCell className="w-36 text-right tabular-nums">{eur(i.cost)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}

function GroupRow({ group }: { group: StockCostGroup }) {
  const t = useTranslations('reports');
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted"
      >
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        <span className="flex-1 font-medium">{group.name}</span>
        {/* A group whose total rests on incomplete prices says so before it is believed. */}
        {group.missingPriceCount > 0 ? (
          <span className="flex items-center gap-1 text-xs text-amber-600">
            <TriangleAlert className="h-3.5 w-3.5" />
            {t('missingPrices', { count: group.missingPriceCount })}
          </span>
        ) : null}
        <span className="w-24 text-right text-sm text-muted-foreground tabular-nums">
          {t('positions', { count: group.itemCount })}
        </span>
        <span className="w-36 text-right font-semibold tabular-nums">{eur(group.totalCost)}</span>
      </button>

      {open ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-32">{t('article')}</TableHead>
              <TableHead>{t('productName')}</TableHead>
              <TableHead className="w-28 text-right">{t('qty')}</TableHead>
              <TableHead className="w-32 text-right">{t('unitCost')}</TableHead>
              <TableHead className="w-36 text-right">{t('lineCost')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.items.map((item) => (
              <TableRow key={item.productId}>
                <TableCell className="font-medium">{item.article}</TableCell>
                <TableCell>{item.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {num(item.qty)} {item.unit ?? ''}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {item.missingPrice ? <span className="text-amber-600">{t('noPrice')}</span> : eur(item.unitCost)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{eur(item.cost)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </div>
  );
}

function eur(n: number): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
}

function num(n: number): string {
  return new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 3 }).format(n);
}
