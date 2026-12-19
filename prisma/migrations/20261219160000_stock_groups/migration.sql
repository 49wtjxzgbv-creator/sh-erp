-- Warehouse groups for the cost report (2026-12-19 — "детально бачити що
-- скільки коштує по собівартості у нас на складі короба метизи ... і коли
-- цікаво натискати наприклад на короба").
--
-- Structure only. The 251 products in stock are sorted into these groups
-- by `backfill-stock-groups.ts`, which prints the whole mapping and
-- writes nothing until it is run with --apply — classifying somebody's
-- warehouse by a regex over German part names is a decision to be read
-- before it is made, not a side effect of a deploy.

CREATE TABLE "stock_groups" (
  "id"        UUID NOT NULL,
  "companyId" UUID NOT NULL,
  "name"      TEXT NOT NULL,
  "position"  INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "stock_groups_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "stock_groups_companyId_name_key" ON "stock_groups" ("companyId", "name");
CREATE UNIQUE INDEX "stock_groups_companyId_id_key"   ON "stock_groups" ("companyId", "id");
CREATE INDEX "stock_groups_companyId_idx"             ON "stock_groups" ("companyId");

ALTER TABLE "stock_groups"
  ADD CONSTRAINT "stock_groups_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Nullable, and SET NULL on delete: removing a group must leave its
-- products alone and simply drop them back into «Без групи».
ALTER TABLE "products" ADD COLUMN "stockGroupId" UUID;
CREATE INDEX "products_companyId_stockGroupId_idx" ON "products" ("companyId", "stockGroupId");
ALTER TABLE "products"
  ADD CONSTRAINT "products_stockGroup_fkey" FOREIGN KEY ("companyId", "stockGroupId") REFERENCES "stock_groups"("companyId", "id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "stock_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_groups"
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON stock_groups TO app_service';
  END IF;
END
$$;
