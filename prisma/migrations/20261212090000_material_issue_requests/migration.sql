-- Заявка на видачу в цех (2026-12-12 — "коли ми беремо якесь замовлення в
-- роботу щоб ми могли формувати заявку на потреби для виробництва
-- комірнику і він складав та віддавав в цех все що нам потрібно для
-- роботи на це замовлення, бо він не буде для кожного вироба окремо
-- збирати і віддавати зі склада а зразу на все замовлення").
--
-- Purely additive: two new tables and one enum. Nothing existing is
-- altered, so this migration is safe to apply with the app running and
-- changes no behaviour on its own — the pipeline change that goes with
-- it (material leaving the warehouse at issue time rather than inside
-- ProductionOrdersService#start) lives in application code.
--
-- Sizing, measured on this company's real orders before writing it: one
-- order needs 100–143 distinct products, so a request is a document of
-- that many lines and both tables are indexed for "fetch one request
-- with all its lines" rather than for per-line lookups.

-- CreateEnum
CREATE TYPE "MaterialIssueRequestStatus" AS ENUM ('NEW', 'PARTIALLY_ISSUED', 'ISSUED', 'CANCELLED');

-- CreateTable
CREATE TABLE "material_issue_requests" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "customerOrderId" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "status" "MaterialIssueRequestStatus" NOT NULL DEFAULT 'NEW',
    "comment" TEXT,
    "createdById" UUID NOT NULL,
    "issuedById" UUID,
    "issuedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "material_issue_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "material_issue_request_lines" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "requiredQty" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "issuedQty" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "articleSnapshot" TEXT NOT NULL,
    "nameSnapshot" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "material_issue_request_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "material_issue_requests_companyId_number_key" ON "material_issue_requests"("companyId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "material_issue_requests_companyId_id_key" ON "material_issue_requests"("companyId", "id");

-- CreateIndex
CREATE INDEX "material_issue_requests_companyId_status_idx" ON "material_issue_requests"("companyId", "status");

-- CreateIndex
CREATE INDEX "material_issue_requests_companyId_customerOrderId_idx" ON "material_issue_requests"("companyId", "customerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "material_issue_request_lines_requestId_productId_key" ON "material_issue_request_lines"("requestId", "productId");

-- CreateIndex
CREATE INDEX "material_issue_request_lines_companyId_requestId_idx" ON "material_issue_request_lines"("companyId", "requestId");

-- AddForeignKey
ALTER TABLE "material_issue_requests" ADD CONSTRAINT "material_issue_requests_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_requests" ADD CONSTRAINT "material_issue_requests_companyId_customerOrderId_fkey" FOREIGN KEY ("companyId", "customerOrderId") REFERENCES "customer_orders"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_requests" ADD CONSTRAINT "material_issue_requests_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_requests" ADD CONSTRAINT "material_issue_requests_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_request_lines" ADD CONSTRAINT "material_issue_request_lines_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_request_lines" ADD CONSTRAINT "material_issue_request_lines_companyId_requestId_fkey" FOREIGN KEY ("companyId", "requestId") REFERENCES "material_issue_requests"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_issue_request_lines" ADD CONSTRAINT "material_issue_request_lines_companyId_productId_fkey" FOREIGN KEY ("companyId", "productId") REFERENCES "products"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Row Level Security — tenant_isolation policy (ADR-0002 pattern, same
-- as every other company-scoped table in this schema).
-- ---------------------------------------------------------------------

ALTER TABLE material_issue_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE material_issue_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON material_issue_requests
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

ALTER TABLE material_issue_request_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE material_issue_request_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON material_issue_request_lines
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

-- ---------------------------------------------------------------------
-- GRANT to app_service (production role) — guarded, local dev and CI
-- have no app_service role at all. Full DML: unlike the append-only
-- ledgers, a request is a living document — it is picked against, partly
-- issued, and can be called off.
-- ---------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON material_issue_requests TO app_service';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON material_issue_request_lines TO app_service';
  END IF;
END
$$;
