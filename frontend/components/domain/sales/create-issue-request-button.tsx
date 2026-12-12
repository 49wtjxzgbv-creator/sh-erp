'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useApiErrorMessage } from '@/lib/api-error-message';
import { toast } from '@/lib/hooks/use-toast';
import { useCreateMaterialIssueRequest } from '@/lib/hooks/use-material-issue-requests';

/**
 * "Сформувати заявку в цех" (2026-12-12). One document for the WHOLE
 * customer order — the storekeeper does not gather per виріб, and this
 * company's orders run to 100–143 distinct products.
 *
 * Navigates straight to the new document rather than toasting and
 * leaving the user on the order: the next thing anybody does with a
 * freshly formed заявка is look at it.
 */
export function CreateIssueRequestButton({ orderId }: { orderId: string }) {
  const t = useTranslations('sales');
  const tc = useTranslations('common');
  const router = useRouter();
  const apiErrorMessage = useApiErrorMessage();
  const create = useCreateMaterialIssueRequest(orderId);
  const [busy, setBusy] = useState(false);

  async function handleClick() {
    setBusy(true);
    try {
      const request = await create.mutateAsync(undefined);
      router.push(`/inventory/issue-requests/${request.id}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, tc('error')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant="outline" size="sm" onClick={handleClick} disabled={busy}>
      {t('createIssueRequest')}
    </Button>
  );
}
