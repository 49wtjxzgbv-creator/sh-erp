'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, AlertCircle, Paperclip, X } from 'lucide-react';
import { ApiError } from '@/lib/api-client/types';
import { useAskAssistant } from '../use-sourcing-app';
import type { AssistantFile } from '../sourcing-app-client';
import type { AssistantAttachment } from '../use-sourcing-app';
import { getTelegramWebApp } from '../telegram-webapp';
import { ICON_STROKE, AssistantIcon } from '../icons';

/**
 * The in-app assistant (2026-12-07 — "вший себе у вебзастосунок"), for
 * people who live in Telegram all day and shouldn't have to open the full
 * ERP to ask what a part costs or who supplies it.
 *
 * Conversation state is deliberately LOCAL and per-visit: the backend
 * (`SourcingAssistantService`) takes one question at a time and stores
 * nothing, so there is no server-side history to restore, and pretending
 * otherwise would show a thread the model cannot actually remember.
 *
 * The composer is `sticky bottom-0` rather than a fixed/flex-pinned bar:
 * `<main id="sourcing-app-scroll">` in the shell is already the scroll
 * container, and nesting a second scroller inside it is what caused the
 * "кнопка закрита під нижнім меню" class of bug the tab bar's own comment
 * documents.
 */

/** Real questions this data can actually answer — a blank chat box with no examples reads as "type something and hope". */
const EXAMPLES = [
  'Скільки коштує K00048 і хто його постачає?',
  'Які деталі входять у виріб 0013?',
  'Покажи постачальників без жодної ціни',
  'На якому етапі робота з можливими постачальниками?',
];

/**
 * What the backend's `AssistantAttachmentDto` accepts. Enforced here too
 * so the rejection happens in the composer with a sentence someone can
 * act on, rather than as a 400 after the upload.
 *
 * `.heic` is the one worth naming: it is what an iPhone shoots by
 * default, no provider accepts it, and "виберіть інший файл" would leave
 * someone cycling through their camera roll.
 */
const ACCEPTED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
/** ~5 MB of base64 ≈ 3.7 MB of file — the DTO's own ceiling, checked before encoding so an oversized pick fails instantly. */
const MAX_FILE_BYTES = 3_500_000;

interface ChatTurn {
  question: string;
  /** Shown in the question bubble so the thread still reads back correctly — the file itself is not kept. */
  attachmentName: string | null;
  answer: string | null;
  usedTools: string[];
  /** Attachments the answer refers to — see `AssistantReply.files` on the backend for why the URLs travel here and not inside the text. */
  files: AssistantFile[];
  error: string | null;
}

/** Tool names are internal identifiers; this is what each one actually looked at, so the footnote under an answer is readable. */
const TOOL_LABELS: Record<string, string> = {
  searchProducts: 'пошук товарів',
  getProductDetails: 'картка товару',
  listAssemblies: 'перелік виробів',
  getAssemblyParts: 'склад виробу',
  listSuppliers: 'постачальники',
  getOutreachStatus: 'статуси роботи',
  getFiles: 'файли позиції',
  listOrders: 'замовлення клієнтів',
  getOrder: 'картка замовлення',
  getOrderShortages: 'дефіцит по замовленню',
  listPurchaseOrders: 'замовлення постачальникам',
  getProductionStatus: 'виробництво',
  getOrderMoney: 'оплати по замовленню',
};

/** One emoji per kind, matching the words `classify()` produces on the backend — a row of identical paperclips tells the eye nothing. */
const FILE_ICONS: Record<string, string> = {
  'фото': '🖼',
  'креслення PDF': '📐',
  'DXF для розкрою': '✂️',
  '3D-модель': '🧊',
  '3D STEP': '🧊',
  'таблиця': '📊',
};

export default function SourcingAppAssistantPage() {
  const [question, setQuestion] = useState('');
  const [attachment, setAttachment] = useState<(AssistantAttachment & { name: string }) | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const ask = useAskAssistant();
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns, ask.isPending]);


  /**
   * Reads the pick into base64 the backend will accept.
   *
   * Both checks happen BEFORE the FileReader runs: encoding a 20 MB
   * video to base64 on a phone freezes the composer for seconds and then
   * fails anyway, and "не підтримується" is a far better answer than a
   * frozen keyboard.
   */
  function handlePick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    // Cleared immediately so picking the SAME file twice still fires
    // `change` — without this, removing an attachment and re-choosing it
    // silently does nothing.
    event.target.value = '';
    if (!file) return;

    setAttachError(null);
    if (!ACCEPTED.includes(file.type)) {
      setAttachError(
        file.type === 'image/heic' || file.name.toLowerCase().endsWith('.heic')
          ? 'HEIC не підтримується. В iPhone: Налаштування → Камера → Формати → «Найсумісніший».'
          : 'Можна лише фото (JPG, PNG, GIF, WEBP) або PDF.',
      );
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setAttachError(`Файл завеликий — ${Math.round(file.size / 1_000_000)} МБ. Максимум 3,5 МБ.`);
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => setAttachError('Не вдалося прочитати файл.');
    reader.onload = () => {
      const dataUrl = String(reader.result);
      setAttachment({ mimeType: file.type, data: dataUrl.slice(dataUrl.indexOf(',') + 1), name: file.name });
    };
    reader.readAsDataURL(file);
  }

  async function submit(text: string) {
    const trimmed = text.trim();
    if (trimmed.length === 0 || ask.isPending) return;

    setQuestion('');
    const sent = attachment;
    setAttachment(null);
    setAttachError(null);
    const index = turns.length;
    setTurns((prev) => [...prev, { question: trimmed, attachmentName: sent?.name ?? null, answer: null, usedTools: [], files: [], error: null }]);

    /*
     * Only turns that actually completed go back as context — a bubble
     * that errored has no answer, and sending the question alone would
     * make the model think it had already replied to it. Capped at the
     * last 10 exchanges (20 messages, the DTO's own limit): every turn is
     * resent and paid for again on each question.
     */
    const history = turns
      .filter((t) => t.answer !== null)
      .slice(-10)
      .flatMap((t) => [
        { role: 'user' as const, text: t.question },
        { role: 'assistant' as const, text: t.answer as string },
      ]);

    try {
      const reply = await ask.mutateAsync({
        question: trimmed,
        history,
        // Only this turn's file travels — see AskAssistantDto's own note
        // on why an image is never replayed with history.
        attachments: sent ? [{ mimeType: sent.mimeType, data: sent.data }] : undefined,
      });
      setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, answer: reply.answer, usedTools: reply.usedTools, files: reply.files ?? [] } : t)));
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
    } catch (err) {
      // A company with no AI key configured is the one failure a user can
      // actually act on, so it gets its own sentence instead of the generic
      // line (backend code: ASSISTANT_NOT_CONFIGURED).
      const message =
        err instanceof ApiError && err.code === 'ASSISTANT_NOT_CONFIGURED'
          ? 'Помічник ще не налаштовано — потрібен ключ ШІ в основній ERP (Налаштування → AI).'
          : err instanceof ApiError
            ? err.message
            : 'Не вдалося отримати відповідь. Спробуйте ще раз.';
      setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, error: message } : t)));
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
    }
  }

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex-1 space-y-4 px-3 pb-3">
        {turns.length === 0 && (
          <div className="pt-1">
            <div className="flex flex-col items-center px-6 pb-6 text-center">
              <AssistantIcon className="mb-3 h-11 w-11" strokeWidth={ICON_STROKE} style={{ color: 'var(--sa-ink-muted)', opacity: 0.5 }} aria-hidden />
              <p className="sa-subhead max-w-[32ch]" style={{ color: 'var(--tg-hint)' }}>
                Запитайте про каталог, ціни, постачальників або склад виробів. Відповідь будується лише з даних цього застосунку.
              </p>
            </div>
            {/* Tappable suggestions as cards rather than dashed outlines: these ARE the primary action on an empty chat, so they should look substantial. */}
            <div className="space-y-2">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => submit(example)}
                  className="sa-subhead sa-press sa-card w-full px-4 py-3.5 text-left"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn, i) => (
          <div key={i} className="space-y-2">
            <div className="flex justify-end">
              <p
                className="sa-subhead max-w-[85%] rounded-[20px] rounded-br-[6px] px-3.5 py-2"
                style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)' }}
              >
                {turn.question}
              </p>
              {turn.attachmentName && (
                <p className="sa-footnote mt-1 flex items-center gap-1 opacity-80">
                  <Paperclip className="h-3 w-3 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
                  <span className="truncate">{turn.attachmentName}</span>
                </p>
              )}
            </div>

            <div className="flex justify-start">
              {turn.error ? (
                <p
                  className="sa-subhead flex max-w-[85%] items-start gap-2 rounded-[20px] rounded-bl-[6px] px-3.5 py-2.5"
                  style={{ background: 'color-mix(in srgb, #FF3B30 14%, transparent)', color: 'color-mix(in srgb, #FF3B30 85%, var(--tg-text))' }}
                >
                  <AlertCircle className="mt-[3px] h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
                  {turn.error}
                </p>
              ) : turn.answer === null ? (
                /* Three pulsing dots, not the word "Шукаю…" — a typing indicator is the convention of the app this runs inside. */
                <div className="sa-card flex items-center gap-1 rounded-[20px] rounded-bl-[6px] px-4 py-3.5">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="sa-typing-dot h-[7px] w-[7px] rounded-full"
                      style={{ background: 'var(--tg-hint)', animationDelay: `${i * 160}ms` }}
                    />
                  ))}
                </div>
              ) : (
                <div className="max-w-[88%] space-y-1">
                  <p className="sa-card sa-subhead whitespace-pre-wrap rounded-[20px] rounded-bl-[6px] px-3.5 py-2.5">
                    {turn.answer}
                  </p>
                  {/* What the answer was actually built from — an answer you can check beats one you have to trust. */}
                  {turn.files.length > 0 && (
                    <div className="flex flex-col gap-1.5 px-3.5 pt-0.5">
                      {turn.files.map((file) => (
                        <a
                          key={file.url}
                          href={file.url}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-2 rounded-xl px-3 py-2"
                          style={{ background: 'var(--sa-fill-strong)' }}
                        >
                          <span aria-hidden>{FILE_ICONS[file.kind] ?? '📎'}</span>
                          <span className="min-w-0 flex-1">
                            <span className="sa-subhead block truncate" style={{ color: 'var(--sa-ink)' }}>
                              {file.name}
                            </span>
                            <span className="sa-footnote block" style={{ color: 'var(--tg-hint)' }}>
                              {file.kind}
                            </span>
                          </span>
                        </a>
                      ))}
                    </div>
                  )}
                  {turn.usedTools.length > 0 && (
                    <p className="sa-caption px-3.5" style={{ color: 'var(--tg-hint)' }}>
                      Дані: {[...new Set(turn.usedTools)].map((t) => TOOL_LABELS[t] ?? t).join(', ')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="sa-material sa-hairline-top sticky bottom-0 p-2">
        {attachError && (
          <p className="sa-footnote mb-1.5 px-1" style={{ color: 'var(--tg-destructive, #e5484d)' }} role="alert">
            {attachError}
          </p>
        )}
        {attachment && (
          <div className="mb-1.5 flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'var(--sa-fill-strong)' }}>
            <Paperclip className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} style={{ color: 'var(--tg-hint)' }} aria-hidden />
            <span className="sa-subhead min-w-0 flex-1 truncate" style={{ color: 'var(--sa-ink)' }}>
              {attachment.name}
            </span>
            <button
              type="button"
              className="sa-press flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
              onClick={() => setAttachment(null)}
              aria-label="Прибрати файл"
            >
              <X className="h-4 w-4" strokeWidth={ICON_STROKE} style={{ color: 'var(--tg-hint)' }} aria-hidden />
            </button>
          </div>
        )}
        <div className="flex items-end gap-2">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp,application/pdf"
          className="hidden"
          onChange={handlePick}
        />
        {/* Same 36px round target as the send button, so the composer reads as one row of controls. */}
        <button
          type="button"
          className="sa-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
          style={{ background: 'var(--sa-fill-strong)', color: 'var(--tg-hint)' }}
          disabled={ask.isPending}
          onClick={() => fileInputRef.current?.click()}
          aria-label="Додати фото або PDF"
        >
          <Paperclip className="h-[18px] w-[18px]" strokeWidth={ICON_STROKE} aria-hidden />
        </button>
        <label className="flex-1">
          <span className="sr-only">Питання до помічника</span>
          <textarea
            rows={1}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter makes a new line — the convention
              // of the messenger this runs inside.
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void submit(question);
              }
            }}
            placeholder="Ваше питання…"
            className="max-h-32 w-full resize-none rounded-2xl border px-3 py-2.5 text-sm outline-none"
            style={{
              background: 'var(--tg-secondary-bg)',
              color: 'var(--tg-text)',
              borderColor: 'color-mix(in srgb, var(--tg-hint) 30%, transparent)',
            }}
          />
        </label>
        {/* A round send button, the messenger idiom — a 'Надіслати' word button took a quarter of the composer's width. */}
        <button
          type="button"
          className="sa-press flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-35"
          style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)' }}
          disabled={question.trim().length === 0 || ask.isPending}
          onClick={() => void submit(question)}
          aria-label="Надіслати"
        >
          <ArrowUp className="h-[19px] w-[19px]" strokeWidth={2.5} aria-hidden />
        </button>
        </div>
      </div>
    </div>
  );
}
