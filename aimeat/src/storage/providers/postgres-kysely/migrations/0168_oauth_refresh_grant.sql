-- 0168_oauth_refresh_grant.sql
-- The grant an MCP OAuth refresh token belongs to (services/mcp/oauth-grant-lineage.ts, 2026-12-15): one
-- id from the authorization code exchange, kept by every rotated token of that sign-in and written on the
-- access tokens they mint (`mcp_grant`). Revoking the refresh token ends the access tokens of its grant
-- (RFC 7009 §2.1), and a rotated refresh token presented again ends the whole grant (RFC 9700 §4.14.2).
-- NULL on every existing row: such a row gets an id at its next rotation, and nothing it minted before
-- names one. Mirrors safeAddColumn('oauth_refresh_tokens', 'grantId') in providers/sqlite/schema.ts.
-- This file only adds.

ALTER TABLE "OAuthRefreshToken" ADD COLUMN IF NOT EXISTS "grantId" TEXT;
CREATE INDEX IF NOT EXISTS "OAuthRefreshToken_grantId_idx" ON "OAuthRefreshToken" ("grantId");
