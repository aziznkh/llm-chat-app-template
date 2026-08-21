-- Carry tenant_id on sync_state (spec §6, layer 3).
--
-- The §4.2 DDL omits tenant_id here while §6 says every table carries it, with
-- no exceptions. §6 wins: a cursor is per-(user, device, metric) and user ids
-- are globally unique, so nothing breaks, but the column keeps the isolation
-- rule mechanical rather than a special case somebody has to remember.

ALTER TABLE sync_state ADD COLUMN tenant_id TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_sync_state_tenant ON sync_state(tenant_id, user_id, device_id);
