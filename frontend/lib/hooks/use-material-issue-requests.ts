'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cancelMaterialIssueRequest,
  createMaterialIssueRequestForOrder,
  getMaterialIssueRequest,
  issueMaterialIssueRequest,
  listMaterialIssueRequests,
  saveMaterialIssuePicked,
  type SavePickedLineInput,
} from '../api-client/material-issue-requests';

const ROOT = 'material-issue-requests';

export function useMaterialIssueRequests(params: { status?: string; customerOrderId?: string } = {}) {
  return useQuery({
    queryKey: [ROOT, params] as const,
    queryFn: () => listMaterialIssueRequests(params),
  });
}

export function useMaterialIssueRequest(id: string | undefined) {
  return useQuery({
    queryKey: [ROOT, id ?? ''] as const,
    queryFn: () => getMaterialIssueRequest(id as string),
    enabled: Boolean(id),
  });
}

export function useCreateMaterialIssueRequest(customerOrderId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (comment?: string) => createMaterialIssueRequestForOrder(customerOrderId, comment),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

/**
 * Saving the storekeeper's working copy. Invalidates the stock queries
 * too even though it moves none — the detail response carries the live
 * `stockQty` beside every line, and leaving a stale copy on screen while
 * somebody is deciding what can go would be the wrong number in the one
 * place it matters.
 */
export function useSaveMaterialIssuePicked(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (lines: SavePickedLineInput[]) => saveMaterialIssuePicked(id, lines),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

/** The confirmation. This one really does move stock, so the warehouse views have to be refetched. */
export function useIssueMaterialIssueRequest(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (lines?: Array<{ lineId: string; qty: number }>) => issueMaterialIssueRequest(id, lines),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT] });
      qc.invalidateQueries({ queryKey: ['stock'] });
      qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}

export function useCancelMaterialIssueRequest(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => cancelMaterialIssueRequest(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}
