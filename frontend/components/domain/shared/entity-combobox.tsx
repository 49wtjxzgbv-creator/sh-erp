'use client';

import { useEffect, useRef, useState } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * Shared typeahead primitive behind all five entity pickers (product/
 * assembly/customer-order/supplier/employee) — P0 fix (2026-08-20).
 *
 * Root cause of the click bug this replaces: each picker used to render its
 * own absolutely-positioned (`position: absolute; top: 100%`) result list.
 * `components/ui/table.tsx` wraps every `<table>` in a
 * `max-h-[70vh] overflow-auto` div for its sticky-header feature — when a
 * picker's dropdown was rendered inside a `<TableCell>`, it became a
 * descendant of that clipping div, and the clipping applied to
 * `elementFromPoint()` hit-testing, not just paint. A real click at the
 * dropdown's visible coordinates resolved to whatever was underneath
 * instead of the option — not a focus/blur race (that was already handled
 * correctly via `onMouseDown` + `preventDefault()` below, unchanged), a
 * genuine clipping bug. Built on `@radix-ui/react-popover` (already an
 * installed dependency), which portals its content to `document.body` —
 * this escapes ANY ancestor `overflow`/`z-index` clipping by construction,
 * the same mechanism Radix's own `Select` uses.
 *
 * Each concrete picker keeps its own data-fetching hook and hydration
 * logic (they differ too much — avatars, different entity shapes — to be
 * worth folding in here); this owns only the shared shell: input +
 * portaled list + keyboard navigation (Arrow/Enter/Escape — previously
 * absent from every picker) + the mouse-safe select-before-blur pattern.
 */
export interface EntityComboboxProps<T> {
  query: string;
  onQueryChange: (query: string) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: T[];
  getKey: (item: T) => string;
  isSelected?: (item: T) => boolean;
  onSelect: (item: T) => void;
  /** Inner content only (no outer button/interactive classes needed — EntityCombobox owns those). */
  renderItem: (item: T) => React.ReactNode;
  placeholder?: string;
  emptyLabel?: string;
  /** e.g. an Avatar shown before the input for the currently selected value. */
  leading?: React.ReactNode;
  inputClassName?: string;
  containerClassName?: string;
  /** Optional row rendered below the item list (e.g. a "+ create new" action) — opt-in only, no effect on callers that omit it. */
  footer?: React.ReactNode;
}

export function EntityCombobox<T>({
  query,
  onQueryChange,
  open,
  onOpenChange,
  items,
  getKey,
  isSelected,
  onSelect,
  renderItem,
  placeholder,
  emptyLabel = '—',
  leading,
  inputClassName,
  containerClassName,
  footer,
}: EntityComboboxProps<T>) {
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  /** Finger position when a drag over the list began — same lock, same workaround as the wheel. */
  const touchStartRef = useRef<{ y: number; scrollTop: number } | null>(null);

  // New search results (or a fresh open) should highlight the top result,
  // not whatever index the previous list happened to leave selected.
  useEffect(() => {
    setHighlightedIndex(0);
  }, [items, open]);

  useEffect(() => {
    itemRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [highlightedIndex]);

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        onOpenChange(true);
        return;
      }
      setHighlightedIndex((i) => Math.min(i + 1, items.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return;
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (!open) return;
      const item = items[highlightedIndex];
      if (item) {
        e.preventDefault();
        onSelect(item);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        onOpenChange(false);
      }
    }
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <div ref={anchorRef} className={cn('relative flex items-center gap-2', containerClassName)}>
          {leading}
          <Input
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            placeholder={placeholder}
            value={query}
            onChange={(e) => {
              onQueryChange(e.target.value);
              onOpenChange(true);
            }}
            ref={inputRef}
            onFocus={() => onOpenChange(true)}
            /*
             * Closing on blur has to ask where the focus actually WENT
             * (2026-12-13 — "коли натискаєш на замовлення не працює
             * випадаюче меню"). Inside a modal Dialog, Radix's focus
             * trap briefly takes focus off this input as the popover
             * mounts and then hands it straight back; the old
             * unconditional close fired on that blur and shut the list
             * the click had just opened. Typing re-opened it, which is
             * why the field looked broken only on the first click.
             *
             * So: focus back on the input, or inside the list itself,
             * means the combobox is still in use.
             */
            onBlur={() =>
              setTimeout(() => {
                const active = document.activeElement;
                if (active === inputRef.current) return;
                if (active && contentRef.current?.contains(active)) return;
                onOpenChange(false);
              }, 100)
            }
            onKeyDown={handleKeyDown}
            className={inputClassName}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        ref={contentRef}
        align="start"
        sideOffset={4}
        onOpenAutoFocus={(e) => e.preventDefault()}
        /*
         * The click that OPENS this list must not also dismiss it
         * (2026-12-13 — "коли натискаєш на замовлення не працює
         * випадаюче меню"). The list mounts during that very click, so
         * Radix's dismissable layer sees the pointer event land outside
         * its content — on the input, which is the anchor, not the
         * content — and closes immediately. Typing reopened it, which is
         * why the field looked dead only on the first click, and why the
         * same pickers behave in a table but not in a dialog, where the
         * extra focus handling makes the race reliable.
         *
         * Anything happening inside our own anchor is the combobox being
         * used, never a dismissal.
         */
        onPointerDownOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onFocusOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
        /*
         * Scrolling the list has to be done by hand inside a modal
         * Dialog (2026-12-13 — "не прокручується для вибору
         * замовлення"). Radix Dialog locks scrolling via
         * react-remove-scroll, which permits wheel/touch only inside the
         * dialog's own content; this list is portaled to <body>, so every
         * wheel tick over it was swallowed. Measured, not guessed: the
         * element reports scrollHeight 432 / clientHeight 254 and scrolls
         * fine programmatically, while a real wheel left scrollTop at 0.
         */
        onWheel={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight <= el.clientHeight) return;
          // deltaMode 1 means "lines" on some mice; 16px is the usual line box.
          el.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
          e.stopPropagation();
        }}
        onTouchStart={(e) => {
          touchStartRef.current = { y: e.touches[0].clientY, scrollTop: e.currentTarget.scrollTop };
        }}
        onTouchMove={(e) => {
          const start = touchStartRef.current;
          if (!start) return;
          const el = e.currentTarget;
          if (el.scrollHeight <= el.clientHeight) return;
          el.scrollTop = start.scrollTop + (start.y - e.touches[0].clientY);
          e.stopPropagation();
        }}
        onTouchEnd={() => {
          touchStartRef.current = null;
        }}
        className="w-[var(--radix-popover-trigger-width)] max-h-64 overflow-auto rounded-md border border-border bg-popover p-0 text-sm shadow-md"
      >
        {items.length ? (
          items.map((item, index) => (
            <button
              key={getKey(item)}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => setHighlightedIndex(index)}
              className={cn(
                'block w-full px-3 py-2 text-left text-sm hover:bg-secondary',
                (index === highlightedIndex || isSelected?.(item)) && 'bg-secondary',
              )}
            >
              {renderItem(item)}
            </button>
          ))
        ) : (
          <div className="px-3 py-2 text-sm text-muted-foreground">{emptyLabel}</div>
        )}
        {footer}
      </PopoverContent>
    </Popover>
  );
}
