'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  getReorderSuggestions,
  getWarehouseValuation,
  getMonthlyProductionRollup,
  type ReorderSuggestionsQuery,
  type MonthlyProductionRollupQuery,
  listInvoiceReports,
  getInvoiceReport,
  createInvoiceReport,
  updateInvoiceReport,
  refreshInvoiceReport,
  deleteInvoiceReport,
  type CreateInvoiceReportInput,
  type UpdateInvoiceReportInput,
  getStockCost,
} from '@/lib/api-client/reports';

/** All three reports are read-only — no mutations, so no useMutation hooks in this file. */
export function useReorderSuggestions(query: ReorderSuggestionsQuery) {
  return useQuery({ queryKey: ['reports', 'reorder-suggestions', query], queryFn: () => getReorderSuggestions(query) });
}

export function useWarehouseValuation() {
  return useQuery({ queryKey: ['reports', 'warehouse-valuation'], queryFn: () => getWarehouseValuation() });
}

export function useMonthlyProductionRollup(query: MonthlyProductionRollupQuery) {
  return useQuery({ queryKey: ['reports', 'monthly-production-rollup', query], queryFn: () => getMonthlyProductionRollup(query) });
}

// ---------------------------------------------------------------------
// Invoice reports (2026-12-19) — the one part of this module that writes.
// ---------------------------------------------------------------------

export function useInvoiceReports() {
  return useQuery({ queryKey: ['reports', 'invoice-reports'], queryFn: () => listInvoiceReports() });
}

export function useInvoiceReport(id: string | null) {
  return useQuery({
    queryKey: ['reports', 'invoice-reports', id],
    queryFn: () => getInvoiceReport(id!),
    enabled: Boolean(id),
  });
}

export function useCreateInvoiceReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateInvoiceReportInput) => createInvoiceReport(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['reports', 'invoice-reports'] }),
  });
}

export function useUpdateInvoiceReport(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateInvoiceReportInput) => updateInvoiceReport(id, input),
    // Both the detail and the list: the list shows the total, and an
    // edited amount changes it.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['reports', 'invoice-reports'] }),
  });
}

export function useRefreshInvoiceReport(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => refreshInvoiceReport(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['reports', 'invoice-reports'] }),
  });
}

export function useDeleteInvoiceReport() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteInvoiceReport(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['reports', 'invoice-reports'] }),
  });
}

export function useStockCost(groupBy: 'group' | 'supplier') {
  return useQuery({ queryKey: ['reports', 'stock-cost', groupBy], queryFn: () => getStockCost(groupBy) });
}
