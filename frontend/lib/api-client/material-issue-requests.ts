import { apiClient } from './http';

/**
 * Заявка на видачу в цех (2026-12-12 — "коли ми беремо якесь замовлення в
 * роботу щоб ми могли формувати заявку на потреби для виробництва
 * комірнику").
 *
 * Typed wrappers for backend/src/modules/sales/material-issue-requests.
 * Quantities come back as plain numbers, not DecimalString: this service
 * converts them with `Number()` on the way out (see its `findOne`) because
 * every one of them is arithmetic on the screen — required vs gathered vs
 * issued vs what is on the shelf — and formatting a string into a number
 * at four call sites is worse than doing it once at the edge.
 */

/** DRAFT is invisible to the warehouse — the backend filters it out for anyone without `customer-orders:manage`. */
export type MaterialIssueRequestStatus = 'DRAFT' | 'NEW' | 'PICKING' | 'PARTIALLY_ISSUED' | 'ISSUED' | 'CLOSED' | 'CANCELLED';

export interface MaterialIssueRequestListRow {
  id: string;
  number: string;
  status: MaterialIssueRequestStatus;
  createdAt: string;
  issuedAt: string | null;
  /** When the storekeeper declared no more would be handed over (2026-12-28). */
  closedAt: string | null;
  /** Null for a заявка raised on its own, with no order behind it. */
  customerOrder: { id: string; orderNumber: string; clientName: string | null; deadline: string | null } | null;
  lineCount: number;
  /** How many lines still owe something — the number that says whether this is worth walking over for. */
  outstandingLineCount: number;
}

export interface MaterialIssueRequestLine {
  id: string;
  productId: string;
  article: string;
  name: string;
  /** Asked for. Editable by the storekeeper, who is the one standing at the shelf. */
  requiredQty: number;
  /** Gathered but not yet handed over — saving this costs the warehouse nothing. */
  pickedQty: number;
  /** Already handed over, accumulated across confirmations. This is what actually left the shelf. */
  issuedQty: number;
  note: string | null;
  /** Total on hand across every warehouse, for deciding what can go. */
  stockQty: number;
  unit: string | null;
}

export interface MaterialIssueRequestDetail {
  id: string;
  number: string;
  status: MaterialIssueRequestStatus;
  comment: string | null;
  createdAt: string;
  issuedAt: string | null;
  customerOrder: { id: string; orderNumber: string; clientName: string | null; deadline: string | null } | null;
  createdBy: { id: string; fullName: string } | null;
  issuedBy: { id: string; fullName: string } | null;
  /** Who decided nothing more goes out, when, and why — all null until it is closed. */
  closedBy: { id: string; fullName: string } | null;
  closedAt: string | null;
  closeReason: string | null;
  lines: MaterialIssueRequestLine[];
}

export interface SavePickedLineInput {
  lineId: string;
  pickedQty: number;
  requiredQty?: number;
  note?: string;
}

export async function listMaterialIssueRequests(params: { status?: string; customerOrderId?: string } = {}) {
  const search = new URLSearchParams();
  if (params.status) search.set('status', params.status);
  if (params.customerOrderId) search.set('customerOrderId', params.customerOrderId);
  const query = search.toString();
  return apiClient.get<MaterialIssueRequestListRow[]>(`material-issue-requests${query ? `?${query}` : ''}`);
}

export async function getMaterialIssueRequest(id: string) {
  return apiClient.get<MaterialIssueRequestDetail>(`material-issue-requests/${id}`);
}

/** `productIds` narrows the sheet to what the shop needs now; omit it for the whole order. */
export async function createMaterialIssueRequestForOrder(customerOrderId: string, comment?: string, productIds?: string[]) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/for-order/${customerOrderId}`, {
    comment,
    ...(productIds?.length ? { productIds } : {}),
  });
}

/** Saves the storekeeper's working copy. Explicitly does NOT move stock — see the service's own comment. */
export async function saveMaterialIssuePicked(id: string, lines: SavePickedLineInput[]) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/picked`, { lines });
}

/** The confirmation, and the only call here that costs stock. With no lines it confirms exactly what was gathered. */
export async function issueMaterialIssueRequest(id: string, lines?: Array<{ lineId: string; qty: number }>) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/issue`, lines ? { lines } : {});
}

export async function cancelMaterialIssueRequest(id: string) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/cancel`, {});
}

/**
 * «Більше не видаватиметься» (2026-12-28). Distinct from cancelling: the
 * material that did go out stays recorded as issued, and whatever never
 * went out is simply not promised any more — a later заявка for the same
 * order asks for it again.
 */
export async function closeMaterialIssueRequest(id: string, reason?: string) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/close`, { reason });
}

export async function reopenMaterialIssueRequest(id: string) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/reopen`, {});
}

/** Hands the draft to the storekeeper. Until this, the document does not exist for them. */
export function sendMaterialIssueRequest(id: string) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/send`, {});
}

/** Draft-only: a line the order's requirements never produced. */
export function addMaterialIssueLine(id: string, line: { productId: string; requiredQty: number; note?: string }) {
  return apiClient.post<MaterialIssueRequestDetail>(`material-issue-requests/${id}/lines`, line);
}

/** Draft-only, same reason as adding. */
export function removeMaterialIssueLine(id: string, lineId: string) {
  return apiClient.delete<MaterialIssueRequestDetail>(`material-issue-requests/${id}/lines/${lineId}`);
}

/** Скільки заявок ще не видано — для позначки в меню. One integer, deliberately not the list. */
export function getOpenMaterialIssueRequestCount() {
  return apiClient.get<{ count: number }>('material-issue-requests/open-count');
}

/** Заявка зібрана вручну, без замовлення — далі живе так само, як будь-яка інша. */
export function createAdHocMaterialIssueRequest(input: {
  comment?: string;
  lines: Array<{ productId: string; requiredQty: number; note?: string }>;
}) {
  return apiClient.post<MaterialIssueRequestDetail>('material-issue-requests', input);
}

/** One outstanding requirement of an order, with everything the chooser filters on. */
export interface OrderIssueLinePreview {
  productId: string;
  article: string;
  name: string;
  requiredQty: number;
  category: string | null;
  productGroup: string | null;
  supplierName: string | null;
  stockQty: number;
  unit: string | null;
}

export interface OrderIssuePreview {
  lines: OrderIssueLinePreview[];
  categories: string[];
  productGroups: string[];
  suppliers: string[];
}

/** Creates nothing — the sheet to choose from before forming a заявка. */
export function previewOrderIssueLines(customerOrderId: string) {
  return apiClient.get<OrderIssuePreview>(`material-issue-requests/for-order/${customerOrderId}/preview`);
}
