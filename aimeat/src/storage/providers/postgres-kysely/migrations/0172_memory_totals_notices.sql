-- 0172_memory_totals_notices.sql
-- A notice (`notif.*`) is written under its recipient by the node, for events other accounts cause, and
-- it counted in the recipient's own memory keys, so other people's messages could use up the owner's key
-- limit (security review portion 32). The key share leaves the prefix out, as 0125 leaves out the UCP
-- records; the literals below are MEMORY_COUNT_EXCLUDED_PREFIXES in src/storage/memory-totals.ts. How
-- many notices one recipient keeps is bounded in src/services/notifications/retention.ts. "bytes" is
-- unchanged. The triggers of 0125 stay and call the replaced function.

-- No write may land between the replaced function and the count below: a write counted in under one
-- definition and out under the other would leave the total wrong for good.
LOCK TABLE "Memory" IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION memory_totals_key_share("key" TEXT, "archived" BOOLEAN, "deletedAt" TIMESTAMPTZ)
  RETURNS BIGINT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN $3 IS NULL AND NOT $2
    AND $1 NOT LIKE 'commerce.ucp.idem.%' AND $1 NOT LIKE 'commerce.ucp.session.%'
    AND $1 NOT LIKE 'notif.%' THEN 1 ELSE 0 END::BIGINT
$$;

-- The totals again, from the rows.
DELETE FROM "MemoryTotals";
INSERT INTO "MemoryTotals" ("ownerGaii", "keys", "bytes")
SELECT "ownerGaii", sum(memory_totals_key_share("key", "archived", "deletedAt")),
       sum(memory_totals_byte_share("archived", "byteSize"))
FROM "Memory" GROUP BY "ownerGaii"
HAVING sum(memory_totals_key_share("key", "archived", "deletedAt")) <> 0
    OR sum(memory_totals_byte_share("archived", "byteSize")) <> 0;
