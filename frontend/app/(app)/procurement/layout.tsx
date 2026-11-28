'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useHasPermission } from '@/lib/hooks/use-roles';

const TABS = [
  { href: '/procurement', labelKey: 'purchaseOrders' },
  { href: '/procurement/requests', labelKey: 'purchaseRequests', permission: 'purchase-requests:read' },
  { href: '/procurement/suppliers', labelKey: 'suppliers', permission: 'suppliers:read' },
  { href: '/procurement/price-proposals', labelKey: 'priceProposals', permission: 'suppliers:read' },
  // "хто коли і де користується веб додатком телеграм" (2026-11-28) — behind
  // audit:read, not suppliers:read: it's a record of what colleagues did,
  // not procurement data a regular purchaser needs.
  { href: '/procurement/app-activity', labelKey: 'appActivity', permission: 'audit:read' },
] as const;

export default function ProcurementLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations('procurement');
  const pathname = usePathname();
  const activeHref = pathname.startsWith('/procurement/suppliers')
    ? '/procurement/suppliers'
    : pathname.startsWith('/procurement/requests')
      ? '/procurement/requests'
      : pathname.startsWith('/procurement/price-proposals')
        ? '/procurement/price-proposals'
        : pathname.startsWith('/procurement/app-activity')
          ? '/procurement/app-activity'
          : '/procurement';
  const canReadSuppliers = useHasPermission('suppliers:read');
  const canReadPurchaseRequests = useHasPermission('purchase-requests:read');
  const canReadAudit = useHasPermission('audit:read');
  const tabs = TABS.filter((tab) => {
    if (!('permission' in tab)) return true;
    if (tab.permission === 'suppliers:read') return canReadSuppliers;
    if (tab.permission === 'purchase-requests:read') return canReadPurchaseRequests;
    if (tab.permission === 'audit:read') return canReadAudit;
    return true;
  });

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
