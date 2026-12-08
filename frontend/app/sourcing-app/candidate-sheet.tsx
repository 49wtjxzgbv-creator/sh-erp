'use client';

import { useEffect, useId, useState } from 'react';
import { MobileSheet } from './mobile-sheet';
import { StatusPill } from './status-pill';
import { ContactLinks } from './contact-links';
import { MapPin, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section, Row } from './inset-list';
import { Thumb } from './thumb';
import { Pager } from './pager';
import { ICON_STROKE, ProductIcon } from './icons';
import { getTelegramWebApp } from './telegram-webapp';
import { useCandidates, useCategoryProducts, useMe, useUpdateOutreach } from './use-sourcing-app';
import { OutreachLetterPanel } from './outreach-letter-panel';
import type { OutreachStatus } from './sourcing-app-client';

/** The four transitions people actually make from this sheet. Emoji dropped 2026-12-08 — the selected option is marked by a tinted, accent-ringed cell, so a glyph per label was decoration competing with the one real signal. */
const STATUS_OPTIONS: Array<{ status: OutreachStatus; label: string }> = [
  { status: 'CONTACTED', label: 'Написав' },
  { status: 'RESPONDED', label: 'Відповіли' },
  { status: 'REJECTED', label: 'Відмовили' },
  { status: 'WON', label: 'Домовились' },
];

/**
 * Shared candidate-supplier detail sheet (2026-11-10) — opened from a
 * product card, the Постачальники tab, or the Статус dashboard. Finds the
 * candidate within whatever `useCandidates()` list the opener already has
 * cached rather than fetching its own copy — there is no single
 * `GET /candidates/:id` endpoint (candidates are always browsed in a
 * list), and this avoids adding one just for this sheet.
 */
export function CandidateSheet({ candidateId, onClose }: { candidateId: string | null; onClose: () => void }) {
  const noteFieldId = useId();
  const priceFieldId = useId();
  const { data: candidates } = useCandidates();
  const candidate = candidates?.find((c) => c.id === candidateId) ?? null;
  const updateOutreach = useUpdateOutreach();
  // Already past the shell's own SDK-readiness gate by the time this sheet can even open.
  const { data: me } = useMe(true);

  const [note, setNote] = useState('');
  const [quotedPrice, setQuotedPrice] = useState('');
  const [saved, setSaved] = useState(false);
  const [productsPage, setProductsPage] = useState(0);

  useEffect(() => {
    setNote(candidate?.lastNote ?? '');
    setQuotedPrice(candidate?.quotedPriceEur != null ? String(candidate.quotedPriceEur) : '');
    setSaved(false);
    setProductsPage(0);
    // Deliberately keyed on candidate.id only — re-syncing on every
    // lastNote/quotedPriceEur change would overwrite the user's own
    // in-progress edit the instant our own save's query invalidation
    // refetches the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate?.id]);

  // "в картці ймовірних постачальників потрібно додати поле які деталі
  // можливі до поставки бо фактично зараз ми бачимо тільки при генерації
  // пдф файла" (2026-11-12) — a candidate's own category IS its "what can
  // this supplier quote" scope (that's exactly how `OutreachLetterPanel`
  // itself already picks products for the letter), so this just reuses
  // the same category-products listing the Категорії tab already has,
  // scoped to `candidate.category.id` instead of the user picking a
  // category — no new backend endpoint needed.
  const { data: candidateProducts, isLoading: productsLoading } = useCategoryProducts(candidate?.category?.id ?? '', '', productsPage, undefined);

  function haptic(type: 'success' | 'error' = 'success') {
    getTelegramWebApp()?.HapticFeedback.notificationOccurred(type);
  }

  async function setStatus(status: OutreachStatus) {
    if (!candidate) return;
    try {
      await updateOutreach.mutateAsync({ candidateId: candidate.id, input: { status } });
      haptic('success');
    } catch {
      haptic('error');
      getTelegramWebApp()?.showAlert('Не вдалося оновити статус. Спробуйте ще раз.');
    }
  }

  async function saveNoteAndQuote() {
    if (!candidate) return;
    const input: { note?: string; quotedPriceEur?: number } = {};
    if (note !== (candidate.lastNote ?? '')) input.note = note;
    const parsedPrice = quotedPrice.trim() === '' ? undefined : Number(quotedPrice.replace(',', '.'));
    if (parsedPrice !== undefined && Number.isFinite(parsedPrice) && parsedPrice !== candidate.quotedPriceEur) {
      input.quotedPriceEur = parsedPrice;
    }
    if (Object.keys(input).length === 0) return;
    try {
      await updateOutreach.mutateAsync({ candidateId: candidate.id, input });
      haptic('success');
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch {
      haptic('error');
      getTelegramWebApp()?.showAlert('Не вдалося зберегти. Спробуйте ще раз.');
    }
  }

  return (
    <MobileSheet open={Boolean(candidateId)} onOpenChange={(open) => !open && onClose()} title={candidate?.name ?? 'Постачальник'}>
      {!candidate ? null : (
        <div className="space-y-5">
          <div className="px-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <StatusPill status={candidate.status} label={candidate.statusLabel} />
              {candidate.category && (
                <span className="sa-footnote" style={{ color: 'var(--tg-hint)' }}>{candidate.category.name}</span>
              )}
            </div>
            {(candidate.region || candidate.location) && (
              <p className="sa-subhead mt-2 flex items-center gap-1.5">
                <MapPin className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} style={{ color: 'var(--tg-hint)' }} aria-hidden />
                {[candidate.region, candidate.location].filter(Boolean).join(', ')}
              </p>
            )}
            {candidate.whatTheyDo && (
              <p className="sa-subhead mt-1.5" style={{ color: 'var(--tg-hint)' }}>{candidate.whatTheyDo}</p>
            )}
            <ContactLinks phone={candidate.phone} email={candidate.email} website={candidate.website} />
          </div>

          {candidate.category && (
            productsLoading ? (
              <p className="sa-subhead px-4" style={{ color: 'var(--tg-hint)' }}>Завантаження…</p>
            ) : !candidateProducts || candidateProducts.items.length === 0 ? (
              <p className="sa-subhead px-4" style={{ color: 'var(--tg-hint)' }}>У категорії «{candidate.category.name}» ще немає товарів.</p>
            ) : (
              <>
                <Section title={`Можливі деталі (${candidateProducts.total})`}>
                  {candidateProducts.items.map((product) => (
                    <Row
                      key={product.id}
                      chevron={false}
                      media={
                        <Thumb
                          src={product.photoUrl}
                          alt={product.name}
                          fallback={<ProductIcon className="h-5 w-5" strokeWidth={ICON_STROKE} aria-hidden />}
                        />
                      }
                      title={
                        <>
                          <span className="sa-num font-semibold">{product.article}</span>
                          <span className="ml-1.5 font-normal">{product.name}</span>
                        </>
                      }
                    />
                  ))}
                </Section>
                <Pager
                  page={productsPage}
                  hasMore={candidateProducts.hasMore}
                  total={candidateProducts.total}
                  pageSize={candidateProducts.pageSize}
                  onChange={setProductsPage}
                />
              </>
            )
          )}

          <div>
            <h2 className="sa-section-title">Змінити статус</h2>
            <div className="grid grid-cols-2 gap-2 px-3">
              {STATUS_OPTIONS.map((opt) => {
                const active = candidate.status === opt.status;
                return (
                  <button
                    key={opt.status}
                    type="button"
                    disabled={updateOutreach.isPending}
                    onClick={() => setStatus(opt.status)}
                    aria-pressed={active}
                    className="sa-subhead sa-press flex items-center justify-center gap-1.5 rounded-[var(--sa-radius)] px-3 py-2.5 font-medium disabled:opacity-50"
                    style={
                      active
                        ? { background: 'color-mix(in srgb, var(--tg-link) 14%, transparent)', color: 'var(--tg-link)', boxShadow: 'inset 0 0 0 1.5px var(--tg-link)' }
                        : { background: 'var(--sa-surface)', color: 'var(--tg-text)' }
                    }
                  >
                    {active && <Check className="h-4 w-4 shrink-0" strokeWidth={2.5} aria-hidden />}
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 px-4">
            <div>
              <label htmlFor={noteFieldId} className="sa-section-title block px-0">Нотатка</label>
              <textarea
                id={noteFieldId}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={3}
                className="sa-subhead w-full resize-none rounded-[var(--sa-radius)] p-3 outline-none"
                style={{ background: 'var(--sa-surface)', color: 'var(--tg-text)' }}
                placeholder="напр. «подзвонили, думають до п'ятниці»"
              />
            </div>

            <div>
              <label htmlFor={priceFieldId} className="sa-section-title block px-0">Названа ціна (€)</label>
              <Input id={priceFieldId} value={quotedPrice} onChange={(e) => setQuotedPrice(e.target.value)} placeholder="напр. 150.50" inputMode="decimal" />
            </div>

            <Button className="w-full" onClick={saveNoteAndQuote} loading={updateOutreach.isPending}>
              {saved ? 'Збережено' : 'Зберегти'}
            </Button>
          </div>

          {me?.isAdmin && (
            <div className="px-4">
              <OutreachLetterPanel candidateId={candidate.id} />
            </div>
          )}
        </div>
      )}
    </MobileSheet>
  );
}
