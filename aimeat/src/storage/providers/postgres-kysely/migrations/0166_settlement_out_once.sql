-- 0166_settlement_out_once.sql
--
-- One outbound settlement is debited once (federation phase 5, finding M2).
--
-- POST /v1/federation/settle/outbound takes the morsels from the operator's own account and writes a
-- federation_settlement_out row keyed by the tracking code. Two copies of the same request at the same
-- moment would both find no row and both debit. This unique index makes the database refuse the second
-- row, so the second copy debits nothing.
--
-- The rows of this type are new on 2026-12-14, so no existing row repeats a key.
--
-- Mirrors settleOutOncePerTrackingCode in providers/sqlite/schema-settlement-once.ts.

CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_settlement_out_once_key"
  ON "Transaction" ("gaii", "trackingCode") WHERE "type" = 'federation_settlement_out';
