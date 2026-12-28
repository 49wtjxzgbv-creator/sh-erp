-- Closing a заявка на видачу that will never be issued in full
-- (2026-12-28 — "комірник видав частково ... фактично видачі більше не
-- буде", while the sidebar badge kept counting it as outstanding).
--
-- A new terminal status rather than reusing CANCELLED: on ВЦ-2026-0013,
-- the request that prompted this, 18 of 58 lines really went to the shop,
-- and filing that under «Скасовано» would misstate what happened.
--
-- `ALTER TYPE ... ADD VALUE` is allowed inside a transaction on PG 12+;
-- the new label simply cannot be USED until it commits, which is why this
-- migration only adds it and the columns, and writes no rows.
ALTER TYPE "MaterialIssueRequestStatus" ADD VALUE IF NOT EXISTS 'CLOSED';

ALTER TABLE "material_issue_requests"
  ADD COLUMN IF NOT EXISTS "closedById"  UUID,
  ADD COLUMN IF NOT EXISTS "closedAt"    TIMESTAMPTZ(3),
  ADD COLUMN IF NOT EXISTS "closeReason" TEXT;

-- Same shape as `issuedById`'s own FK: restrict, so closing history can
-- never be orphaned by deleting a user.
ALTER TABLE "material_issue_requests"
  DROP CONSTRAINT IF EXISTS "material_issue_requests_closedById_fkey";
ALTER TABLE "material_issue_requests"
  ADD CONSTRAINT "material_issue_requests_closedById_fkey"
  FOREIGN KEY ("closedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
