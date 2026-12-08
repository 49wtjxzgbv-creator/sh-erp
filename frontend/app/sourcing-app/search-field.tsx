'use client';

import { X } from 'lucide-react';
import { ICON_STROKE, SearchIcon } from './icons';

/**
 * iOS's search field (2026-12-08): a fully rounded, filled pill with the
 * magnifier INSIDE it and a clear button that appears once there is
 * something to clear.
 *
 * Replaces the ERP's `<Input>` on these screens. That component is correct
 * for the ERP — a bordered rectangle on a desktop form — and wrong here:
 * on a phone, inside a grouped-list layout, a hairline rectangle is the one
 * element that still looked like a web form.
 */
export function SearchField({
  value,
  onChange,
  placeholder,
  autoFocus,
  trailing,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  autoFocus?: boolean;
  /** Optional control to the right of the field (the camera-search button on Пошук). */
  trailing?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <label className="relative flex min-w-0 flex-1 items-center">
        <span className="sr-only">{placeholder}</span>
        <SearchIcon
          className="pointer-events-none absolute left-2.5 h-[17px] w-[17px]"
          strokeWidth={ICON_STROKE}
          style={{ color: 'var(--tg-hint)' }}
          aria-hidden
        />
        <input
          // On the Пошук tab the keyboard SHOULD open immediately — that tab exists for nothing else.
          autoFocus={autoFocus}
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          enterKeyHint="search"
          className="sa-body w-full rounded-[10px] py-[7px] pl-9 pr-9 outline-none placeholder:opacity-70"
          style={{ background: 'var(--sa-fill)', color: 'var(--tg-text)' }}
        />
        {value.length > 0 && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="absolute right-1 flex h-7 w-7 items-center justify-center rounded-full"
            style={{ color: 'var(--tg-hint)' }}
            aria-label="Очистити"
          >
            <X className="h-4 w-4" strokeWidth={2.25} />
          </button>
        )}
      </label>
      {trailing}
    </div>
  );
}

/**
 * The bar of controls that sits under the nav bar and above a list. Sticky
 * with the same material as the nav bar, so a list scrolling past it reads
 * as going UNDER the chrome rather than appearing from behind a solid
 * block.
 */
export function StickyToolbar({ children }: { children: React.ReactNode }) {
  return (
    <div className="sa-material sticky top-0 z-10 space-y-2 px-3 pb-2.5 pt-1">
      {children}
    </div>
  );
}
