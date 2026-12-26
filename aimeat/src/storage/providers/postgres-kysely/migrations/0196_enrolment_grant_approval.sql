-- 0196_enrolment_grant_approval.sql
-- What the press that opened an enrolment grant stands on (security review portion 73). A connector can
-- spend the grant after the press stopped waiting for it, so the grant says it and the enrolment reads it
-- there: the id of the personal access token whose session pressed, '' when the press stood on none, NULL
-- when the grant does not say (every grant opened before this version, and the offers that write the token
-- on the agent itself), and then the agent's own approvedByPat decides, as before.
-- Mirrors safeAddColumn('agent_enrolment_grants', 'approvedByPat') in
-- providers/sqlite/schema-columns-agents.ts. This file only adds.

ALTER TABLE "AgentEnrolmentGrant" ADD COLUMN IF NOT EXISTS "approvedByPat" TEXT;
