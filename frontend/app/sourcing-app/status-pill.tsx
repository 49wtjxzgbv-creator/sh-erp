'use client';

import type { OutreachStatus } from './sourcing-app-client';

/**
 * Semantic colour per status, separate from the Mini App's `--tg-*` accent
 * (research note: semantic colour shouldn't double as the brand accent) —
 * blue→amber→indigo→green as the conversation progresses, red for
 * REJECTED, grey for not-yet-contacted.
 *
 * 2026-12-08: these are Apple's own system colours, and only the HUE lives
 * here now — the tint and text colour are derived per light/dark scheme in
 * ios-design.css (`.sa-status`). The previous fixed pastel pairs were
 * readable on white and glaring on a dark card.
 */
export const STATUS_HUE: Record<OutreachStatus, string> = {
  NOT_CONTACTED: '#8E8E93', // systemGray
  CONTACTED: '#007AFF', // systemBlue
  AWAITING_RESPONSE: '#FF9500', // systemOrange
  RESPONDED: '#5856D6', // systemIndigo
  // Teal, not green: in the Статус summary this sits two rows above WON,
  // and sharing green made "є ціна" and "домовились" read as the same
  // stage at a glance (seen 2026-12-08 on the rendered screen). Green is
  // now reserved for the one terminal success.
  QUOTE_RECEIVED: '#30B0C7', // systemTeal
  REJECTED: '#FF3B30', // systemRed
  WON: '#34C759', // systemGreen, filled — see .sa-status--solid
};

/**
 * The backend's status labels carry a leading emoji ("✉️ Написали") because
 * the chat bot has nothing but text to distinguish them with. Here the pill
 * already carries the status in colour, so the emoji is pure noise — and
 * it is the backend's string, so it gets stripped at the point of display
 * rather than by changing a label the bot still needs.
 */
export function stripStatusEmoji(label: string): string {
  return label.replace(/^[^\p{L}\p{N}]+/u, '');
}

export function StatusPill({ status, label }: { status: OutreachStatus; label: string }) {
  return (
    <span
      className={`sa-caption sa-status inline-flex items-center rounded-full px-2.5 py-1 font-semibold ${status === 'WON' ? 'sa-status--solid' : ''}`}
      style={{ ['--sa-status' as string]: STATUS_HUE[status] }}
    >
      {stripStatusEmoji(label)}
    </span>
  );
}
