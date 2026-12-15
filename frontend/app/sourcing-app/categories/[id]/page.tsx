'use client';

import { useEffect, useState, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useCategories, useCategoryProducts, useBulkTranslate, type ProductFilter } from '../../use-sourcing-app';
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
import { SearchIcon } from '../../icons';
import { ALL_CATEGORIES_ID } from '../../sourcing-app-client';

export default function CategoryProductsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState<ProductFilter>(undefined);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);

  // "натискаємо повернутись назад то має повертатися у попереднє меню а не
  // на головне" (2026-11-10) — router.back(), not a hardcoded push to
  // /sourcing-app: the home page's Категорії/Виробами tab is reflected in
  // its own URL (?mode=...), so a real back-navigation lands on whichever
  // tab was actually active, not always the default one.
  useTelegramBackButton(() => navigateBack(router));
  /*
   * Each sheet takes the back arrow while it is open (2026-12-15). The
   * screen below stays mounted, so without this the arrow ran the
   * screen's own navigation and left the route with the sheet still
   * notionally open. `useTelegramBackButton` keeps a stack; the
   * innermost claimant wins.
   */
  useTelegramBackButton(() => setSelectedProductId(null), selectedProductId !== null);
  useTelegramBackButton(() => setSelectedCandidateId(null), selectedCandidateId !== null);

  // The category's real name in the nav bar (2026-12-08). Read from the
  // already-cached categories list rather than a new request — this screen
  // is only ever reached from that list, so it is always warm.
  const { data: categories } = useCategories();
  const categoryName = params.id === ALL_CATEGORIES_ID ? 'Всі товари' : categories?.find((c) => c.id === params.id)?.name;
  useScreenTitle(categoryName);

  const { data, isLoading } = useCategoryProducts(params.id, search, page, filter);
  const { translateAll, progress } = useBulkTranslate();

  // "Наступні" sits at the BOTTOM of a scrolled list — without this, tapping
  // it swaps in the next page while the view stays scrolled to where the
  // button was, landing the user at the bottom of the new page instead of
  // its start (2026-11-11). The scrollable element is the shell's own
  // `<main>` (`sourcing-app-shell.tsx`), not anything local to this page.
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
        <EmptyState icon={SearchIcon} text="Нічого не знайдено" hint={search ? `За запитом «${search}» у цій категорії немає позицій.` : 'За цим фільтром тут немає позицій.'} />
      ) : (
        <>
          <Section footer={`${data.total} ${data.total === 1 ? 'позиція' : 'позицій'} у категорії`}>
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
      />
      <CandidateSheet candidateId={selectedCandidateId} onClose={() => setSelectedCandidateId(null)} />
    </div>
  );
}
