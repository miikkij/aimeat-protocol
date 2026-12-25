-- 0188_account_schema_lock.sql
-- The schema locks an ordinary account sets. A lock governs the records of the account that set it and
-- no other account's (Core 6.6), so its key is (account, key pattern, apply to). "SchemaLock" keeps the
-- node-wide locks: an organism's, a registered CSM's, the node's own and the operator's.
-- "account" is the bare owner name; the rows go with the account (methods/owner-cascade.ts).
-- The rows ordinary accounts hold in "SchemaLock" move here at start (services/schema-lock/move-to-accounts.ts).
-- Mirrors account_schema_locks in providers/sqlite/schema-tables-1.ts. This file only adds.

CREATE TABLE IF NOT EXISTS "AccountSchemaLock" (
    "account" TEXT NOT NULL,
    "keyPattern" TEXT NOT NULL,
    "applyTo" TEXT NOT NULL,
    "schemaJson" JSONB NOT NULL,
    "schemaMode" TEXT NOT NULL DEFAULT 'open',
    "lockedBy" TEXT NOT NULL,
    "setAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "semanticContext" JSONB,

    CONSTRAINT "AccountSchemaLock_pkey" PRIMARY KEY ("account", "keyPattern", "applyTo")
);
