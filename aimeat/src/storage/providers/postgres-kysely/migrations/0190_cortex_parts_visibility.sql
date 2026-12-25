-- 0190_cortex_parts_visibility.sql
-- With cortex.private_parts on (off by default), what an activated cortex makes (seed data, prompts,
-- ontologies, actions, boards) takes the cortex's own visibility. "partsFollowVisibility" is true on a
-- cortex installed while the setting is on, and on one whose account set the visibility while it is.
-- NULL is every other cortex: its parts stay as they are, also when it is activated again or updated.
-- "Action"."visibility" is 'private' on an action such a private cortex made; NULL is public, which
-- every action on the node was.
-- Mirrors providers/sqlite/schema-columns-extensions.ts. This file only adds.

ALTER TABLE "CortexExtension" ADD COLUMN IF NOT EXISTS "partsFollowVisibility" BOOLEAN;
ALTER TABLE "Action" ADD COLUMN IF NOT EXISTS "visibility" TEXT;
