'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { NewIssueRequestDialog } from '@/components/domain/inventory/new-issue-request-dialog';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { useMaterialIssueRequests } from '@/lib/hooks/use-material-issue-requests';
import type { MaterialIssueRequestStatus } from '@/lib/api-client/material-issue-requests';

/**
 * Заявки на видачу в цех — the storekeeper's worklist (2026-12-12).
 *
 * Ordered newest-first by the backend and deliberately NOT filtered by
 * default: a request that is finished still answers "did that order's
 * material go out, and who gave it", which is the question asked days
 * later. The status chip carries the sorting the eye needs.
 */
const STATUS_VARIANT: Record<MaterialIssueRequestStatus, 'default' | 'secondary' | 'outline' | 'destructive'> = {
  // Only ever seen by whoever may form заявки — the warehouse never gets a draft in this list.
  DRAFT: 'outline',
  NEW: 'default',
  PICKING: 'secondary',
  PARTIALLY_ISSUED: 'secondary',
  ISSUED: 'outline',
  // Closed short of the full quantity (2026-12-28) — finished, but not
  // the same thing as cancelled, so it does not borrow the red chip.
  CLOSED: 'outline',
  CANCELLED: 'destructive',
};

export default function MaterialIssueRequestsPage() {
  const t = useTranslations('inventory');
  const router = useRouter();
  const { data: requests, isLoading } = useMaterialIssueRequests();
  const canCreate = useHasPermission('customer-orders:manage');
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('issueRequestsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('issueRequestsSubtitle')}</p>
        </div>
        {/*
         * A заявка does not have to come from an order (2026-12-13 — "щоб
         * адміністратор міг відправляти заявку комірнику не тільки з
         * замовлень а й просто вибираючи те що потрібно"). Same right as
         * forming one from an order, since it is the same document.
         */}
        {canCreate && (
          <Button type="button" onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" />
            {t('issueRequestNew')}
          </Button>
        )}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('issueRequestNumber')}</TableHead>
            <TableHead>{t('issueRequestOrder')}</TableHead>
            <TableHead>{t('issueRequestClient')}</TableHead>
            <TableHead numeric>{t('issueRequestLines')}</TableHead>
            <TableHead numeric>{t('issueRequestOutstanding')}</TableHead>
            <TableHead>{t('issueRequestStatus')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {(requests ?? []).map((request) => (
            <TableRow
              key={request.id}
              className="cursor-pointer"
              onClick={() => router.push(`/inventory/issue-requests/${request.id}`)}
            >
              <TableCell className="font-medium">{request.number}</TableCell>
              <TableCell>{request.customerOrder?.orderNumber ?? t('issueRequestNoOrder')}</TableCell>
              <TableCell className="text-muted-foreground">{request.customerOrder?.clientName ?? '—'}</TableCell>
              <TableCell numeric>{request.lineCount}</TableCell>
              {/* The number that decides whether this is worth walking over for. */}
              <TableCell numeric>{request.outstandingLineCount > 0 ? request.outstandingLineCount : '—'}</TableCell>
              <TableCell>
                <Badge variant={STATUS_VARIANT[request.status]}>{t(`issueRequestStatus_${request.status}`)}</Badge>
              </TableCell>
            </TableRow>
          ))}
          {!isLoading && (requests ?? []).length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                {t('issueRequestsEmpty')}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    
      {canCreate && (
        <NewIssueRequestDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          onCreated={(id) => router.push(`/inventory/issue-requests/${id}`)}
        />
      )}
    </div>
  );
}
