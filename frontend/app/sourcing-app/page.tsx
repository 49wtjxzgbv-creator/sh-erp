'use client';

import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { useCategories, useAssemblies, useMe } from './use-sourcing-app';
import { CategoryCard } from './category-card';
import { AssemblyCard } from './assembly-card';
import { SegmentButton, SegmentTrack } from './pill-controls';
import { Section } from './inset-list';
import { EmptyState } from './empty-state';
import { ICON_STROKE, CategoriesIcon, AssemblyIcon } from './icons';
import { ALL_CATEGORIES_ID } from './sourcing-app-client';

type Mode = 'categories' | 'assemblies';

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
  const mode: Mode = searchParams.get('mode') === 'categories' ? 'categories' : 'assemblies';
  const { data: categories, isLoading: loadingCategories } = useCategories();
  const { data: assemblies, isLoading: loadingAssemblies } = useAssemblies();
  // Already past the shell's own SDK-readiness gate by the time this page renders.
  const { data: me } = useMe(true);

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
          <SegmentButton active={mode === 'categories'} onClick={() => setMode('categories')}>
            <CategoriesIcon className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
            Категорії
          </SegmentButton>
        </SegmentTrack>
      </div>

      {mode === 'categories' ? (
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

      {/* TEMPORARY (2026-12-07): entry point for the camera diagnostic, see
          camera-check/page.tsx. Admin-only and deliberately plain so it
          reads as a tool, not a feature — delete together with that route
          once we know whether Telegram's iOS WebView gives us live video. */}
      {me?.isAdmin && (
        <div className="px-3 pt-6">
          <button
            type="button"
            onClick={() => router.push('/sourcing-app/camera-check')}
            className="sa-footnote sa-press w-full rounded-[var(--sa-radius)] border border-dashed py-2.5"
            style={{ borderColor: 'var(--sa-separator)', color: 'var(--tg-hint)' }}
          >
            Перевірка камери (тимчасово)
          </button>
        </div>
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
