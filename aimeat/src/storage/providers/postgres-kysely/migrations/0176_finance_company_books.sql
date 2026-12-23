-- 0176_finance_company_books.sql
-- Whose books a voucher and a fiscal year are in, when the account has several companies. Until now only
-- "organismId" said it, so every company with no organism shared the person's own books. NULL means what it
-- meant before: the books of the organism, or the person's own when that is NULL too. No row is changed.
-- A plain id with no foreign key: accounting law keeps a voucher after its company is deleted.
-- Mirrors safeAddColumn('finance_vouchers' / 'finance_fiscal_years', 'companyId') in
-- providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "FinanceVoucher" ADD COLUMN IF NOT EXISTS "companyId" TEXT;
ALTER TABLE "FinanceFiscalYear" ADD COLUMN IF NOT EXISTS "companyId" TEXT;

CREATE INDEX IF NOT EXISTS "FinanceVoucher_company_date_idx"
  ON "FinanceVoucher"("ownerGhii", "companyId", "date") WHERE "companyId" IS NOT NULL;
