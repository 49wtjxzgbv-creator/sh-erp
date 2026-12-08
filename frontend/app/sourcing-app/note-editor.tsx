'use client';

import { useEffect, useId, useState } from 'react';
import { Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ICON_STROKE } from './icons';
import { getTelegramWebApp } from './telegram-webapp';
import { useUpsertNote } from './use-sourcing-app';

/**
 * "нотатки до товару/постачальника — короткий текстовий комент, видимий
 * усій команді" (2026-11-10) — one shared note per entity, last-write-wins
 * (no per-user list/thread). Shared between ProductSheet and
 * SupplierSheet rather than duplicated — same entityType/entityId shape
 * both already pass around for other lookups.
 */
export function NoteEditor({ entityType, entityId, note }: { entityType: 'Product' | 'Supplier'; entityId: string; note: string | null }) {
  const fieldId = useId();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(note ?? '');
  const upsertNote = useUpsertNote();

  // New entity (or a save from elsewhere landed) — drop any stale draft.
  useEffect(() => {
    setValue(note ?? '');
    setEditing(false);
  }, [entityId, note]);

  // "зберіг нотатку і нічого не відбулось" (2026-11-11) — the mutation had
  // no error handling at all; a failed save used to look identical to a
  // successful one (editor just closed either way). Matches the
  // try/catch+haptic+showAlert convention every other mutation in this app
  // already follows (AddCandidateSheet, CandidateSheet).
  async function save() {
    try {
      await upsertNote.mutateAsync({ entityType, entityId, note: value });
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
      setEditing(false);
    } catch {
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
      getTelegramWebApp()?.showAlert('Не вдалося зберегти нотатку. Спробуйте ще раз.');
    }
  }

  if (editing) {
    return (
      <section>
        <label htmlFor={fieldId} className="sa-section-title block px-0">Нотатка команди</label>
        <textarea
          id={fieldId}
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          rows={3}
          maxLength={2000}
          className="sa-subhead w-full rounded-[var(--sa-radius)] p-3 outline-none"
          style={{ background: 'var(--sa-surface)', color: 'var(--tg-text)' }}
          placeholder="Коротка нотатка, видима всій команді…"
        />
        <div className="mt-1.5 flex gap-2">
          <Button size="sm" onClick={save} loading={upsertNote.isPending}>Зберегти</Button>
          <Button size="sm" variant="outline" onClick={() => { setValue(note ?? ''); setEditing(false); }}>Скасувати</Button>
        </div>
      </section>
    );
  }

  if (!note) {
    return (
      <button
        type="button"
        onClick={() => setEditing(true)}
        className="sa-footnote sa-press flex items-center gap-1.5 font-medium"
        style={{ color: 'var(--tg-link)' }}
      >
        <Plus className="h-4 w-4" strokeWidth={2.25} aria-hidden />
        Додати нотатку
      </button>
    );
  }

  return (
    <section>
      <div className="flex items-center justify-between gap-2">
        <p className="sa-section-title px-0 pb-0">Нотатка команди</p>
        {/* Tap target stays ~32px (the icon alone would be 16) — the same floor every other icon-only button in this app uses. */}
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label="Редагувати нотатку"
          className="sa-press -mr-1 flex h-8 w-8 items-center justify-center rounded-full"
          style={{ color: 'var(--tg-link)' }}
        >
          <Pencil className="h-4 w-4" strokeWidth={ICON_STROKE} aria-hidden />
        </button>
      </div>
      <p className="sa-subhead mt-1.5 whitespace-pre-wrap rounded-[var(--sa-radius)] p-3" style={{ background: 'var(--sa-surface)' }}>{note}</p>
    </section>
  );
}
