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
import { updateProduct, type Product } from '@/lib/api-client/catalog';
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
import { ALL, NONE, FacetFilter, matchesFacet, type FacetOption } from '@/components/domain/inventory/facet-filter';
import { CATEGORY_LIST_ID, PRODUCT_GROUP_LIST_ID, ProductFacetCell } from '@/components/domain/inventory/product-facet-cell';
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
 * Counts every value of one facet over the rows that already pass the
 * search box and the OTHER facet — the ordinary faceted-filter
 * behaviour: the numbers say what you would actually get if you pressed
 * that chip, not how big the catalogue is.
 */
function buildFacetOptions(
  rows: WarehouseStock[],
  productsById: Map<string, Product> | undefined,
  own: (p: Product) => string | null | undefined,
  other: (p: Product) => string | null | undefined,
  otherSelected: string,
  selected: string,
  labels: { all: string; none: string },
): FacetOption[] {
  const counts = new Map<string, number>();
  let total = 0;
  for (const row of rows) {
    const p = productsById?.get(row.productId);
    if (!p || !matchesFacet(other(p), otherSelected)) continue;
    const key = own(p)?.trim() || NONE;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    total += 1;
  }

  const named = Array.from(counts.entries())
    .filter(([key]) => key !== NONE)
    .sort((a, b) => a[0].localeCompare(b[0], 'uk'));
  // Nothing filled in anywhere — there is nothing to filter BY, so the
  // whole control stays off the screen rather than offering one option.
  if (named.length === 0) return [];

  const options: FacetOption[] = [
    { value: ALL, label: labels.all, count: total },
    ...named.map(([value, count]) => ({ value, label: value, count })),
  ];
  const none = counts.get(NONE) ?? 0;
  if (none > 0) options.push({ value: NONE, label: labels.none, count: none });

  // The active value must always be visible even once the other facet
  // narrowed it down to zero rows — otherwise the table goes empty with
  // no pressed chip anywhere to explain why, and no way back.
  if (!options.some((o) => o.value === selected)) {
    options.push({ value: selected, label: selected === NONE ? labels.none : selected, count: 0 });
  }
  return options;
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
  // Keyed `${productId}:${field}` — three editable fields per row now.
  const [savingField, setSavingField] = useState<string | null>(null);
  const [savingQty, setSavingQty] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [hiddenColumns, setHiddenColumns] = useState<Set<string>>(loadHiddenColumns);

  const columnOptions = useMemo(
    () => [
      { id: 'photo', label: tCatalog('photo') },
      { id: 'article', label: tCatalog('article') },
      // Same order as the table itself — this menu is how people find a
      // column, so listing it anywhere else makes it harder to find.
      { id: 'qty', label: t('qty') },
      { id: 'name', label: tCatalog('name') },
      { id: 'cell', label: tCatalog('cell') },
      { id: 'category', label: tCatalog('category') },
      { id: 'productGroup', label: tCatalog('productGroup') },
      { id: 'warehouseId', label: t('warehouse') },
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
  /*
   * Rows matching the search box alone — the base both facet counts are
   * measured against (the warehouse filter is already applied
   * server-side, by the query).
   */
  const searchedLevels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return levels ?? [];
    return (levels ?? []).filter((l) => {
      const p = productsById?.get(l.productId);
      return Boolean(p && (p.article.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)));
    });
  }, [levels, productsById, search]);

  /*
   * Every value already in use, for the datalists behind the editable
   * cells. Taken from the loaded products rather than from the facet
   * options, which are narrowed by whatever filter is active — the
   * suggestion list must offer the whole vocabulary, not the current
   * slice of it.
   */
  const categoryValues = useMemo(() => {
    const set = new Set<string>();
    for (const id of productIds) {
      const value = productsById?.get(id)?.category?.trim();
      if (value) set.add(value);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'uk'));
  }, [productIds, productsById]);

  const productGroupValues = useMemo(() => {
    const set = new Set<string>();
    for (const id of productIds) {
      const value = productsById?.get(id)?.productGroup?.trim();
      if (value) set.add(value);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'uk'));
  }, [productIds, productsById]);

  const categoryOptions = useMemo(
    () =>
      buildFacetOptions(searchedLevels, productsById, (p) => p.category, (p) => p.productGroup, productGroup, category, {
        all: t('allCategories'),
        none: t('withoutCategory'),
      }),
    [searchedLevels, productsById, productGroup, category, t],
  );

  const productGroupOptions = useMemo(
    () =>
      buildFacetOptions(searchedLevels, productsById, (p) => p.productGroup, (p) => p.category, category, productGroup, {
        all: t('allProductGroups'),
        none: t('withoutProductGroup'),
      }),
    [searchedLevels, productsById, category, productGroup, t],
  );

  const filteredLevels = useMemo(() => {
    if (category === ALL && productGroup === ALL) return searchedLevels;
    return searchedLevels.filter((l) => {
      const p = productsById?.get(l.productId);
      if (!p) return false;
      return matchesFacet(p.category, category) && matchesFacet(p.productGroup, productGroup);
    });
  }, [searchedLevels, productsById, category, productGroup]);

  /*
   * `cell` ("Комірка"), `category` and `productGroup` all live on
   * `Product`, not per warehouse (schema.prisma), so editing them here
   * is a plain `PATCH /products/:id` — the same fields the Catalog grid
   * already edits. Invalidating the `products` query family (not just
   * this page's own `products/batch` cache) is what makes the edit show
   * up everywhere else that reads it (Catalog grid, product detail
   * page), not just here.
   *
   * Category/group became editable here on 2026-12-13 ("зроби
   * можливість прямо в складі у списку змінювати категорію і товарну
   * групу"): with 228 products carrying no category, the place where
   * someone notices that is the warehouse list, and sending them to the
   * catalogue card for a one-word fix is how it stays unfixed.
   */
  async function saveProductField(productId: string, field: 'cell' | 'category' | 'productGroup', value: string) {
    setRowError(null);
    setSavingField(`${productId}:${field}`);
    try {
      await updateProduct(productId, { [field]: value });
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (err) {
      setRowError(apiErrorMessage(err, tc('error')));
    } finally {
      setSavingField(null);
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
      /*
       * Третім стовпцем, одразу за фото й артикулом (2026-12-14 — "щоб у
       * списку після фото і артикулу йшла кількість"). This is the column
       * the storekeeper is actually here for: she recognises the part by
       * the photo, confirms it by the article, and the next thing she
       * needs is how many there are — not its name, category or group.
       * Reserved/available/shortage stay where they were, further right:
       * they answer a different, later question.
       */
      {
        accessorKey: 'qty',
        header: () => <span className="block text-right">{t('qty')}</span>,
        cell: ({ row }) => (
          <Input
            // Same uncontrolled-input staleness fix as the "cell" column
            // below: remount when the row's actual qty changes so a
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
              className={cn('h-8 w-28', savingField === `${row.original.productId}:cell` && 'opacity-50')}
              onClick={(e) => e.stopPropagation()}
              onBlur={(e) => {
                if (!product || e.target.value === (product.cell ?? '')) return;
                saveProductField(product.id, 'cell', e.target.value);
              }}
            />
          );
        },
      },
      /*
       * Visible AND editable (2026-12-13). Read-only, these answer "what
       * is this row grouped under"; with `products:write` they are the
       * fastest place in the app to fill a missing category in, because
       * it is the screen where the gap is noticed.
       *
       * A plain input with a `datalist`, not a select: the existing
       * values are offered as suggestions, and a genuinely new category
       * can still be typed. `category`/`productGroup` are free text on
       * Product — a closed list here would be a rule the data model does
       * not actually have.
       *
       * Without the permission the value stays a button that filters the
       * list by itself, which is what it was before.
       */
      {
        id: 'category',
        accessorFn: (row) => row.productId,
        header: tCatalog('category'),
        cell: ({ row }) => (
          <ProductFacetCell
            product={productsById?.get(row.original.productId)}
            field="category"
            listId={CATEGORY_LIST_ID}
            editable={canWriteProducts}
            saving={savingField === `${row.original.productId}:category`}
            onSave={saveProductField}
            onFilter={setCategory}
          />
        ),
      },
      {
        id: 'productGroup',
        accessorFn: (row) => row.productId,
        header: tCatalog('productGroup'),
        cell: ({ row }) => (
          <ProductFacetCell
            product={productsById?.get(row.original.productId)}
            field="productGroup"
            listId={PRODUCT_GROUP_LIST_ID}
            editable={canWriteProducts}
            saving={savingField === `${row.original.productId}:productGroup`}
            onSave={saveProductField}
            onFilter={setProductGroup}
          />
        ),
      },
      {
        accessorKey: 'warehouseId',
        header: t('warehouse'),
        cell: ({ getValue }) => warehouseName.get(getValue() as string) ?? (getValue() as string),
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
    [t, tCatalog, warehouseName, productsById, photosByProduct, savingField, savingQty, canWriteProducts, canAdjustStock, categoryValues, productGroupValues],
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

      {/* Own line, directly above the table it filters. */}
      {(categoryOptions.length > 0 || productGroupOptions.length > 0) && (
        <div className="space-y-1.5">
          <FacetFilter label={tCatalog('category')} options={categoryOptions} value={category} onChange={setCategory} />
          <FacetFilter label={tCatalog('productGroup')} options={productGroupOptions} value={productGroup} onChange={setProductGroup} />
        </div>
      )}

      {rowError && <p className="text-sm text-destructive">{rowError}</p>}

      {canWriteProducts && (
        <>
          <datalist id={CATEGORY_LIST_ID}>
            {categoryValues.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
          <datalist id={PRODUCT_GROUP_LIST_ID}>
            {productGroupValues.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        </>
      )}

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
