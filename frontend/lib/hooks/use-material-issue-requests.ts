'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cancelMaterialIssueRequest,
  closeMaterialIssueRequest,
  reopenMaterialIssueRequest,
  createMaterialIssueRequestForOrder,
  previewOrderIssueLines,
  createAdHocMaterialIssueRequest,
  getMaterialIssueRequest,
  issueMaterialIssueRequest,
  listMaterialIssueRequests,
  getOpenMaterialIssueRequestCount,
  saveMaterialIssuePicked,
  sendMaterialIssueRequest,
  addMaterialIssueLine,
  removeMaterialIssueLine,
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
    mutationFn: (input?: string | { comment?: string; productIds?: string[] }) => {
      // Accepts a bare comment so the button on the order page (which
      // forms the whole sheet) stays a one-liner.
      const { comment, productIds } = typeof input === 'string' || input === undefined ? { comment: input, productIds: undefined } : input;
      return createMaterialIssueRequestForOrder(customerOrderId, comment, productIds);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

/**
 * What the order still owes the shop. Fetched only once an order is
 * actually picked, and kept briefly fresh — the numbers move whenever
 * another заявка is issued against the same order.
 */
export function useOrderIssuePreview(customerOrderId: string | undefined) {
  return useQuery({
    queryKey: [ROOT, 'preview', customerOrderId ?? ''] as const,
    queryFn: () => previewOrderIssueLines(customerOrderId as string),
    enabled: Boolean(customerOrderId),
    staleTime: 30_000,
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

/**
 * Closing and un-closing (2026-12-28 — "фактично видачі більше не буде").
 * Both invalidate the same root as everything else here, which is what
 * takes the document out of (or back into) the sidebar badge.
 */
export function useCloseMaterialIssueRequest(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reason?: string) => closeMaterialIssueRequest(id, reason),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useReopenMaterialIssueRequest(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => reopenMaterialIssueRequest(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

/**
 * The three draft-only actions. All of them return the whole document, so
 * the detail view updates from the response and the list picks the change
 * up through the same invalidation as everything else here.
 */
export function useSendMaterialIssueRequest(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sendMaterialIssueRequest(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useAddMaterialIssueLine(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (line: { productId: string; requiredQty: number; note?: string }) => addMaterialIssueLine(id, line),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

export function useRemoveMaterialIssueLine(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (lineId: string) => removeMaterialIssueLine(id, lineId),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}

/**
 * The sidebar badge (2026-12-13 — "в меню буде підсвічуватись кількість
 * заявок поки вона не обробить і не видасть").
 *
 * Polled rather than pushed: there is no socket in this app, and a
 * storekeeper finding out within a minute that a new заявка arrived is
 * the thing being asked for — not instant delivery. Sharing the
 * `material-issue-requests` key prefix means issuing something refreshes
 * the badge through the same invalidation every other mutation here
 * already does.
 */
export function useOpenMaterialIssueRequestCount(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'open-count'] as const,
    queryFn: () => getOpenMaterialIssueRequestCount(),
    enabled,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 30_000,
  });
}

export function useCreateAdHocMaterialIssueRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { comment?: string; lines: Array<{ productId: string; requiredQty: number }> }) =>
      createAdHocMaterialIssueRequest(input),
    onSuccess: () => qc.invalidateQueries({ queryKey: [ROOT] }),
  });
}
