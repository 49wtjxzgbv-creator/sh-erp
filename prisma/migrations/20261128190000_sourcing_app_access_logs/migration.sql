-- "я можу відслідковувати і дивитись хто коли і де користується веб
-- додатком телеграм хто коли в нього заходить" (2026-11-28). Purely
-- additive: one new append-only table, no change to any existing one.
--
-- Written fire-and-forget by the sourcing-bot process's own
-- `SourcingAppAccessLogInterceptor`, read by the main ERP's
-- `SourcingAppActivityService` — both go through the SAME tenant-scoped
-- connection (app_user/app_service under RLS), exactly like
-- sourcing_price_proposals. No grant to `sourcing_bot_service` here on
-- purpose: that bypass-RLS role exists only for pre-identity pairing
-- lookups, and by the time anything writes here identity (and therefore
-- companyId) is already resolved.

-- CreateTable
CREATE TABLE "sourcing_app_access_logs" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "platform" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sourcing_app_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sourcing_app_access_logs_companyId_createdAt_idx" ON "sourcing_app_access_logs"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "sourcing_app_access_logs_companyId_userId_createdAt_idx" ON "sourcing_app_access_logs"("companyId", "userId", "createdAt");

-- AddForeignKey
ALTER TABLE "sourcing_app_access_logs" ADD CONSTRAINT "sourcing_app_access_logs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
-- Row Level Security — tenant_isolation policy (ADR-0002 pattern,
-- identical to every other company-scoped sourcing-bot table).
-- ---------------------------------------------------------------------

ALTER TABLE sourcing_app_access_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE sourcing_app_access_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sourcing_app_access_logs
  USING ("companyId" = current_setting('app.current_company_id', true)::uuid);

-- ---------------------------------------------------------------------
-- GRANT to app_service (production role) — guarded, local dev/CI have
-- no app_service role at all. SELECT+INSERT only: the Mini App appends,
-- the ERP reads, and nothing in the application is ever allowed to edit
-- or erase an access record (immutable audit trail, same stance as
-- audit_events).
-- ---------------------------------------------------------------------

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_service') THEN
    EXECUTE 'GRANT SELECT, INSERT ON sourcing_app_access_logs TO app_service';
  END IF;
END
$$;
