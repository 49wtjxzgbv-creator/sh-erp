'use client';

import { PriceChips } from './price-chips';
import { useTranslateName } from './use-sourcing-app';
import { formatWeightKg, formatQty } from './format-weight';
import { ICON_STROKE, ProductIcon } from './icons';
import { Row } from './inset-list';
import { Thumb } from './thumb';
import { usePhotoTapHandler } from './photo-viewer';
import type { ProductRow as ProductRowData } from './sourcing-app-client';

/**
 * One catalogue row.
 *
 * 2026-12-08 second pass: this was the densest, most spreadsheet-like
 * thing in the app — article and name run together as one string, two
 * filled price pills under it, and a stack of 12px icon+number pairs on
 * the right. Four competing weights, nothing leading.
 *
 * Now it has one hierarchy, read left to right: the photo, then the
 * article as a quiet eyebrow over the name (the name is what a person
 * recognises; the article is how they search, so it labels rather than
 * leads), then one price, right-aligned and the largest text in the row.
 * Supplier count and weight became a plain muted line — they are context,
 * and context does not need an icon each.
 */
export function ProductRow({ product, onClick }: { product: ProductRowData; onClick: () => void }) {
  // "перекласти всі" (2026-11-10) — reads the shared translate cache only
  // (never fetches on its own, `enabled: false`); reactively shows the
  // translated name the instant `useBulkTranslate`'s own fetch for this
  // exact product name lands, with zero extra wiring here.
  //
  // Second place to look since 2026-12-08: `nameUk` arrives with the row
  // itself, already stored. It wins when present, because it is the value
  // search actually matched on — showing a different, freshly-translated
  // string than the one that produced the hit would be quietly confusing.
  // The on-demand path stays for products the backfill has not reached.
  const openPhoto = usePhotoTapHandler(product.photoUrl, product.name);
  const { data: translation } = useTranslateName(product.name);
  const ukrainian = product.nameUk ?? translation?.translated ?? null;

  /*
   * "щоб також писало у кожній деталі кількість яка є на складі"
   * (2026-12-11). In a LIST this is stated only when there is something
   * on the shelf: 80 of this company's 328 products carry stock, so a
   * "0 шт" on every other row would be noise on the one line that is
   * supposed to stay scannable. The card states it either way, including
   * the zero — see ProductSheet, where somebody is deciding whether to
   * buy and silence would be the wrong answer.
   */
  const meta = [
    product.stockQty > 0 ? `на складі ${formatQty(product.stockQty)}${product.unit ? ` ${product.unit}` : ''}` : null,
    product.supplierCount > 0 ? `${product.supplierCount} пост.` : null,
    product.weightKg !== null ? formatWeightKg(product.weightKg) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Row
      onClick={onClick}
      chevron={false}
      media={
        <Thumb
          src={product.photoUrl}
          alt={product.name}
          onTap={openPhoto}
          fallback={<ProductIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />}
        />
      }
      eyebrow={product.article}
      title={product.name}
      subtitle={
        ukrainian ? <span style={{ color: 'var(--sa-ink-muted)' }}>{ukrainian}</span> : meta ? meta : undefined
      }
      trailing={
        <div className="flex flex-col items-end gap-1.5">
          {/* "бажано щоб ще писало кількість деталей яка входить до цього виробу" (2026-11-25) — only set on the виріб/Assembly parts list (useAssemblyProducts), null everywhere else. On that screen it outranks price: it is the number the screen exists to answer. */}
          {product.qtyInAssembly !== null && (
            <div className="text-right">
              <div className="sa-micro">шт/виріб</div>
              <div className="sa-headline sa-num" style={{ color: 'var(--sa-ink)' }}>
                {formatQty(product.qtyInAssembly)}
              </div>
            </div>
          )}
          <PriceChips prices={product.prices} compact />
        </div>
      }
    />
  );
}
