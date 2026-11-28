-- "там де графа екран має конкретно писати що робиться" (2026-11-28) — the
-- activity page has to say what a person actually DID, not show a raw API
-- path. Path alone is ambiguous about intent (`GET candidates` is browsing
-- possible suppliers, `POST candidates` is adding one), so the method is
-- recorded alongside it.
--
-- Purely additive and nullable: the table was still empty when this ran
-- (the feature shipped minutes earlier), so there is nothing to backfill,
-- and rows written by an older process build would simply carry NULL.

-- AlterTable
ALTER TABLE "sourcing_app_access_logs" ADD COLUMN "method" TEXT;
