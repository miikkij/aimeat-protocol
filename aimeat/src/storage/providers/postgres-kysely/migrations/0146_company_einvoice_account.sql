-- 0146_company_einvoice_account.sql
--
-- A company's own account at the node's e-invoice operator.
--
--   "Company"."einvoiceAccountId"      The account id the operator gave the company (for Maventa: the
--                                      company UUID). Not a secret. NULL: the company sends through
--                                      the node's shared account.
--   "Company"."einvoiceAccountKeyEnc"  That account's key, AES-256-GCM ciphertext
--                                      (services/encryption.ts). No read of a company returns it.
--
-- WHY COLUMNS AND NOT A TABLE. The account is one credential per company, read with the company at
-- send time; the company's SMTP identity has a table of its own because it has ten fields.
--
-- Mirrors the SQLite columns added in schema.ts.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "einvoiceAccountId" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "einvoiceAccountKeyEnc" TEXT;
