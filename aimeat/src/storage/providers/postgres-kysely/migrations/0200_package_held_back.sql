-- 0200_package_held_back.sql
-- Who reads a package version, and an edit of a gallery listing that waits for an operator.
--
--   "Package"."archivedFrom"           The status an archived version had when it was archived. An archived
--                                      draft or withdrawn version keeps the readers it had
--                                      (services/packages/compose/package-read.ts). NULL on a version that
--                                      is not archived, and on every row archived before this column existed.
--   "TemplateListing"."proposedEdit"   The publisher's edit of an approved listing: { state, changes,
--                                      proposedAt, reason?, reviewedAt? }. The approved text stays in its own
--                                      columns (services/packages/catalogue/gallery-edit.ts). NULL when no
--                                      edit waits or was rejected, and on every older row.
--
-- Mirrors safeAddColumn('packages', 'archivedFrom') and ('template_listings', 'proposedEdit') in
-- providers/sqlite/schema.ts. This file only adds.
ALTER TABLE "Package" ADD COLUMN IF NOT EXISTS "archivedFrom" TEXT;
ALTER TABLE "TemplateListing" ADD COLUMN IF NOT EXISTS "proposedEdit" JSONB;
