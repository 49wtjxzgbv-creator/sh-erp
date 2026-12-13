'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ClipboardList, Inbox, Truck, ListChecks, PackagePlus, FileUp, Tag, ArrowRight } from 'lucide-react';
import { useMyProfile } from '@/lib/hooks/use-users';
import { useMaterialIssueRequests } from '@/lib/hooks/use-material-issue-requests';
import { useIncomingDocuments } from '@/lib/hooks/use-incoming-documents';
import { useInventorySessions } from '@/lib/hooks/use-inventory';
import { usePurchaseOrders } from '@/lib/hooks/use-procurement';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { cn } from '@/lib/utils';

/**
 * Робочий стіл комірника (2026-12-13 — "продумай і зроби дашборд для
 * комірника щоб був корисний саме їй").
 *
 * The company-wide dashboard is a manager's view and sits behind
 * `reports:read`, which the warehouse does not hold — so the storekeeper
 * was bounced straight to Склад and had no landing page at all. This is
 * the same route wearing her face.
 *
 * Everything here answers one question: what is waiting for me right now.
 * Four counts across the top, then the three lists those counts came
 * from, then the four things she starts by hand. No charts, no money, no
 * company totals — none of that is her job, and a number she cannot act
 * on is noise on a screen she opens twenty times a day.
 *
 * Built entirely from endpoints her own role already reaches (заявки and
 * документи on `stock:read`, поставки on `purchase-orders:read`,
 * інвентаризація on `inventory-sessions:manage`) — no new backend, and
 * nothing here can 403 on her.
 */
const OPEN_ISSUE_STATUSES = ['NEW', 'PICKING', 'PARTIALLY_ISSUED'] as const;

export function WarehouseDashboard() {
  const t = useTranslations('dashboard');
  const ti = useTranslations('inventory');
  const { data: profile } = useMyProfile();

  const { data: requests } = useMaterialIssueRequests();
  const { data: newDocuments } = useIncomingDocuments({ status: 'NEW' });
  const { data: sessions } = useInventorySessions();
  // The warehouse may read purchase orders but not manage them; without
  // even `:read` the deliveries card simply does not render.
  const canSeeDeliveries = useHasPermission('purchase-orders:read');
  const { data: purchaseOrders } = usePurchaseOrders(canSeeDeliveries ? { limit: 100 } : { limit: 1 });

  const openRequests = useMemo(
    () => (requests ?? []).filter((r) => (OPEN_ISSUE_STATUSES as readonly string[]).includes(r.status)),
    [requests],
  );
  const activeSession = useMemo(() => (sessions ?? []).find((s) => s.status === 'IN_PROGRESS'), [sessions]);

  /*
   * "Прострочено" is measured against the START of today, not the moment
   * the page loaded: a delivery expected today is not late at 09:00 and
   * late again at 17:00 — it is late tomorrow.
   */
  const todayStart = useMemo(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);

  const deliveries = useMemo(() => {
    if (!canSeeDeliveries) return { open: [], overdue: 0, soon: 0 };
    const open = (purchaseOrders?.items ?? [])
      .filter((o) => o.status !== 'DELIVERED')
      .sort((a, b) => {
        // Undated orders last: they say nothing about what to expect today.
        if (!a.expectedDeliveryDate) return 1;
        if (!b.expectedDeliveryDate) return -1;
        return a.expectedDeliveryDate.localeCompare(b.expectedDeliveryDate);
      });
    const inAWeek = new Date(todayStart.getTime() + 7 * 24 * 60 * 60 * 1000);
    const overdue = open.filter((o) => o.expectedDeliveryDate && new Date(o.expectedDeliveryDate) < todayStart).length;
    const soon = open.filter((o) => {
      if (!o.expectedDeliveryDate) return false;
      const date = new Date(o.expectedDeliveryDate);
      return date >= todayStart && date <= inAWeek;
    }).length;
    return { open, overdue, soon };
  }, [purchaseOrders, canSeeDeliveries, todayStart]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">
          {profile?.fullName ? t('warehouseGreeting', { name: profile.fullName.split(' ')[0] }) : t('warehouseTitle')}
        </h1>
        <p className="text-sm text-muted-foreground">{t('warehouseSubtitle')}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={ClipboardList}
          href="/inventory/issue-requests"
          label={ti('issueRequestsTitle')}
          value={openRequests.length}
          hint={openRequests.length === 0 ? t('warehouseNothingWaiting') : t('warehouseRequestsHint')}
          urgent={openRequests.length > 0}
        />
        <StatCard
          icon={Inbox}
          href="/inventory/incoming-documents"
          label={ti('incomingDocumentsTitle')}
          value={newDocuments?.length ?? 0}
          hint={(newDocuments?.length ?? 0) === 0 ? t('warehouseNothingWaiting') : t('warehouseDocumentsHint')}
          urgent={(newDocuments?.length ?? 0) > 0}
        />
        {canSeeDeliveries && (
          <StatCard
            icon={Truck}
            href="/inventory/expected"
            label={ti('expectedFromSupplier')}
            value={deliveries.open.length}
            hint={
              deliveries.overdue > 0
                ? t('warehouseDeliveriesOverdue', { count: deliveries.overdue })
                : t('warehouseDeliveriesSoon', { count: deliveries.soon })
            }
            urgent={deliveries.overdue > 0}
          />
        )}
        <StatCard
          icon={ListChecks}
          href="/inventory/sessions"
          label={ti('sessions')}
          value={activeSession ? 1 : 0}
          hint={activeSession ? activeSession.name : t('warehouseNoSession')}
          urgent={Boolean(activeSession)}
        />
      </div>

      {/* The lists behind the counts — a number you cannot click is a dead end. */}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">{ti('issueRequestsTitle')}</CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href="/inventory/issue-requests">
                {t('warehouseOpenAll')}
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {openRequests.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('warehouseNoRequests')}</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{ti('issueRequestNumber')}</TableHead>
                    <TableHead>{ti('issueRequestOrder')}</TableHead>
                    <TableHead numeric>{ti('issueRequestOutstanding')}</TableHead>
                    <TableHead>{ti('issueRequestStatus')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {openRequests.slice(0, 5).map((request) => (
                    <TableRow key={request.id} className="cursor-pointer">
                      <TableCell className="font-medium">
                        <Link href={`/inventory/issue-requests/${request.id}`} className="hover:underline">
                          {request.number}
                        </Link>
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {request.customerOrder?.orderNumber ?? ti('issueRequestNoOrder')}
                      </TableCell>
                      <TableCell numeric>{request.outstandingLineCount}</TableCell>
                      <TableCell>
                        <Badge variant={request.status === 'NEW' ? 'default' : 'secondary'}>
                          {ti(`issueRequestStatus_${request.status}`)}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">{ti('incomingDocumentsTitle')}</CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href="/inventory/incoming-documents">
                {t('warehouseOpenAll')}
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {(newDocuments?.length ?? 0) === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('warehouseNoDocuments')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {(newDocuments ?? []).slice(0, 5).map((document) => (
                  <li key={document.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{document.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {ti(`incomingDocumentKind_${document.kind}`)}
                        {document.supplier ? ` · ${document.supplier.name}` : ''}
                        {document.sentBy ? ` · ${document.sentBy.fullName}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {new Date(document.sentAt).toLocaleDateString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {canSeeDeliveries && deliveries.open.length > 0 && (
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">{ti('expectedFromSupplier')}</CardTitle>
            <Button asChild variant="ghost" size="sm">
              <Link href="/inventory/expected">
                {t('warehouseOpenAll')}
                <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('warehouseSupplier')}</TableHead>
                  <TableHead>{t('warehouseExpectedOn')}</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {deliveries.open.slice(0, 5).map((order) => {
                  const overdue = Boolean(order.expectedDeliveryDate && new Date(order.expectedDeliveryDate) < todayStart);
                  return (
                    <TableRow key={order.id}>
                      <TableCell className="font-medium">{order.supplierNameSnapshot}</TableCell>
                      <TableCell className={cn(overdue && 'text-destructive')}>
                        {order.expectedDeliveryDate ? new Date(order.expectedDeliveryDate).toLocaleDateString() : '—'}
                      </TableCell>
                      <TableCell>
                        {overdue && <Badge variant="destructive">{t('warehouseOverdue')}</Badge>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      {/* The four things she starts herself, rather than being handed. */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('warehouseQuickActions')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link href="/inventory/receive">
              <PackagePlus className="mr-1.5 h-4 w-4" />
              {ti('receiveStock')}
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/inventory/invoice-import">
              <FileUp className="mr-1.5 h-4 w-4" />
              {ti('invoiceImportTitle')}
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/inventory/sessions">
              <ListChecks className="mr-1.5 h-4 w-4" />
              {ti('sessions')}
            </Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/catalog">
              <Tag className="mr-1.5 h-4 w-4" />
              {t('warehousePrintLabels')}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

function StatCard({
  icon: Icon,
  href,
  label,
  value,
  hint,
  urgent,
}: {
  icon: typeof ClipboardList;
  href: string;
  label: string;
  value: number;
  hint: string;
  urgent: boolean;
}) {
  return (
    <Link
      href={href}
      className={cn(
        'rounded-lg border p-4 transition-colors hover:bg-secondary/50',
        // Colour carries the same meaning as the menu badge: something is
        // waiting. A quiet card means nothing to do, which is information.
        urgent ? 'border-primary/40 bg-primary/5' : 'border-border',
      )}
    >
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon className="h-4 w-4" />
        <span className="truncate">{label}</span>
      </div>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</p>
    </Link>
  );
}
