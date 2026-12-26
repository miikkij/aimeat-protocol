-- 0192_ledger_id_once.sql
--
-- A ledger row's id is written once (security review portion 60).
--
-- "Transaction"."txId" is the ledger's own id of a row, and callers read a refused repeat as an answer:
-- the refund of a pacing pack writes a row whose id names the sale, so that a second report of the same
-- refund takes nothing (commerce/pacing-pack.ts), and the restore of a backup counts a refused id as a
-- row that is already there (services/node-admin/restore.ts). SQLite has the id as the primary key of
-- its table. Here nothing was unique, so both writes were taken.
--
-- This file changes no row. When ids repeat already (a backup restored twice), the repeats are not
-- listed by id, because they can be a whole ledger and a list that long does not fit in an index: the
-- index then covers the rows from this moment on, and a new repeat of a new row is refused.

DO $$
DECLARE
  repeats bigint;
BEGIN
  SELECT count(*) INTO repeats FROM (SELECT 1 FROM "Transaction" GROUP BY "txId" HAVING count(*) > 1) d;
  IF repeats = 0 THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_txId_once" ON "Transaction" ("txId")';
  ELSE
    RAISE WARNING '0192_ledger_id_once: % ledger ids repeat; the new unique index covers the rows written from now on', repeats;
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_txId_once" ON "Transaction" ("txId") WHERE "timestamp" >= %L::timestamp', (now() AT TIME ZONE 'UTC')::timestamp(3));
  END IF;
END $$;
