import { apiClient } from './http';

/**
 * Typed wrappers for backend/src/modules/ai/ (AiController, path `ai`).
 * Field shapes copied verbatim from ai/dto/*.ts and schema.prisma's
 * PendingAiAction/CompanyAiSettings/AiUsageLog models.
 *
 * Three distinct entry points, all real business logic ported from
 * Gemini.gs/AI_FullAssistant.gs (confirmed by reading ai.service.ts, not
 * guessed):
 *  - askHelp: instruction-only "Довідник" — zero live-data access, cannot
 *    hallucinate real numbers. No history/attachments.
 *  - askAboutCustomerOrder: narrowly-scoped single-turn Q&A over one
 *    specific customer order's real data. No history/attachments either.
 *  - askFullAssistant: the function-calling assistant. Carries conversation
 *    context forward via the *previous response's own* `history` field
 *    (an opaque JSON string, echoed back as `historyJson` on the next
 *    call) — the frontend must store and resend this string verbatim, not
 *    reconstruct it. Can return either a plain `answer`, or an `answer`
 *    plus a `pendingConfirmation` block when the model proposed a
 *    `critical`-flagged tool call (currently only `adjustProductStock`
 *    exists). A pendingConfirmation is NEVER executed automatically —
 *    it must be explicitly confirmed via `confirmAiAction` or dismissed via
 *    `cancelAiAction`, both keyed by the durable `PendingAiAction.id`
 *    (survives page refresh / API pod restart, confirmed from
 *    ai-actions.service.ts's header comment — this is not a client-only
 *    confirmation token).
 *
 * `recognizeInvoice` deliberately does NOT reuse the FilesModule's
 * presign-PUT-confirm upload flow (`lib/api-client/files.ts`) — the backend
 * wants the raw base64 image inline in the request body for a direct
 * multimodal model call, and never persists the image as a `FileAsset` at
 * all. So the invoice-upload page reads the file client-side via
 * `FileReader` into a base64 string itself, rather than using
 * `FileUploadField`.
 *
 * Permission notes (server-enforced only, no client-side gating — same
 * convention as every other module's permission quirks): every ask-…
 * action/settings-read endpoint requires `ai:use`, and so does
 * `recognize-invoice` (previously required `purchase-orders:manage`, which
 * only the default Admin role had — inconsistent with every other AI
 * endpoint, fixed); `confirm-action` specifically requires the separate
 * `ai:use-critical-actions` permission (not just `ai:use` — a user can chat
 * with the assistant and see a proposed critical action without being
 * allowed to confirm it); `GET/PUT settings` requires `ai:settings-manage`.
 */

export interface AskAnswer {
  answer: string;
}

export function askHelp(question: string): Promise<AskAnswer> {
  return apiClient.post<AskAnswer>('ai/ask-help', { question });
}

export function askAboutCustomerOrder(customerOrderId: string, question: string): Promise<AskAnswer> {
  return apiClient.post<AskAnswer>('ai/ask-about-customer-order', { customerOrderId, question });
}

export interface AskFullAssistantInput {
  question: string;
  historyJson?: string;
  fileBase64?: string;
  fileMimeType?: string;
}

export interface PendingConfirmation {
  pendingActionId: string;
  action: string;
  args: Record<string, unknown>;
  description: string;
}

export interface AskFullAssistantResult {
  answer: string;
  history: string;
  pendingConfirmation?: PendingConfirmation;
}

export function askFullAssistant(dto: AskFullAssistantInput): Promise<AskFullAssistantResult> {
  return apiClient.post<AskFullAssistantResult>('ai/ask-full-assistant', dto);
}

/**
 * Result shape is whatever the confirmed tool's `execute()` returns — the
 * only critical tool today (`adjustProductStock`) returns
 * `{movement, message}`, but this is a generic per-tool contract, not a
 * fixed DTO (confirmed from ai-actions.service.ts#confirmAction, which
 * returns `tool.execute(...)`'s result verbatim). Typed loosely on purpose.
 */
export interface ConfirmAiActionResult {
  message?: string;
  [key: string]: unknown;
}

export function confirmAiAction(pendingActionId: string): Promise<ConfirmAiActionResult> {
  return apiClient.post<ConfirmAiActionResult>('ai/confirm-action', { pendingActionId });
}

export type PendingAiActionStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED';

export interface PendingAiAction {
  id: string;
  companyId: string;
  userId: string;
  actionKey: string;
  args: Record<string, unknown>;
  description: string;
  status: PendingAiActionStatus;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
}

export function cancelAiAction(pendingActionId: string): Promise<PendingAiAction> {
  return apiClient.post<PendingAiAction>('ai/cancel-action', { pendingActionId });
}

export interface InvoiceRecognitionLine {
  rawName: string;
  qty: number;
  matched: boolean;
  article: string;
  matchedName: string;
  productId?: string;
}

export function recognizeInvoice(base64Image: string, mimeType: string): Promise<InvoiceRecognitionLine[]> {
  return apiClient.post<InvoiceRecognitionLine[]>('ai/recognize-invoice', { base64Image, mimeType });
}

/**
 * "Креслення → специфікація" (2026-10-31) — one draft BOM line, shared by
 * BOTH extraction sources: a PDF/scanned drawing read by Gemini vision
 * (`extractBomFromDrawing` below) and a STEP file's own assembly-tree
 * structure (`extractComponentsFromStep`, lib/api-client/bom.ts — no AI,
 * exact counts from the CAD data itself). The review screen renders this
 * one shape regardless of which path produced it.
 */
export interface MatchedBomLine {
  rawName: string;
  qty: number;
  /** Free text — a drawing's own annotation (PDF path) or a geometry-computed bounding box labeled "за геометрією" (STEP path). Never a structured field — Product has no dimension columns. */
  dimensions: string | null;
  matched: boolean;
  article: string;
  matchedName: string;
  productId: string;
  /** Розкрій (2026-10-31): structured bounding-box numbers, STEP path only — null for the PDF/AI path. Lets the review page prefill cutLengthCm/cutWidthCm when the matched/created product has a ProductCuttingSpec. */
  lengthCm: number | null;
  widthCm: number | null;
  /** Irregular-shape nesting (2026-11-01): the part's real contour, STEP path only — null for the PDF/AI path, or a curved/non-flat STEP part with no clean planar face. Saved verbatim into AssemblyComponent.cutShapePolygon when present. */
  shapePolygon: { outerCm: [number, number][]; holesCm: [number, number][][] } | null;
}

export interface BomExtractionResult {
  sourceFileAssetId: string;
  lines: MatchedBomLine[];
}

/**
 * Unlike `recognizeInvoice`, takes an already-uploaded `fileAssetId`
 * (`uploadFile` from lib/api-client/files.ts, domain `ASSEMBLY_DRAWING`) —
 * NOT inline base64 — the backend fetches the bytes itself server-side.
 * See AiService#extractBomFromDrawing's header comment: inline base64 in
 * the JSON body silently hits Express's default 100KB limit, nowhere near
 * big enough for a real drawing PDF.
 */
export function extractBomFromDrawing(fileAssetId: string): Promise<BomExtractionResult> {
  return apiClient.post<BomExtractionResult>('ai/extract-bom-from-drawing', { fileAssetId });
}

/** 2026-09-06, 'claude' added 2026-12-07: choice of AI vendor — only 'gemini' has a platform-provided fallback key; 'deepseek' and 'claude' always need the company's own key (AiSettingsService#getEffectiveApiKey). */
export type AiProviderName = 'gemini' | 'deepseek' | 'claude';

/** Never carries the actual key — `hasCustomApiKey` is the only signal, matching the backend's own never-return-the-key contract. */
export interface CompanyAiSettings {
  companyId: string;
  provider: AiProviderName;
  hasCustomApiKey: boolean;
  monthlyUsageQuota: number | null;
  /** "Who we are / what we make" (2026-09-06) — prepended to every AI prompt. '' when unset. */
  contextText: string;
}

export interface UpdateCompanyAiSettingsInput {
  provider?: AiProviderName;
  /** Pass an empty string to clear a previously-set key and fall back to the platform key (Gemini only — DeepSeek has none). */
  apiKey?: string;
  monthlyUsageQuota?: number;
  /** Pass an empty string to clear it. */
  contextText?: string;
}

export function getAiSettings(): Promise<CompanyAiSettings> {
  return apiClient.get<CompanyAiSettings>('ai/settings');
}

export function updateAiSettings(dto: UpdateCompanyAiSettingsInput): Promise<CompanyAiSettings> {
  return apiClient.put<CompanyAiSettings>('ai/settings', dto);
}

/**
 * Generic batch text translation (2026-10-29) — the same engine the
 * Quotations language switcher uses (translateQuotation in this same
 * file), reusable by any print/document view that needs to show its
 * content in a language other than the user's own UI locale (e.g.
 * Supplier Requests — see SupplierRequestsPrint's own header comment).
 * `documentKind` is a short Ukrainian noun phrase naming what the text IS
 * ("заявки постачальнику (назви й описи товарних позицій)") — frames the
 * AI prompt's register; omit to fall back to the backend's
 * Quotations-flavored default.
 */
export function translateJson(
  fields: Record<string, string | null>,
  targetLocale: string,
  documentKind?: string,
  usageFeature?: string,
): Promise<Record<string, string | null>> {
  return apiClient.post<Record<string, string | null>>('ai/translate-json', { fields, targetLocale, documentKind, usageFeature });
}
