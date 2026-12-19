-- Saved, editable invoice reports (2026-12-19 — "можна це автоматизувати
-- щоб робити такі звіти в програмі автоматично, обирати замовлення для
-- яких він потрібен і мати можливість редагувати цей звіт").
--
-- Three tables rather than one: the report, the orders it covers (in the
-- sequence they print in), and the lines. The orders are their own table
-- because an order can be selected and turn out to have no invoices —
-- "covered and empty" and "not covered" are different facts, and a sheet
-- that silently omits the second one is how a reader concludes an order
-- was never invoiced.

CREATE TYPE "InvoiceReportLineSource" AS ENUM ('PARSED', 'MANUAL');

CREATE TABLE "invoice_reports" (
  "id"          UUID NOT NULL,
  "companyId"   UUID NOT NULL,
  "name"        TEXT NOT NULL,
  "language"    TEXT NOT NULL DEFAULT 'uk',
  "createdById" UUID NOT NULL,
  "createdAt"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "invoice_reports_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "invoice_report_orders" (
  "id"              UUID NOT NULL,
  "companyId"       UUID NOT NULL,
  "reportId"        UUID NOT NULL,
  "customerOrderId" UUID NOT NULL,
  "position"        INTEGER NOT NULL,
  CONSTRAINT "invoice_report_orders_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "invoice_report_lines" (
  "id"              UUID NOT NULL,
  "companyId"       UUID NOT NULL,
  "reportId"        UUID NOT NULL,
  "customerOrderId" UUID NOT NULL,
  "invoiceNumber"   TEXT NOT NULL,
  "amount"          DECIMAL(14,2),
  "currency"        TEXT NOT NULL DEFAULT 'EUR',
  "documentDate"    DATE,
  "note"            TEXT,
  "alsoInPln"       BOOLEAN NOT NULL DEFAULT false,
  "source"          "InvoiceReportLineSource" NOT NULL DEFAULT 'PARSED',
  "fileAssetId"     UUID,
  "unreadable"      BOOLEAN NOT NULL DEFAULT false,
  "excluded"        BOOLEAN NOT NULL DEFAULT false,
  "createdAt"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "invoice_report_lines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "invoice_reports_companyId_id_key" ON "invoice_reports" ("companyId", "id");
CREATE INDEX "invoice_reports_companyId_idx" ON "invoice_reports" ("companyId");

CREATE UNIQUE INDEX "invoice_report_orders_reportId_customerOrderId_key" ON "invoice_report_orders" ("reportId", "customerOrderId");
CREATE INDEX "invoice_report_orders_companyId_reportId_idx" ON "invoice_report_orders" ("companyId", "reportId");

-- One line per invoice number per ORDER, not per report: 500857 is split
-- across two orders and legitimately appears under both.
CREATE UNIQUE INDEX "invoice_report_lines_reportId_customerOrderId_invoiceNumber_key"
  ON "invoice_report_lines" ("reportId", "customerOrderId", "invoiceNumber");
CREATE INDEX "invoice_report_lines_companyId_reportId_idx" ON "invoice_report_lines" ("companyId", "reportId");

ALTER TABLE "invoice_reports"
  ADD CONSTRAINT "invoice_reports_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "invoice_report_orders"
  ADD CONSTRAINT "invoice_report_orders_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "invoice_report_orders_report_fkey" FOREIGN KEY ("companyId", "reportId") REFERENCES "invoice_reports"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "invoice_report_orders_order_fkey" FOREIGN KEY ("companyId", "customerOrderId") REFERENCES "customer_orders"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "invoice_report_lines"
  ADD CONSTRAINT "invoice_report_lines_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "invoice_report_lines_report_fkey" FOREIGN KEY ("companyId", "reportId") REFERENCES "invoice_reports"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "invoice_report_lines_order_fkey" FOREIGN KEY ("companyId", "customerOrderId") REFERENCES "customer_orders"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Row-level security — same shape every tenant table here uses.
-- ---------------------------------------------------------------------
ALTER TABLE "invoice_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "invoice_reports"
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

ALTER TABLE "invoice_report_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_report_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "invoice_report_orders"
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

ALTER TABLE "invoice_report_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "invoice_report_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "invoice_report_lines"
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

-- ---------------------------------------------------------------------
-- GRANT to app_service (production role) — guarded, local dev/CI have
-- no app_service role at all.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_reports TO app_service';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_report_orders TO app_service';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_report_lines TO app_service';
  END IF;
END
$$;
