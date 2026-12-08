'use client';

import { useState } from 'react';
import { Phone, Mail, Globe, Copy, Check } from 'lucide-react';
import { getTelegramWebApp } from './telegram-webapp';
import { ICON_STROKE } from './icons';

/** Tappable contact details (2026-11-10) — a real mobile-native touch the chat bot's plain text never had: tel:/mailto: open the phone/email app directly, and a website opens via Telegram's own `openLink` (keeps the user inside the Telegram app shell instead of a context switch). */
export function ContactLinks({ phone, email, website }: { phone: string | null; email: string | null; website: string | null }) {
  // "зроби можливість копіювати з картки можливого постачальника номер та
  // електронну адресу" (2026-11-12) — a tel:/mailto: tap OPENS the phone/
  // mail app, which isn't what you want when you just need the value on
  // the clipboard (e.g. to paste into a WhatsApp chat). One `copied`
  // field at a time is plenty — copying a second value before the first
  // badge clears is the normal case, not a bug to prevent.
  const [copiedField, setCopiedField] = useState<'phone' | 'email' | null>(null);

  if (!phone && !email && !website) return null;

  async function copy(field: 'phone' | 'email', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('success');
      setTimeout(() => setCopiedField((f) => (f === field ? null : f)), 2000);
    } catch {
      getTelegramWebApp()?.HapticFeedback.notificationOccurred('error');
      getTelegramWebApp()?.showAlert('Не вдалося скопіювати.');
    }
  }

  function openWebsite(e: React.MouseEvent, url: string) {
    e.preventDefault();
    const normalized = url.startsWith('http') ? url : `https://${url}`;
    const webApp = getTelegramWebApp();
    if (webApp) webApp.openLink(normalized);
    else window.open(normalized, '_blank');
  }

  // 2026-12-08: stroked icons instead of 📞✉️🌐📋, and the copy button got a
  // real 32px hit area — it was a 12px emoji with 4px of padding, the
  // smallest target in the app, right next to a link that opens the phone
  // dialler. Missing it was easy and the consequence was a phone call.
  return (
    <div className="mt-2 flex flex-col gap-0.5">
      {phone && (
        <div className="flex items-center">
          <a href={`tel:${phone}`} className="sa-subhead sa-num flex min-w-0 flex-1 items-center gap-2 py-1" style={{ color: 'var(--tg-link)' }}>
            <Phone className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
            <span className="truncate">{phone}</span>
          </a>
          <CopyButton copied={copiedField === 'phone'} onCopy={() => copy('phone', phone)} label="Копіювати номер" />
        </div>
      )}
      {email && (
        <div className="flex items-center">
          <a href={`mailto:${email}`} className="sa-subhead flex min-w-0 flex-1 items-center gap-2 py-1" style={{ color: 'var(--tg-link)' }}>
            <Mail className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
            <span className="truncate">{email}</span>
          </a>
          <CopyButton copied={copiedField === 'email'} onCopy={() => copy('email', email)} label="Копіювати email" />
        </div>
      )}
      {website && (
        <a href={website} onClick={(e) => openWebsite(e, website)} className="sa-subhead flex items-center gap-2 py-1" style={{ color: 'var(--tg-link)' }}>
          <Globe className="h-4 w-4 shrink-0" strokeWidth={ICON_STROKE} aria-hidden />
          <span className="truncate">{website}</span>
        </a>
      )}
    </div>
  );
}

function CopyButton({ copied, onCopy, label }: { copied: boolean; onCopy: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        // Sits inside a card that is itself a button on the suppliers list —
        // without this, copying also opens the supplier sheet.
        e.stopPropagation();
        onCopy();
      }}
      className="sa-press flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
      style={{ color: copied ? '#34C759' : 'var(--tg-hint)' }}
      aria-label={label}
    >
      {copied ? <Check className="h-4 w-4" strokeWidth={2.5} /> : <Copy className="h-4 w-4" strokeWidth={ICON_STROKE} />}
    </button>
  );
}
