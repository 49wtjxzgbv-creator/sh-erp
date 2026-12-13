-- Історія цін справді append-only (2026-12-13, знайдено одразу після
-- деплою попередньої міграції).
--
-- 20261213170000 granted only SELECT/INSERT and its comment claimed the
-- trail could not be edited from the app. That claim was false: this
-- database has `ALTER DEFAULT PRIVILEGES ... GRANT arwd` for both
-- app_user and app_service, so every freshly created table arrives with
-- UPDATE and DELETE already granted and the narrower GRANT adds nothing.
-- Checked on production: has_table_privilege(app_service, …, 'DELETE')
-- came back true.
--
-- Revoking is what makes the claim true. The application only ever
-- inserts and reads these rows (ProductPriceHistoryService has no other
-- call), so nothing legitimate loses a capability here; superuser
-- migrations keep theirs, which is how a genuine correction would be
-- made if one is ever needed.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_service', 'app_user'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON product_price_changes FROM %I', r);
    END IF;
  END LOOP;
END
$$;
