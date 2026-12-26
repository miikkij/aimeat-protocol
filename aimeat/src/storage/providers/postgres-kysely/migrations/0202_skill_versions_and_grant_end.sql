-- 0202_skill_versions_and_grant_end.sql
-- Two changes of security review portion 81 (Jouni, 2026-12-26).
--
-- 1. THE KEPT VERSIONS OF A PUBLISHED SKILL COUNT NO BYTES IN THE MEMORY QUOTA. A skill keeps its ten
-- newest versions beside its files, so one skill counted up to eleven times its size. The literals below
-- are SKILL_VERSION_KEYS in src/storage/memory-totals.ts: a match, and the exception that keeps a skill's
-- file with '.versions.' in its name counted. The key count is unchanged. What the versions hold is
-- bounded in src/services/skills.ts (SKILL_STORE_BYTES).
--
-- 2. "AppGrant"."endedByOwnerAt": set when the owner themselves ends an app's whole grant. An app of the
-- owner's own then asks once at the next sign-in, and is not signed in again without a question
-- (src/services/own-app-consent.ts). NULL for every other ending and for every row from before.

-- No write may land between the replaced function and the count below: a write counted in under one
-- definition and out under the other would leave the total wrong for good (as in 0172).
LOCK TABLE "Memory" IN SHARE ROW EXCLUSIVE MODE;

-- One row's share of `bytes`, with the row's key. The function of two arguments (0125) stays.
CREATE OR REPLACE FUNCTION memory_totals_byte_share("key" TEXT, "archived" BOOLEAN, "byteSize" INTEGER)
  RETURNS BIGINT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN NOT $2 AND NOT (
    ($1 LIKE 'skills.%.versions.%' AND $1 NOT LIKE 'skills.%.%.versions.%') OR
    ($1 LIKE 'organism.%.w.%.skills.%.versions.%' AND $1 NOT LIKE 'organism.%.%.%.%.%.%.versions.%')
  ) THEN $3 ELSE 0 END::BIGINT
$$;

-- The trigger function of 0125 with the new byte share. The triggers stay and call the replaced function.
CREATE OR REPLACE FUNCTION memory_totals_on_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
    SELECT "ownerGaii", sum(k), sum(b) FROM (
      SELECT "ownerGaii", memory_totals_key_share("key", "archived", "deletedAt") AS k,
             memory_totals_byte_share("key", "archived", "byteSize") AS b FROM new_rows
    ) d GROUP BY "ownerGaii" HAVING sum(k) <> 0 OR sum(b) <> 0;
  ELSIF TG_OP = 'UPDATE' THEN
    INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
    SELECT "ownerGaii", sum(k), sum(b) FROM (
      SELECT "ownerGaii", memory_totals_key_share("key", "archived", "deletedAt") AS k,
             memory_totals_byte_share("key", "archived", "byteSize") AS b FROM new_rows
      UNION ALL
      SELECT "ownerGaii", -memory_totals_key_share("key", "archived", "deletedAt"),
             -memory_totals_byte_share("key", "archived", "byteSize") FROM old_rows
    ) d GROUP BY "ownerGaii" HAVING sum(k) <> 0 OR sum(b) <> 0;
  ELSE
    INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
    SELECT "ownerGaii", -sum(k), -sum(b) FROM (
      SELECT "ownerGaii", memory_totals_key_share("key", "archived", "deletedAt") AS k,
             memory_totals_byte_share("key", "archived", "byteSize") AS b FROM old_rows
    ) d GROUP BY "ownerGaii" HAVING sum(k) <> 0 OR sum(b) <> 0;
  END IF;
  RETURN NULL;
END
$$;

-- The totals again, from the rows.
DELETE FROM "MemoryTotals";
INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
SELECT "ownerGaii", sum(memory_totals_key_share("key", "archived", "deletedAt")),
       sum(memory_totals_byte_share("key", "archived", "byteSize"))
FROM "Memory" GROUP BY "ownerGaii"
HAVING sum(memory_totals_key_share("key", "archived", "deletedAt")) <> 0
    OR sum(memory_totals_byte_share("key", "archived", "byteSize")) <> 0;

-- After the count, so the grants are not locked while the rows are counted. Mirrors
-- safeAddColumn('app_grants', 'endedByOwnerAt') in providers/sqlite/schema.ts.
ALTER TABLE "AppGrant" ADD COLUMN IF NOT EXISTS "endedByOwnerAt" TIMESTAMPTZ;
