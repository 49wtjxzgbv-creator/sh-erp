'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { type ColumnDef } from '@tanstack/react-table';
import { useSourcingAppActivity } from '@/lib/hooks/use-procurement';
import type { SourcingAppUserActivity, SourcingAppActivityEvent } from '@/lib/api-client/procurement';
import { DataTable } from '@/components/domain/data-table/data-table';
import { Badge } from '@/components/ui/badge';

/** Telegram's own `platform` values, shown as something a person recognizes instead of the raw token. */
const PLATFORM_LABELS: Record<string, string> = {
  ios: '📱 iPhone / iPad',
  android: '📱 Android',
  tdesktop: '💻 Telegram Desktop',
  macos: '💻 Telegram macOS',
  web: '🌐 Telegram Web',
  weba: '🌐 Telegram Web',
};

function platformLabel(platform: string | null): string {
  if (!platform) return '—';
  return PLATFORM_LABELS[platform] ?? platform;
}

/**
 * "я можу відслідковувати і дивитись хто коли і де користується веб
 * додатком телеграм хто коли в нього заходить" (2026-11-28) — the read
 * side of `SourcingAppAccessLog`, written by the Mini App's own process.
 *
 * Two tables rather than one, because the question has two halves: the
 * summary answers "хто і коли" at a glance (one row per person, most
 * recently active first), the feed below answers "що саме вони відкривали"
 * for when the summary raises a question. Nginx's access log technically
 * had the raw timings all along, but with no identity attached and a
 * ~14-day rotation — this page is the named, durable version.
 */
export default function SourcingAppActivityPage() {
  const t = useTranslations('procurement');
  const { data, isLoading } = useSourcingAppActivity();

  const userColumns = useMemo<ColumnDef<SourcingAppUserActivity>[]>(
    () => [
      {
        accessorKey: 'fullName',
        header: t('appActivityPerson'),
        cell: ({ row }) => <span className="font-medium">{row.original.fullName}</span>,
      },
      {
        accessorKey: 'lastSeenAt',
        header: t('appActivityLastSeen'),
        cell: ({ getValue }) => new Date(getValue() as string).toLocaleString(),
      },
      {
        accessorKey: 'visits7d',
        header: t('appActivityVisits7d'),
        cell: ({ getValue }) => <span className="tabular-nums">{getValue() as number}</span>,
      },
      {
        accessorKey: 'visits30d',
        header: t('appActivityVisits30d'),
        cell: ({ getValue }) => <span className="tabular-nums">{getValue() as number}</span>,
      },
      {
        accessorKey: 'requests30d',
        header: t('appActivityScreens30d'),
        cell: ({ getValue }) => <span className="tabular-nums text-muted-foreground">{getValue() as number}</span>,
      },
      {
        accessorKey: 'lastPlatform',
        header: t('appActivityDevice'),
        cell: ({ getValue }) => platformLabel(getValue() as string | null),
      },
      {
        accessorKey: 'lastIpAddress',
        header: t('appActivityIp'),
        cell: ({ getValue }) => <span className="font-mono text-xs text-muted-foreground">{(getValue() as string | null) ?? '—'}</span>,
      },
    ],
    [t],
  );

  const eventColumns = useMemo<ColumnDef<SourcingAppActivityEvent>[]>(
    () => [
      {
        accessorKey: 'createdAt',
        header: t('appActivityWhen'),
        cell: ({ getValue }) => new Date(getValue() as string).toLocaleString(),
      },
      {
        accessorKey: 'fullName',
        header: t('appActivityPerson'),
      },
      {
        accessorKey: 'action',
        header: t('appActivityScreen'),
        // "там де графа екран має конкретно писати що робиться" (2026-11-28) —
        // the translated action plus the specific record it concerned, with
        // the raw path kept only as the fallback for an action this build
        // doesn't know a label for.
        cell: ({ row }) => {
          const { action, detail, path } = row.original;
          if (action === 'unknown') return <span className="font-mono text-xs text-muted-foreground">{path || '/'}</span>;
          return (
            <span>
              {t(`appActivityActions.${action}` as never)}
              {detail && <span className="text-muted-foreground"> · {detail}</span>}
            </span>
          );
        },
      },
      {
        accessorKey: 'platform',
        header: t('appActivityDevice'),
        cell: ({ getValue }) => platformLabel(getValue() as string | null),
      },
      {
        accessorKey: 'ipAddress',
        header: t('appActivityIp'),
        cell: ({ getValue }) => <span className="font-mono text-xs text-muted-foreground">{(getValue() as string | null) ?? '—'}</span>,
      },
    ],
    [t],
  );

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="text-sm text-muted-foreground">{t('appActivityNote', { days: data?.windowDays ?? 30 })}</p>
      </div>

      <section className="space-y-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">{t('appActivityByPerson')}</h2>
          {data && <Badge variant="secondary">{data.users.length}</Badge>}
        </div>
        <DataTable
          columns={userColumns}
          data={data?.users ?? []}
          isLoading={isLoading}
          emptyState={<p className="p-6 text-center text-sm text-muted-foreground">{t('appActivityEmpty')}</p>}
        />
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">{t('appActivityRecent')}</h2>
        <DataTable
          columns={eventColumns}
          data={data?.recent ?? []}
          isLoading={isLoading}
          emptyState={<p className="p-6 text-center text-sm text-muted-foreground">{t('appActivityEmpty')}</p>}
        />
      </section>
    </div>
  );
}
