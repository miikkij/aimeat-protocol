-- 0195_workspace_row_future_index.sql
-- The workspace rows dated later than their last write. A row space with a maximum number of rows
-- removes by the earlier of the two times (trimWorkspaceRows in methods/workspace-rows.ts), so it reads
-- these rows by "updatedAt". Partial, because few rows are dated in the future; an ordinary append does
-- not write to it. The condition is the one of that statement, word for word. A year past 9999 is
-- written '+012026-…' and sorts before every other date, hence its own test.
-- Measured at 100 000 rows and one row too many: 28 ms before the change, 969 ms with a sort of the whole
-- space, 19 ms with this index; in a space filled by one import, 217 ms without it and 58 ms with it.
-- Mirrors idx_wsrows_space_future in providers/sqlite/schema-tables-4.ts. This file only adds.

CREATE INDEX IF NOT EXISTS "WorkspaceRow_space_future_idx"
  ON "WorkspaceRow" ("organismId", "wsId", "namespace", "updatedAt", "id")
  WHERE ("occurredAt" > "updatedAt" OR substr("occurredAt", 1, 1) = '+');
