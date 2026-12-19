'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronDown, ChevronRight, Loader2, Pencil, Plus, Printer, Trash2, TriangleAlert } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { LoadingBlock } from '@/components/ui/loading-block';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  useAssignStockGroup,
  useCreateStockGroup,
  useDeleteStockGroup,
  useRenameStockGroup,
  useStockCost,
  useStockGroups,
} from '@/lib/hooks/use-reports';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { getStockCostPdf, type StockCostGroup } from '@/lib/api-client/reports';

/** Moving a product out of every group — a real destination, not an absence. */
const UNGROUPED = 'none';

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
  const [newGroup, setNewGroup] = useState('');
  /*
   * Which products go on the printed sheet. `null` means "everything",
   * which is deliberately NOT the same as "all of them ticked": a report
   * that defaults to the whole warehouse keeps working when stock
   * arrives after the page was opened, where a pre-filled set of ids
   * would quietly print yesterday's list.
   */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [printing, setPrinting] = useState(false);
  const { data, isLoading } = useStockCost(groupBy);
  const { data: stockGroups } = useStockGroups();
  const createGroup = useCreateStockGroup();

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
        <div className="flex items-center gap-4">
          <Button
            variant="outline"
            disabled={printing || selected?.size === 0}
            onClick={async () => {
              setPrinting(true);
              try {
                const blob = await getStockCostPdf({
                  groupBy,
                  productIds: selected ? [...selected] : undefined,
                });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'Собівартість-складу.pdf';
                a.click();
                URL.revokeObjectURL(url);
              } finally {
                setPrinting(false);
              }
            }}
          >
            {printing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
            {selected ? t('printSelected', { count: selected.size }) : t('printAll')}
          </Button>
          <div className="text-right">
            <div className="text-xs uppercase tracking-wide text-muted-foreground">{t('stockAtCost')}</div>
            <div className="text-2xl font-semibold tabular-nums">{eur(data?.totalCost ?? 0)}</div>
          </div>
        </div>
      </div>

      <Card className="divide-y">
        {(data?.groups ?? []).map((group) => (
          <GroupRow
            key={group.key}
            group={group}
            editable={groupBy === 'group'}
            groups={stockGroups ?? []}
            selected={selected}
            onToggleItem={(productId) =>
              setSelected((prev) => {
                // First tick starts from everything already on the sheet,
                // so ticking one box does not silently drop the rest.
                const base = prev ?? new Set((data?.groups ?? []).flatMap((g) => g.items.map((i) => i.productId)));
                const next = new Set(base);
                if (next.has(productId)) next.delete(productId);
                else next.add(productId);
                return next;
              })
            }
            onToggleGroup={(groupItems, include) =>
              setSelected((prev) => {
                const base = prev ?? new Set((data?.groups ?? []).flatMap((g) => g.items.map((i) => i.productId)));
                const next = new Set(base);
                for (const id of groupItems) (include ? next.add(id) : next.delete(id));
                return next;
              })
            }
          />
        ))}
      </Card>

      {/*
        Creating a group lives on this page and not in settings: the
        moment you need a new one is the moment you are looking at a
        product sitting in the wrong place.
      */}
      {groupBy === 'group' ? (
        <div className="flex items-end gap-2">
          <Input
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            placeholder={t('newGroupPlaceholder')}
            className="max-w-64"
          />
          <Button
            variant="outline"
            disabled={newGroup.trim() === '' || createGroup.isPending}
            onClick={async () => {
              await createGroup.mutateAsync(newGroup.trim());
              setNewGroup('');
            }}
          >
            <Plus className="mr-1 h-4 w-4" />
            {t('addGroup')}
          </Button>
        </div>
      ) : null}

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

      {selected ? (
        <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setSelected(null)}>
          {t('resetSelection')}
        </button>
      ) : null}
    </div>
  );
}

function GroupRow({
  group,
  editable,
  groups,
  selected,
  onToggleItem,
  onToggleGroup,
}: {
  group: StockCostGroup;
  /** `null` = the whole warehouse is on the sheet; a set = exactly these products. */
  selected: Set<string> | null;
  onToggleItem: (productId: string) => void;
  onToggleGroup: (productIds: string[], include: boolean) => void;
  /** Only the group view can be edited — «by supplier» is a lens over the same products, not a thing you can rename. */
  editable: boolean;
  groups: Array<{ id: string; name: string }>;
}) {
  const t = useTranslations('reports');
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(group.name);
  /*
   * Photos are fetched per OPENED group, not for the whole warehouse:
   * `enabled` on the hook keeps a closed group from asking for anything,
   * so opening «Короба» costs five thumbnails rather than 130.
   *
   * Fetched here rather than returned by the report itself on purpose —
   * these are presigned URLs with a lifetime, and baking them into a
   * cached valuation response would hand out links that expire while the
   * page is still on screen.
   */
  const productIds = useMemo(() => (open ? group.items.map((i) => i.productId) : []), [open, group.items]);
  const { data: photosByProduct } = useFilesForEntities('Product', productIds, 'PRODUCT_PHOTO');
  const rename = useRenameStockGroup();
  const remove = useDeleteStockGroup();
  const assign = useAssignStockGroup();
  const isRealGroup = editable && group.key !== UNGROUPED;
  const ids = group.items.map((i) => i.productId);
  const chosen = ids.filter((id) => !selected || selected.has(id)).length;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted"
      >
        {/* Whole group in or out of the printed sheet in one click. */}
        <input
          type="checkbox"
          className="shrink-0"
          checked={chosen === ids.length}
          ref={(el) => {
            // Partly chosen is its own state, not "off" — otherwise a
            // group with one item excluded looks exactly like one left
            // out entirely.
            if (el) el.indeterminate = chosen > 0 && chosen < ids.length;
          }}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => onToggleGroup(ids, e.target.checked)}
          aria-label={group.name}
        />
        {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
        {renaming ? (
          <span className="flex flex-1 items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 max-w-64" autoFocus />
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                await rename.mutateAsync({ id: group.key, name });
                setRenaming(false);
              }}
            >
              <Check className="h-4 w-4" />
            </Button>
          </span>
        ) : (
          <span className="flex-1 font-medium">{group.name}</span>
        )}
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
        {isRealGroup && !renaming ? (
          <span className="flex gap-1" onClick={(e) => e.stopPropagation()}>
            <Button size="sm" variant="ghost" aria-label={t('renameGroup')} onClick={() => setRenaming(true)}>
              <Pencil className="h-4 w-4" />
            </Button>
            {/* Its products are not deleted — they fall back into «Без групи». */}
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('deleteGroup')}
              title={t('deleteGroupHint')}
              onClick={() => remove.mutateAsync(group.key)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </span>
        ) : null}
      </button>

      {open ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10" />
              <TableHead className="w-16" />
              <TableHead className="w-32">{t('article')}</TableHead>
              <TableHead>{t('productName')}</TableHead>
              <TableHead className="w-28 text-right">{t('qty')}</TableHead>
              <TableHead className="w-32 text-right">{t('unitCost')}</TableHead>
              <TableHead className="w-36 text-right">{t('lineCost')}</TableHead>
              {editable ? <TableHead className="w-52">{t('moveToGroup')}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.items.map((item) => (
              <TableRow key={item.productId}>
                <TableCell>
                  <input
                    type="checkbox"
                    checked={!selected || selected.has(item.productId)}
                    onChange={() => onToggleItem(item.productId)}
                    aria-label={item.article}
                  />
                </TableCell>
                <TableCell>
                  <Avatar src={photosByProduct?.[item.productId]?.[0]?.downloadUrl} size="lg" alt={item.name} />
                </TableCell>
                <TableCell className="font-medium">{item.article}</TableCell>
                <TableCell>{item.name}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {num(item.qty)} {item.unit ?? ''}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {item.missingPrice ? <span className="text-amber-600">{t('noPrice')}</span> : eur(item.unitCost)}
                </TableCell>
                <TableCell className="text-right tabular-nums">{eur(item.cost)}</TableCell>
                {editable ? (
                  <TableCell>
                    {/* Moving one product is one action — no select-then-apply, because correcting a single misfiled part is the common case. */}
                    <Select
                      value={group.key}
                      onValueChange={(value) =>
                        assign.mutateAsync({
                          productIds: [item.productId],
                          stockGroupId: value === UNGROUPED ? null : value,
                        })
                      }
                    >
                      <SelectTrigger className="h-8">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {groups.map((g) => (
                          <SelectItem key={g.id} value={g.id}>
                            {g.name}
                          </SelectItem>
                        ))}
                        <SelectItem value={UNGROUPED}>{t('ungrouped')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                ) : null}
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
