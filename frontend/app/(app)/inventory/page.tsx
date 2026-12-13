'use client';

import { useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { type ColumnDef } from '@tanstack/react-table';
import { ArrowLeftRight, FileUp, PackagePlus, Plus } from 'lucide-react';
import { useStockLevels, useWarehouses, useRecordStockMovement } from '@/lib/hooks/use-inventory';
import { useProductsByIds } from '@/lib/hooks/use-catalog';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { updateProduct } from '@/lib/api-client/catalog';
import { useApiErrorMessage } from '@/lib/api-error-message';
import type { WarehouseStock } from '@/lib/api-client/inventory';
import { DataTable } from '@/components/domain/data-table/data-table';
import { ColumnVisibilityMenu } from '@/components/domain/data-table/column-visibility-menu';
import { Button } from '@/components/ui/button';
import { Avatar } from '@/components/ui/avatar';
import { Input } from '@/components/ui/input';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { RecordMovementDialog } from '@/components/domain/inventory/record-movement-dialog';
import { ReceiveStockDialog } from '@/components/domain/inventory/receive-stock-dialog';
import { MoveStockDialog } from '@/components/domain/inventory/move-stock-dialog';
import { ReservationBreakdownPopover } from '@/components/domain/inventory/reservation-breakdown-popover';
import { ShortageBreakdownPopover } from '@/components/domain/inventory/shortage-breakdown-popover';
import { LearnThisButton } from '@/components/domain/training/learn-this-button';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { cn } from '@/lib/utils';

// "приховувати стовпці" (2026-08-28 user request): same reusable
// ColumnVisibilityMenu/hiddenColumnIds pattern already used on the BOM
// grid (app/(app)/bom/page.tsx) — a plain Set persisted to localStorage,
// nothing hidden by default (every column here is load-bearing for
// day-to-day warehouse work, unlike BOM's optional cost breakdown columns).
const HIDDEN_COLUMNS_KEY = 'sh-erp-inventory-hidden-columns-v1';

/**
 * Sentinels for the Категорія/Товарна група selects. A Select item cannot
 * carry an empty value, and "not filtered" and "filtered to the products
 * with nothing filled in" are two different things that both need one.
 */
const ALL = '__all__';
const NONE = '__none__';

function matchesFacet(value: string | null | undefined, selected: string): boolean {
  if (selected === ALL) return true;
  const own = value?.trim() ?? '';
  return selected === NONE ? own === '' : own === selected;
}

function loadHiddenColumns(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(HIDDEN_COLUMNS_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

export default function StockLevelsPage() {
  const t = useTranslations('inventory');
  const tCatalog = useTranslations('catalog');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const qc = useQueryClient();
  const searchParams = useSearchParams();
  const [warehouseId, setWarehouseId] = useState<string | undefined>(undefined);
  // `?search=` (2026-09-24 user request): the "insufficient stock" shortage
  // list now links a component's article straight here, in a new tab — the
  // article text goes right into this same client-side name/article filter
  // (see filteredLevels below), no separate id-based highlighting needed.
  const [search, setSearch] = useState(() => searchParams.get('search') ?? '');
  const [category, setCategory] = useState<string>(ALL);
  const [productGroup, setProductGroup] = useState<string>(ALL);
  const [movementOpen, setMovementOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [savingCell, setSavingCell] = useState<string | null>(null);
  const [savingQty, setSavingQty] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(loadHiddenColumns);

  const columnOptions = useMemo(
    () => [
      { id: 'photo', label: tCatalog('photo') },
      { id: 'article', label: tCatalog('article') },
      { id: 'name', label: tCatalog('name') },
      { id: 'cell', label: tCatalog('cell') },
      { id: 'warehouseId', label: t('warehouse') },
      { id: 'qty', label: t('qty') },
      { id: 'reservedQty', label: t('reservedQty') },
      { id: 'availableQty', label: t('availableQty') },
      { id: 'globalShortageQty', label: t('globalShortageQty') },
    ],
    [t, tCatalog],
  );

  function toggleColumn(id: string) {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        window.localStorage.setItem(HIDDEN_COLUMNS_KEY, JSON.stringify(Array.from(next)));
      } catch {
        // best-effort persistence only
      }
      return next;
    });
  }

  const { data: warehouses } = useWarehouses();
  const { data: levels, isLoading } = useStockLevels({ warehouseId });
  const recordMovement = useRecordStockMovement();
  const canAdjustStock = useHasPermission('stock:adjust');
  const canWriteProducts = useHasPermission('products:write');

  const warehouseName = useMemo(() => {
    const map = new Map<string, string>();
    warehouses?.forEach((w) => map.set(w.id, w.name));
    return map;
  }, [warehouses]);

  // GET /stock/levels is a thin pass-through over WarehouseStock (no
  // Product join), so productId is resolved into a name/article/photo
  // client-side via one batch call each — GET /products/batch and
  // GET /files/batch, same N-request-avoidance shape already used by
  // Catalog/BOM's list views (see products.controller.ts's own comment).
  const productIds = useMemo(() => Array.from(new Set((levels ?? []).map((l) => l.productId))), [levels]);
  const { data: productsById } = useProductsByIds(productIds);
  const { data: photosByProduct } = useFilesForEntities('Product', productIds, 'PRODUCT_PHOTO');

  /*
   * Категорія / Товарна група filters (2026-12-13 — "зроби на складі
   * також фільтр пошуку по категоріях і товарних групах").
   *
   * The option lists are derived from the products actually on this
   * screen rather than from a fixed list, because `category` and
   * `productGroup` are free-text columns on Product — there is no
   * category table to read, and whatever someone typed into the
   * catalogue is the only truth about what exists.
   *
   * «Без категорії»/«Без групи» are real options on purpose: on this
   * company's data 228 of 471 products have no category and 348 have no
   * group, so "show me the ones nobody filled in" is the filter most
   * likely to get used first.
   */
  const { categories, productGroups } = useMemo(() => {
    const cats = new Set<string>();
    const groups = new Set<string>();
    for (const productId of productIds) {
      const p = productsById?.get(productId);
      if (p?.category?.trim()) cats.add(p.category.trim());
      if (p?.productGroup?.trim()) groups.add(p.productGroup.trim());
    }
    const byName = (a: string, b: string) => a.localeCompare(b, 'uk');
    return { categories: Array.from(cats).sort(byName), productGroups: Array.from(groups).sort(byName) };
  }, [productIds, productsById]);

  // Client-side, same reason `levels` is resolved against Product client-side
  // above: GET /stock/levels has no Product join to filter by name/article
  // server-side against.
  const filteredLevels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q && category === ALL && productGroup === ALL) return levels ?? [];
    return (levels ?? []).filter((l) => {
      const p = productsById?.get(l.productId);
      if (!p) return false;
      if (q && !(p.article.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))) return false;
      if (!matchesFacet(p.category, category)) return false;
      if (!matchesFacet(p.productGroup, productGroup)) return false;
      return true;
    });
  }, [levels, productsById, search, category, productGroup]);

  // `cell` ("Комірка" — bin/shelf location) lives on `Product`, not per
  // warehouse (schema.prisma), so editing it here is a plain
  // `PATCH /products/:id` — the same field the Catalog grid already edits.
  // Invalidating the `products` query family (not just this page's own
  // `products/batch` cache) is what makes the edit show up everywhere else
  // that reads it (Catalog grid, product detail page), not just here.
  async function saveCell(productId: string, value: string) {
    setRowError(null);
    setSavingCell(productId);
    try {
      await updateProduct(productId, { cell: value });
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      setRowError(apiErrorMessage(err, tc('error')));
    } finally {
      setSavingCell(null);
    }
  }

  // Quantity is never a directly-writable field (schema.prisma) — every
  // change goes through StockService.applyMovement as an audited
  // StockMovement, ADJUST being the type meant for exactly this manual
  // correction. This computes the delta from the target quantity the user
  // typed and reuses the same POST /stock/movements the "Рух товару" dialog
  // already calls, just without making the user pick product+warehouse
  // (the row already is one) or compute the delta themselves.
  async function saveQty(stock: WarehouseStock, rawValue: string) {
    setRowError(null);
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setRowError(tc('error'));
      return;
    }
    const current = Number(stock.qty);
    const delta = parsed - current;
    if (delta === 0) return;
    setSavingQty(stock.id);
    try {
      await recordMovement.mutateAsync({
        productId: stock.productId,
        warehouseId: stock.warehouseId,
        type: 'ADJUST',
        qtyDelta: delta,
        comment: t('qtyEditComment'),
      });
    } catch (err) {
      setRowError(apiErrorMessage(err, tc('error')));
    } finally {
      setSavingQty(null);
    }
  }

  const columns = useMemo<ColumnDef<WarehouseStock>[]>(
    () => [
      {
        id: 'photo',
        header: tCatalog('photo'),
        cell: ({ row }) => <Avatar src={photosByProduct?.[row.original.productId]?.[0]?.downloadUrl} size="lg" />,
      },
      {
        id: 'article',
        accessorFn: (row) => row.productId,
        header: tCatalog('article'),
        cell: ({ getValue }) => productsById?.get(getValue() as string)?.article ?? '—',
      },
      {
        id: 'name',
        accessorFn: (row) => row.productId,
        header: tCatalog('name'),
        cell: ({ getValue }) => productsById?.get(getValue() as string)?.name ?? (getValue() as string),
      },
      {
        id: 'cell',
        header: tCatalog('cell'),
        cell: ({ row }) => {
          const product = productsById?.get(row.original.productId);
          return (
            <Input
              // Keyed on the value itself: this Input is uncontrolled
              // (defaultValue only applies on mount), so after a successful
              // save + refetch it would otherwise keep showing the old
              // value the user typed over until a full page reload — force
              // a remount when the source-of-truth value actually changes.
              key={`${row.original.productId}-${product?.cell ?? ''}`}
              defaultValue={product?.cell ?? ''}
              disabled={!product || !canWriteProducts}
              className={cn('h-8 w-28', savingCell === row.original.productId && 'opacity-50')}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (!product || e.target.value === (product.cell ?? '')) return;
                saveCell(product.id, e.target.value);
              }}
            />
          );
        },
      },
      {
        accessorKey: 'warehouseId',
        header: t('warehouse'),
        cell: ({ getValue }) => warehouseName.get(getValue() as string) ?? (getValue() as string),
      },
      {
        accessorKey: 'qty',
        header: () => <span className="block text-right">{t('qty')}</span>,
        cell: ({ row }) => (
          <Input
            // Same uncontrolled-input staleness fix as the "cell" column
            // above: remount when the row's actual qty changes so a
            // successful ADJUST movement is reflected without a reload.
            key={`${row.original.id}-${row.original.qty}`}
            type="number"
            step="any"
            min={0}
            defaultValue={row.original.qty}
            disabled={savingQty === row.original.id || !canAdjustStock}
            className={cn('h-8 w-24 text-right tabular-nums', savingQty === row.original.id && 'opacity-50')}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              if (e.target.value === row.original.qty) return;
              saveQty(row.original, e.target.value);
            }}
          />
        ),
      },
      {
        accessorKey: 'reservedQty',
        header: () => <span className="block text-right">{t('reservedQty')}</span>,
        cell: ({ row }) => (
          <div className="text-right tabular-nums">
            <ReservationBreakdownPopover productId={row.original.productId} warehouseId={row.original.warehouseId} qty={Number(row.original.reservedQty)}>
              {row.original.reservedQty}
            </ReservationBreakdownPopover>
          </div>
        ),
      },
      {
        accessorKey: 'availableQty',
        header: () => <span className="block text-right">{t('availableQty')}</span>,
        cell: ({ row }) => <div className="text-right tabular-nums font-medium">{row.original.availableQty}</div>,
      },
      {
        accessorKey: 'globalShortageQty',
        header: () => <span className="block text-right">{t('globalShortageQty')}</span>,
        cell: ({ row }) =>
          Number(row.original.globalShortageQty) > 0 ? (
            <div className="text-right tabular-nums font-medium text-destructive">
              <ShortageBreakdownPopover productId={row.original.productId} warehouseId={row.original.warehouseId} qty={Number(row.original.globalShortageQty)}>
                {row.original.globalShortageQty}
              </ShortageBreakdownPopover>
            </div>
          ) : (
            <div className="text-right tabular-nums text-muted-foreground">0</div>
          ),
      },
    ],
    [t, tCatalog, warehouseName, productsById, photosByProduct, savingCell, savingQty, canWriteProducts, canAdjustStock],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            placeholder={t('filterByProduct')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-64"
          />
          <Select value={warehouseId ?? '__all__'} onValueChange={(v) => setWarehouseId(v === '__all__' ? undefined : v)}>
            <SelectTrigger className="max-w-xs">
              <SelectValue placeholder={t('filterByWarehouse')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t('allWarehouses')}</SelectItem>
              {warehouses?.map((w) => (
                <SelectItem key={w.id} value={w.id}>
                  {w.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* Hidden outright when the catalogue has no values to offer —
              an empty dropdown is worse than no dropdown. */}
          {categories.length > 0 && (
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger className="max-w-xs">
                <SelectValue placeholder={tCatalog('category')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('allCategories')}</SelectItem>
                <SelectItem value={NONE}>{t('withoutCategory')}</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {productGroups.length > 0 && (
            <Select value={productGroup} onValueChange={setProductGroup}>
              <SelectTrigger className="max-w-xs">
                <SelectValue placeholder={tCatalog('productGroup')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t('allProductGroups')}</SelectItem>
                <SelectItem value={NONE}>{t('withoutProductGroup')}</SelectItem>
                {productGroups.map((g) => (
                  <SelectItem key={g} value={g}>
                    {g}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <ColumnVisibilityMenu columns={columnOptions} hidden={hiddenColumns} onToggle={toggleColumn} />
        </div>
        <div className="flex flex-wrap gap-2">
          <LearnThisButton courseId="warehouse" label="Навчитися працювати зі складом" />
          {canAdjustStock && (
            <>
              <Button variant="outline" onClick={() => setMoveOpen(true)}>
                <ArrowLeftRight className="mr-2 h-4 w-4" />
                {t('moveStock')}
              </Button>
              <Button variant="outline" asChild>
                <Link href="/inventory/invoice-import">
                  <FileUp className="mr-2 h-4 w-4" />
                  {t('invoiceImportTitle')}
                </Link>
              </Button>
              <Button variant="outline" onClick={() => setReceiveOpen(true)}>
                <PackagePlus className="mr-2 h-4 w-4" />
                {t('receiveStock')}
              </Button>
              <Button onClick={() => setMovementOpen(true)} data-tour="inventory-record-movement-button">
                <Plus className="mr-2 h-4 w-4" />
                {t('recordMovement')}
              </Button>
            </>
          )}
        </div>
      </div>

      {rowError && <p className="text-sm text-destructive">{rowError}</p>}

      <div data-tour="inventory-levels-table">
        <DataTable columns={columns} data={filteredLevels} isLoading={isLoading} hiddenColumnIds={hiddenColumns} />
      </div>

      {canAdjustStock && (
        <>
          <RecordMovementDialog open={movementOpen} onOpenChange={setMovementOpen} />
          <MoveStockDialog open={moveOpen} onOpenChange={setMoveOpen} />
          <ReceiveStockDialog open={receiveOpen} onOpenChange={setReceiveOpen} />
        </>
      )}
    </div>
  );
}
