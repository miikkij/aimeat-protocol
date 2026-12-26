-- 0206_company_smtp_unprotected.sql
-- The node sends a company's mailbox password only over a protected connection (STARTTLS or TLS from the
-- start). "allowUnprotected" is the owner's own choice to send without one, for a mail server that has no
-- protection: false on every existing row (services/company/company-smtp.ts mustUseTls, 2026-12-26).
-- Mirrors safeAddColumn('company_smtp', 'allowUnprotected', ...) in providers/sqlite/schema.ts. This file
-- only adds.

ALTER TABLE "CompanySmtp" ADD COLUMN IF NOT EXISTS "allowUnprotected" BOOLEAN NOT NULL DEFAULT FALSE;
