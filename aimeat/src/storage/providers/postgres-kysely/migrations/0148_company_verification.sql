-- 0148_company_verification.sql
--
-- A company's checked details and its signatories (models/company-verification-schemas.ts).
--
--   "Company"."verification"   One JSON document: the check of the business id against the open
--                              YTJ interface and of the VAT number against VIES (value, source,
--                              state, day), and the ids of the statements the node signed.
--   "Company"."signatories"    One JSON document: the confirmed signatories (person, role, alone
--                              or two together, source, who confirmed) and the proposal that waits.
--
-- Both are NULL on every existing row. They are read and written by getCompanyVerification and
-- setCompanyVerification only; updateCompany does not name them, so an edit of the company's details
-- leaves them as they are.
--
-- Mirrors the SQLite columns added in schema.ts.
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "verification" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "signatories" TEXT;
