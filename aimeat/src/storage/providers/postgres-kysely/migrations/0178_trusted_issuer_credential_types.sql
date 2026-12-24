-- 0178_trusted_issuer_credential_types.sql
-- "credentialTypes": which of a trusted issuer's credentials prove who a person is (security review
-- portion 51). An issuer signs more than identity data with one key, and every credential it signed
-- raised an account to the level of a proven identity. NULL, which every row written before this column
-- has, accepts every type of that issuer as before.
-- Mirrors providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "TrustedIssuer" ADD COLUMN IF NOT EXISTS "credentialTypes" TEXT[];
