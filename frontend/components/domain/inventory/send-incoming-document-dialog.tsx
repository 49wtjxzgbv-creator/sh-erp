'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import { useSendIncomingDocument } from '@/lib/hooks/use-incoming-documents';
import { uploadFile } from '@/lib/api-client/files';
import type { IncomingDocumentKind } from '@/lib/api-client/incoming-documents';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { SupplierPicker } from '@/components/domain/procurement/supplier-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';

/**
 * «Надіслати комірнику» (2026-12-13). The admin picks the paper off their
 * own machine ONCE, here — from then on it lives in the system and the
 * warehouse opens it from their own screen.
 *
 * Two steps, not one: the row is created first, then the file is uploaded
 * onto it (FileAsset is keyed by entityType+entityId, so the envelope has
 * to exist). A failed upload therefore leaves a document with no file
 * attached rather than nothing at all — the admin can attach it from the
 * list, which is better than silently losing the whole send.
 */
export interface SendIncomingDocumentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SendIncomingDocumentDialog({ open, onOpenChange }: SendIncomingDocumentDialogProps) {
  const t = useTranslations('inventory');
  const tc = useTranslations('common');
  const apiErrorMessage = useApiErrorMessage();
  const qc = useQueryClient();
  const sendMutation = useSendIncomingDocument();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<IncomingDocumentKind>('DELIVERY_NOTE');
  const [supplierId, setSupplierId] = useState<string | undefined>(undefined);
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setTitle('');
    setKind('DELIVERY_NOTE');
    setSupplierId(undefined);
    setNote('');
    setFile(null);
    setError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleSend() {
    if (!title.trim()) return;
    setError(null);
    try {
      const document = await sendMutation.mutateAsync({
        title: title.trim(),
        kind,
        ...(supplierId ? { supplierId } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });

      if (file) {
        setUploading(true);
        await uploadFile(file, { domain: 'INCOMING_DOCUMENT', entityType: 'IncomingDocument', entityId: document.id });
        await qc.invalidateQueries({ queryKey: ['incoming-documents'] });
      }

      reset();
      onOpenChange(false);
    } catch (err) {
      setError(apiErrorMessage(err, tc('error')));
    } finally {
      setUploading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : (reset(), onOpenChange(false)))}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('incomingDocumentSendTitle')}</DialogTitle>
          <DialogDescription>{t('incomingDocumentSendDescription')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="incoming-document-title">{t('incomingDocumentTitleField')}</Label>
            <Input
              id="incoming-document-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('incomingDocumentTitlePlaceholder')}
            />
          </div>

          <div className="space-y-1">
            <Label>{t('incomingDocumentKind')}</Label>
            <Select value={kind} onValueChange={(next) => setKind(next as IncomingDocumentKind)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="DELIVERY_NOTE">{t('incomingDocumentKind_DELIVERY_NOTE')}</SelectItem>
                <SelectItem value="INVOICE">{t('incomingDocumentKind_INVOICE')}</SelectItem>
                <SelectItem value="OTHER">{t('incomingDocumentKind_OTHER')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label>{t('incomingDocumentSupplier')}</Label>
            <SupplierPicker value={supplierId} onChange={(id) => setSupplierId(id)} />
          </div>

          <div className="space-y-1">
            <Label htmlFor="incoming-document-file">{t('incomingDocumentFile')}</Label>
            <input
              id="incoming-document-file"
              ref={fileInputRef}
              type="file"
              accept="application/pdf,image/*"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block text-sm file:mr-2 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="incoming-document-note">{t('incomingDocumentNote')}</Label>
            <Textarea
              id="incoming-document-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder={t('incomingDocumentNotePlaceholder')}
            />
          </div>

          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tc('cancel')}
          </Button>
          <Button onClick={handleSend} loading={sendMutation.isPending || uploading} disabled={!title.trim()}>
            {t('incomingDocumentSendAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
