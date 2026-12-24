-- 0179_dispute_list_index.sql
-- The operator's list of disputes is read by status, the oldest first, in pages (listDisputesPage,
-- 2026-12-23), so the disputes are indexed in that order. Mirrors idx_disputes_status_created in
-- providers/sqlite/schema-tables-2.ts. This file only adds.

CREATE INDEX IF NOT EXISTS "Dispute_status_created_idx"
  ON "Dispute"("status", "createdAt", "disputeId");
