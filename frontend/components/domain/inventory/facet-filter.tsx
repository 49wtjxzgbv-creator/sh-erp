'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { cn } from '@/lib/utils';

/**
 * Sentinels for a facet filter. A Select item cannot carry an empty
 * value, and "not filtered" and "filtered to the rows with nothing
 * filled in" are two different things that both need one.
 */
export const ALL = '__all__';
export const NONE = '__none__';

export interface FacetOption {
  value: string;
  label: string;
  count: number;
}

export function matchesFacet(value: string | null | undefined, selected: string): boolean {
  if (selected === ALL) return true;
  const own = value?.trim() ?? '';
  return selected === NONE ? own === '' : own === selected;
}

/**
 * Chips, not a dropdown (2026-12-13 — "не поняв як я можу просто
 * відфільтрувати по товарній групі чи категорії"). The first version of
 * this filter WAS two selects sitting among the other controls, and the
 * values only existed inside a menu nobody opened. Laid out flat with a
 * label and a count each, the filter explains itself: you can see which
 * values exist and how many rows each holds before clicking anything.
 *
 * Past a handful of values a chip row turns into a wall, so it degrades
 * into the dropdown — the right control once the list is long enough to
 * need scrolling anyway.
 */
const CHIP_LIMIT = 7;

export function FacetFilter({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: FacetOption[];
  value: string;
  onChange: (next: string) => void;
}) {
  const tc = useTranslations('common');
  if (options.length === 0) return null;

  const active = options.find((o) => o.value === value);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</span>
      {options.length > CHIP_LIMIT ? (
        <>
          <Select value={value} onValueChange={onChange}>
            <SelectTrigger className="h-8 max-w-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label} ({o.count})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* The dropdown hides what it is doing once closed; the count stays out here. */}
          {value !== ALL && (
            <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => onChange(ALL)}>
              {tc('reset')} ({active?.count ?? 0})
            </Button>
          )}
        </>
      ) : (
        options.map((o) => {
          const isActive = o.value === value;
          return (
            <Button
              key={o.value}
              type="button"
              size="sm"
              variant={isActive ? 'default' : 'outline'}
              aria-pressed={isActive}
              className="h-8"
              onClick={() => onChange(o.value)}
            >
              {o.label}
              <span className={cn('ml-1.5 tabular-nums', isActive ? 'opacity-80' : 'text-muted-foreground')}>{o.count}</span>
            </Button>
          );
        })
      )}
    </div>
  );
}
