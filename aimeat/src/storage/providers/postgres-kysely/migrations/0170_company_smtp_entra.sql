-- 0170_company_smtp_entra.sql
-- A company's own sending identity can sign in to its mail server with an access token from an Entra
-- ID app registration (OAuth 2.0 client credentials, SMTP XOAUTH2) instead of a username and a
-- password, so Exchange Online keeps taking the company's mail after Microsoft turns off Basic
-- authentication for SMTP AUTH (services/company/company-smtp.ts, 2026-12-20). "authMethod" is NULL or
-- 'entra': NULL on every existing row means the password, as before. The client secret is stored in
-- the existing "passwordEnc" column, sealed the same way. Mirrors safeAddColumn('company_smtp', ...)
-- in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "CompanySmtp" ADD COLUMN IF NOT EXISTS "authMethod" TEXT;
ALTER TABLE "CompanySmtp" ADD COLUMN IF NOT EXISTS "entraTenantId" TEXT;
ALTER TABLE "CompanySmtp" ADD COLUMN IF NOT EXISTS "entraClientId" TEXT;
