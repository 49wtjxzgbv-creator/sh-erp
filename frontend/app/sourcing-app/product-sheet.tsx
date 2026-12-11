'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Plus, Copy, Check, Languages, FileText, DraftingCompass } from 'lucide-react';
import { MobileSheet } from './mobile-sheet';
import { PriceChips } from './price-chips';
import { StatusPill } from './status-pill';
import { Model3DViewer } from './model-3d-viewer';
import { ArViewButton } from './ar-view-button';
import { DocumentPreview } from './document-preview';
import { AddCandidateSheet } from './add-candidate-sheet';
import { NoteEditor } from './note-editor';
import { RealSupplierRow } from './real-supplier-row';
import { formatWeightKg, formatQty } from './format-weight';
import { PhotoLightbox } from './photo-lightbox';
import { Skeleton } from '@/components/ui/skeleton';
import { getTelegramWebApp } from './telegram-webapp';
import { useProductDetail, useMe, useTranslateName } from './use-sourcing-app';
import { Section, Row } from './inset-list';
import { Thumb } from './thumb';
import { ICON_STROKE, ProductIcon, AssemblyIcon, WeightIcon, StockIcon } from './icons';

export function ProductSheet({
  productId,
  onClose,
  onOpenCandidate,
  onShowInAssembly,
}: {
  productId: string | null;
  onClose: () => void;
  onOpenCandidate: (candidateId: string) => void;
  /** Only passed from a виріб's own parts list (2026-12-09): opens that виріб's 3D model with THIS part highlighted. Undefined everywhere else — a category or search result has no виріб to show it inside. */
  onShowInAssembly?: () => void;
}) {
  const router = useRouter();
  const { data: product, isLoading } = useProductDetail(productId);
  // Already past the shell's own SDK-readiness gate by the time this sheet can even open.
  const { data: me } = useMe(true);
  // "додай можливість перекладу назв товарів на українську" (2026-11-10) — called with a hook's own key, not a mutation, so retapping the same name reuses the cached translation (see useTranslateName's own comment).
  const { data: translation, error: translateError, refetch: translate, isFetching: isTranslating } = useTranslateName(product?.name ?? '');
  const [copied, setCopied] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [show3d, setShow3d] = useState(false);
  const [showAddCandidate, setShowAddCandidate] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<{ id: string; name: string; url: string } | null>(null);

  // "при закриті і відкритті цього ж товару постійно відкривається 3д чи
  // фото" (2026-11-10 real user report): this component never unmounts
  // between opens (the parent page just toggles `productId` while
  // `<ProductSheet>` itself stays mounted), so leftover `lightboxIndex`/
  // `show3d` state from a PREVIOUS visit silently reopened the lightbox or
  // 3D viewer the instant the sheet reopened — even for a different
  // product. Reset on every open/close/product-switch.
  useEffect(() => {
    setLightboxIndex(null);
    setShow3d(false);
    setShowAddCandidate(false);
    setPreviewDoc(null);
    setCopied(false);
  }, [productId]);

  // "аналізатор по цінах... відсоткове співвідношення" (2026-11-25) — only
  // meaningful with 2+ real suppliers to actually compare; a lone supplier
  // would trivially always be "the cheapest".
  const ourPrices = (product?.realSuppliers ?? [])
    .map((s) => s.ourPrice)
    .filter((v): v is number => v !== null && v > 0);
  const cheapestOurPrice = ourPrices.length > 1 ? Math.min(...ourPrices) : null;
  const germanPriceExclVat = product?.prices.find((p) => p.field === 'germanPriceExclVat')?.value ?? null;
  const germanPriceInclVat = product?.prices.find((p) => p.field === 'germanPriceInclVat')?.value ?? null;

  function openAssembly(assemblyId: string) {
    onClose();
    router.push(`/sourcing-app/assemblies/${assemblyId}`);
  }

  async function copyRfq() {
    if (!product?.category) return;
    await navigator.clipboard.writeText(product.category.rfqTemplate);
    setCopied(true);
    getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <MobileSheet open={Boolean(productId)} onOpenChange={(open) => !open && onClose()} title={product ? product.article : 'Товар'}>
      {isLoading || !product ? (
        <div className="space-y-3 px-4">
          <Skeleton className="h-52 w-full rounded-[var(--sa-radius)]" />
          <Skeleton className="h-6 w-2/3 rounded-lg" />
          <Skeleton className="h-6 w-1/2 rounded-lg" />
        </div>
      ) : (
        <div className="space-y-5">
          <div className="px-4">
            <div className="relative">
              <button
                type="button"
                onClick={() => product.photoUrls.length > 0 && setLightboxIndex(0)}
                className="sa-press flex h-52 w-full items-center justify-center overflow-hidden rounded-[var(--sa-radius)]"
                style={{ background: 'var(--sa-surface)', color: 'var(--tg-hint)' }}
                disabled={product.photoUrls.length === 0}
                aria-label={product.photoUrls.length > 0 ? 'Відкрити фото' : undefined}
              >
                {product.photoUrls.length > 0 ? (
                  // eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL
                  <img src={product.photoUrls[0]} alt={product.name} className="h-full w-full object-contain" />
                ) : (
                  <ProductIcon className="h-12 w-12" strokeWidth={ICON_STROKE} aria-hidden />
                )}
              </button>
              {product.modelUrl && (
                <button
                  type="button"
                  onClick={() => setShow3d(true)}
                  className="sa-footnote sa-press absolute right-2.5 top-2.5 flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold"
                  style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)', boxShadow: '0 2px 10px rgba(0,0,0,0.22)' }}
                >
                  <Box className="h-3.5 w-3.5" strokeWidth={2.25} aria-hidden />
                  3D
                </button>
              )}
            </div>

            {/*
              "при натисканні на деталь щоб показувало зі складу виробу"
              worked one way round only — tap a part in 3D, get its card.
              This is the other direction, which is the question actually
              asked on a parts list: where does this thing sit?
            */}
            {(onShowInAssembly || product.arModelUrl) && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {onShowInAssembly && (
                  <button
                    type="button"
                    onClick={onShowInAssembly}
                    className="sa-press flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                    style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-text)' }}
                  >
                    <Box className="h-3 w-3" strokeWidth={2.25} aria-hidden />
                    Показати у виробі
                  </button>
                )}
                {product.arModelUrl && <ArViewButton src={product.arModelUrl} label="AR 1:1" title={product.name} />}
              </div>
            )}

            {product.photoUrls.length > 1 && (
              <div className="mt-2.5 flex gap-2 overflow-x-auto">
                {product.photoUrls.map((url, i) => (
                  <button
                    key={url}
                    type="button"
                    onClick={() => setLightboxIndex(i)}
                    className="h-14 w-14 shrink-0 overflow-hidden rounded-[10px]"
                    style={{ background: 'var(--sa-surface)', ...(i === lightboxIndex ? { boxShadow: '0 0 0 2px var(--sa-ink)' } : {}) }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL thumbnail */}
                    <img src={url} alt="" className="h-full w-full object-contain" />
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3.5 flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="sa-title3">{product.name}</p>
                {translation && (
                  <p className="sa-subhead mt-1" style={{ color: 'var(--sa-ink-muted)' }}>
                    {translation.translated}
                  </p>
                )}
                {/* "натискаю і нічого не відбувається" (2026-11-10) — a failed translate call used to fail silently; now surfaced so a provider/key issue is visible instead of looking like a dead button. */}
                {translateError && (
                  <p className="sa-subhead mt-1" style={{ color: '#FF3B30' }}>
                    {translateError instanceof Error ? translateError.message : 'Переклад не вдався.'}
                  </p>
                )}
                <p className="sa-footnote mt-1.5 flex items-center gap-2" style={{ color: 'var(--tg-hint)' }}>
                  <span className="sa-num">{product.article}</span>
                  {product.weightKg !== null && (
                    <span className="flex items-center gap-1">
                      <WeightIcon className="h-3.5 w-3.5" strokeWidth={ICON_STROKE} aria-hidden />
                      <span className="sa-num">{formatWeightKg(product.weightKg)}</span>
                    </span>
                  )}
                </p>
                {/*
                  "щоб також писало у кожній деталі кількість яка є на
                  складі" (2026-12-11). Stated here ALWAYS, zero included —
                  this card is where somebody decides whether to buy, and
                  "нічого не написано" is not an answer to "чи є воно в
                  нас". The list rows stay quiet when there is none; see
                  ProductRow's own comment for why.

                  What is RESERVED gets its own line only when there is
                  any: a full shelf held entirely for an order is not
                  stock that this person can take, and that is a different
                  sentence, not a smaller number.
                */}
                <p className="sa-footnote mt-1 flex items-center gap-1.5">
                  <StockIcon className="h-3.5 w-3.5 shrink-0" strokeWidth={ICON_STROKE} aria-hidden style={{ color: 'var(--tg-hint)' }} />
                  {product.stockQty > 0 ? (
                    <span>
                      На складі <span className="sa-num font-semibold">{formatQty(product.stockQty)}</span>
                      {product.unit ? ` ${product.unit}` : ''}
                      {product.reservedQty > 0 && (
                        <span style={{ color: 'var(--tg-hint)' }}>
                          {' '}· заброньовано <span className="sa-num">{formatQty(product.reservedQty)}</span>
                        </span>
                      )}
                    </span>
                  ) : (
                    <span style={{ color: 'var(--tg-hint)' }}>Немає на складі</span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => translate()}
                disabled={isTranslating}
                className="sa-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-50"
                style={{ background: 'var(--sa-fill)', color: 'var(--sa-ink)' }}
                aria-label="Перекласти назву українською"
              >
                <Languages className="h-[18px] w-[18px]" strokeWidth={ICON_STROKE} aria-hidden />
              </button>
            </div>

            <div className="mt-3">
              <PriceChips prices={product.prices} />
            </div>
          </div>

          <div className="px-4">
            <NoteEditor entityType="Product" entityId={product.id} note={product.note} />
          </div>

          {/* "в описі також має писати до якого виробу специфікації він
              належить" (2026-11-10) */}
          {product.usedInAssemblies.length > 0 && (
            <Section title="Входить до виробу">
              {product.usedInAssemblies.map((a) => (
                <Row
                  key={a.id}
                  onClick={() => openAssembly(a.id)}
                  media={
                    <Thumb src={a.photoUrl} alt={a.name} fallback={<AssemblyIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />} />
                  }
                  eyebrow={a.article ?? undefined}
                  title={a.name}
                />
              ))}
            </Section>
          )}

          {product.realSuppliers.length > 0 && (
            <div>
              <h2 className="sa-section-title">Наявні постачальники</h2>
              <div className="space-y-2.5 px-3">
                {product.realSuppliers.map((s) => (
                  <RealSupplierRow
                    key={s.id}
                    productId={product.id}
                    supplier={s}
                    canPropose={Boolean(me?.isAdmin)}
                    cheapestOurPrice={cheapestOurPrice}
                    germanPriceExclVat={germanPriceExclVat}
                    germanPriceInclVat={germanPriceInclVat}
                  />
                ))}
              </div>
            </div>
          )}

          {/* "щоб у картку товару підтягувався пдф файл і dxf якщо вони є" (2026-11-10) */}
          {product.documents.length > 0 && (
            <Section title="Документи">
              {product.documents.map((doc) => {
                const isPdf = /\.pdf$/i.test(doc.name);
                const DocIcon = isPdf ? FileText : DraftingCompass;
                return (
                  <Row
                    key={doc.id}
                    onClick={() => setPreviewDoc(doc)}
                    title={
                      <span className="flex items-center gap-2.5">
                        <DocIcon className="h-[18px] w-[18px] shrink-0" strokeWidth={ICON_STROKE} style={{ color: 'var(--sa-ink-muted)' }} aria-hidden />
                        <span className="truncate">{doc.name}</span>
                      </span>
                    }
                  />
                );
              })}
            </Section>
          )}

          {(product.candidateSuppliers.length > 0 || (me?.isAdmin && product.category)) && (
            <Section title="Можливі постачальники">
              {product.candidateSuppliers.map((c) => (
                <Row
                  key={c.id}
                  chevron={false}
                  onClick={() => onOpenCandidate(c.id)}
                  title={c.name}
                  trailing={<StatusPill status={c.status} label={c.statusLabel} />}
                />
              ))}
              {/* "дододай щоб також можливого постачальника можна було додати у картці товару" (2026-11-10) — locked to this product's own category, see AddCandidateSheet's own comment. */}
              {me?.isAdmin && product.category && (
                <Row
                  chevron={false}
                  onClick={() => setShowAddCandidate(true)}
                  title={
                    <span className="flex items-center gap-2" style={{ color: 'var(--sa-ink)' }}>
                      <Plus className="h-[18px] w-[18px] shrink-0" strokeWidth={2.25} aria-hidden />
                      Додати постачальника
                    </span>
                  }
                />
              )}
            </Section>
          )}

          {product.category && (
            <div className="px-4">
              <button
                type="button"
                onClick={copyRfq}
                className="sa-body sa-press flex w-full items-center justify-center gap-2 rounded-[var(--sa-radius)] py-3 font-medium"
                style={{ background: copied ? 'var(--sa-surface)' : 'var(--sa-ink)', color: copied ? '#34C759' : 'var(--tg-bg)', boxShadow: copied ? 'var(--sa-elevation)' : undefined }}
              >
                {copied ? <Check className="h-[18px] w-[18px]" strokeWidth={2.25} aria-hidden /> : <Copy className="h-[18px] w-[18px]" strokeWidth={ICON_STROKE} aria-hidden />}
                {copied ? 'Скопійовано' : 'Скопіювати текст запиту'}
              </button>
            </div>
          )}
        </div>
      )}

      {product && lightboxIndex !== null && (
        <PhotoLightbox src={product.photoUrls[lightboxIndex]} alt={product.name} onClose={() => setLightboxIndex(null)} />
      )}
      {product?.modelUrl && show3d && <Model3DViewer src={product.modelUrl} onClose={() => setShow3d(false)} />}
      <DocumentPreview doc={previewDoc} onClose={() => setPreviewDoc(null)} />
      {product?.category && (
        <AddCandidateSheet open={showAddCandidate} onClose={() => setShowAddCandidate(false)} fixedCategory={product.category} productId={product.id} />
      )}
    </MobileSheet>
  );
}
