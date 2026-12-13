import { useTranslations } from 'next-intl';
import type { GermanPricePreviewResult } from '@/lib/api-client/catalog';
import { PrintDocumentHeader } from '@/components/domain/print/print-area';
import { cn } from '@/lib/utils';

/**
 * Printable sheet of what the «Імпорт цін (Німеччина)» recognition found
 * (2026-12-13 — "щоб можна було роздрукувати те що він розпізнав").
 *
 * The point of printing this is to check a machine's reading of a supplier
 * document against the document itself, by hand, on paper — so it prints
 * everything the recognition produced, including the rows that were NOT
 * matched and the ones whose price was ambiguous. A sheet of only the
 * matched rows would hide exactly the lines that need a human.
 *
 * Rows the user unticked still print, marked «Ні» in the «Оновити»
 * column, because the sheet has to describe the decision as it stands —
 * silently dropping them would make the printed total disagree with the
 * one on screen.
 *
 * Photos are here for the same reason they are on the labels: an article
 * code proves nothing to the eye, the part does.
 */
export function GermanPriceImportPrintContent({
  preview,
  excluded,
  photoUrls,
  fileName,
  onlyChanged = false,
}: {
  preview: GermanPricePreviewResult;
  excluded: Set<string>;
  photoUrls?: Record<string, string | undefined>;
  fileName?: string;
  /** Print only the rows whose price actually moved — see `rows` below for what counts as moved. */
  onlyChanged?: boolean;
}) {
  const t = useTranslations('catalog');
  const tc = useTranslations('common');
  const tp = useTranslations('print');

  const includedCount = preview.matched.length - excluded.size;

  /*
   * "галочку щоб можна було друкувати тільки те де ціна змінилася"
   * (2026-12-14). Only `diff === 0` is dropped — a row the document
   * repeats at exactly the price already stored, which is what makes a
   * re-imported file 50 pages of noise.
   *
   * A row with NO previous price (`diff === null`) is kept: its price is
   * going from nothing to something, which is a change, and it is usually
   * the row most worth checking by hand.
   */
  const rows = onlyChanged ? preview.matched.filter((m) => m.diff !== 0) : preview.matched;

  return (
    <div>
      <PrintDocumentHeader title={tp('germanPriceImportTitle')} subtitle={fileName} />

      <p className="mb-3 text-sm">
        {t('germanPriceImportPreviewSummary', {
          matched: preview.matched.length,
          unmatched: preview.unmatched.length,
          ambiguous: preview.ambiguous.length,
        })}
      </p>

      {/* Stated on the sheet itself — a printout that silently omits rows is a printout nobody can trust. */}
      {onlyChanged && (
        <p className="mb-2 text-xs font-medium">
          {t('germanPriceImportOnlyChangedNote', { shown: rows.length, total: preview.matched.length })}
        </p>
      )}

      {rows.length > 0 && (
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-black text-left">
              <th className="py-1 pr-2">{tc('rowNumber')}</th>
              <th className="py-1 pr-2" />
              <th className="py-1 pr-2">{t('article')}</th>
              <th className="py-1 pr-2">{t('name')}</th>
              <th className="py-1 pr-2 text-right">{t('germanPriceImportCurrent')}</th>
              <th className="py-1 pr-2 text-right">{t('germanPriceImportRecognized')}</th>
              <th className="py-1 pr-2 text-right">{t('germanPriceImportDiff')}</th>
              <th className="py-1 text-right">{t('germanPriceImportApplyColumn')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m, i) => {
              const photoUrl = photoUrls?.[m.productId];
              return (
                <tr key={m.productId} className="border-b border-gray-300 align-middle">
                  <td className="py-1 pr-2 tabular-nums">{i + 1}</td>
                  <td className="py-1 pr-2">
                    {photoUrl && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={photoUrl}
                        alt=""
                        style={{ width: '12mm', height: '12mm', objectFit: 'contain' }}
                      />
                    )}
                  </td>
                  <td className="py-1 pr-2 font-semibold">{m.article}</td>
                  <td className="py-1 pr-2">{m.productName}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {m.currentPrice === null ? '—' : m.currentPrice.toFixed(2)}
                  </td>
                  <td className="py-1 pr-2 text-right font-semibold tabular-nums">{m.recognizedPrice.toFixed(2)}</td>
                  {/*
                    * Coloured on paper exactly as on screen (2026-12-14 —
                    * "в друці там де різниця в ціні також хай буде червоним
                    * та зеленим так як і в передперегляді"). Safe to rely on
                    * here: globals.css forces `print-color-adjust: exact` on
                    * every element and re-declares the light-theme
                    * --success/--destructive inside `.print-area`, so the
                    * colours survive a real print and never depend on the
                    * viewer's dark mode. Same sign convention as the dialog:
                    * a price that went UP is green, down is red.
                    */}
                  <td
                    className={cn(
                      'py-1 pr-2 text-right tabular-nums',
                      m.diff !== null && m.diff !== 0 && (m.diff > 0 ? 'text-success' : 'text-destructive'),
                    )}
                  >
                    {m.diff === null ? '—' : (m.diff > 0 ? '+' : '') + m.diff.toFixed(2)}
                  </td>
                  <td className="py-1 text-right">{excluded.has(m.productId) ? tc('no') : tc('yes')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <p className="mt-2 text-xs font-semibold">{t('germanPriceImportApply', { count: includedCount })}</p>

      {preview.unmatched.length > 0 && (
        <section className="mt-4">
          <h2 className="mb-1 text-sm font-bold">{t('germanPriceImportUnmatched', { count: preview.unmatched.length })}</h2>
          <ul className="text-xs">
            {preview.unmatched.map((u) => (
              <li key={u.article}>
                {u.article} — {u.recognizedPrice.toFixed(2)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {preview.ambiguous.length > 0 && (
        <section className="mt-4">
          <h2 className="mb-1 text-sm font-bold">{t('germanPriceImportAmbiguous', { count: preview.ambiguous.length })}</h2>
          <ul className="text-xs">
            {preview.ambiguous.map((a) => (
              <li key={a.article}>
                {a.article} — {a.prices.map((p) => p.toFixed(2)).join(' / ')}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
