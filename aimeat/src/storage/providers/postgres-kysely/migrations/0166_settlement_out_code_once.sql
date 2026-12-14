-- 0166_settlement_out_code_once.sql
--
-- One outbound settlement per tracking code on this node, and its morsels returned at most once
-- (federation phase 5, finding M2).
--
-- POST /v1/federation/settle/outbound takes the morsels from the operator's own account and writes a
-- federation_settlement_out row keyed by the tracking code; when the peer refuses, it gives them back
-- with a federation_settlement_out_returned row. Two copies of the same request at the same moment, or
-- the same code from another account here, would each find no row and each debit, or each give back.
-- These unique indexes make the database refuse the second row, so the second copy writes nothing.
--
-- The rows of these types are new on 2026-12-14. Rows that already repeat a code (written by a test
-- of the first version of the route) are left as they are and kept out of the index by id, every one
-- but the oldest of each code, as 0122 does, so a new copy is still refused. This file changes no row.
--
-- Mirrors settleOutOncePerTrackingCode in providers/sqlite/schema-settlement-once.ts.

DO $$
DECLARE
  t text;
  idx text;
  repeated text;
BEGIN
  FOREACH t IN ARRAY ARRAY['federation_settlement_out', 'federation_settlement_out_returned'] LOOP
    idx := CASE t WHEN 'federation_settlement_out' THEN 'Transaction_settlement_out_code_once'
                  ELSE 'Transaction_settlement_out_returned_code_once' END;
    SELECT string_agg(quote_literal(d."id"), ', ') INTO repeated
      FROM (
        SELECT "id", row_number() OVER (PARTITION BY "trackingCode" ORDER BY "timestamp", "id") AS n
          FROM "Transaction"
         WHERE "type" = t AND "trackingCode" IS NOT NULL
      ) d
     WHERE d.n > 1;
    IF repeated IS NULL THEN
      EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS %I ON "Transaction" ("trackingCode") WHERE "type" = %L', idx, t);
    ELSE
      RAISE WARNING '0166_settlement_out_code_once: % rows that repeat a tracking code are kept out of the new unique index: %', t, repeated;
      EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS %I ON "Transaction" ("trackingCode") WHERE "type" = %L AND "id" NOT IN (%s)', idx, t, repeated);
    END IF;
  END LOOP;
END $$;
