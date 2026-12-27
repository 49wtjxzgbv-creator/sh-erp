'use client';

import { ApiError, type ApiErrorBody } from '@/lib/api-client/types';
import { getTelegramWebApp } from './telegram-webapp';

/**
 * Base URL for the Mini App's own backend API (2026-11-10) — a SEPARATE
 * process/port from the main ERP API (`NEXT_PUBLIC_API_BASE_URL`), see
 * `backend/src/modules/sourcing-bot/main.ts`'s header comment. In
 * production this is `https://<app-domain>/sourcing-app-api` (Nginx
 * strips that prefix and forwards to the sourcing-bot process's own
 * `:3003`, see `ops/nginx/app.conf.template`); in local dev it points
 * straight at that port.
 */
const SOURCING_APP_API_BASE_URL = process.env.NEXT_PUBLIC_SOURCING_APP_API_URL ?? 'http://localhost:3003';

/**
 * No JWT/cookie here — identity comes from Telegram's own `initData`
 * (`TelegramWebAppAuthGuard` on the backend), re-sent fresh on every call
 * since Telegram re-signs it per session, not something this client caches
 * itself.
 */
class SourcingAppClient {
  private async request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> {
    const url = new URL(`api/v1/sourcing-app/${path.replace(/^\//, '')}`, SOURCING_APP_API_BASE_URL.replace(/\/?$/, '/'));
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, value);
      }
    }

    const webApp = getTelegramWebApp();
    const initData = webApp?.initData ?? '';
    const res = await fetch(url.toString(), {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Init-Data': initData,
        // "хто коли і де користується веб додатком" (2026-11-28) — which
        // Telegram client this is (ios/android/tdesktop/…), recorded by the
        // backend's own SourcingAppAccessLogInterceptor. Omitted entirely
        // rather than sent as a placeholder when the SDK isn't up yet, so
        // the log stores a real null instead of a fake "unknown".
        ...(webApp?.platform ? { 'X-Telegram-Platform': webApp.platform } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    const data = text ? JSON.parse(text) : undefined;

    if (!res.ok) throw new ApiError(res.status, data as ApiErrorBody, res.statusText);
    return data as T;
  }

  get<T>(path: string, query?: Record<string, string | undefined>): Promise<T> {
    return this.request<T>('GET', path, undefined, query);
  }

  patch<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('PATCH', path, body);
  }

  post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
  }
}

export const sourcingAppClient = new SourcingAppClient();

export interface PriceEntry {
  field: string;
  icon: string;
  label: string;
  value: number;
}

export interface SourcingCategorySummary {
  id: string;
  code: string;
  name: string;
  productCount: number;
}

export interface ProductRow {
  id: string;
  article: string;
  name: string;
  /** Stored Ukrainian rendering of `name` (2026-12-08) — present on the row itself, so a list shows it with no translate request and search matches it too. Null until the backfill has covered this product. */
  nameUk: string | null;
  photoUrl: string | null;
  prices: PriceEntry[];
  supplierCount: number;
  /** "до кожного товару ще додати вагу" (2026-11-11) — Product.weightPerUnitKg, in kg. */
  /** "щоб також писало у кожній деталі кількість яка є на складі" (2026-12-11) — Product.qty, the total across every warehouse. Always a number: 0 means "немає", which is worth saying out loud. */
  stockQty: number;
  /** The company's own unit for that quantity ("шт", "кг", "м"). Free text per company — shown verbatim. */
  unit: string | null;
  weightKg: number | null;
  /** "бажано щоб ще писало кількість деталей яка входить до цього виробу" (2026-11-25) — how many of this part go into ONE unit of the виріб/Assembly being browsed. Only set when the list IS an assembly's own parts list (useAssemblyProducts) — null for category-browse/search rows. */
  qtyInAssembly: number | null;
}

/** "пошук товарів не по категоріям а по виробах" (2026-11-10) — a виріб/специфікація (Assembly), browsed by its real BOM components instead of a sourcing category. */
export interface AssemblySummary {
  id: string;
  name: string;
  article: string | null;
  componentCount: number;
  photoUrl: string | null;
}

/** The parts-list screen's own richer header fetch (`useAssembly`, 2026-11-25) — same fields as `AssemblySummary` plus a 3D model URL, which the list view never needs (no per-row "🧊 3D" badge — see AssemblyCard). */
export interface AssemblyDetail extends AssemblySummary {
  modelUrl: string | null;
  /** The AR-specific variant of the same file (2026-12-09 — "поставити виріб у цеху в натуральну величину"): de-instanced, because model-viewer's USDZ exporter drops every repeated part of an instanced GLB. Null only when the виріб has no model at all. */
  arModelUrl: string | null;
}

export interface ProductListResponse {
  items: ProductRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface RealSupplierPrice {
  id: string;
  name: string;
  ourPrice: number | null;
  supplierOfferedPrice: number | null;
  /** "правка ціни щоб було тільки через підтвердження в основній erp" (2026-11-10) — null unless there's already a PENDING proposal awaiting review. */
  pendingProposal: { proposedPriceEur: number; note: string | null } | null;
}

export type OutreachStatus = 'NOT_CONTACTED' | 'CONTACTED' | 'AWAITING_RESPONSE' | 'RESPONDED' | 'QUOTE_RECEIVED' | 'REJECTED' | 'WON';

export interface CandidateSupplier {
  id: string;
  name: string;
  region: string | null;
  location: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  whatTheyDo: string | null;
  status: OutreachStatus;
  statusLabel: string;
  category?: { id: string; name: string };
  lastNote?: string | null;
  quotedPriceEur?: number | null;
  quotedPriceNote?: string | null;
}

export interface ProductDetail {
  id: string;
  article: string;
  name: string;
  /** Every uploaded photo, newest first — not just one (2026-11-10 — "перегляд фото товарів"), for a tap-to-zoom gallery. */
  photoUrls: string[];
  /** Presigned .glb URL if this product has a usable 3D model among its PRODUCT_DOCUMENT files (2026-11-10 — "і 3д") — null when none exists. */
  modelUrl: string | null;
  /** The AR-specific variant of that same file — see AssemblyDetail.arModelUrl. */
  arModelUrl: string | null;
  /** PDF/DXF files among this product's PRODUCT_DOCUMENT files (2026-11-10 — "щоб у картку товару підтягувався пдф файл і dxf якщо вони є"), excluding whichever file `modelUrl` itself came from. */
  documents: Array<{ id: string; name: string; url: string }>;
  prices: PriceEntry[];
  category: { id: string; name: string; rfqTemplate: string } | null;
  realSuppliers: RealSupplierPrice[];
  candidateSuppliers: CandidateSupplier[];
  /** "до якого виробу специфікації він належить" (2026-11-10) — every виріб (Assembly) this product is a direct BOM component of. */
  usedInAssemblies: Array<{ id: string; name: string; article: string | null; photoUrl: string | null }>;
  /** "нотатки до товару/постачальника... видимий усій команді" (2026-11-10) — a single team-shared note, null when none set. */
  note: string | null;
  /** "до кожного товару ще додати вагу" (2026-11-11) — Product.weightPerUnitKg, in kg. */
  weightKg: number | null;
  /** Total on the shelf across every warehouse (2026-12-11). */
  stockQty: number;
  /** How much of that is already held for an order — a full shelf that is entirely reserved is not stock anyone can take. */
  reservedQty: number;
  /** The company's own unit ("шт", "кг", "м"), shown verbatim. */
  unit: string | null;
}

export interface RealSupplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  note: string | null;
  products: Array<{
    id: string;
    article: string;
    name: string;
    photoUrl: string | null;
    ourPrice: number | null;
    supplierOfferedPrice: number | null;
    /** "правка ціни щоб було тільки через підтвердження в основній erp" (2026-11-11) — same per-(supplier,product) pending-proposal shape ProductDetail's own realSuppliers already carry, now also on the supplier-centric view. */
    pendingProposal: { proposedPriceEur: number; note: string | null } | null;
  }>;
}

/** "у списку постачальників наших теж має бути пагінація" (2026-11-11) — getSuppliers paginates by supplier, same shape ProductListResponse already uses. */
export interface SupplierListResponse {
  items: RealSupplier[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface StatusOverview {
  counts: Record<OutreachStatus, number>;
  items: Array<{ id: string; name: string; categoryName: string; status: OutreachStatus; statusLabel: string }>;
}

export interface UpdateOutreachInput {
  status?: OutreachStatus;
  note?: string;
  quotedPriceEur?: number;
  quotedPriceNote?: string;
}

/** "має бути можливість додавати можливих постачальників" (2026-11-10) — form equivalent of the bot's own admin-only add-candidate flow. */
export interface CreateCandidateInput {
  categoryId: string;
  name: string;
  region?: string;
  location?: string;
  phone?: string;
  email?: string;
  website?: string;
  whatTheyDo?: string;
  /** Client-side only — `useCreateCandidate` strips this before posting; it exists purely so that hook's own `onSuccess` knows which product's cache to invalidate when this candidate was added from a product card (2026-11-11). Never sent to the backend. */
  productId?: string;
}

/**
 * "сформувати листа ... запит на співпрацю з проханням прорахувати деталі"
 * (2026-11-11) — AI-generated greeting + RFQ text, plus a PDF (table +
 * each qualifying product's own merged drawing) of every product in the
 * candidate's own category that has one. `pdfUrl` is a real presigned R2
 * URL (2026-11-11 follow-up — "неможливо скачати": a client-only `blob:`
 * URL built from base64 turned out undownloadable inside Telegram's own
 * WebView), not inline base64 — same shape every other document link in
 * this Mini App already uses.
 */
export interface OutreachLetter {
  text: string;
  pdfUrl: string;
  pdfFilename: string;
  productCount: number;
  candidateEmail: string | null;
  candidatePhone: string | null;
}

/** "ALL" sentinel categoryId (2026-11-10 — "категорія всі, щоб просто гортати всі товари") — must match the backend's ALL_CATEGORIES_ID exactly. */
export const ALL_CATEGORIES_ID = 'all';

/**
 * "вший себе у вебзастосунок" (2026-12-07) — one answer from the in-app
 * assistant. `usedTools` is what the backend actually looked up to produce
 * it, shown under the answer so an answer is auditable instead of asking
 * for blind trust.
 */
export interface AssistantReply {
  answer: string;
  usedTools: string[];
  /**
   * Drawings, photos and models the answer refers to (2026-12-15).
   *
   * Carried beside the text rather than linked inside it: these are
   * presigned URLs, which are long enough to crowd the model's context
   * and fragile enough that a model "tidying one up" yields a link that
   * looks right and 404s. The backend lifts them out of the tool result
   * so the model never handles one.
   *
   * Optional on the wire — a bot deployed before this field existed
   * simply omits it, and the chat renders the answer with no attachments
   * rather than crashing on `undefined.length`.
   */
  files?: AssistantFile[];
}

export interface AssistantFile {
  name: string;
  /** "фото", "креслення PDF", "3D-модель" — already in the words a person would use. */
  kind: string;
  url: string;
}

/**
 * One row of the «Замовлення» tab (2026-12-15).
 *
 * `shipped` distinguishes a date that HAPPENED from one that is merely
 * planned — on the live book the two disagree where both exist, so a
 * screen showing only the number would quietly turn a plan into a fact.
 */
export interface SourcingOrderRow {
  id: string;
  number: string;
  client: string;
  status: string;
  priority: string;
  salePrice: number | null;
  shipDate: string | null;
  shipped: boolean;
  /** null when the order has no lines — not 0, which would read as "nothing done yet". */
  percentComplete: number | null;
  itemCount: number;
}

/**
 * An order's own screen: the SAME summary the list row carries, plus its
 * lines (2026-12-16 — "коли відкриваємо замовлення щоб було зрозуміло що
 * ці вироби входять до замовлення").
 *
 * Extends rather than repeats, so the card at the top of this screen is
 * literally the card that was tapped to reach it — one shape, one
 * component, nothing to drift.
 */
export interface SourcingOrderDetail extends SourcingOrderRow {
  items: SourcingOrderItem[];
}

export interface SourcingOrderItem {
  id: string;
  /** The assembly this line is for — what the «виріб» screen the row opens is keyed by. */
  assemblyId: string;
  article: string | null;
  name: string;
  qty: number;
  photoUrl: string | null;
  componentCount: number;
}

// ---------------------------------------------------------------------
// Stock at cost (2026-12-19) — "собівартість складу з списком".
// ---------------------------------------------------------------------

export interface StockCostItem {
  productId: string;
  article: string;
  name: string;
  unit: string | null;
  photoUrl: string | null;
  qty: number;
  unitCost: number;
  cost: number;
  /** No price on the product — listed and flagged, never counted as free. */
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

/** What came back after the printed sheet was handed to Telegram. */
export interface StockCostPdfResult {
  sent: boolean;
  filename: string;
  groupCount: number;
  itemCount: number;
  totalCost: number;
}

export interface StockCostResponse {
  groups: StockCostGroup[];
  totalCost: number;
}
