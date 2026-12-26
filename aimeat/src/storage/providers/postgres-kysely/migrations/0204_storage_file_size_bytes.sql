-- 0204_storage_file_size_bytes.sql
-- The size of a stored file in a BIGINT. "size" is an INTEGER, so the record of a file of 2 GiB or more
-- was refused after all its bytes had reached the object store, and the upload answered 500.
--
-- "size" keeps its type here: changing it rewrites the table, the bytes of every file in the database
-- included, while the table is locked, and the previous release runs beside this one during a deploy.
-- "size" is still written, held at 2147483647, and "sizeBytes" counts only while "size" has that value
-- (../stored-file-size.ts), so a row the previous release writes meanwhile is read right. NULL on a row
-- written before this version. SQLite's INTEGER has 64 bits and needs no column.
-- This file only adds.

ALTER TABLE "StorageFile" ADD COLUMN IF NOT EXISTS "sizeBytes" BIGINT;
