-- Development seed only. Never applied to staging or prod.
--   wrangler d1 execute health_sync_dev --local --file seed/dev.sql
--
-- Pair this with a STATIC_TOKENS secret mapping a bearer token onto the same
-- ids, e.g. {"dev-token-please-rotate":{"tenant_id":"tnt_dev","user_id":"usr_dev"}}

INSERT OR IGNORE INTO tenants (tenant_id, name, created_at, status)
VALUES ('tnt_dev', 'Development tenant', 0, 'active');

INSERT OR IGNORE INTO users (user_id, tenant_id, external_ref, created_at, status)
VALUES ('usr_dev', 'tnt_dev', NULL, 0, 'active');
