'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useHasPermission } from '@/lib/hooks/use-roles';

const TABS = [
  { href: '/reports', labelKey: 'reorderSuggestions' },
  { href: '/reports/valuation', labelKey: 'warehouseValuation', permission: 'reports:valuation' },
  { href: '/reports/production-rollup', labelKey: 'productionRollup' },
  // Needs the orders' own documents, so it rides on customer-orders:read
  // in addition to reports:read — see ReportsController.
  { href: '/reports/invoice-summary', labelKey: 'invoiceSummary', permission: 'customer-orders:read' },
  // Same sensitivity as the existing valuation report — it is what the
  // stock is worth.
  { href: '/reports/stock-cost', labelKey: 'stockCost', permission: 'reports:valuation' },
] as const;

export default function ReportsLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations('reports');
  const pathname = usePathname();
  const activeHref =
    TABS.find((tab) => (tab.href === '/reports' ? pathname === '/reports' : pathname.startsWith(tab.href)))?.href ??
    TABS[0].href;
  const permissions = {
    'reports:valuation': useHasPermission('reports:valuation'),
    'customer-orders:read': useHasPermission('customer-orders:read'),
  } as Record<string, boolean>;
  const tabs = TABS.filter((tab) => !('permission' in tab) || permissions[tab.permission]);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <Tabs value={activeHref}>
        <TabsList>
          {tabs.map((tab) => (
            <TabsTrigger key={tab.href} value={tab.href} asChild>
              <Link href={tab.href}>{t(tab.labelKey)}</Link>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {children}
    </div>
  );
}
