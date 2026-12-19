'use client';

import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useCategories, useAssemblies, useMe } from '../use-sourcing-app';
import { StockCostPanel } from '../stock-cost-panel';
import { CategoryCard } from '../category-card';
import { AssemblyCard } from '../assembly-card';
import { SegmentButton, SegmentTrack } from '../pill-controls';
import { Section } from '../inset-list';
import { EmptyState } from '../empty-state';
import { ICON_STROKE, CategoriesIcon, AssemblyIcon } from '../icons';
import { ALL_CATEGORIES_ID } from '../sourcing-app-client';

type Mode = 'categories' | 'assemblies' | 'stock';

export default function SourcingAppHomePage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // "коли... натискаємо повернутись назад то має повертатися у попереднє
  // меню а не на головне" (2026-11-10) — the Категорії/Виробами toggle is
  // reflected in the URL (not just component state) specifically so that
  // the category/assembly detail pages' back-button (`router.back()`)
  // actually lands back on whichever tab the user came from, not always
  // the default one. "коли відкриваємо застосунок... пошук виробами на
  // початку" (2026-11-25) — виробами is now the default (no `mode` param),
  // категорії is the one that needs an explicit `?mode=categories`.
  const modeParam = searchParams.get('mode');
  const mode: Mode = modeParam === 'categories' ? 'categories' : modeParam === 'stock' ? 'stock' : 'assemblies';
  /*
   * «Склад» is money, and not every paired user may see it — the
   * segment is absent rather than disabled for the rest. `me` carries
   * the one flag, so the decision lives on the server where the
   * endpoint enforces it too.
   */
  // The shell has already gated on SDK readiness by the time this
  // screen renders, so the query is simply on.
  const { data: me } = useMe(true);
  const { data: categories, isLoading: loadingCategories } = useCategories();
  const { data: assemblies, isLoading: loadingAssemblies } = useAssemblies();

  const totalProductCount = categories?.reduce((sum, c) => sum + c.productCount, 0) ?? 0;

  function setMode(next: Mode) {
    router.replace(next === 'assemblies' ? pathname : `${pathname}?mode=${next}`, { scroll: false });
  }

  return (
    <div className="pb-4">
      {/* "пошук товарів не по категоріям а по виробах" (2026-11-10) — a segmented toggle rather than a 5th bottom tab, same pattern the Постачальники tab already uses for Наші/Можливі. */}
      <div className="px-3 pb-3">
        <SegmentTrack>
          <SegmentButton active={mode === 'assemblies'} onClick={() => setMode('assemblies')}>
            <AssemblyIcon className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
            Вироби
          </SegmentButton>
          {me?.canSeeStockCost ? (
            <SegmentButton active={mode === 'stock'} onClick={() => setMode('stock')}>
              <CategoriesIcon className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
              Склад
            </SegmentButton>
          ) : null}
          <SegmentButton active={mode === 'categories'} onClick={() => setMode('categories')}>
            <CategoriesIcon className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
            Категорії
          </SegmentButton>
        </SegmentTrack>
      </div>

      {mode === 'stock' ? (
        <StockCostPanel />
      ) : mode === 'categories' ? (
        loadingCategories ? (
          <ListSkeleton />
        ) : !categories || categories.length === 0 ? (
          <EmptyState text="Поки немає жодної категорії." />
        ) : (
          <>
            {/* "в категоріях має бути категорія всі щоб просто гортати всі товари" (2026-11-10) — a synthetic entry, not a real SourcingCategory, so it's its own single-row group rather than being mixed into the real ones. */}
            <Section className="pb-4">
              <CategoryCard
                category={{ id: ALL_CATEGORIES_ID, code: 'ALL', name: 'Всі товари', productCount: totalProductCount }}
                onClick={() => router.push(`/sourcing-app/categories/${ALL_CATEGORIES_ID}`)}
              />
            </Section>
            <Section title="Категорії">
              {categories.map((category) => (
                <CategoryCard key={category.id} category={category} onClick={() => router.push(`/sourcing-app/categories/${category.id}`)} />
              ))}
            </Section>
          </>
        )
      ) : loadingAssemblies ? (
        <ListSkeleton />
      ) : !assemblies || assemblies.length === 0 ? (
        <EmptyState text="Поки немає жодного виробу." />
      ) : (
        <Section footer={`${assemblies.length} ${assemblies.length === 1 ? 'виріб' : 'виробів'} у специфікаціях`}>
          {assemblies.map((assembly) => (
            <AssemblyCard key={assembly.id} assembly={assembly} onClick={() => router.push(`/sourcing-app/assemblies/${assembly.id}`)} />
          ))}
        </Section>
      )}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-3 px-3">
      <Skeleton className="h-[136px] w-full rounded-[var(--sa-radius)]" />
      <Skeleton className="h-[136px] w-full rounded-[var(--sa-radius)]" />
    </div>
  );
}
