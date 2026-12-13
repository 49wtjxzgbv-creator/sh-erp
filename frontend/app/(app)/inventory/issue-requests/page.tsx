'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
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
  CANCELLED: 'destructive',
};

export default function MaterialIssueRequestsPage() {
  const t = useTranslations('inventory');
  const router = useRouter();
  const { data: requests, isLoading } = useMaterialIssueRequests();

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{t('issueRequestsTitle')}</h2>
        <p className="text-sm text-muted-foreground">{t('issueRequestsSubtitle')}</p>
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
              <TableCell>{request.customerOrder.orderNumber}</TableCell>
              <TableCell className="text-muted-foreground">{request.customerOrder.clientName ?? '—'}</TableCell>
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
    </div>
  );
}
