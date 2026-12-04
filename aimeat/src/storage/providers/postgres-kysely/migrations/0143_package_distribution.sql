-- 0143_package_distribution.sql
-- AIMEAT groups on a package repository (types/package-distribution.ts, 2026-12-04): a named group of
-- AIMEATs that private packages are distributed to. The per-package grants the pull reads are computed
-- from these rows (services/packages/distribution/distribution-grants.ts).
--
-- "PackageDistributionGroup" is one group; "ownerKind" is account or seller, "ownerRef" the account's
-- bare name or the seller node's id, "singleNode" the node of a one-member group made for one AIMEAT.
-- "PackageDistributionMember" is one AIMEAT in one group, with the key it was added with.
-- "PackageDistributionPackage" is one package distributed to one group, with its end of updates.
-- "PackageServed" is the version this repository last served a node of a package.
--
-- Times are ISO-8601 strings from Date.toISOString(). Mirrors applyPackageDistributionSchema in
-- providers/sqlite/schema-package-distribution.ts. This file only adds.

CREATE TABLE IF NOT EXISTS "PackageDistributionGroup" (
  "id"         TEXT PRIMARY KEY,
  "name"       TEXT NOT NULL,
  "ownerKind"  TEXT NOT NULL,
  "ownerRef"   TEXT NOT NULL,
  "singleNode" TEXT,
  "createdAt"  TEXT NOT NULL,
  "updatedAt"  TEXT NOT NULL,
  "createdBy"  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "PackageDistributionGroup_owner_idx" ON "PackageDistributionGroup" ("ownerKind", "ownerRef");
CREATE INDEX IF NOT EXISTS "PackageDistributionGroup_single_idx" ON "PackageDistributionGroup" ("ownerKind", "ownerRef", "singleNode");

CREATE TABLE IF NOT EXISTS "PackageDistributionMember" (
  "groupId" TEXT NOT NULL,
  "nodeId"  TEXT NOT NULL,
  "nodeKey" TEXT,
  "nodeUrl" TEXT,
  "addedAt" TEXT NOT NULL,
  "addedBy" TEXT NOT NULL,
  PRIMARY KEY ("groupId", "nodeId")
);
CREATE INDEX IF NOT EXISTS "PackageDistributionMember_node_idx" ON "PackageDistributionMember" ("nodeId");

CREATE TABLE IF NOT EXISTS "PackageDistributionPackage" (
  "groupId"        TEXT NOT NULL,
  "packageGroupId" TEXT NOT NULL,
  "updatesUntil"   TEXT,
  "channel"        TEXT NOT NULL DEFAULT 'stable',
  "terms"          TEXT,
  "since"          TEXT NOT NULL,
  "updatedAt"      TEXT NOT NULL,
  PRIMARY KEY ("groupId", "packageGroupId")
);
CREATE INDEX IF NOT EXISTS "PackageDistributionPackage_pkg_idx" ON "PackageDistributionPackage" ("packageGroupId");

CREATE TABLE IF NOT EXISTS "PackageServed" (
  "nodeId"         TEXT NOT NULL,
  "packageGroupId" TEXT NOT NULL,
  "version"        TEXT NOT NULL,
  "servedAt"       TEXT NOT NULL,
  PRIMARY KEY ("nodeId", "packageGroupId")
);
