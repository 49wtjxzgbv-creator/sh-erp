-- Історія німецьких цін (2026-12-13 — "вносимо нову ціну німецьку з пдв і
-- без пдв вона застосовується але також бачимо і стару ціну яка була до
-- цього а потім якщо знову ціни змінилисб то також бачимо попередні").
--
-- Purely additive: one table and two enums. The current price stays where
-- it is, on products — this is the trail behind it.

-- CreateEnum
CREATE TYPE "ProductPriceField" AS ENUM ('GERMAN_EXCL_VAT', 'GERMAN_INCL_VAT');
CREATE TYPE "ProductPriceChangeSource" AS ENUM ('MANUAL', 'IMPORT');

-- CreateTable
CREATE TABLE "product_price_changes" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "field" "ProductPriceField" NOT NULL,
    "oldValue" DECIMAL(14,2),
    "newValue" DECIMAL(14,2),
    "source" "ProductPriceChangeSource" NOT NULL DEFAULT 'MANUAL',
    "changedById" UUID,
    "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_price_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "product_price_changes_companyId_productId_changedAt_idx" ON "product_price_changes"("companyId", "productId", "changedAt");

-- AddForeignKey
ALTER TABLE "product_price_changes" ADD CONSTRAINT "product_price_changes_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_price_changes" ADD CONSTRAINT "product_price_changes_companyId_productId_fkey" FOREIGN KEY ("companyId", "productId") REFERENCES "products"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_price_changes" ADD CONSTRAINT "product_price_changes_changedById_fkey" FOREIGN KEY ("changedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Row Level Security — tenant_isolation policy (ADR-0002 pattern).
-- ---------------------------------------------------------------------
ALTER TABLE product_price_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_price_changes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON product_price_changes
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

-- ---------------------------------------------------------------------
-- GRANT to app_service (production role) — guarded: local dev and CI have
-- no such role. INSERT/SELECT only: a price trail that can be edited or
-- deleted from the app is not a trail.
-- ---------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT ON product_price_changes TO app_service';
  END IF;
END
$$;
