'use client';

import { ICON_STROKE, AssemblyIcon } from './icons';
import { Row } from './inset-list';
import { Thumb } from './thumb';
import type { AssemblySummary } from './sourcing-app-client';

/** One виріб, as an inset-list row (2026-12-08 restyle — same reasoning as category-card.tsx). */
export function AssemblyCard({ assembly, onClick }: { assembly: AssemblySummary; onClick: () => void }) {
  return (
    <Row
      onClick={onClick}
      media={
        <Thumb
          src={assembly.photoUrl}
          alt={assembly.name}
          fallback={<AssemblyIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />}
        />
      }
      title={assembly.name}
      subtitle={`${assembly.article ? `${assembly.article} · ` : ''}${assembly.componentCount} компонентів`}
    />
  );
}
