'use client';

import { useEffect } from 'react';
import { getTelegramWebApp } from './telegram-webapp';

/**
 * Shows Telegram's own native back arrow (top-left, outside the page
 * content) on a drill-down screen, instead of an in-page "← Назад" link —
 * the native pattern the Mini App UX research called for.
 *
 * WHY THE OWNER TOKEN (2026-12-15). The first version hid the arrow in
 * its cleanup, unconditionally. React does not promise that an unmounting
 * screen's cleanup runs BEFORE the next screen's effects, and when the
 * order inverts, the arrow the arriving screen just turned on is switched
 * off again by the departing one — leaving a drill-down with no way back.
 * Now each mount claims ownership, and a cleanup only hides the arrow if
 * it is still the owner. A screen that has already been superseded tidies
 * up its own click handler and nothing else.
 */
export function useTelegramBackButton(onBack: () => void) {
  useEffect(() => {
    const webApp = getTelegramWebApp();
    if (!webApp) return;

    const token = {};
    owner = token;
    webApp.BackButton.show();
    webApp.BackButton.onClick(onBack);

    return () => {
      webApp.BackButton.offClick(onBack);
      if (owner !== token) return;
      owner = null;
      webApp.BackButton.hide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onBack is expected to be stable per mount (router.back()); re-subscribing on every render would double-fire clicks
  }, []);
}

/** Whichever mounted screen most recently asked for the arrow. Module-level because the button itself is a single piece of Telegram chrome shared by every screen. */
let owner: object | null = null;
