'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Check, Download, FileText, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  useIncomingDocuments,
  useSetIncomingDocumentProcessed,
  useDeleteIncomingDocument,
} from '@/lib/hooks/use-incoming-documents';
import type { IncomingDocument, IncomingDocumentStatus } from '@/lib/api-client/incoming-documents';
import { useHasPermission } from '@/lib/hooks/use-roles';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { SendIncomingDocumentDialog } from '@/components/domain/inventory/send-incoming-document-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

/**
 * Вхідні документи — накладні та інвойси, надіслані комірнику
 * (2026-12-13 — "логіка не саме в систему адміністратор надсилає
 * накладну/інвойс у систему, а саме надсилає комірнику").
 *
 * One screen for both sides, because it is one list: procurement sends
 * (`purchase-orders:manage`) and the warehouse works through it
 * (`stock:read` to see, `stock:adjust` to close). What each side can do
 * is decided per button, not per page — a document the admin sent and a
 * document the storekeeper is receiving against is the same row.
 *
 * «Оприбуткувати» hands the stored file straight to the invoice
 * recognizer (`?fileId=`) — the point of the whole feature: the
 * storekeeper never downloads and re-uploads the paper to receive by it.
 */
const FILTERS: Array<{ value: IncomingDocumentStatus | 'all'; key: string }> = [
  { value: 'NEW', key: 'incomingDocumentFilterNew' },
  { value: 'PROCESSED', key: 'incomingDocumentFilterProcessed' },
  { value: 'all', key: 'incomingDocumentFilterAll' },
];

export default function IncomingDocumentsPage() {
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const canSend = useHasPermission('purchase-orders:manage');
  const canProcess = useHasPermission('stock:adjust');

  const [filter, setFilter] = useState<IncomingDocumentStatus | 'all'>('NEW');
  const [sendOpen, setSendOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<IncomingDocument | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: documents, isLoading } = useIncomingDocuments(filter === 'all' ? {} : { status: filter });
  const setProcessedMutation = useSetIncomingDocumentProcessed();
  const deleteMutation = useDeleteIncomingDocument();

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    }
  }

  const rows = documents ?? [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t('incomingDocumentsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('incomingDocumentsSubtitle')}</p>
        </div>
        {canSend && (
          <Button type="button" onClick={() => setSendOpen(true)}>
            <Plus className="mr-1.5 h-4 w-4" />
            {t('incomingDocumentSendAction')}
          </Button>
        )}
      </div>

      {/* Counted chips rather than a dropdown — the same lesson as the Склад filter. */}
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map((option) => (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant={filter === option.value ? 'default' : 'outline'}
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {t(option.key)}
          </Button>
        ))}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {rows.length === 0 && !isLoading ? (
        <EmptyState icon={FileText} title={t('incomingDocumentsEmpty')} description={t('incomingDocumentsEmptyHint')} />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('incomingDocumentTitleField')}</TableHead>
              <TableHead>{t('incomingDocumentSupplier')}</TableHead>
              <TableHead>{t('incomingDocumentSentBy')}</TableHead>
              <TableHead>{t('incomingDocumentFile')}</TableHead>
              <TableHead>{t('issueRequestStatus')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((document) => (
              <TableRow key={document.id}>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium">{document.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {t(`incomingDocumentKind_${document.kind}`)}
                      {document.note ? ` · ${document.note}` : ''}
                    </span>
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground">{document.supplier?.name ?? '—'}</TableCell>
                <TableCell className="text-muted-foreground">
                  <div className="flex flex-col gap-0.5">
                    <span>{document.sentBy?.fullName ?? '—'}</span>
                    <span className="text-xs">{new Date(document.sentAt).toLocaleString()}</span>
                  </div>
                </TableCell>
                <TableCell>
                  {document.files.length === 0 ? (
                    <span className="text-xs text-muted-foreground">{t('incomingDocumentNoFile')}</span>
                  ) : (
                    <div className="flex flex-col gap-1">
                      {document.files.map((file) => (
                        <div key={file.id} className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={file.downloadUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                          >
                            <Download className="h-3.5 w-3.5" />
                            {file.originalName}
                          </a>
                          {canProcess && /\.pdf$/i.test(file.originalName) && (
                            <Button asChild size="sm" variant="outline">
                              <Link href={`/inventory/invoice-import?fileId=${file.id}&documentId=${document.id}`}>
                                {t('incomingDocumentReceiveAction')}
                              </Link>
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={document.status === 'NEW' ? 'default' : 'outline'}>
                    {t(`incomingDocumentStatus_${document.status}`)}
                  </Badge>
                  {document.processedBy && (
                    <div className="mt-0.5 text-xs text-muted-foreground">{document.processedBy.fullName}</div>
                  )}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1.5">
                    {canProcess &&
                      (document.status === 'NEW' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          loading={setProcessedMutation.isPending}
                          onClick={() => run(() => setProcessedMutation.mutateAsync({ id: document.id, processed: true }))}
                        >
                          <Check className="mr-1 h-3.5 w-3.5" />
                          {t('incomingDocumentMarkProcessed')}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          loading={setProcessedMutation.isPending}
                          onClick={() => run(() => setProcessedMutation.mutateAsync({ id: document.id, processed: false }))}
                        >
                          <RotateCcw className="mr-1 h-3.5 w-3.5" />
                          {t('incomingDocumentReopen')}
                        </Button>
                      ))}
                    {canSend && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={t('incomingDocumentWithdraw')}
                        onClick={() => setPendingDelete(document)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {canSend && <SendIncomingDocumentDialog open={sendOpen} onOpenChange={setSendOpen} />}

      {/* Withdrawing takes the file with it — say so before it happens, not after. */}
      <Dialog open={Boolean(pendingDelete)} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('incomingDocumentWithdraw')}</DialogTitle>
            <DialogDescription>
              {t('incomingDocumentWithdrawConfirm', { title: pendingDelete?.title ?? '' })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              {tc('cancel')}
            </Button>
            <Button
              variant="destructive"
              loading={deleteMutation.isPending}
              onClick={async () => {
                const id = pendingDelete?.id;
                if (!id) return;
                await run(() => deleteMutation.mutateAsync(id));
                setPendingDelete(null);
              }}
            >
              {t('incomingDocumentWithdraw')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
