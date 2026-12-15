-- 0167_work_federation.sql
--
-- Work between two servers (federation phase 5.3). The requester's home holds the escrow and the
-- provider's server does the work, and each keeps a row under the same tracking code. The column holds
-- which side this server is, the other server, how the steps travel (a direct link or a network's hub),
-- and every step either server signed, so neither can later say otherwise (decision V8 of 2026-12-14).
-- NULL = both parties of the work are on this server, as every row before this column.
--
-- Mirrors the SQLite column added in sqlite/schema.ts.
ALTER TABLE "Work" ADD COLUMN IF NOT EXISTS "federation" JSONB;
