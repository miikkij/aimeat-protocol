-- 0169_agent_v2_push_registrant.sql
-- Who registered an Agent v2 delivery target (the agent itself, the owner in person or another agent of
-- the owner) and when the credential that registered it was issued (services/agent/credential-cut.ts,
-- 2026-12-16). A key rotation or a migration ends every credential of the agent issued before its
-- credentialsValidAfter stamp, and with them only the targets such a credential registered; the owner's
-- and the other agents' targets stay. NULL on every existing row: nobody knows who registered it, so a
-- rotation or a migration keeps it, as before. Mirrors safeAddColumn('agent_v2_push_configs', ...) in
-- providers/sqlite/schema.ts. This file only adds.

ALTER TABLE "AgentV2PushConfig" ADD COLUMN IF NOT EXISTS "registeredBy" TEXT;
ALTER TABLE "AgentV2PushConfig" ADD COLUMN IF NOT EXISTS "registeredCredentialIssuedAt" TEXT;
