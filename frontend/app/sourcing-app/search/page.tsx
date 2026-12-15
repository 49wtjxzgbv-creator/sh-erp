'use client';

import { useEffect, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { useSearch, useBulkTranslate, type ProductFilter } from '../use-sourcing-app';
import { ProductRow } from '../product-row';
import { useTelegramBackButton } from '../use-telegram-back-button';
import { ProductSheet } from '../product-sheet';
import { CandidateSheet } from '../candidate-sheet';
import { ProductFilterChips } from '../product-filter-chips';
import { SearchField, StickyToolbar } from '../search-field';
import { Section } from '../inset-list';
import { EmptyState } from '../empty-state';
import { SearchIcon } from '../icons';
import { TranslateAllButton } from '../translate-all-button';

export default function SourcingAppSearchPage() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<ProductFilter>(undefined);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  /*
   * Each sheet takes the back arrow while it is open (2026-12-15). The
   * screen below stays mounted, so without this the arrow ran the
   * screen's own navigation and left the route with the sheet still
   * notionally open. `useTelegramBackButton` keeps a stack; the
   * innermost claimant wins.
   */
  useTelegramBackButton(() => setSelectedProductId(null), selectedProductId !== null);
  useTelegramBackButton(() => setSelectedCandidateId(null), selectedCandidateId !== null);

  useEffect(() => {
    const timeout = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(timeout);
  }, [query]);

  const { data, isFetching } = useSearch(debounced, filter);
  const { translateAll, progress } = useBulkTranslate();

  return (
    <div className="pb-4">
      <StickyToolbar>
        <SearchField
          autoFocus
          value={query}
          onChange={setQuery}
          placeholder="Артикул або назва"
        />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <ProductFilterChips value={filter} onChange={setFilter} />
          </div>
          {data && data.items.length > 0 && (
            <TranslateAllButton progress={progress} onClick={() => translateAll(data.items.map((p) => p.name))} />
          )}
        </div>
      </StickyToolbar>

      {debounced.trim().length < 2 ? (
        <EmptyState icon={SearchIcon} text="Що шукаємо?" hint="Введіть хоча б 2 символи — артикул або частину назви. Назви в каталозі переважно німецькі." />
      ) : isFetching ? (
        <ResultsSkeleton />
      ) : !data || data.items.length === 0 ? (
        <EmptyState icon={SearchIcon} text="Нічого не знайдено" hint={`За запитом «${debounced}» у каталозі немає жодної позиції.`} />
      ) : (
        <Section
          /* "показано лише перші 30 результатів — не було видно, що пошук обрізаний" (2026-11-11) */
          footer={data.hasMore ? `Показано перші ${data.items.length} з ${data.total} — уточніть пошук для точнішого результату.` : undefined}
        >
          {data.items.map((product) => (
            <ProductRow key={product.id} product={product} onClick={() => setSelectedProductId(product.id)} />
          ))}
        </Section>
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

function ResultsSkeleton() {
  return (
    <div className="px-3">
      <Skeleton className="h-[222px] w-full rounded-[var(--sa-radius)]" />
    </div>
  );
}
