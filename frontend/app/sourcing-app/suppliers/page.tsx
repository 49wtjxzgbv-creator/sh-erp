'use client';

import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { useSuppliers, useCandidates, useMe } from '../use-sourcing-app';
import { SupplierCard } from '../supplier-card';
import { SupplierSheet } from '../supplier-sheet';
import { CandidateRow } from '../candidate-row';
import { CandidateSheet } from '../candidate-sheet';
import { AddCandidateSheet } from '../add-candidate-sheet';
import { ProductSheet } from '../product-sheet';
import { Chip, SegmentButton, SegmentTrack } from '../pill-controls';
import { Section } from '../inset-list';
import { EmptyState } from '../empty-state';
import { Pager } from '../pager';
import { ICON_STROKE, SupplierIcon } from '../icons';
import { StatusOverviewPanel } from '../status-overview-panel';
import { useTelegramBackButton } from '../use-telegram-back-button';

/** 'status' joined on 2026-12-15 — «Статус» left the tab bar, and this is the screen its question already belonged to. */
type Tab = 'real' | 'candidates' | 'status';

export default function SuppliersPage() {
  const [tab, setTab] = useState<Tab>('real');
  const [region, setRegion] = useState<string | undefined>(undefined);
  const [page, setPage] = useState(0);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [showAddCandidate, setShowAddCandidate] = useState(false);
  const [selectedSupplierId, setSelectedSupplierId] = useState<string | null>(null);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);

  /*
   * Each sheet takes the back arrow while it is open (2026-12-15). Four
   * of them stack on this screen — a supplier opens a product, a product
   * opens a candidate — and the arrow must unwind them one at a time
   * rather than jumping to the tab root. `useTelegramBackButton` keeps a
   * stack; the innermost claimant wins.
   */
  useTelegramBackButton(() => setSelectedProductId(null), selectedProductId !== null);
  useTelegramBackButton(() => setSelectedCandidateId(null), selectedCandidateId !== null);
  useTelegramBackButton(() => setSelectedSupplierId(null), selectedSupplierId !== null);
  useTelegramBackButton(() => setShowAddCandidate(false), showAddCandidate);

  // Already past the shell's own SDK-readiness gate by the time any page
  // mounts (SourcingAppShell only renders `children` once the Telegram SDK
  // script is loaded) — always-enabled here is safe.
  const { data: me } = useMe(true);
  const { data: supplierPage, isLoading: loadingReal } = useSuppliers(page);
  const realSuppliers = supplierPage?.items;
  const { data: candidates, isLoading: loadingCandidates } = useCandidates(undefined, region);

  const regions = useMemo(() => {
    if (!candidates) return [];
    return [...new Set(candidates.map((c) => c.region).filter((r): r is string => Boolean(r)))].sort();
  }, [candidates]);

  return (
    <div className="pb-4">
      <div className="sa-material sticky top-0 z-10 space-y-2.5 px-3 pb-2.5 pt-1">
        <SegmentTrack>
          <SegmentButton
            active={tab === 'real'}
            onClick={() => {
              setTab('real');
              setPage(0);
            }}
          >
            Наші
          </SegmentButton>
          <SegmentButton active={tab === 'candidates'} onClick={() => setTab('candidates')}>
            Можливі
          </SegmentButton>
          <SegmentButton active={tab === 'status'} onClick={() => setTab('status')}>
            Статус
          </SegmentButton>
        </SegmentTrack>

        {tab === 'candidates' && regions.length > 0 && (
          <div className="flex gap-2 overflow-x-auto">
            <Chip active={!region} onClick={() => setRegion(undefined)}>
              Всі
            </Chip>
            {regions.map((r) => (
              <Chip key={r} active={region === r} onClick={() => setRegion(r)}>
                {r}
              </Chip>
            ))}
          </div>
        )}
      </div>

      {tab === 'status' ? (
        <StatusOverviewPanel />
      ) : tab === 'real' ? (
        loadingReal ? (
          <CardsSkeleton />
        ) : !realSuppliers || realSuppliers.length === 0 ? (
          <EmptyState icon={SupplierIcon} text="Постачальників ще немає" hint="Жоден постачальник не прив'язаний до товарів каталогу." />
        ) : (
          <>
            {/* Each card carries its own nested product preview, so these
                stay separate cards rather than one grouped list — see
                supplier-card.tsx's own comment. */}
            <div className="space-y-2.5 px-3">
              {realSuppliers.map((s) => (
                <SupplierCard key={s.id} supplier={s} onClick={() => setSelectedSupplierId(s.id)} />
              ))}
            </div>
            <Pager page={page} hasMore={supplierPage.hasMore} total={supplierPage.total} pageSize={supplierPage.pageSize} onChange={setPage} />
          </>
        )
      ) : loadingCandidates ? (
        <CardsSkeleton />
      ) : !candidates || candidates.length === 0 ? (
        <EmptyState
          icon={SupplierIcon}
          text="Немає можливих постачальників"
          hint={region ? `У регіоні «${region}» поки нікого.` : 'Додайте того, з ким плануєте почати роботу.'}
        />
      ) : (
        <Section footer={`${candidates.length} у роботі`}>
          {candidates.map((c) => (
            <CandidateRow key={c.id} candidate={c} onClick={() => setSelectedCandidateId(c.id)} />
          ))}
        </Section>
      )}

      {/* Moved BELOW the list (2026-12-08): it used to sit between the tabs
          and the content, pushing the actual list down on every visit for a
          button only admins can use and only occasionally need. */}
      {tab === 'candidates' && me?.isAdmin && (
        <div className="px-3 pt-4">
          <button
            type="button"
            onClick={() => setShowAddCandidate(true)}
            className="sa-subhead sa-press flex w-full items-center justify-center gap-1.5 rounded-[var(--sa-radius)] py-3 font-medium"
            style={{ background: 'var(--sa-ink)', color: 'var(--tg-bg)' }}
          >
            <Plus className="h-[18px] w-[18px]" strokeWidth={2.25} aria-hidden />
            Додати постачальника
          </button>
        </div>
      )}

      <CandidateSheet candidateId={selectedCandidateId} onClose={() => setSelectedCandidateId(null)} />
      <AddCandidateSheet open={showAddCandidate} onClose={() => setShowAddCandidate(false)} />
      <SupplierSheet
        supplier={realSuppliers?.find((s) => s.id === selectedSupplierId) ?? null}
        onClose={() => setSelectedSupplierId(null)}
        onOpenProduct={(productId) => setSelectedProductId(productId)}
        canPropose={Boolean(me?.isAdmin)}
      />
      <ProductSheet productId={selectedProductId} onClose={() => setSelectedProductId(null)} onOpenCandidate={(candidateId) => setSelectedCandidateId(candidateId)} />
    </div>
  );
}

function CardsSkeleton() {
  return (
    <div className="space-y-2.5 px-3">
      <Skeleton className="h-[148px] w-full rounded-[var(--sa-radius)]" />
      <Skeleton className="h-[148px] w-full rounded-[var(--sa-radius)]" />
    </div>
  );
}
