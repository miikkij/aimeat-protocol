-- 0149_usage_event_region.sql
--
-- Where a model call was processed, and the highest classification of the stored content it was given
-- (the privacy proof).
--
--   "AgentUsageEvent"."region"      'eu', 'us' or 'any' for an OpenRouter address, 'local' for a provider
--                                   on this machine, '' when the provider's address says no region or the
--                                   node did not make the call. '' on every existing row.
--   "AgentUsageEvent"."labelRank"   The highest classification rank of the stored content the node gave
--                                   to the model for the call. NULL when it gave none, and on every
--                                   existing row.
--
-- The archive table carries both, so a call moved there keeps what was recorded of it.
--
-- Mirrors the SQLite columns added in schema.ts.
ALTER TABLE "AgentUsageEvent" ADD COLUMN IF NOT EXISTS "region" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentUsageEvent" ADD COLUMN IF NOT EXISTS "labelRank" INTEGER;
ALTER TABLE "AgentUsageEventArchive" ADD COLUMN IF NOT EXISTS "region" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentUsageEventArchive" ADD COLUMN IF NOT EXISTS "labelRank" INTEGER;
