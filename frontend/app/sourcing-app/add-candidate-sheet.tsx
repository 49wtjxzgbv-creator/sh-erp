'use client';

import { useEffect, useId, useState } from 'react';
import { MobileSheet } from './mobile-sheet';
import { Button } from '@/components/ui/button';
import { Section, FieldRow, FIELD_INPUT_CLASS } from './inset-list';
import { getTelegramWebApp } from './telegram-webapp';
import { useCategories, useCreateCandidate } from './use-sourcing-app';

/**
 * Admin-only "➕ Додати постачальника" form (2026-11-10 — "має бути
 * можливість додавати можливих постачальників"), the Mini App's form
 * equivalent of the bot's own admin-only text flow.
 *
 * "дододай щоб також можливого постачальника можна було додати у картці
 * товару" (2026-11-10) — `fixedCategory`, when provided (opened from a
 * product card), locks the category to that product's own one instead of
 * showing the picker — a candidate added from a product card is obviously
 * meant for that product's category, so asking the admin to re-pick it
 * would just be friction.
 *
 * `productId`, when provided (opened from a product card), is passed
 * through to `useCreateCandidate` purely so its own cache invalidation can
 * refresh that product's own `candidateSuppliers` list (2026-11-11 — a
 * candidate added this way used to stay invisible on the product card
 * until it was closed and reopened).
 */
export function AddCandidateSheet({
  open,
  onClose,
  fixedCategory,
  productId,
}: {
  open: boolean;
  onClose: () => void;
  fixedCategory?: { id: string; name: string };
  productId?: string;
}) {
  const categoryFieldId = useId();
  const nameFieldId = useId();
  const regionFieldId = useId();
  const locationFieldId = useId();
  const phoneFieldId = useId();
  const emailFieldId = useId();
  const websiteFieldId = useId();
  const whatTheyDoFieldId = useId();
  const { data: categories } = useCategories();
  const createCandidate = useCreateCandidate();

  const [categoryId, setCategoryId] = useState('');
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [location, setLocation] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [website, setWebsite] = useState('');
  const [whatTheyDo, setWhatTheyDo] = useState('');

  useEffect(() => {
    if (open) setCategoryId(fixedCategory?.id ?? '');
  }, [open, fixedCategory?.id]);

  function reset() {
    setCategoryId(fixedCategory?.id ?? '');
    setName('');
    setRegion('');
    setLocation('');
    setPhone('');
    setEmail('');
    setWebsite('');
    setWhatTheyDo('');
  }

  async function handleSubmit() {
    if (!categoryId || !name.trim()) return;
    try {
      await createCandidate.mutateAsync({
        categoryId,
        name: name.trim(),
        region: region.trim() || undefined,
        location: location.trim() || undefined,
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        website: website.trim() || undefined,
        whatTheyDo: whatTheyDo.trim() || undefined,
        productId,
      });
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
      reset();
      onClose();
    } catch {
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
      getTelegramWebApp()?.showAlert('Не вдалося додати постачальника. Спробуйте ще раз.');
    }
  }

  return (
    <MobileSheet open={open} onOpenChange={(o) => !o && onClose()} title="Додати постачальника">
      <div className="space-y-5">
        <Section title="Основне">
          {fixedCategory ? (
            <FieldRow label="Категорія">
              <p className="sa-subhead text-right">{fixedCategory.name}</p>
            </FieldRow>
          ) : (
            <FieldRow label="Категорія *" htmlFor={categoryFieldId}>
              <select
                id={categoryFieldId}
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className={FIELD_INPUT_CLASS}
                style={{ color: categoryId ? 'var(--tg-text)' : 'var(--tg-hint)' }}
              >
                <option value="">Оберіть</option>
                {categories?.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </FieldRow>
          )}
          <FieldRow label="Назва *" htmlFor={nameFieldId}>
            <input id={nameFieldId} value={name} onChange={(e) => setName(e.target.value)} placeholder="ТОВ «Метиз Капітал»" className={FIELD_INPUT_CLASS} />
          </FieldRow>
        </Section>

        <Section title="Контакти">
          <FieldRow label="Область" htmlFor={regionFieldId}>
            <input id={regionFieldId} value={region} onChange={(e) => setRegion(e.target.value)} placeholder="Хмельницька обл." className={FIELD_INPUT_CLASS} />
          </FieldRow>
          <FieldRow label="Місто" htmlFor={locationFieldId}>
            <input id={locationFieldId} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="м. Хмельницький" className={FIELD_INPUT_CLASS} />
          </FieldRow>
          <FieldRow label="Телефон" htmlFor={phoneFieldId}>
            <input id={phoneFieldId} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+380…" inputMode="tel" className={`${FIELD_INPUT_CLASS} sa-num`} />
          </FieldRow>
          <FieldRow label="Email" htmlFor={emailFieldId}>
            <input id={emailFieldId} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="info@…" inputMode="email" className={FIELD_INPUT_CLASS} />
          </FieldRow>
          <FieldRow label="Сайт" htmlFor={websiteFieldId}>
            <input id={websiteFieldId} value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="example.com" className={FIELD_INPUT_CLASS} />
          </FieldRow>
        </Section>

        {/* Free text gets its own full-width block rather than a right-aligned row — a sentence does not belong in a value slot. */}
        <div className="px-4">
          <label htmlFor={whatTheyDoFieldId} className="sa-section-title block px-0">Що роблять</label>
          <textarea
            id={whatTheyDoFieldId}
            value={whatTheyDo}
            onChange={(e) => setWhatTheyDo(e.target.value)}
            rows={2}
            className="sa-subhead w-full resize-none rounded-[var(--sa-radius)] p-3 outline-none"
            style={{ background: 'var(--sa-surface)', color: 'var(--tg-text)' }}
            placeholder="напр. виробництво стандартних метизів"
          />
        </div>

        <div className="px-4">
          <Button className="w-full" onClick={handleSubmit} loading={createCandidate.isPending} disabled={!categoryId || !name.trim()}>
            Додати
          </Button>
        </div>
      </div>
    </MobileSheet>
  );
}
