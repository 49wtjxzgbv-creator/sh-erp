'use client';

import { PriceChips } from './price-chips';
import { useTranslateName } from './use-sourcing-app';
import { formatWeightKg } from './format-weight';
import { ICON_STROKE, ProductIcon, SupplierIcon, WeightIcon } from './icons';
import { Row } from './inset-list';
import { Thumb } from './thumb';
import type { ProductRow as ProductRowData } from './sourcing-app-client';

/** Up to 2 decimals, trailing zeros trimmed — same convention as formatWeightKg, since a BOM qtyPerUnit can be fractional (e.g. cut-to-length material). */
function formatQty(qty: number): string {
  return `${Number(qty.toFixed(2))}`;
}

export function ProductRow({ product, onClick }: { product: ProductRowData; onClick: () => void }) {
  // "перекласти всі" (2026-11-10) — reads the shared translate cache only
  // (never fetches on its own, `enabled: false`); reactively shows the
  // translated name the instant `useBulkTranslate`'s own fetch for this
  // exact product name lands, with zero extra wiring here.
  const { data: translation } = useTranslateName(product.name);

  return (
    <Row
      onClick={onClick}
      chevron={false}
      media={
        <Thumb
          src={product.photoUrl}
          alt={product.name}
          fallback={<ProductIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />}
        />
      }
      // The article is the thing people actually search by, so it leads the
      // row in tabular figures and stops competing with the German name for
      // attention — before this they were one run of text split by an em
      // dash, and neither read first.
      title={
        <>
          <span className="sa-num font-semibold">{product.article}</span>
          <span className="ml-1.5 font-normal">{product.name}</span>
        </>
      }
      subtitle={translation ? <span style={{ color: 'var(--tg-link)' }}>{translation.translated}</span> : undefined}
      detail={<PriceChips prices={product.prices} compact />}
      trailing={
        <div className="sa-caption flex flex-col items-end gap-0.5" style={{ color: 'var(--tg-hint)' }}>
          {/* "бажано щоб ще писало кількість деталей яка входить до цього виробу" (2026-11-25) — only set on the виріб/Assembly parts list (useAssemblyProducts), null everywhere else. Styled to stand out (accent, bold) since it's the number this specific screen exists to answer. */}
          {product.qtyInAssembly !== null && (
            <span className="sa-subhead sa-num font-semibold" style={{ color: 'var(--tg-link)' }}>
              ×{formatQty(product.qtyInAssembly)}
            </span>
          )}
          {product.supplierCount > 0 && (
            <span className="flex items-center gap-1">
              <SupplierIcon className="h-3 w-3" strokeWidth={ICON_STROKE} aria-hidden />
              <span className="sa-num">{product.supplierCount}</span>
            </span>
          )}
          {product.weightKg !== null && (
            <span className="flex items-center gap-1">
              <WeightIcon className="h-3 w-3" strokeWidth={ICON_STROKE} aria-hidden />
              <span className="sa-num">{formatWeightKg(product.weightKg)}</span>
            </span>
          )}
        </div>
      }
    />
  );
}
