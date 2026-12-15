'use client';

import { useMemo, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { useStatusOverview } from './use-sourcing-app';
import { StatusPill, STATUS_HUE } from './status-pill';
import { useTelegramBackButton } from './use-telegram-back-button';
import { CandidateSheet } from './candidate-sheet';
import { Section, Row } from './inset-list';
import { EmptyState } from './empty-state';
import { StatusIcon } from './icons';
import type { OutreachStatus, StatusOverview } from './sourcing-app-client';

type StatusItem = StatusOverview['items'][number];

const STATUS_ORDER: OutreachStatus[] = ['NOT_CONTACTED', 'CONTACTED', 'AWAITING_RESPONSE', 'RESPONDED', 'QUOTE_RECEIVED', 'WON', 'REJECTED'];

/** Mirrors sourcing-shared.ts's STATUS_LABELS on the backend, minus its emoji (the pill carries status in colour here — see stripStatusEmoji). */
const STATUS_LABELS: Record<OutreachStatus, string> = {
  NOT_CONTACTED: 'Не написали',
  CONTACTED: 'Написали',
  AWAITING_RESPONSE: 'Чекаємо відповідь',
  RESPONDED: 'Відповіли',
  QUOTE_RECEIVED: 'Є ціна',
  REJECTED: 'Відмовили',
  WON: 'Домовились',
};

/**
 * The outreach-status overview (2026-12-15 — "статус забери і помісти у
 * вкладку постачальники").
 *
 * Lifted out of its own tab into a component because it IS supplier work
 * — it answers "how far along are we with each candidate", which is the
 * question the Постачальники screen already exists for. It also earned
 * the move: 11 requests in 45 days, against 456 for виробі, so a
 * permanent sixth slot in a six-slot tab bar was not what it was paying
 * for.
 */
export function StatusOverviewPanel() {
  const { data, isLoading } = useStatusOverview();
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  /*
   * Each sheet takes the back arrow while it is open (2026-12-15). The
   * screen below stays mounted, so without this the arrow ran the
   * screen's own navigation and left the route with the sheet still
   * notionally open. `useTelegramBackButton` keeps a stack; the
   * innermost claimant wins.
   */
  useTelegramBackButton(() => setSelectedCandidateId(null), selectedCandidateId !== null);

  const byCategory = useMemo(() => {
    const map = new Map<string, StatusItem[]>();
    if (!data) return map;
    for (const item of data.items) {
      map.set(item.categoryName, [...(map.get(item.categoryName) ?? []), item]);
    }
    return map;
  }, [data]);

  if (isLoading || !data) {
    return (
      <div className="space-y-3 px-3">
        <Skeleton className="h-[180px] w-full rounded-[var(--sa-radius)]" />
        <Skeleton className="h-[132px] w-full rounded-[var(--sa-radius)]" />
      </div>
    );
  }

  const activeStatuses = STATUS_ORDER.filter((s) => data.counts[s] > 0);

  if (activeStatuses.length === 0) {
    return <EmptyState icon={StatusIcon} text="Ще нічого не почато" hint="Статуси з'являться, коли ви почнете роботу з можливими постачальниками." />;
  }

  return (
    <div className="space-y-5 pb-4">
      {/*
        2026-12-08: this used to be a wrapping row of pills, which at seven
        statuses wrapped into an unreadable block and buried the counts —
        the numbers are the whole point of this screen. Now it is a proper
        iOS summary list: one line per stage, a semantic dot, the count
        right-aligned in tabular figures so the column reads as a column.
      */}
      <Section title="Зведення">
        {activeStatuses.map((status) => (
          <Row
            key={status}
            chevron={false}
            media={
              <span className="flex h-12 w-12 items-center justify-center">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_HUE[status] }} aria-hidden />
              </span>
            }
            title={STATUS_LABELS[status]}
            trailing={<span className="sa-body sa-num font-semibold">{data.counts[status]}</span>}
          />
        ))}
      </Section>

      {[...byCategory.entries()].map(([categoryName, items]) => (
        <Section key={categoryName} title={categoryName}>
          {items.map((item) => (
            <Row
              key={item.id}
              chevron={false}
              onClick={() => setSelectedCandidateId(item.id)}
              title={item.name}
              trailing={<StatusPill status={item.status} label={item.statusLabel} />}
            />
          ))}
        </Section>
      ))}

      <CandidateSheet candidateId={selectedCandidateId} onClose={() => setSelectedCandidateId(null)} />
    </div>
  );
}
