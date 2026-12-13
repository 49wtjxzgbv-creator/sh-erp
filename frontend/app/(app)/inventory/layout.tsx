'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useMyPermissions } from '@/lib/hooks/use-roles';

/**
 * Склад's own tab bar — the last navigation in the app with no permission
 * gating at all (2026-12-12 — "забери в комірника в складі вкладки готова
 * продукція і в роботі"). Every other tabbed module already filtered
 * itself; this one showed all ten tabs to everyone and let the API say no.
 *
 * Each `permission` below is the key the tab's own page already needs:
 * "В роботі" and "Готова продукція" both read finished goods, "Залишки
 * розкрою" reads cutting, and so on. So hiding a tab here never hides
 * something the person could have used.
 */
const TABS = [
  { href: '/inventory', labelKey: 'stockLevels', permission: 'stock:read' },
  { href: '/inventory/movements', labelKey: 'stockHistory', permission: 'stock:read' },
  { href: '/inventory/receive', labelKey: 'receiveStock', permission: 'stock:adjust' },
  { href: '/inventory/invoice-import', labelKey: 'invoiceImportTitle', permission: 'stock:adjust' },
  { href: '/inventory/in-progress', labelKey: 'inProgress', permission: 'finished-goods:read' },
  { href: '/inventory/finished-goods', labelKey: 'finishedGoods', permission: 'finished-goods:read' },
  { href: '/inventory/warehouses', labelKey: 'warehouses', permission: 'warehouses:manage' },
  { href: '/inventory/remnants', labelKey: 'remnantsTab', permission: 'cutting:read' },
  { href: '/inventory/issue-requests', labelKey: 'issueRequestsTab', permission: 'stock:read' },
  // Added 2026-12-13 by the storekeeper audit: the page lives under
  // /inventory, so this layout already wrapped it — without its own tab
  // the bar highlighted «Залишки» while you stood on Вхідні документи.
  { href: '/inventory/incoming-documents', labelKey: 'incomingDocumentsTitle', permission: 'stock:read' },
  { href: '/inventory/sessions', labelKey: 'sessions', permission: 'inventory-sessions:manage' },
  { href: '/inventory/expected', labelKey: 'expectedFromSupplier', permission: 'purchase-orders:read' },
] as const;

export default function InventoryLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations('inventory');
  const pathname = usePathname();
  const { data: permissions } = useMyPermissions();

  // Fails closed while the set is loading, matching `useHasPermission` —
  // a tab must never flash visible before its real gate is known.
  const granted = new Set(permissions?.permissionKeys ?? []);
  const visible = TABS.filter((tab) => granted.has(tab.permission));

  const activeHref =
    visible.find((tab) => (tab.href === '/inventory' ? pathname === '/inventory' : pathname.startsWith(tab.href)))?.href ??
    visible[0]?.href;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      {visible.length > 0 && (
        <Tabs value={activeHref}>
          <TabsList>
            {visible.map((tab) => (
              <TabsTrigger key={tab.href} value={tab.href} asChild>
                <Link href={tab.href}>{t(tab.labelKey)}</Link>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      )}
      {children}
    </div>
  );
}
