-- 0161_agent_identities_capability_map.sql
--
-- Three JSON columns on an agent (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l,
-- 2026-12-13):
--   identities     the agent's identities in other systems (Entra, an A2A card, a DID…), each with
--                  who stands behind it: the agent said so, the owner added it, or the node checked
--                  it. Another identity never grants a right; the rights stay on the agent's own GAII.
--   helloFacts     what the agent said in the introduction about how it works (a person talks to it
--                  directly, where it runs, what wakes it, how long a task takes, the skills it took).
--   capabilityMap  the node's grading of the agent's latest capability test (eight items, a level).
--
-- NULL for every existing agent: nothing is reported or tested yet. Mirrors the SQLite columns in
-- providers/sqlite/schema.ts.

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "identities" JSONB;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "helloFacts" JSONB;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "capabilityMap" JSONB;
