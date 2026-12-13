'use client';

import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ReceiveStockForm } from '@/components/domain/inventory/receive-stock-form';

/**
 * The «Оприбуткувати» button on Залишки. Everything that is actually the
 * receipt lives in ReceiveStockForm, which the standalone page at
 * /inventory/receive renders too — one form, two ways in.
 */
export interface ReceiveStockDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReceiveStockDialog({ open, onOpenChange }: ReceiveStockDialogProps) {
  const t = useTranslations('inventory');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('receiveStock')}</DialogTitle>
        </DialogHeader>
        {/* A posted receipt closes the dialog — there is nothing left to look at. */}
        <ReceiveStockForm onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
