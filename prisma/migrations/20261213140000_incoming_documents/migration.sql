-- Накладні та інвойси, НАДІСЛАНІ комірнику (2026-12-13 — "щоб
-- адміністратор міг надсилати комірнику накладні і інвойси щоб він міг
-- мати їх в системі а не тільки завантажувати для оприходування через
-- завантаження з свого компютера"; уточнення: "логіка ... саме надсилає
-- комірнику").
--
-- Purely additive: one table, two enums, one FileDomain value. The file
-- itself lives in file_assets (entityType 'IncomingDocument', domain
-- INCOMING_DOCUMENT) — this table is the envelope: who sent it, to which
-- supplier it belongs, and whether the warehouse has acted on it.
--
-- One pre-existing table IS touched, additively: suppliers gains the
-- (companyId, id) unique index every composite foreign key in this schema
-- targets. It changes no data and no behaviour.

-- CreateEnum
CREATE TYPE "IncomingDocumentKind" AS ENUM ('DELIVERY_NOTE', 'INVOICE', 'OTHER');
CREATE TYPE "IncomingDocumentStatus" AS ENUM ('NEW', 'PROCESSED');

-- AlterEnum
ALTER TYPE "FileDomain" ADD VALUE IF NOT EXISTS 'INCOMING_DOCUMENT';

-- CreateTable
CREATE TABLE "incoming_documents" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "IncomingDocumentKind" NOT NULL DEFAULT 'DELIVERY_NOTE',
    "status" "IncomingDocumentStatus" NOT NULL DEFAULT 'NEW',
    "supplierId" UUID,
    "note" TEXT,
    "sentById" UUID NOT NULL,
    "sentAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedById" UUID,
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "incoming_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "incoming_documents_companyId_id_key" ON "incoming_documents"("companyId", "id");
CREATE INDEX "incoming_documents_companyId_status_idx" ON "incoming_documents"("companyId", "status");
CREATE INDEX "incoming_documents_companyId_createdAt_idx" ON "incoming_documents"("companyId", "createdAt");

-- CreateIndex (composite-FK target for incoming_documents.supplier)
CREATE UNIQUE INDEX IF NOT EXISTS "suppliers_companyId_id_key" ON "suppliers"("companyId", "id");

-- AddForeignKey
ALTER TABLE "incoming_documents" ADD CONSTRAINT "incoming_documents_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incoming_documents" ADD CONSTRAINT "incoming_documents_companyId_supplierId_fkey" FOREIGN KEY ("companyId", "supplierId") REFERENCES "suppliers"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incoming_documents" ADD CONSTRAINT "incoming_documents_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "incoming_documents" ADD CONSTRAINT "incoming_documents_processedById_fkey" FOREIGN KEY ("processedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Row Level Security — tenant_isolation policy (ADR-0002 pattern).
-- ---------------------------------------------------------------------
ALTER TABLE incoming_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE incoming_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON incoming_documents
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

-- ---------------------------------------------------------------------
-- GRANT to app_service (production role) — guarded: local dev and CI have
-- no such role. Full DML: a sent document is marked processed, retitled,
-- or withdrawn.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON incoming_documents TO app_service';
  END IF;
END
$$;
