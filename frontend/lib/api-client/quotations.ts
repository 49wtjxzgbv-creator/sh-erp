import { apiClient } from './http';
import type { DecimalString } from './decimal';
import type { Customer } from './customers';
import { locales, type Locale } from '@/lib/i18n-locales';

/**
 * Typed wrappers for backend/src/modules/quotations/ (QuotationsController,
 * QuotationTemplatesController). Field shapes copied verbatim from
 * dto/quotation.dto.ts, dto/quotation-template.dto.ts, and schema.prisma's
 * Quotation/QuotationVersion/QuotationVersionItem/QuotationTemplate models.
 *
 * Money/percent/qty fields are DecimalString (see decimal.ts) on every
 * QuotationVersionItem, same as everywhere else Prisma Decimal columns
 * cross the wire. `costSnapshot`/`basePriceSnapshot`/`pricingPercent` come
 * back `null` for a role without `quotations:view-margin` — see
 * QuotationsService#findOne's own comment; the UI must treat `null` there
 * as "hidden", not "zero".
 */

export type QuotationStatus = 'DRAFT' | 'SENT' | 'VIEWED' | 'ACCEPTED' | 'REJECTED';
export type QuotationItemKind = 'ASSEMBLY' | 'PRODUCT' | 'SERVICE' | 'DELIVERY' | 'INSTALLATION' | 'CUSTOM';
export type PricingSource =
  | 'BASE_PRICE'
  | 'MARKUP_PERCENT'
  | 'COST_PLUS_MARGIN'
  | 'LABOR_MARKUP_PERCENT'
  | 'LABOR_COST_PLUS_MARGIN'
  | 'CUSTOM'
  | 'GERMAN_PRICE_INCL_VAT'
  | 'GERMAN_PRICE';
/** Same 4-locale set as the app's own next-intl config (lib/i18n-locales.ts) — see quotation-renderer.service.ts's QUOTATION_LOCALES. */
export type QuotationLocale = Locale;
export const QUOTATION_LOCALES: readonly QuotationLocale[] = locales;

export interface QuotationVersionItem {
  id: string;
  companyId: string;
  quotationVersionId: string;
  sortOrder: number;
  kind: QuotationItemKind;
  assemblyId: string | null;
  productId: string | null;
  nameSnapshot: string;
  descriptionSnapshot: string | null;
  quantity: DecimalString;
  unit: string;
  pricingSource: PricingSource;
  /** null when hidden (no quotations:view-margin) OR genuinely not applicable to this pricing method. */
  costSnapshot: DecimalString | null;
  basePriceSnapshot: DecimalString | null;
  pricingPercent: DecimalString | null;
  /** GERMAN_PRICE only — optional fixed €-amount markup on top of germanPrice, wins over pricingPercent when both set. Same hide-for-non-view-margin treatment as pricingPercent/costSnapshot/basePriceSnapshot above. */
  germanPriceMarkupAmount: DecimalString | null;
  unitPrice: DecimalString;
  currency: string;
  discountPercent: DecimalString;
  discountAmount: DecimalString;
  subtotal: DecimalString;
  total: DecimalString;
  belowCostApproved: boolean;
  belowCostApprovedById: string | null;
}

export interface QuotationTemplateSnapshot {
  accentColor: string | null;
  printLogoFileId: string | null;
  headerText: string | null;
  footerText: string | null;
  visibleBlocks: Record<string, boolean>;
}

export interface QuotationVersion {
  id: string;
  companyId: string;
  quotationId: string;
  versionNumber: number;
  sentAt: string | null;
  viewedAt: string | null;
  acceptedAt: string | null;
  rejectedAt: string | null;
  validUntil: string | null;
  currency: string;
  /** Language switcher (2026-09-06) — the language this version's free text and rendered PDF are in. Defaults to 'uk' on versions created before this field existed. */
  locale: QuotationLocale;
  paymentTerms: string | null;
  deliveryTerms: string | null;
  installationTerms: string | null;
  notes: string | null;
  /** Free-text override for the header's company-details block (under the logo) — wins over both the template's own companyDetailsText and the Settings → "Реквізити компанії" fallback. */
  companyDetailsOverride: string | null;
  /** "додай можливість робити КП по німецьких цінах з ПДВ" (2026-10-15) — manually entered, used only to split a VAT amount out of GERMAN_PRICE_INCL_VAT items for the printed totals. Null = not set, VAT line omitted even if such items exist. */
  vatRatePercent: DecimalString | null;
  subtotal: DecimalString;
  discountAmount: DecimalString;
  total: DecimalString;
  templateId: string | null;
  templateSnapshot: QuotationTemplateSnapshot | null;
  companySnapshot: { name: string; companyDetailsText: string | null } | null;
  pdfFileId: string | null;
  createdById: string;
  createdAt: string;
  /** Present on Quotation.currentVersion/versionHistory (findOne, and every action that re-returns the full quotation via findOne — create/saveItems/send/etc.). Absent on the bare updateQuotationTerms() response, which returns the raw QuotationVersion row only — re-fetch via useQuotation() for the item list. */
  items?: QuotationVersionItem[];
}

export interface Quotation {
  id: string;
  companyId: string;
  number: string;
  customerId: string;
  status: QuotationStatus;
  duplicatedFromId: string | null;
  convertedCustomerOrderId: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  /** Staff-only note — never rendered on the printed/customer-facing document, editable inline from the quotations list. */
  internalNote: string | null;
  /** Present on findOne only. */
  customer?: Customer;
  currentVersion?: QuotationVersion;
  versionHistory?: QuotationVersion[];
}

export interface QuotationListItem {
  id: string;
  number: string;
  status: QuotationStatus;
  customerId: string;
  customerName: string;
  createdById: string;
  createdAt: string;
  total: number;
  currency: string;
  validUntil: string | null;
  /** Computed, never persisted — true only for a SENT/VIEWED quotation whose validUntil has passed (QuotationsService#isExpired). */
  isExpired: boolean;
  /** Staff-only note — never rendered on the printed/customer-facing document, editable inline from the quotations list. */
  internalNote: string | null;
}

export interface CreateQuotationInput {
  customerId: string;
  validUntil?: string;
  currency?: string;
  paymentTerms?: string;
  deliveryTerms?: string;
  installationTerms?: string;
  notes?: string;
  companyDetailsOverride?: string;
  templateId?: string;
  vatRatePercent?: number;
}

/** `companyDetailsOverride: null` clears the override back to the computed company-details text; an omitted key leaves it untouched. */
export type UpdateQuotationVersionInput = Partial<Omit<CreateQuotationInput, 'companyDetailsOverride'>> & { companyDetailsOverride?: string | null };

export interface QuotationItemInput {
  kind: QuotationItemKind;
  assemblyId?: string;
  productId?: string;
  nameSnapshot?: string;
  descriptionSnapshot?: string;
  quantity: number;
  unit?: string;
  pricingSource: PricingSource;
  pricingPercent?: number;
  /** GERMAN_PRICE only — optional fixed €-amount markup on top of germanPrice, wins over pricingPercent when both set. */
  germanPriceMarkupAmount?: number;
  customUnitPrice?: number;
  discountPercent?: number;
  discountAmountOverride?: number;
}

export interface QueryQuotationsInput {
  status?: QuotationStatus;
  customerId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface PaginatedQuotations {
  items: QuotationListItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface ConvertToOrderResult {
  customerOrderId: string;
  /** Non-fatal — a skipped (deleted) Assembly line, or a non-ASSEMBLY line folded into deliveryCost/otherCost. Never means the conversion failed. */
  warnings: string[];
}

export function queryQuotations(query: QueryQuotationsInput = {}): Promise<PaginatedQuotations> {
  return apiClient.get<PaginatedQuotations>('quotations', { query: query as Record<string, string | number> });
}
export function getQuotation(id: string): Promise<Quotation> {
  return apiClient.get<Quotation>(`quotations/${id}`);
}
export function createQuotation(dto: CreateQuotationInput): Promise<Quotation> {
  return apiClient.post<Quotation>('quotations', dto);
}
export function updateQuotationTerms(id: string, dto: UpdateQuotationVersionInput): Promise<QuotationVersion> {
  return apiClient.patch<QuotationVersion>(`quotations/${id}/terms`, dto);
}
/** Changes the quotation's own document number — e.g. to append a suffix or match an external numbering scheme. Lives on the Quotation row itself, so unlike updateQuotationTerms this works even once the current version is locked (sent). */
export function updateQuotationNumber(id: string, number: string): Promise<Quotation> {
  return apiClient.patch<Quotation>(`quotations/${id}/number`, { number });
}
/** Sets/clears a staff-only internal note — never shown on the printed/customer-facing document. `null` clears it. */
export function updateQuotationInternalNote(id: string, internalNote: string | null): Promise<Quotation> {
  return apiClient.patch<Quotation>(`quotations/${id}/internal-note`, { internalNote });
}
export function saveQuotationItems(id: string, items: QuotationItemInput[]): Promise<Quotation> {
  return apiClient.patch<Quotation>(`quotations/${id}/items`, { items });
}
export function approveBelowCost(id: string, itemId: string): Promise<QuotationVersionItem> {
  return apiClient.post<QuotationVersionItem>(`quotations/${id}/items/${itemId}/approve-below-cost`);
}
export function sendQuotation(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/send`);
}
export function createNewQuotationVersion(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/new-version`);
}
export function translateQuotation(id: string, locale: QuotationLocale): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/translate`, { locale });
}
export function duplicateQuotation(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/duplicate`);
}
export function deleteQuotation(id: string): Promise<Quotation> {
  return apiClient.delete<Quotation>(`quotations/${id}`);
}
export function markQuotationViewed(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/view`);
}
export function acceptQuotation(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/accept`);
}
export function rejectQuotation(id: string): Promise<Quotation> {
  return apiClient.post<Quotation>(`quotations/${id}/reject`);
}
export function convertQuotationToOrder(id: string): Promise<ConvertToOrderResult> {
  return apiClient.post<ConvertToOrderResult>(`quotations/${id}/convert-to-order`);
}
/** §8: same renderer as the stored PDF — always reflects the CURRENT version's saved state, DRAFT or locked. */
export function getQuotationPreviewHtml(id: string): Promise<{ html: string }> {
  return apiClient.get<{ html: string }>(`quotations/${id}/preview`);
}
/** Same renderer, pointed at a specific (not necessarily current) version — for viewing a past entry in "Історія версій" exactly as it was/would have been sent. */
export function getQuotationVersionPreviewHtml(id: string, versionId: string): Promise<{ html: string }> {
  return apiClient.get<{ html: string }>(`quotations/${id}/versions/${versionId}/preview`);
}

/**
 * "версії пропозицій не тільки перегляд версій а й друк" (2026-12-01) —
 * resolves any version to a printable file: a SENT version's own stored PDF
 * (the literal file the customer got, never re-rendered), or a freshly
 * rendered one for a still-editable draft. Returns a FileAsset id to be
 * turned into a URL via `getFileDownloadUrl`.
 */
export function ensureQuotationVersionPdf(id: string, versionId: string): Promise<{ fileAssetId: string }> {
  return apiClient.post<{ fileAssetId: string }>(`quotations/${id}/versions/${versionId}/pdf`, {});
}

export interface QuotationTemplate {
  id: string;
  companyId: string;
  name: string;
  isDefault: boolean;
  accentColor: string | null;
  printLogoFileId: string | null;
  companyDetailsText: string | null;
  headerText: string | null;
  footerText: string | null;
  visibleBlocks: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface CreateQuotationTemplateInput {
  name: string;
  isDefault?: boolean;
  accentColor?: string;
  printLogoFileId?: string;
  companyDetailsText?: string;
  headerText?: string;
  footerText?: string;
  visibleBlocks?: Record<string, boolean>;
}

export type UpdateQuotationTemplateInput = Partial<CreateQuotationTemplateInput>;

export function queryQuotationTemplates(): Promise<QuotationTemplate[]> {
  return apiClient.get<QuotationTemplate[]>('quotation-templates');
}
export function getQuotationTemplate(id: string): Promise<QuotationTemplate> {
  return apiClient.get<QuotationTemplate>(`quotation-templates/${id}`);
}
export function createQuotationTemplate(dto: CreateQuotationTemplateInput): Promise<QuotationTemplate> {
  return apiClient.post<QuotationTemplate>('quotation-templates', dto);
}
export function updateQuotationTemplate(id: string, dto: UpdateQuotationTemplateInput): Promise<QuotationTemplate> {
  return apiClient.patch<QuotationTemplate>(`quotation-templates/${id}`, dto);
}
export function deleteQuotationTemplate(id: string): Promise<QuotationTemplate> {
  return apiClient.delete<QuotationTemplate>(`quotation-templates/${id}`);
}
