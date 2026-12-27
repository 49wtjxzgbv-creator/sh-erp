'use client';

import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api-client/types';
import {
  sourcingAppClient,
  type ProductListResponse,
  type ProductDetail,
  type SourcingCategorySummary,
  type RealSupplier,
  type SupplierListResponse,
  type OutreachLetter,
  type CandidateSupplier,
  type StatusOverview,
  type UpdateOutreachInput,
  type CreateCandidateInput,
  type AssemblySummary,
  type AssemblyDetail,
  type AssistantReply,
  type ProductRow,
  type SourcingOrderRow,
  type SourcingOrderDetail,
  type StockCostResponse,
  type StockCostPdfResult,
} from './sourcing-app-client';

/** The Mini App's own "not paired yet" screen checks for this specific code (TelegramWebAppAuthGuard) rather than a generic error state. */
export function isNotPairedError(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'SOURCING_BOT_NOT_PAIRED';
}

/** `enabled` gates this until the Telegram SDK script has actually finished loading — calling before then would send an empty `initData` and spuriously fail. */
export function useMe(enabled: boolean) {
  return useQuery({
    queryKey: ['sourcing-app', 'me'],
    queryFn: () =>
      sourcingAppClient.get<{ fullName: string; isAdmin: boolean; canSeeStockCost: boolean }>('me'),
    enabled,
    retry: false,
    staleTime: 10 * 60 * 1000,
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ['sourcing-app', 'categories'],
    queryFn: () => sourcingAppClient.get<SourcingCategorySummary[]>('categories'),
    staleTime: 5 * 60 * 1000,
  });
}

/** "фільтри в списку товарів — лише без жодного постачальника / лише без ціни" (2026-11-10). */
export type ProductFilter = 'noSupplier' | 'noPrice' | undefined;

export function useCategoryProducts(categoryId: string, search: string, page: number, filter?: ProductFilter) {
  return useQuery({
    queryKey: ['sourcing-app', 'categories', categoryId, 'products', search, page, filter],
    queryFn: () => sourcingAppClient.get<ProductListResponse>(`categories/${categoryId}/products`, { search: search || undefined, page: String(page), filter }),
    enabled: Boolean(categoryId),
  });
}

/** "пошук товарів не по категоріям а по виробах" (2026-11-10). */
export function useAssemblies() {
  return useQuery({
    queryKey: ['sourcing-app', 'assemblies'],
    queryFn: () => sourcingAppClient.get<AssemblySummary[]>('assemblies'),
    staleTime: 5 * 60 * 1000,
  });
}

/** "вгорі фото виробу артикул назва і написано що цей виріб складається з таких компонентів" (2026-11-25) — the parts-list page's own header; opened by id from the list, which carries no state across the navigation, so this is a real fetch, not a cache reuse of useAssemblies' list query. */
export function useAssembly(assemblyId: string) {
  return useQuery({
    queryKey: ['sourcing-app', 'assemblies', assemblyId],
    queryFn: () => sourcingAppClient.get<AssemblyDetail>(`assemblies/${assemblyId}`),
    enabled: Boolean(assemblyId),
    staleTime: 5 * 60 * 1000,
  });
}

export function useAssemblyProducts(assemblyId: string, search: string, page: number, filter?: ProductFilter) {
  return useQuery({
    queryKey: ['sourcing-app', 'assemblies', assemblyId, 'products', search, page, filter],
    queryFn: () => sourcingAppClient.get<ProductListResponse>(`assemblies/${assemblyId}/products`, { search: search || undefined, page: String(page), filter }),
    enabled: Boolean(assemblyId),
  });
}

/**
 * "додай можливість перекладу назв товарів на українську" (2026-11-10) —
 * on-demand, not automatic (most names are German). `useQuery` with
 * `enabled: false` rather than a mutation — this keys the result on the
 * exact text being translated, so retapping the SAME name within a
 * session (or after navigating away and back to the same product) reuses
 * the cached translation instead of re-spending an AI call. Triggered via
 * the returned `refetch`.
 */
export function useTranslateName(text: string) {
  return useQuery({
    queryKey: ['sourcing-app', 'translate', text],
    queryFn: () => sourcingAppClient.post<{ translated: string }>('translate', { text }),
    enabled: false,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * "перекласти всі" (2026-11-10) — fans out `useTranslateName`'s own query
 * through the query client directly, into the EXACT SAME cache keys
 * (`['sourcing-app', 'translate', name]`) — any `ProductRow`/`ProductSheet`
 * already mounted for one of these names re-renders the instant its own
 * translation lands, with no extra plumbing (React Query shares cache
 * across every observer of the same key, `enabled: false` only skips
 * THIS hook's own auto-fetch, not its subscription to the cache).
 * Bounded concurrency, not `Promise.all` over the whole list — matches
 * `GeminiAdapter`'s own one-shot quota-retry design, not meant to be
 * hammered by a dozen simultaneous calls at once. Already-cached names
 * are skipped so retapping "перекласти всі" after opening a few products
 * individually doesn't re-spend AI calls on those.
 */
export function useBulkTranslate() {
  const qc = useQueryClient();
  const [progress, setProgress] = useState<{ total: number; done: number } | null>(null);
  const CONCURRENCY = 3;

  async function translateAll(names: string[]) {
    const pending = [...new Set(names.filter((n) => n.trim().length > 0))].filter(
      (n) => qc.getQueryData(['sourcing-app', 'translate', n]) === undefined,
    );
    if (pending.length === 0) return;
    setProgress({ total: pending.length, done: 0 });

    let nextIndex = 0;
    async function worker() {
      while (nextIndex < pending.length) {
        const name = pending[nextIndex++];
        try {
          await qc.fetchQuery({
            queryKey: ['sourcing-app', 'translate', name],
            queryFn: () => sourcingAppClient.post<{ translated: string }>('translate', { text: name }),
            staleTime: Infinity,
          });
        } catch {
          // Leave this one name uncached — the per-product 🇺🇦 button in
          // ProductSheet still works for it individually; one failure
          // (e.g. provider misconfigured) must not abort the whole batch.
        }
        setProgress((s) => (s ? { ...s, done: s.done + 1 } : s));
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker));
    setProgress(null);
  }

  return { translateAll, progress };
}

export function useProductDetail(productId: string | null) {
  return useQuery({
    queryKey: ['sourcing-app', 'products', productId],
    queryFn: () => sourcingAppClient.get<ProductDetail>(`products/${productId}`),
    enabled: Boolean(productId),
  });
}

export function useSearch(query: string, filter?: ProductFilter) {
  return useQuery({
    queryKey: ['sourcing-app', 'search', query, filter],
    queryFn: () => sourcingAppClient.get<{ items: ProductListResponse['items']; total: number; hasMore: boolean }>('search', { q: query, filter }),
    enabled: query.trim().length >= 2,
  });
}

/** "у списку постачальників наших теж має бути пагінація" (2026-11-11) — getSuppliers had no pagination at all before, unlike every product list. */
export function useSuppliers(page = 0) {
  return useQuery({
    queryKey: ['sourcing-app', 'suppliers', page],
    queryFn: () => sourcingAppClient.get<SupplierListResponse>('suppliers', { page: String(page) }),
    staleTime: 5 * 60 * 1000,
  });
}

export function useCandidates(categoryId?: string, region?: string) {
  return useQuery({
    queryKey: ['sourcing-app', 'candidates', categoryId, region],
    queryFn: () => sourcingAppClient.get<CandidateSupplier[]>('candidates', { categoryId, region }),
  });
}

export function useStatusOverview() {
  return useQuery({
    queryKey: ['sourcing-app', 'status'],
    queryFn: () => sourcingAppClient.get<StatusOverview>('status'),
  });
}

/**
 * "має бути можливість додавати можливих постачальників" (2026-11-10) —
 * the server independently enforces admin-only (403 otherwise); the
 * Постачальники page only shows the button when `useMe().isAdmin` is true.
 *
 * "додав постачальника з картки товару, а він там не з'явився" (2026-11-11)
 * — `input.productId`, when present (set by `AddCandidateSheet` whenever
 * it was opened from a product's own card), is stripped out before
 * posting (the backend DTO doesn't know this field) but still invalidates
 * that exact product's own detail query, so its `candidateSuppliers` list
 * reflects the addition without needing the sheet closed and reopened.
 */
export function useCreateCandidate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ productId: _productId, ...input }: CreateCandidateInput) => sourcingAppClient.post('candidates', input),
    onSuccess: (_data, variables) => {
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'candidates'] });
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'status'] });
      if (variables.productId) qc.invalidateQueries({ queryKey: ['sourcing-app', 'products', variables.productId] });
    },
  });
}

/** "правка ціни щоб було тільки через підтвердження в основній erp" (2026-11-10) — server-enforced admin-only (403 otherwise), same as useCreateCandidate; never writes a price itself, only proposes one for a human to confirm. */
export function useCreatePriceProposal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { productId: string; supplierId: string; proposedPriceEur: number; note?: string }) =>
      sourcingAppClient.post<{ id: string; status: string }>('price-proposals', input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'products'] });
      // "у SupplierSheet теж має бути можливість запропонувати ціну" (2026-11-11) — getSuppliers now carries the same pendingProposal shape, so a proposal made from either sheet must refresh both.
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'suppliers'] });
    },
  });
}

/**
 * "сформувати листа" (2026-11-11) — stateless on the server (see
 * SourcingAppService#generateOutreachLetter's own comment), so nothing
 * here needs cache invalidation either; purely a query-shaped mutation.
 * `fromName`, when provided, overrides the PDF's "Від кого" field instead
 * of the company's own registered name (2026-11-11 follow-up).
 */
export function useGenerateOutreachLetter() {
  return useMutation({
    mutationFn: ({ candidateId, fromName }: { candidateId: string; fromName?: string }) =>
      sourcingAppClient.post<OutreachLetter>(`candidates/${candidateId}/outreach-letter`, { fromName }),
  });
}

export function useSendOutreachLetterEmail() {
  return useMutation({
    mutationFn: ({ candidateId, text, fromName }: { candidateId: string; text: string; fromName?: string }) =>
      sourcingAppClient.post<{ sent: boolean }>(`candidates/${candidateId}/outreach-letter/send`, { text, fromName }),
  });
}

export function useUpdateOutreach() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ candidateId, input }: { candidateId: string; input: UpdateOutreachInput }) =>
      sourcingAppClient.patch(`candidates/${candidateId}/outreach`, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'candidates'] });
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'status'] });
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'products'] });
    },
  });
}

/** "нотатки до товару/постачальника — короткий текстовий комент, видимий усій команді" (2026-11-10) — an empty note clears it (server-side: see UpsertNoteDto's own comment). */
export function useUpsertNote() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { entityType: 'Product' | 'Supplier'; entityId: string; note: string }) =>
      sourcingAppClient.patch<{ note: string | null }>('notes', input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'products'] });
      qc.invalidateQueries({ queryKey: ['sourcing-app', 'suppliers'] });
    },
  });
}

/**
 * "вший себе у вебзастосунок" (2026-12-07). Deliberately a plain mutation
 * with no query cache: a question is not a cacheable resource, and the
 * conversation lives in the chat screen's own state (which is also why
 * there is no `onSuccess` invalidation here — the assistant is read-only
 * and changes nothing the other screens show).
 */
/**
 * A photo or PDF sent with one question (2026-12-15). Base64 without the
 * `data:` prefix — the backend's `AssistantAttachmentDto` rejects
 * anything else, and matching that here keeps the failure in the browser
 * where it can be explained.
 */
export interface AssistantAttachment {
  mimeType: string;
  data: string;
  name?: string;
}

export interface AssistantHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

export function useAskAssistant() {
  return useMutation({
    /*
     * `history` makes the conversation an actual conversation (2026-12-14
     * — "хотілося б з ним говорити як з джпт"). The chat screen already
     * held every turn in local state purely to DRAW them; none of it ever
     * reached the model, so each answer was given by something that had
     * never read the previous one. The screen now sends its own tail —
     * the backend keeps no session, see AskAssistantDto's comment.
     */
    mutationFn: ({ question, history, attachments }: { question: string; history: AssistantHistoryTurn[]; attachments?: AssistantAttachment[] }) =>
      sourcingAppClient.post<AssistantReply>('assistant/ask', { question, history, attachments }),
  });
}

/**
 * Resolve a 3D model's CAD part names to catalogue rows (2026-12-08). One
 * request for the whole model rather than one per tap: the names are all
 * known the moment the scene is parsed, and a lookup per selection would
 * put a spinner between the tap and the answer for data we could already
 * have.
 *
 * Keyed on the sorted name list so two models sharing parts reuse the same
 * cache entry, and re-opening the same model costs nothing.
 */
export interface MatchedModelPart {
  rawName: string;
  product: ProductRow | null;
}

export function useMatchModelParts(names: string[]) {
  const key = [...names].sort();
  return useQuery({
    queryKey: ['sourcing-app', 'model-parts', key],
    queryFn: () => sourcingAppClient.post<{ items: MatchedModelPart[] }>('model-parts/match', { names: key }),
    enabled: key.length > 0,
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * «Замовлення» (2026-12-15). Unlike every other screen here these two can
 * 403 — orders sit behind `customer-orders:read`, the same key the ERP's
 * own order list uses, while the catalogue around them is open to any
 * paired user.
 */
export function useSourcingOrders() {
  return useQuery({
    queryKey: ['sourcing-app', 'orders'],
    queryFn: () => sourcingAppClient.get<{ orders: SourcingOrderRow[] }>('orders'),
  });
}

export function useSourcingOrder(orderId: string) {
  return useQuery({
    queryKey: ['sourcing-app', 'orders', orderId],
    queryFn: () => sourcingAppClient.get<SourcingOrderDetail>(`orders/${orderId}`),
    enabled: orderId.length > 0,
  });
}

/**
 * The warehouse at cost (2026-12-19). Only asked for when `me` says the
 * person may see it — a 403 behind a segment nobody can open is noise
 * in the log and a spinner on screen.
 */
/**
 * Prints the warehouse at cost (2026-12-27 — "зроби можливість друкувати
 * пдф оцінку складу в додатку телеграм").
 *
 * The file does not come back through here: the backend hands it to
 * Telegram, which delivers it into the chat with the bot — a Mini App
 * webview has neither a download manager nor a print dialog (see
 * `sendStockCostPdf`'s own comment). So this is a mutation with nothing
 * to cache; what it returns is a receipt.
 *
 * `productIds` omitted means the whole warehouse.
 */
export function useSendStockCostPdf() {
  return useMutation({
    mutationFn: ({ groupBy, productIds }: { groupBy: 'group' | 'supplier'; productIds?: string[] }) =>
      sourcingAppClient.post<StockCostPdfResult>('stock-cost/pdf', { groupBy, productIds }),
  });
}

export function useStockCost(enabled: boolean, groupBy: 'group' | 'supplier' = 'group') {
  return useQuery({
    // The lens is part of the key — two different answers must not share one cache entry.
    queryKey: ['sourcing-app', 'stock-cost', groupBy],
    // This client takes the query map directly, not a `{ query }` wrapper.
    queryFn: () => sourcingAppClient.get<StockCostResponse>('stock-cost', { groupBy }),
    enabled,
  });
}
