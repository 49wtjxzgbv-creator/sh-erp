'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api-client/types';
import { useAskAssistant } from '../use-sourcing-app';
import { getTelegramWebApp } from '../telegram-webapp';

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

interface ChatTurn {
  question: string;
  answer: string | null;
  usedTools: string[];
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
};

export default function SourcingAppAssistantPage() {
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const ask = useAskAssistant();
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns, ask.isPending]);

  async function submit(text: string) {
    const trimmed = text.trim();
    if (trimmed.length === 0 || ask.isPending) return;

    setQuestion('');
    const index = turns.length;
    setTurns((prev) => [...prev, { question: trimmed, answer: null, usedTools: [], error: null }]);

    try {
      const reply = await ask.mutateAsync(trimmed);
      setTurns((prev) => prev.map((t, i) => (i === index ? { ...t, answer: reply.answer, usedTools: reply.usedTools } : t)));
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
      <div className="flex-1 space-y-4 p-3">
        {turns.length === 0 && (
          <div className="space-y-3 pt-2">
            <p className="text-sm" style={{ color: 'var(--tg-hint)' }}>
              Запитайте про каталог, ціни, постачальників або склад виробів — відповідь будується лише з даних цього застосунку.
            </p>
            <div className="space-y-2">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => submit(example)}
                  className="w-full rounded-xl border px-3 py-2.5 text-left text-sm"
                  style={{ borderColor: 'color-mix(in srgb, var(--tg-hint) 30%, transparent)', color: 'var(--tg-text)' }}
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
                className="max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 text-sm"
                style={{ background: 'var(--tg-button)', color: 'var(--tg-button-text)' }}
              >
                {turn.question}
              </p>
            </div>

            <div className="flex justify-start">
              {turn.error ? (
                <p className="max-w-[85%] rounded-2xl rounded-bl-sm px-3 py-2 text-sm" style={{ background: 'color-mix(in srgb, #ef4444 18%, var(--tg-secondary-bg))' }}>
                  {turn.error}
                </p>
              ) : turn.answer === null ? (
                <p className="rounded-2xl rounded-bl-sm px-3 py-2 text-sm" style={{ background: 'var(--tg-secondary-bg)', color: 'var(--tg-hint)' }}>
                  Шукаю…
                </p>
              ) : (
                <div className="max-w-[85%] space-y-1">
                  <p className="whitespace-pre-wrap rounded-2xl rounded-bl-sm px-3 py-2 text-sm" style={{ background: 'var(--tg-secondary-bg)' }}>
                    {turn.answer}
                  </p>
                  {/* What the answer was actually built from — an answer you can check beats one you have to trust. */}
                  {turn.usedTools.length > 0 && (
                    <p className="px-3 text-[11px]" style={{ color: 'var(--tg-hint)' }}>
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

      <div
        className="sticky bottom-0 flex items-end gap-2 border-t p-2"
        style={{ background: 'var(--tg-bg)', borderColor: 'color-mix(in srgb, var(--tg-hint) 20%, transparent)' }}
      >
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
        <Button
          className="h-11 shrink-0 rounded-2xl px-4"
          disabled={question.trim().length === 0 || ask.isPending}
          onClick={() => void submit(question)}
        >
          {ask.isPending ? '…' : 'Надіслати'}
        </Button>
      </div>
    </div>
  );
}
