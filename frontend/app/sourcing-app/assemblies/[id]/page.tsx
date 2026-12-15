'use client';

import { useEffect, useState, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Box } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { PhotoLightbox } from '../../photo-lightbox';
import { useAssembly, useAssemblyProducts, useBulkTranslate, type ProductFilter } from '../../use-sourcing-app';
import { useTelegramBackButton } from '../../use-telegram-back-button';
import { navigateBack } from '../../scroll-restoration';
import { useScreenTitle } from '../../screen-title';
import { ProductRow } from '../../product-row';
import { ProductSheet } from '../../product-sheet';
import { CandidateSheet } from '../../candidate-sheet';
import { ProductFilterChips } from '../../product-filter-chips';
import { SearchField, StickyToolbar } from '../../search-field';
import { TranslateAllButton } from '../../translate-all-button';
import { Section } from '../../inset-list';
import { EmptyState } from '../../empty-state';
import { Pager } from '../../pager';
import { Assembly3DExplorer } from '../../assembly-3d-explorer';
import { ArViewButton } from '../../ar-view-button';
import { ICON_STROKE, AssemblyIcon, SearchIcon } from '../../icons';

/** "пошук товарів не по категоріям а по виробах... відкриваємо [специфікацію] і у нас весь список товарів які в неї входять" (2026-11-10) — same list/sheet shape as categories/[id]/page.tsx, just backed by a flattened BOM instead of a sourcing category. */
export default function AssemblyProductsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<ProductFilter>(undefined);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  // "також щоб можна було відкрити фото виробу та 3д модель" (2026-11-25)
  const [showAssemblyPhoto, setShowAssemblyPhoto] = useState(false);
  const [showAssembly3d, setShowAssembly3d] = useState(false);
  /** Set when the explorer is opened FROM a part's card, so it knows which part to fly to (2026-12-09). Cleared on close so reopening the viewer by itself starts neutral. */
  const [focusProductId, setFocusProductId] = useState<string | null>(null);

  // "натискаємо повернутись назад то має повертатися у попереднє меню а не
  // на головне" (2026-11-10) — see categories/[id]/page.tsx's own comment.
  useTelegramBackButton(() => navigateBack(router));

  /*
   * Each overlay takes the arrow while it is open (2026-12-15 —
   * "натискаємо показати у виробі і хочемо повернутись то воно повертає
   * на список всіх виробів"). The screen below stays mounted the whole
   * time, so without these the arrow still ran its `router.back()` and
   * left the route instead of closing what was on top. The hook keeps a
   * stack; the innermost claimant wins.
   */
  useTelegramBackButton(() => {
    setShowAssembly3d(false);
    setFocusProductId(null);
  }, showAssembly3d);
  useTelegramBackButton(() => setShowAssemblyPhoto(false), showAssemblyPhoto);
  useTelegramBackButton(() => setSelectedProductId(null), selectedProductId !== null);
  useTelegramBackButton(() => setSelectedCandidateId(null), selectedCandidateId !== null);

  const { data: assembly } = useAssembly(params.id);
  const { data, isLoading } = useAssemblyProducts(params.id, search, page, filter);
  const { translateAll, progress } = useBulkTranslate();

  useScreenTitle(assembly?.name);

  // Scroll-to-top on page change — see categories/[id]/page.tsx's own comment.
  /*
   * `page` only — and never on mount, which is why the ref is here. On the
   * way back INTO this screen the shell is restoring the position it
   * remembered (`scroll-restoration.ts`), and a mount-time scroll-to-top
   * from a child would land first and undo it.
   */
  const pagedOnce = useRef(false);
  useEffect(() => {
    if (!pagedOnce.current) {
      pagedOnce.current = true;
      return;
    }
    document.getElementById('sourcing-app-scroll')?.scrollTo({ top: 0 });
  }, [page]);

  return (
    <div className="pb-4">
      {/*
        "вгорі фото виробу артикул назва і написано що цей виріб складається
        з таких компонентів" (2026-11-25) — dropping straight into the flat
        parts list with no context for which виріб this even is. NOT part of
        the sticky bar below — this scrolls away normally.

        2026-12-08: a proper hero. The photo went 64px → 96px and the name
        is set at title size, because this header answers "which виріб am I
        looking at" and it was previously the same 14px as every row under
        it.
      */}
      {assembly && (
        <div className="flex items-start gap-3.5 px-4 pb-4">
          <div className="relative h-24 w-24 shrink-0">
            <button
              type="button"
              onClick={() => assembly.photoUrl && setShowAssemblyPhoto(true)}
              className="sa-press flex h-24 w-24 items-center justify-center overflow-hidden rounded-[var(--sa-radius)]"
              style={{ background: 'var(--sa-surface)', color: 'var(--tg-hint)' }}
              disabled={!assembly.photoUrl}
              aria-label={assembly.photoUrl ? 'Відкрити фото виробу' : undefined}
            >
              {assembly.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- presigned R2 URL
                <img src={assembly.photoUrl} alt={assembly.name} className="h-full w-full object-contain" />
              ) : (
                <AssemblyIcon className="h-8 w-8" strokeWidth={ICON_STROKE} aria-hidden />
              )}
            </button>
            {/* "також щоб можна було відкрити фото виробу та 3д модель" (2026-11-25) — a real labelled badge now, not a 🧊 emoji: a tappable control should say what it does. */}
            {assembly.modelUrl && (
              <button
                type="button"
                onClick={() => setShowAssembly3d(true)}
                className="sa-press absolute -bottom-1.5 -right-1.5 flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold"
                style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)', boxShadow: '0 2px 8px rgba(0,0,0,0.25)' }}
              >
                <Box className="h-3 w-3" strokeWidth={2.25} aria-hidden />
                3D
              </button>
            )}
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            {assembly.article && (
              <p className="sa-footnote sa-num font-semibold" style={{ color: 'var(--tg-hint)' }}>
                {assembly.article}
              </p>
            )}
            <p className="sa-title3">{assembly.name}</p>
            <p className="sa-footnote mt-1" style={{ color: 'var(--tg-hint)' }}>
              {data ? `${data.total} ${data.total === 1 ? 'компонент' : 'компонентів'} у специфікації` : 'Складається з компонентів:'}
            </p>
            {/*
              "поставити виріб у цеху в натуральну величину" (2026-12-09).
              Next to the виріб's own identity rather than on the photo:
              the photo already carries the 3D badge, and two overlapping
              pills on a 96px thumbnail is a worse target than one clear
              row here. Hidden on desktop by the button itself.
            */}
            {assembly.arModelUrl && (
              <div className="mt-2 flex">
                <ArViewButton src={assembly.arModelUrl} label="Показати в цеху (AR)" title={assembly.name} />
              </div>
            )}
          </div>
        </div>
      )}
      {assembly?.photoUrl && showAssemblyPhoto && (
        <PhotoLightbox src={assembly.photoUrl} alt={assembly.name} onClose={() => setShowAssemblyPhoto(false)} />
      )}
      {/* "розкладати на деталі і при натисканні на деталь щоб
          підсвічувалось" (2026-12-08) — an ASSEMBLY opens the explorer,
          not the plain viewer: a виріб is the only thing that has parts to
          take apart. A single product's own 3D (ProductSheet) stays on
          `Model3DViewer`, where there is nothing to explode. */}
      {assembly?.modelUrl && showAssembly3d && (
        <Assembly3DExplorer
          src={assembly.modelUrl}
          focusProductId={focusProductId}
          onClose={() => {
            setShowAssembly3d(false);
            setFocusProductId(null);
          }}
          onOpenProduct={(productId) => {
            setShowAssembly3d(false);
            setFocusProductId(null);
            setSelectedProductId(productId);
          }}
        />
      )}

      <StickyToolbar>
        <SearchField
          value={search}
          onChange={(next) => {
            setSearch(next);
            setPage(0);
          }}
          placeholder="Артикул або назва"
        />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <ProductFilterChips
              value={filter}
              onChange={(next) => {
                setFilter(next);
                setPage(0);
              }}
            />
          </div>
          {data && data.items.length > 0 && (
            <TranslateAllButton progress={progress} onClick={() => translateAll(data.items.map((p) => p.name))} />
          )}
        </div>
      </StickyToolbar>

      {isLoading ? (
        <div className="px-3">
          <Skeleton className="h-[222px] w-full rounded-[var(--sa-radius)]" />
        </div>
      ) : !data || data.items.length === 0 ? (
        <EmptyState icon={SearchIcon} text="Нічого не знайдено" hint={search ? `За запитом «${search}» у цьому виробі немає компонентів.` : 'За цим фільтром тут немає компонентів.'} />
      ) : (
        <>
          <Section>
            {data.items.map((product) => (
              <ProductRow key={product.id} product={product} onClick={() => setSelectedProductId(product.id)} />
            ))}
          </Section>
          <Pager page={page} hasMore={data.hasMore} total={data.total} pageSize={data.pageSize} onChange={setPage} />
        </>
      )}

      <ProductSheet
        productId={selectedProductId}
        onClose={() => setSelectedProductId(null)}
        onOpenCandidate={(candidateId) => setSelectedCandidateId(candidateId)}
        onShowInAssembly={
          assembly?.modelUrl && selectedProductId
            ? () => {
                setFocusProductId(selectedProductId);
                setSelectedProductId(null);
                setShowAssembly3d(true);
              }
            : undefined
        }
      />
      <CandidateSheet candidateId={selectedCandidateId} onClose={() => setSelectedCandidateId(null)} />
    </div>
  );
}
