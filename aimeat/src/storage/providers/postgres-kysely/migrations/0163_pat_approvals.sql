-- 0163_pat_approvals.sql
-- The personal access token whose session gave an approval (services/pat-approvals.ts, 2026-12-13): an
-- agent and its key (device authorization, POST /v1/agents, import, rekey, an approved proposal, the
-- basic agents, an enrolment offer), an app grant (POST /v1/app-grants/authorize-consent), an ecosystem
-- app (POST /v1/ecosystem-apps/:userCode/approve) or an MCP client's refresh token (POST
-- /v1/mcp/authorize-consent). Revoking that token ends the approval: the agent's credentials stop, the
-- grant is revoked, the ecosystem app's status becomes 'revoked', the refresh token is deleted. Nothing
-- the agent or app stored is deleted. NULL on every existing row: each was approved by the person in
-- another way, or before the link was kept, and a revoke never touches it.
-- Mirrors safeAddColumn('agents' | 'ecosystem_apps', 'approvedByPat') in
-- providers/sqlite/schema-columns-agents.ts and safeAddColumn('app_grants' | 'oauth_refresh_tokens',
-- 'approvedByPat') in providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "approvedByPat" TEXT;
ALTER TABLE "AppGrant" ADD COLUMN IF NOT EXISTS "approvedByPat" TEXT;
ALTER TABLE "EcosystemApp" ADD COLUMN IF NOT EXISTS "approvedByPat" TEXT;
ALTER TABLE "OAuthRefreshToken" ADD COLUMN IF NOT EXISTS "approvedByPat" TEXT;
