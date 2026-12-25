-- 0189_component_name_since.sql
-- When an extension or a cortex took its name.
--
-- Since 2026-12-25 an account can keep an extension or a cortex under "<owner>/<name>" beside the
-- platform's bare "<name>". A plain name written in code that was created after its owner installed
-- their own means the owner's own; in older code it goes on meaning what it meant
-- (services/component/address.ts). The value is the ISO time of the install that created the record,
-- and no update changes it.
-- NULL = a record stored before this column, one the node ships, or a bare name its holder took back:
-- the plain name is then read as it was before.
--
-- Mirrors the SQLite columns added in schema-columns-extensions.ts. This file only adds.
ALTER TABLE "Extension" ADD COLUMN IF NOT EXISTS "nameSince" TEXT;
ALTER TABLE "CortexExtension" ADD COLUMN IF NOT EXISTS "nameSince" TEXT;
