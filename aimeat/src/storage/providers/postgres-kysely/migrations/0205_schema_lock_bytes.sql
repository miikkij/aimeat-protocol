-- 0205_schema_lock_bytes.sql
-- The size of a schema lock: the UTF-8 length of its schema and its semantic context as the node writes
-- them (storage/schema-lock-size.ts lockBytes). The limit on the size of one account's or one organism's
-- locks together adds these up without reading the schemas, and both databases count alike, which the
-- text of a JSONB value does not. NULL on a row written before this version, or by it during a deploy:
-- the store then measures the text (security review portion 72, F-7e4aeccbbb and F-8b85baf2ef).
-- Mirrors safeAddColumn('schemas' and 'account_schema_locks', 'bytes') in providers/sqlite/schema.ts.
-- This file only adds.

ALTER TABLE "SchemaLock" ADD COLUMN IF NOT EXISTS "bytes" INTEGER;
ALTER TABLE "AccountSchemaLock" ADD COLUMN IF NOT EXISTS "bytes" INTEGER;
