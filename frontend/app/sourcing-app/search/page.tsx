'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useSearch, useBulkTranslate, type ProductFilter } from '../use-sourcing-app';
import { ProductRow } from '../product-row';
import { ProductSheet } from '../product-sheet';
import { CandidateSheet } from '../candidate-sheet';
import { ProductFilterChips } from '../product-filter-chips';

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
    <div className="flex h-full flex-col">
      <div className="sticky top-0 z-10" style={{ background: 'var(--tg-bg)' }}>
        {/* "просто відкривати камеру водити по деталі камерою" (2026-12-07) —
            lives here rather than in the tab bar because it IS a way to
            search, just without knowing the article to type. */}
        <div className="flex items-center gap-2 p-3 pb-2">
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Пошук за артикулом або назвою у всьому каталозі…"
          />
          <Button
            variant="outline"
            className="h-10 shrink-0 px-3 text-lg"
            aria-label="Пошук камерою"
            onClick={() => router.push('/sourcing-app/scan')}
          >
            📷
          </Button>
        </div>
        <div className="flex items-center gap-2 px-3 pb-2">
          <div className="flex-1 overflow-x-auto">
            <ProductFilterChips value={filter} onChange={setFilter} />
          </div>
          {data && data.items.length > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              disabled={Boolean(progress)}
              onClick={() => translateAll(data.items.map((p) => p.name))}
            >
              {progress ? `… ${progress.done}/${progress.total}` : '🇺🇦 Перекласти всі'}
            </Button>
          )}
        </div>
      </div>

      <div className="flex-1">
        {debounced.trim().length < 2 ? (
          <p className="p-6 text-center text-sm" style={{ color: 'var(--tg-hint)' }}>Введіть хоча б 2 символи.</p>
        ) : isFetching ? (
          <div className="space-y-2 p-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : !data || data.items.length === 0 ? (
          <p className="p-6 text-center text-sm" style={{ color: 'var(--tg-hint)' }}>Нічого не знайдено за «{debounced}».</p>
        ) : (
          <>
            {data.items.map((product) => <ProductRow key={product.id} product={product} onClick={() => setSelectedProductId(product.id)} />)}
            {/* "показано лише перші 30 результатів — не було видно, що пошук обрізаний" (2026-11-11) */}
            {data.hasMore && (
              <p className="p-3 text-center text-xs" style={{ color: 'var(--tg-hint)' }}>
                Показано перші {data.items.length} з {data.total} — уточніть пошук для точнішого результату.
              </p>
            )}
          </>
        )}
      </div>

      <ProductSheet
        productId={selectedProductId}
        onClose={() => setSelectedProductId(null)}
        onOpenCandidate={(candidateId) => setSelectedCandidateId(candidateId)}
      />
      <CandidateSheet candidateId={selectedCandidateId} onClose={() => setSelectedCandidateId(null)} />
    </div>
  );
}
