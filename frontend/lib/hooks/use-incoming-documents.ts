'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  listIncomingDocuments,
  getIncomingDocument,
  getNewIncomingDocumentCount,
  sendIncomingDocument,
  updateIncomingDocument,
  markIncomingDocumentProcessed,
  reopenIncomingDocument,
  deleteIncomingDocument,
  type IncomingDocumentStatus,
  type SendIncomingDocumentInput,
} from '@/lib/api-client/incoming-documents';

/**
 * TanStack Query hooks over lib/api-client/incoming-documents.ts, same
 * shape as use-material-issue-requests.ts (one root key, every mutation
 * invalidates it, the menu badge polls).
 */
const ROOT = 'incoming-documents';

export function useIncomingDocuments(params: { status?: IncomingDocumentStatus } = {}, enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'list', params.status ?? 'all'] as const,
    queryFn: () => listIncomingDocuments(params),
    enabled,
  });
}

export function useIncomingDocument(id: string | undefined) {
  return useQuery({
    queryKey: [ROOT, 'detail', id ?? ''] as const,
    queryFn: () => getIncomingDocument(id as string),
    enabled: Boolean(id),
  });
}

/**
 * The storekeeper's menu badge. Polled on the same minute-ish cadence as
 * the заявки badge next to it, for the same reason: there is no socket
 * here, and "finds out within a minute" is what was asked for.
 */
export function useNewIncomingDocumentCount(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'new-count'] as const,
    queryFn: () => getNewIncomingDocumentCount(),
    enabled,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

export function useSendIncomingDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SendIncomingDocumentInput) => sendIncomingDocument(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useUpdateIncomingDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: Partial<SendIncomingDocumentInput> }) => updateIncomingDocument(id, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useSetIncomingDocumentProcessed() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, processed }: { id: string; processed: boolean }) =>
      processed ? markIncomingDocumentProcessed(id) : reopenIncomingDocument(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useDeleteIncomingDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteIncomingDocument(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}
