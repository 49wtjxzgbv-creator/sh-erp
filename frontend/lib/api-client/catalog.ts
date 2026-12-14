import { apiClient } from './http';
import type { DecimalString } from './decimal';
import type { Currency } from './settings';

/**
 * Typed wrappers for backend/src/modules/catalog/ (ProductsController,
 * CompanyUnitsController). Field shapes copied verbatim from
 * dto/create-product.dto.ts, dto/query-products.dto.ts, dto/company-unit.dto.ts,
 * and schema.prisma's Product/CompanyUnit models.
 */

export interface CompanyUnit {
  id: string;
  companyId: string;
  name: string;
}

export interface CreateCompanyUnitInput {
  name: string;
}

export function listCompanyUnits(): Promise<CompanyUnit[]> {
  return apiClient.get<CompanyUnit[]>('company-units');
}

export function createCompanyUnit(dto: CreateCompanyUnitInput): Promise<CompanyUnit> {
  return apiClient.post<CompanyUnit>('company-units', dto);
}

export function deleteCompanyUnit(id: string): Promise<{ ok: true }> {
  return apiClient.delete<{ ok: true }>(`company-units/${id}`);
}

export interface Product {
  id: string;
  companyId: string;
  article: string;
  code: string | null;
  name: string;
  description: string | null;
  /** Shop-floor names for this part ("короб" for a U-Blech) — free text, searched alongside name/nameUk and read by the Telegram assistant (2026-12-14). */
  aliases: string | null;
  /** What the part is for, in the team's own words. Not shown in lists; it exists so the assistant can answer "навіщо це" and tell near-identical sizes apart. */
  purpose: string | null;
  category: string | null;
  productGroup: string | null;
  family: string | null;
  type: string | null;
  kind: string | null;
  productLine: string | null;
  barcode: string | null;
  unitId: string;
  unitsPerPackage: DecimalString | null;
  cell: string | null;
  qty: DecimalString;
  minQty: DecimalString;
  localPriceExclVat: DecimalString | null;
  localPriceInclVat: DecimalString | null;
  germanPriceExclVat: DecimalString | null;
  germanPriceInclVat: DecimalString | null;
  sellPriceEur: DecimalString | null;
  /** Multi-currency module (2026-10-29) — covers local price fields / sellPriceEur only, not the german* fields (always EUR-denominated benchmarks). */
  currency: Currency;
  weightPerUnitKg: DecimalString | null;
  warrantyMonths: string | null;
  status: string | null;
  manufacturer: string | null;
  manufacturerCode: string | null;
  countryOfOrigin: string | null;
  priceListRef: string | null;
  note: string | null;
  defaultSupplierId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /**
   * Only present on query() list rows (products table) — every linked
   * supplier (new `ProductSupplier` rows), or a single synthetic
   * price-less entry from the legacy `defaultSupplierId` when a product
   * has zero rows in the new join table. See ProductsService#query.
   */
  resolvedSuppliers?: ResolvedProductSupplier[];
  /**
   * Only present on query() list rows — distinct count of specifications
   * (Assembly BOMs) this product appears in at least once, same scope as
   * ProductsService#getUsedInAssemblies below (2026-11-05 — "щоб такі речі
   * самому дивитися").
   */
  usedInAssembliesCount?: number;
}

export interface ResolvedProductSupplier {
  supplierId: string;
  price: DecimalString | null;
  isDefault: boolean;
}

/** Every optional field in CreateProductDto is `?:`, matching the backend exactly — qty is deliberately absent (it's stock-ledger-derived, never client-settable, see the Inventory module). */
export interface CreateProductInput {
  article: string;
  code?: string;
  name: string;
  description?: string;
  aliases?: string;
  purpose?: string;
  category?: string;
  productGroup?: string;
  family?: string;
  type?: string;
  kind?: string;
  productLine?: string;
  barcode?: string;
  unitId: string;
  unitsPerPackage?: number;
  cell?: string;
  minQty?: number;
  localPriceExclVat?: number;
  localPriceInclVat?: number;
  germanPriceExclVat?: number;
  germanPriceInclVat?: number;
  sellPriceEur?: number;
  currency?: Currency;
  weightPerUnitKg?: number;
  warrantyMonths?: string;
  status?: string;
  manufacturer?: string;
  manufacturerCode?: string;
  countryOfOrigin?: string;
  priceListRef?: string;
  note?: string;
  defaultSupplierId?: string;
}

export type UpdateProductInput = Partial<CreateProductInput>;

export interface QueryProductsInput {
  search?: string;
  category?: string;
  barcode?: string;
  supplierId?: string;
  includeDeleted?: boolean;
  limit?: number;
  offset?: number;
  /** "newest" surfaces just-created products (createdAt desc) instead of alphabetical order. */
  sort?: 'name' | 'newest';
}

export interface PaginatedProducts {
  items: Product[];
  total: number;
  limit: number;
  offset: number;
}

export function queryProducts(query: QueryProductsInput = {}): Promise<PaginatedProducts> {
  return apiClient.get<PaginatedProducts>('products', { query: query as Record<string, string | number | boolean> });
}

export function getProduct(id: string): Promise<Product> {
  return apiClient.get<Product>(`products/${id}`);
}

/** One row per specification (Assembly BOM) referencing this product — see ProductsService#getUsedInAssemblies. */
export interface ProductAssemblyUsage {
  assemblyId: string;
  article: string | null;
  name: string;
  qtyPerUnit: DecimalString;
}

export function getProductUsedInAssemblies(productId: string): Promise<ProductAssemblyUsage[]> {
  return apiClient.get<ProductAssemblyUsage[]>(`products/${productId}/used-in-assemblies`);
}

/**
 * Many products in one call by id — avoids an N-request fan-out resolving
 * productIds into names/photos for a list view (e.g. Stock Levels). POST,
 * not GET+query (2026-10-18 fix): a company with enough distinct products
 * made the old `?ids=a,b,c...` URL long enough (12KB+) to blow past Node's
 * default header-size limit, silently killing the request before it ever
 * reached the backend (real incident: Склад/Каталог showing blank
 * photo/name/article). A POST body has no comparable ceiling.
 */
export function getProductsByIds(ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return Promise.resolve([]);
  return apiClient.post<Product[]>('products/batch', { ids });
}

/** Same "one request, however many rows" shape as `getProductsByIds`, keyed by exact article instead — the "Деталі (3D)" tab's own catalog-resolution pass used to fire one `queryProducts` per distinct part and intermittently hit the global per-client rate limit (real, reported: "через раз то відкриває то ні"). */
export function getProductsByArticles(articles: string[]): Promise<Product[]> {
  if (articles.length === 0) return Promise.resolve([]);
  return apiClient.post<Product[]>('products/batch-by-article', { articles });
}

export function createProduct(dto: CreateProductInput): Promise<Product> {
  return apiClient.post<Product>('products', dto);
}

export function updateProduct(id: string, dto: UpdateProductInput): Promise<Product> {
  return apiClient.patch<Product>(`products/${id}`, dto);
}

/** Soft-delete (sets deletedAt) — matches the schema-wide convention, never a hard DELETE from the product's own history. */
export function deleteProduct(id: string): Promise<Product> {
  return apiClient.delete<Product>(`products/${id}`);
}

/**
 * One request for the whole selection — NOT `ids.map(deleteProduct)`. A
 * "select all, delete selected" action firing N parallel single-product
 * DELETE calls blew through the backend's per-client rate limit
 * (`app.module.ts`'s `ThrottlerModule`, 100 req/60s) in a real production
 * incident: only however many requests fit under whatever budget was left
 * actually went through, the rest silently 429'd, so most of a large
 * selection never got deleted. This is a single request regardless of
 * selection size.
 */
export function bulkDeleteProducts(ids: string[]): Promise<{ deletedCount: number }> {
  return apiClient.post<{ deletedCount: number }>('products/bulk-delete', { ids });
}

/** One linked supplier for a product, with its own optional price — the real many-to-many alongside Product.defaultSupplierId (see backend ProductSupplier's schema comment). */
export interface ProductSupplierLink {
  id: string;
  supplierId: string;
  supplierName: string;
  price: DecimalString | null;
  isDefault: boolean;
}

export interface SetProductSupplierInput {
  supplierId: string;
  price?: number;
  isDefault?: boolean;
}

export function getProductSuppliers(productId: string): Promise<ProductSupplierLink[]> {
  return apiClient.get<ProductSupplierLink[]>(`products/${productId}/suppliers`);
}

/** Replaces the full linked-supplier list for this product — no partial-update endpoint, same convention as setAssemblyComponents. */
export function setProductSuppliers(productId: string, suppliers: SetProductSupplierInput[]): Promise<ProductSupplierLink[]> {
  return apiClient.put<ProductSupplierLink[]>(`products/${productId}/suppliers`, { suppliers });
}

export interface ImportRowError {
  row: number;
  message: string;
}

export interface ImportProductsResult {
  created: number;
  updated: number;
  errors: ImportRowError[];
}

/**
 * Bulk import from an .xlsx file — a real multipart upload (`apiClient.postFile`),
 * NOT the R2 presigned-upload flow every other file in this app uses (see
 * `http.ts#postFile`'s header comment for why: this is a one-shot,
 * server-parsed data file, not a durable per-entity `FileAsset`).
 * Field-for-field response shape from `ProductsImportExportService.importProducts`
 * (backend/src/modules/catalog/import-export/): row numbers in `errors` are
 * 1-based and match what a user would see opening the file in Excel
 * (header = row 1).
 */
/**
 * `updateQuantities` defaults to false — see the backend controller's own
 * header comment for the real incident this guards against (a plain
 * re-import of an unmodified export silently posted stock ADJUST
 * movements from every row's now-stale "Кількість" column). Only check
 * this when you actually mean for the file's quantity column to overwrite
 * current stock.
 */
export function importProducts(file: File, updateQuantities = false): Promise<ImportProductsResult> {
  return apiClient.postFile<ImportProductsResult>(`products/import?updateQuantities=${updateQuantities}`, file);
}

/**
 * Exports the full catalog as a real .xlsx workbook (`apiClient.getBlob`,
 * not JSON). Price columns come back blank unless the caller's role has
 * `reports:valuation` — enforced server-side
 * (`ProductsImportExportService.exportProducts`'s own header comment), not
 * duplicated here.
 */
export function exportProducts(): Promise<Blob> {
  return apiClient.getBlob('products/export');
}

export interface GermanPriceMatch {
  article: string;
  productId: string;
  productName: string;
  recognizedPrice: number;
  currentPrice: number | null;
  diff: number | null;
}
export interface GermanPriceUnmatched {
  article: string;
  recognizedPrice: number;
}
export interface GermanPriceAmbiguous {
  article: string;
  prices: number[];
}
export interface GermanPricePreviewResult {
  matched: GermanPriceMatch[];
  unmatched: GermanPriceUnmatched[];
  ambiguous: GermanPriceAmbiguous[];
}

/**
 * "нам потрібно не оновлювати наші ціни а поруч з нашими писати ці ціни"
 * (2026-10-10): recognizes article+price rows from a supplier .pdf/.xlsx
 * (Stuertz-shaped documents — see backend's GermanPriceImportService
 * header comment) and previews them against `Product.germanPriceExclVat`
 * — read-only, no writes yet. Same `postFile` multipart shape as
 * `importProducts` above.
 */
export function previewGermanPriceImport(file: File): Promise<GermanPricePreviewResult> {
  return apiClient.postFile<GermanPricePreviewResult>('products/german-price-import/preview', file);
}

/** Writes the user-confirmed subset of a prior `previewGermanPriceImport()` result into `Product.germanPriceExclVat`. `errors` is normally empty — each row already matched a real product during preview, so a failure here means that product was deleted in the meantime. */
export function applyGermanPriceImport(
  updates: { productId: string; price: number }[],
): Promise<{ updated: number; errors: { productId: string; message: string }[] }> {
  return apiClient.post('products/german-price-import/apply', { updates });
}

/**
 * Історія німецьких цін товару (2026-12-13). One row per real change of
 * one field — see backend ProductPriceHistoryService for why only the
 * two German benchmarks are tracked.
 */
export type ProductPriceField = 'GERMAN_EXCL_VAT' | 'GERMAN_INCL_VAT';
export type ProductPriceChangeSource = 'MANUAL' | 'IMPORT';

export interface ProductPriceChange {
  id: string;
  field: ProductPriceField;
  /** `null` = there was no price before this — a first entry, not a zero. */
  oldValue: number | null;
  /** `null` = the price was cleared. */
  newValue: number | null;
  source: ProductPriceChangeSource;
  changedAt: string;
  changedBy: { id: string; fullName: string } | null;
}

export function getProductPriceHistory(productId: string) {
  return apiClient.get<ProductPriceChange[]>(`products/${productId}/price-history`);
}
