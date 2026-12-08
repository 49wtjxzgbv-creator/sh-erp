'use client';

import { createContext, useContext, useEffect, useState } from 'react';

/**
 * Lets a screen name itself in the shell's nav bar (2026-12-08).
 *
 * The shell draws one title for the whole app, but only the screen knows
 * what it is: the category page's title is the category's own name, which
 * arrives with its data. A pathname → title map in the shell would have to
 * read "Товари" on every category, which is exactly the generic-web-app
 * feel this redesign is undoing.
 */
interface ScreenTitleApi {
  title: string;
  setTitle: (title: string | null) => void;
}

const ScreenTitleContext = createContext<ScreenTitleApi | null>(null);

export function ScreenTitleProvider({ fallback, children }: { fallback: string; children: React.ReactNode }) {
  const [title, setTitle] = useState<string | null>(null);
  return <ScreenTitleContext.Provider value={{ title: title ?? fallback, setTitle }}>{children}</ScreenTitleContext.Provider>;
}

/** Read the current title — the shell's own use. */
export function useCurrentScreenTitle(): string {
  return useContext(ScreenTitleContext)?.title ?? '';
}

/**
 * Set this screen's title. Pass null/undefined while the name is still
 * loading so the shell keeps showing the route's fallback rather than
 * flashing an empty bar.
 */
export function useScreenTitle(title: string | null | undefined): void {
  const api = useContext(ScreenTitleContext);
  useEffect(() => {
    if (!api) return;
    api.setTitle(title ?? null);
    // Clear on unmount so the next screen starts from its own route
    // fallback instead of inheriting the previous screen's name.
    return () => api.setTitle(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `api` is a stable context value; including it would re-run on every provider render
  }, [title]);
}
