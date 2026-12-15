'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { LucideIcon } from 'lucide-react';
import { getTelegramWebApp } from './telegram-webapp';
import { ICON_STROKE, CategoriesIcon, SearchIcon, SupplierIcon, AssistantIcon, OrdersIcon } from './icons';

const TABS: Array<{ href: string; label: string; icon: LucideIcon; owns?: string }> = [
  /*
   * Orders lead (2026-12-15 — "замовлення має йти в списку перед
   * каталогом"): what ships next is the question people open this app
   * holding, and the catalogue is where they go afterwards to answer it.
   *
   * «Статус» left this bar on the same day and now lives as a segment
   * inside Постачальники — it is supplier work, and it had earned the
   * demotion: 11 requests in 45 days against 456 for виробі. Back to
   * five tabs, so the labels breathe again.
   */
  /*
   * Замовлення is the ROOT route now (2026-12-16 — "при відкритті
   * застосунку спочатку хай відкривається список замовлень"), so it is
   * also what the app opens on. `owns` is how a tab claims the screens
   * below it: the root href is a prefix of every other path, so it cannot
   * use the plain startsWith rule the others do, and without this an
   * opened order would light up no tab at all.
   */
  { href: '/sourcing-app', label: 'Замовл.', icon: OrdersIcon, owns: '/sourcing-app/orders' },
  { href: '/sourcing-app/catalog', label: 'Каталог', icon: CategoriesIcon },
  { href: '/sourcing-app/search', label: 'Пошук', icon: SearchIcon },
  { href: '/sourcing-app/suppliers', label: 'Постач.', icon: SupplierIcon },
  { href: '/sourcing-app/assistant', label: 'Помічник', icon: AssistantIcon },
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
    <nav
      className="sa-material sa-hairline-top flex shrink-0 justify-center pb-[env(safe-area-inset-bottom)]"
      /*
       * Horizontal breathing room, not just the safe-area inset
       * (2026-12-15 — "на айфоні та айпаді заокруглені краї і бокові
       * іконки трохи обрізаються").
       *
       * In PORTRAIT, `safe-area-inset-left/right` are 0 on an iPhone even
       * though the display's bottom corners are rounded — the inset
       * describes the notch and the home indicator, not the corner
       * radius. So the first and last tabs sat flush against a curve that
       * eats their outer edge. `max()` keeps the real inset when there IS
       * one (landscape, where it is large) and otherwise guarantees a
       * fixed gutter the curve cannot reach into. Widened 10 → 16px
       * on a second look ("ще трішечки відсунь від країв") — 10 cleared
       * the arc by measurement but still read as tight.
       */
      style={{
        paddingLeft: 'max(env(safe-area-inset-left), 16px)',
        paddingRight: 'max(env(safe-area-inset-right), 16px)',
      }}
    >
      {/*
        The BAR spans the window (its material and hairline are chrome and
        must reach both edges), the TABS sit in the same column as the
        content. Without this the five items spread across an 820pt iPad
        with ~130pt between them, which reads as a toolbar for some other,
        much larger app.
      */}
      <div className="sa-column flex">
      {TABS.map((tab) => {
        const active =
          tab.href === '/sourcing-app'
            ? pathname === tab.href || pathname.startsWith(`${tab.owns}`)
            : pathname.startsWith(tab.href);
        const Icon = tab.icon;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            onClick={handleTap}
            aria-current={active ? 'page' : undefined}
            // Taller and a size up (2026-12-15 — "зроби нижнє меню трохи
            // більше"): 26px icons over 11px labels, with the row itself
            // ~6px deeper. Still short of a native iOS tab bar, which has
            // the whole screen to spend; this one shares its sheet with
            // Telegram's own header.
            className="sa-press flex flex-1 flex-col items-center gap-[3px] pb-2 pt-2.5 text-[11px] font-medium leading-tight"
            // Monochrome (2026-12-08 second pass): the selected tab reads
            // from ink + icon weight, not from a blue tint. A coloured tab
            // bar at the bottom of every screen is a permanent accent, and
            // a permanent accent stops being an accent.
            style={{ color: active ? 'var(--sa-ink)' : 'var(--tg-hint)', opacity: active ? 1 : 0.75 }}
          >
            <Icon className="h-[26px] w-[26px]" strokeWidth={active ? 2.25 : ICON_STROKE} aria-hidden />
            <span className="max-w-full truncate px-0.5">{tab.label}</span>
          </Link>
        );
      })}
      </div>
    </nav>
  );
}
