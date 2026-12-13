'use client';

import type { Product } from '@/lib/api-client/catalog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** Shared with the page that renders the <datalist> elements themselves. */
export const CATEGORY_LIST_ID = 'stock-category-values';
export const PRODUCT_GROUP_LIST_ID = 'stock-product-group-values';

/**
 * One row's category (or product group): an editable field for anyone
 * who may write products, a filter button for everyone else.
 *
 * Uncontrolled, keyed on the saved value — exactly like the Комірка cell
 * above it, and for the same reason: after a save + refetch a
 * `defaultValue` input would otherwise keep showing what the user typed
 * over until a full page reload.
 */
export function ProductFacetCell({
  product,
  field,
  listId,
  editable,
  saving,
  onSave,
  onFilter,
}: {
  product: Product | undefined;
  field: 'category' | 'productGroup';
  listId: string;
  editable: boolean;
  saving: boolean;
  onSave: (productId: string, field: 'category' | 'productGroup', value: string) => void;
  onFilter: (value: string) => void;
}) {
  const current = product?.[field]?.trim() ?? '';

  if (!editable) {
    if (!current) return <span className="text-muted-foreground">—</span>;
    return (
      <button
        type="button"
        className="text-left underline-offset-2 hover:underline"
        onClick={(e) => {
          e.stopPropagation();
          onFilter(current);
        }}
      >
        {current}
      </button>
    );
  }

  return (
    <Input
      key={`${product?.id ?? 'none'}-${current}`}
      defaultValue={current}
      list={listId}
      disabled={!product}
      className={cn('h-8 w-36', saving && 'opacity-50')}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const next = e.target.value.trim();
        if (!product || next === current) return;
        onSave(product.id, field, next);
      }}
    />
  );
}
