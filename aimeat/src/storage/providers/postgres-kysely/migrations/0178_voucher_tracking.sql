-- 0178_voucher_tracking.sql
-- The vouchers of one payment are read by the payment's id at each sale and each refund
-- (commerce/sale-income.ts, 2026-12-22), so an owner's vouchers are indexed by it. Vouchers without a
-- payment id stay out of the index. Mirrors idx_finance_vouchers_tracking in providers/sqlite/schema.ts.
-- This file only adds.

CREATE INDEX IF NOT EXISTS "FinanceVoucher_tracking_idx"
  ON "FinanceVoucher"("ownerGhii", "trackingCode") WHERE "trackingCode" IS NOT NULL;
