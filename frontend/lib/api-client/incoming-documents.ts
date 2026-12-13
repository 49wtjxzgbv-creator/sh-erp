import { apiClient } from './http';

/**
 * Накладні та інвойси, надіслані комірнику (2026-12-13 — "щоб
 * адміністратор міг надсилати комірнику накладні і інвойси щоб він міг
 * мати їх в системі а не тільки завантажувати ... з свого компютера").
 *
 * Typed wrappers for backend/src/modules/inventory/incoming-documents.
 * Note the two-step send: `sendIncomingDocument` creates the envelope,
 * then the file is uploaded onto it with the normal
 * `uploadFile(file, { entityType: 'IncomingDocument', entityId })` path —
 * FileAsset is keyed by (entityType, entityId), so the row has to exist
 * first. Same order as every other document field in this app.
 */

export type IncomingDocumentKind = 'DELIVERY_NOTE' | 'INVOICE' | 'OTHER';
export type IncomingDocumentStatus = 'NEW' | 'PROCESSED';

export interface IncomingDocumentFile {
  id: string;
  originalName: string;
  /** Presigned — comes straight from the list/detail response, no second round-trip. */
  downloadUrl: string;
}

export interface IncomingDocument {
  id: string;
  title: string;
  kind: IncomingDocumentKind;
  status: IncomingDocumentStatus;
  note: string | null;
  supplier: { id: string; name: string } | null;
  sentBy: { id: string; fullName: string } | null;
  sentAt: string;
  processedBy: { id: string; fullName: string } | null;
  processedAt: string | null;
  createdAt: string;
  files: IncomingDocumentFile[];
}

export interface SendIncomingDocumentInput {
  title: string;
  kind?: IncomingDocumentKind;
  supplierId?: string;
  note?: string;
}

export function listIncomingDocuments(params: { status?: IncomingDocumentStatus } = {}) {
  const query = params.status ? `?status=${params.status}` : '';
  return apiClient.get<IncomingDocument[]>(`incoming-documents${query}`);
}

export function getIncomingDocument(id: string) {
  return apiClient.get<IncomingDocument>(`incoming-documents/${id}`);
}

/** Скільки надісланих документів комірник ще не опрацював — для позначки в меню. */
export function getNewIncomingDocumentCount() {
  return apiClient.get<{ count: number }>('incoming-documents/new-count');
}

export function sendIncomingDocument(input: SendIncomingDocumentInput) {
  return apiClient.post<IncomingDocument>('incoming-documents', input);
}

export function updateIncomingDocument(id: string, input: Partial<SendIncomingDocumentInput>) {
  return apiClient.patch<IncomingDocument>(`incoming-documents/${id}`, input);
}

export function markIncomingDocumentProcessed(id: string) {
  return apiClient.post<IncomingDocument>(`incoming-documents/${id}/processed`, {});
}

export function reopenIncomingDocument(id: string) {
  return apiClient.post<IncomingDocument>(`incoming-documents/${id}/reopen`, {});
}

/** Відкликати надісланий документ разом із файлом. */
export function deleteIncomingDocument(id: string) {
  return apiClient.delete<{ deleted: boolean }>(`incoming-documents/${id}`);
}
