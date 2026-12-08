'use client';

import { StatusPill } from './status-pill';
import { Row } from './inset-list';
import type { CandidateSupplier } from './sourcing-app-client';

/** One possible supplier, as an inset-list row (2026-12-08 restyle). The status pill is the trailing slot, so a column of candidates reads as a column of statuses — which is how this screen is actually used. */
export function CandidateRow({ candidate, onClick }: { candidate: CandidateSupplier; onClick: () => void }) {
  const meta = [candidate.category?.name, candidate.region].filter(Boolean).join(' · ');
  return (
    <Row
      onClick={onClick}
      chevron={false}
      title={candidate.name}
      subtitle={meta || undefined}
      trailing={<StatusPill status={candidate.status} label={candidate.statusLabel} />}
    />
  );
}
