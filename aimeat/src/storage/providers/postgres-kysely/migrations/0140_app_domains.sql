-- 0140_app_domains.sql
-- An app's own domains (types/app-domains.ts, 2026-12-01): a domain name an app owner attached to one
-- published app, so the app also runs at that address beside its <label>.apps.<apex> one.
--
-- "AppDomain" is one domain name, unique on the node. "record" is the service's whole domain record as
-- JSON text, the source of truth (services/app-domains/contract.ts); "ownerGhii", "appId" and "state"
-- are copies of its fields for the lookups. A row is replaced by ONE UPDATE conditional on "version".
--
-- Times are ISO-8601 strings from Date.toISOString(). Mirrors applyAppDomainSchema in
-- providers/sqlite/schema-app-domains.ts. This file only adds.

CREATE TABLE IF NOT EXISTS "AppDomain" (
  "domain"    TEXT PRIMARY KEY,
  "ownerGhii" TEXT NOT NULL,
  "appId"     TEXT NOT NULL,
  "state"     TEXT NOT NULL,
  "record"    TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "version"   INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS "AppDomain_app_idx" ON "AppDomain" ("appId");
CREATE INDEX IF NOT EXISTS "AppDomain_owner_idx" ON "AppDomain" ("ownerGhii");
