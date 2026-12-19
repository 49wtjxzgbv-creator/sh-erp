import { apiClient } from './http';

/**
 * Typed wrappers for backend/src/modules/reports/ (ReportsController) — three
 * read-only aggregation endpoints, no create/update/delete anywhere in this
 * module. Field shapes copied verbatim from dto/report-queries.dto.ts and
 * reports.service.ts's own exported interfaces.
 *
 * Unlike every other module's api-client, there is no DecimalString-vs-
 * plain-number split to worry about here: all three endpoints return
 * computed aggregation results built from `Number(...)` arithmetic in
 * reports.service.ts, never raw Prisma rows — every numeric field below is
 * a real JSON number.
 *
 * Permission note: `warehouse-valuation` requires `reports:valuation` (cost/
 * price data, admin-only per Phase 1 §5), while the other two endpoints use
 * the more general `reports:read` — a user with report access won't
 * necessarily be able to see valuation.
 */

export interface ReorderSuggestion {
  productId: string;
  article: string;
  name: string;
  qty: number;
  reserved: number;
  available: number;
  minQty: number;
  target: number;
  suggestedOrderQty: number;
}

export interface ReorderSuggestionsQuery {
  limit?: number;
}

/** Products where (qty - reserved) < 2x minQty, worst shortfall first. Reservations are recomputed fresh on every call, never stored — only PLANNED production orders' PRODUCT-type BOM lines count. */
export function getReorderSuggestions(query: ReorderSuggestionsQuery = {}): Promise<ReorderSuggestion[]> {
  return apiClient.get<ReorderSuggestion[]>('reports/reorder-suggestions', { query: query as Record<string, number> });
}

/** Costed from Product.sellPriceEur — the one price every calculation in this app is pinned to; other price fields are informational only, never summed into this. */
export interface CategoryValuation {
  category: string | null;
  productCount: number;
  totalValue: number;
}

export interface WarehouseValuation {
  byCategory: CategoryValuation[];
  grandTotal: CategoryValuation;
}

/** qty * sellPriceEur, grouped by category — admin-only (reports:valuation). */
export function getWarehouseValuation(): Promise<WarehouseValuation> {
  return apiClient.get<WarehouseValuation>('reports/warehouse-valuation');
}

export interface MonthlyProductionRollupLine {
  assemblyId: string;
  assemblyName: string;
  ordersCount: number;
  unitsProduced: number;
  totalLocalCostEur: number;
  totalGermanCostEur: number;
}

export interface MonthlyProductionRollupQuery {
  /** ISO date. Defaults to the start of the current month. */
  from?: string;
  /** ISO date. Defaults to now. */
  to?: string;
}

/** COMPLETED production orders grouped by assembly over a date range. */
export function getMonthlyProductionRollup(query: MonthlyProductionRollupQuery = {}): Promise<MonthlyProductionRollupLine[]> {
  return apiClient.get<MonthlyProductionRollupLine[]>('reports/monthly-production-rollup', { query: query as Record<string, string> });
}

// ---------------------------------------------------------------------
// Invoice reports (2026-12-19) — "обирати замовлення для яких він
// потрібен і мати можливість редагувати цей звіт".
// ---------------------------------------------------------------------

export type InvoiceReportLanguage = 'uk' | 'de';

export interface InvoiceReportLine {
  id: string;
  invoiceNumber: string;
  /** Null while an unreadable scan is waiting for its figure. */
  amount: number | null;
  currency: string;
  documentDate: string | null;
  /** The author's own words — «поз. 10–400». The «Польща» tag is separate and automatic. */
  note: string | null;
  source: 'PARSED' | 'MANUAL';
  alsoInPln: boolean;
  fileAssetId: string | null;
  /** The document has no text layer, so nobody could read it for you. */
  unreadable: boolean;
  excluded: boolean;
}

export interface InvoiceReportOrder {
  customerOrderId: string;
  orderNumber: string;
  client: string;
  position: number;
  lines: InvoiceReportLine[];
}

export interface InvoiceReport {
  id: string;
  name: string;
  language: InvoiceReportLanguage;
  updatedAt: string;
  orders: InvoiceReportOrder[];
}

export interface InvoiceReportSummary {
  id: string;
  name: string;
  language: InvoiceReportLanguage;
  updatedAt: string;
  orderNumbers: string[];
  invoiceCount: number;
  total: number;
}

export interface CreateInvoiceReportInput {
  name: string;
  /** In the sequence they should print in. */
  orderIds: string[];
  language?: InvoiceReportLanguage;
}

export interface UpdateInvoiceReportInput {
  name?: string;
  language?: InvoiceReportLanguage;
  orderIds?: string[];
  lines?: Array<{
    id: string;
    invoiceNumber?: string;
    amount?: number;
    currency?: string;
    documentDate?: string;
    note?: string;
    excluded?: boolean;
    delete?: boolean;
  }>;
  newLines?: Array<{
    customerOrderId: string;
    invoiceNumber: string;
    amount: number;
    currency?: string;
    documentDate?: string;
    note?: string;
  }>;
}

export function listInvoiceReports(): Promise<InvoiceReportSummary[]> {
  return apiClient.get<InvoiceReportSummary[]>('reports/invoice-reports');
}

export function getInvoiceReport(id: string): Promise<InvoiceReport> {
  return apiClient.get<InvoiceReport>(`reports/invoice-reports/${id}`);
}

/** Reads the chosen orders' PDF attachments and extracts the Stuertz invoices — this is the slow call, it opens every document. */
export function createInvoiceReport(input: CreateInvoiceReportInput): Promise<InvoiceReport> {
  return apiClient.post<InvoiceReport>('reports/invoice-reports', input);
}

export function updateInvoiceReport(id: string, input: UpdateInvoiceReportInput): Promise<InvoiceReport> {
  return apiClient.patch<InvoiceReport>(`reports/invoice-reports/${id}`, input);
}

/** Re-reads the attachments and folds in anything new, keeping every manual edit. */
export function refreshInvoiceReport(id: string): Promise<InvoiceReport & { added: number }> {
  return apiClient.post<InvoiceReport & { added: number }>(`reports/invoice-reports/${id}/refresh`, {});
}

export function deleteInvoiceReport(id: string): Promise<{ deleted: boolean }> {
  return apiClient.delete<{ deleted: boolean }>(`reports/invoice-reports/${id}`);
}

/** The printable sheet — a binary response, so `getBlob` and not `get` (same as the catalogue export). */
export function getInvoiceReportPdf(id: string): Promise<Blob> {
  return apiClient.getBlob(`reports/invoice-reports/${id}/pdf`);
}

// ---------------------------------------------------------------------
// Stock at cost (2026-12-19) — "бачити оцінку складу по собівартості".
// ---------------------------------------------------------------------

export interface StockCostItem {
  productId: string;
  article: string;
  name: string;
  unit: string | null;
  qty: number;
  unitCost: number;
  cost: number;
  /** No price on the product at all — the line is listed but worth nothing yet. */
  missingPrice: boolean;
}

export interface StockCostGroup {
  key: string;
  name: string;
  itemCount: number;
  missingPriceCount: number;
  totalCost: number;
  items: StockCostItem[];
}

export interface StockCost {
  groupBy: 'group' | 'supplier';
  groups: StockCostGroup[];
  totalCost: number;
  /** Finished units, at the cost recorded when they were produced — a fact, not a current price × quantity. */
  finishedGoods: {
    units: number;
    totalCost: number;
    items: Array<{ assemblyId: string; article: string | null; name: string; units: number; cost: number }>;
  };
}

export function getStockCost(groupBy: 'group' | 'supplier'): Promise<StockCost> {
  return apiClient.get<StockCost>('reports/stock-cost', { query: { groupBy } });
}

export interface StockGroupSummary {
  id: string;
  name: string;
  position: number;
  _count: { products: number };
}

export function listStockGroups(): Promise<StockGroupSummary[]> {
  return apiClient.get<StockGroupSummary[]>('reports/stock-groups');
}

export function createStockGroup(name: string): Promise<StockGroupSummary> {
  return apiClient.post<StockGroupSummary>('reports/stock-groups', { name });
}

export function renameStockGroup(id: string, name: string): Promise<StockGroupSummary> {
  return apiClient.patch<StockGroupSummary>(`reports/stock-groups/${id}`, { name });
}

/** Its products are not deleted — they fall back into «Без групи». */
export function deleteStockGroup(id: string): Promise<{ deleted: boolean }> {
  return apiClient.delete<{ deleted: boolean }>(`reports/stock-groups/${id}`);
}

/** `stockGroupId: null` moves the products out of every group. */
export function assignStockGroup(productIds: string[], stockGroupId: string | null): Promise<{ moved: number }> {
  return apiClient.post<{ moved: number }>('reports/stock-groups/assign', { productIds, stockGroupId });
}

export interface StockCostPdfInput {
  groupBy: 'group' | 'supplier';
  /** Empty means every group. */
  groupKeys?: string[];
  /** Empty means every product in those groups. */
  productIds?: string[];
}

/** POST, not GET: the selection can be a few hundred ids, which a query string carries badly. */
export function getStockCostPdf(input: StockCostPdfInput): Promise<Blob> {
  return apiClient.postBlob('reports/stock-cost/pdf', input);
}
