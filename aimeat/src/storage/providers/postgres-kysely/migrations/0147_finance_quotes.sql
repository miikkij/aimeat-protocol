-- 0147_finance_quotes.sql
-- Sales quotes (models/quote-schemas.ts, 2026-12-05): what a business offers a customer before
-- there is an invoice, with its own number series and a date it is valid until.
--
-- WHY A TABLE AND NOT A KIND ON "FinanceInvoice". Every reader of the invoice table (the invoice
-- list, the accountant's exports, the owner's data export, the buyer lookup, the payment match)
-- reads it without a type filter, and its number and status columns carry bookkeeping rules a
-- quote does not follow (a gapless series per company, no deletion after sending). A quote row
-- there would be counted as a receivable by any reader that was not changed to leave it out.
--
-- "record" is the whole quote as JSON text, the source of truth; "ownerGhii", "organismId",
-- "status" and "validUntil" are copies of its fields for the lookups. A row is replaced by ONE
-- UPDATE conditional on "version", so two acceptances of one quote cannot both be stored.
--
-- Times are ISO-8601 strings from Date.toISOString(). Mirrors applyQuoteSchema in
-- providers/sqlite/schema-quotes.ts. This file only adds.

CREATE TABLE IF NOT EXISTS "FinanceQuote" (
  "id"         TEXT PRIMARY KEY,
  "ownerGhii"  TEXT NOT NULL,
  "organismId" TEXT,
  "status"     TEXT NOT NULL,
  "validUntil" TEXT,
  "record"     TEXT NOT NULL,
  "createdAt"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  "version"    INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS "FinanceQuote_owner_idx" ON "FinanceQuote" ("ownerGhii", "createdAt");
