-- 0145_package_instance_set.sql
--
-- Which set install an installed package belongs to, and which installed copy of each package it
-- names in expects.packages it uses (services/packages/install/package-dependencies.ts).
--
--   "PackageInstance"."setInstall"            The key of the set install's record, NULL for a
--                                             package installed on its own and for every row made
--                                             before this column existed.
--   "PackageInstance"."dependencyInstances"   { "<declared group id>": "<instance id>" }: the copy
--                                             of each named package this install's apps call. NULL
--                                             when the package names none, and on older rows, whose
--                                             update then decides it once.
--
-- Mirrors the SQLite safeAddColumn('package_instances', 'setInstall' | 'dependencyInstances', ...).
ALTER TABLE "PackageInstance" ADD COLUMN IF NOT EXISTS "setInstall" TEXT;
ALTER TABLE "PackageInstance" ADD COLUMN IF NOT EXISTS "dependencyInstances" JSONB;
