-- 0165_work_delivery_metadata.sql
--
-- What the provider adds about a delivery, beside its output. POST /v1/work/:code/deliver and the
-- aimeat_work_deliver tool have taken a `metadata` field since the work exchange was built
-- (2026-02-25), and the contract describes it as "anything the provider adds about the delivery";
-- no surface ever stored it, so it was dropped on every delivery. NULL = no metadata was sent, or the
-- item was delivered before this column existed.
--
-- Mirrors the SQLite column added in sqlite/schema.ts.
ALTER TABLE "Work" ADD COLUMN IF NOT EXISTS "deliveryMetadata" JSONB;
