'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import { getTelegramWebApp } from './telegram-webapp';
import { ICON_STROKE, CategoriesIcon, SearchIcon, SupplierIcon, AssistantIcon, StatusIcon, OrdersIcon } from './icons';

const TABS: Array<{ href: string; label: string; icon: LucideIcon }> = [
  { href: '/sourcing-app', label: 'Каталог', icon: CategoriesIcon },
  { href: '/sourcing-app/orders', label: 'Замов.', icon: OrdersIcon },
  { href: '/sourcing-app/search', label: 'Пошук', icon: SearchIcon },
  // Abbreviated: at 10px, a full label in one of six columns truncates
  // mid-word, which looks like a bug rather than a tab bar. Checked at
  // 360px — the narrowest handset width still in real use — rather than
  // assumed.
  { href: '/sourcing-app/suppliers', label: 'Постач.', icon: SupplierIcon },
  { href: '/sourcing-app/assistant', label: 'Помічн.', icon: AssistantIcon },
  { href: '/sourcing-app/status', label: 'Статус', icon: StatusIcon },
];

/**
 * Persistent bottom nav (2026-11-10) — the Mini App's equivalent of the
 * bot's own reply keyboard, now a real native-feeling tab bar.
 *
 * "кнопка наступні закрита під нижнім меню" (2026-11-10 real user report):
 * this used to be `fixed`, floating OVER `<main>` with `<main>` guessing a
 * `pb-16` to avoid being covered — guessed wrong once safe-area-inset-
 * bottom pushed this bar's real height past 4rem on a notched phone.
 * `shrink-0` as a normal flex sibling of `<main>` in the shell's flex
 * column instead: flexbox reserves this bar's EXACT real height
 * automatically, so there is no guess to get wrong, ever.
 *
 * 2026-12-08: translucent material instead of a painted bar, and stroked
 * icons instead of emoji (see icons.tsx for why). Labels are 10px because
 * that is what iOS uses here — a tab label is a hint for an icon that
 * already carries the meaning, not a piece of running text.
 */
export function BottomTabBar() {
  const pathname = usePathname();

  function handleTap() {
    getTelegramWebApp()?.HapticFeedback.impactOccurred('light');
  }

  return (
    <nav className="sa-material sa-hairline-top flex shrink-0 pb-[env(safe-area-inset-bottom)]">
      {TABS.map((tab) => {
        const active = tab.href === '/sourcing-app' ? pathname === tab.href : pathname.startsWith(tab.href);
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            onClick={handleTap}
            aria-current={active ? 'page' : undefined}
            className="sa-press flex flex-1 flex-col items-center gap-[3px] pb-1.5 pt-2 text-[10px] font-medium leading-tight"
            // Monochrome (2026-12-08 second pass): the selected tab reads
            // from ink + icon weight, not from a blue tint. A coloured tab
            // bar at the bottom of every screen is a permanent accent, and
            // a permanent accent stops being an accent.
            style={{ color: active ? 'var(--sa-ink)' : 'var(--tg-hint)', opacity: active ? 1 : 0.75 }}
          >
            <Icon className="h-[23px] w-[23px]" strokeWidth={active ? 2.25 : ICON_STROKE} aria-hidden />
            <span className="max-w-full truncate px-0.5">{tab.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
