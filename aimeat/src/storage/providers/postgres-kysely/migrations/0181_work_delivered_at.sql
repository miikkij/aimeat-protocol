-- 0181_work_delivered_at.sql
-- When the provider delivered a work item (Jouni, 2026-12-24).
--
-- A dispute is opened within the operator's number of days from the delivery (work.dispute_open_days).
-- "updatedAt" cannot say when that was: a rating and every later status move it. NULL = the item is not
-- delivered, or it was delivered before this column existed; such an item counts from "updatedAt", which
-- is never earlier than its delivery.
--
-- Mirrors the SQLite column added in sqlite/schema.ts. This file only adds.
ALTER TABLE "Work" ADD COLUMN IF NOT EXISTS "deliveredAt" TIMESTAMPTZ;
