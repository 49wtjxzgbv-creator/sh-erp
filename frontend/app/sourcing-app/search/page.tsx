'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Camera } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useSearch, useBulkTranslate, type ProductFilter } from '../use-sourcing-app';
import { ProductRow } from '../product-row';
import { ProductSheet } from '../product-sheet';
import { CandidateSheet } from '../candidate-sheet';
import { ProductFilterChips } from '../product-filter-chips';
import { SearchField, StickyToolbar } from '../search-field';
import { Section } from '../inset-list';
import { EmptyState } from '../empty-state';
import { ICON_STROKE, SearchIcon } from '../icons';
import { TranslateAllButton } from '../translate-all-button';

export default function SourcingAppSearchPage() {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [filter, setFilter] = useState<ProductFilter>(undefined);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);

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
          trailing={
            /* "просто відкривати камеру водити по деталі камерою" (2026-12-07) —
               lives here rather than in the tab bar because it IS a way to
               search, just without knowing the article to type. */
            <button
              type="button"
              onClick={() => router.push('/sourcing-app/scan')}
              className="sa-press flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
              style={{ background: 'var(--sa-fill)', color: 'var(--tg-link)' }}
              aria-label="Пошук камерою"
            >
              <Camera className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />
            </button>
          }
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
