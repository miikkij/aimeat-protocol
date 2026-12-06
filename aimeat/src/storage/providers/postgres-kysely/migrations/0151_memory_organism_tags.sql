-- 0151_memory_organism_tags.sql
--
-- A GIN index on the tags of the memory rows an organism holds itself ("ownerGaii" 'organism:<id>').
-- An account erasure finds the rows that name the account as their writer (the tag
-- `written-by:<identity>`, services/organism/own-namespace.ts) with one overlap query
-- (methods/memory-holder.ts listOrganismHeldKeysTagged). Without the index that query, and the
-- metadata scan it replaces, read every organism row on the node inside the erasure's transaction.
--
-- Partial: only the organisms' own rows, which are a small part of the table, so the index costs a
-- write of an account's own row nothing. The query repeats the predicate's literal, so the planner
-- uses the index. Nothing is changed in any row.

CREATE INDEX IF NOT EXISTS "Memory_organism_tags_gin"
  ON "Memory" USING GIN ("tags")
  WHERE "ownerGaii" LIKE 'organism:%';
