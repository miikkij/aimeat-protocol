-- 0210_owner_read_only.sql
-- The account state between open and closed: the person signs in, reads and exports, and nothing acting in
-- the account's name writes (services/account/read-only.ts). Columns on "Owner" for the reason 0047 gives:
-- the state belongs to the account itself and is read by primary key on every write.
--
--   readOnlyAt      when it was set; NULL = the account writes. Reversible.
--   readOnlyBy      the operator, or their agent, who set it. Audit, not auth.
--   readOnlyReason  what the person reads when a write is refused.
--
-- This file only adds.

ALTER TABLE "Owner" ADD COLUMN IF NOT EXISTS "readOnlyAt" timestamptz;
ALTER TABLE "Owner" ADD COLUMN IF NOT EXISTS "readOnlyBy" text;
ALTER TABLE "Owner" ADD COLUMN IF NOT EXISTS "readOnlyReason" text;
