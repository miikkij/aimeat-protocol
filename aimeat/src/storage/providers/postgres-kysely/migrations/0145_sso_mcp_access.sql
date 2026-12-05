-- 0145_sso_mcp_access.sql
--
-- MCP Enterprise-Managed Authorization: an organisation's identity provider decides who may connect
-- an AI to this node over MCP (services/sso/ema/).
--
--   "SsoConnection"."mcpAccess"   JSON: the issuer whose identity assertions (ID-JAG) the MCP token
--                                 endpoint accepts for this connection, the address of its signing
--                                 keys, the claim that lists a person's groups, and which ready-made
--                                 permission set each group gives. NULL on every existing row: no
--                                 issuer is trusted. On the connection's own row, beside "saml",
--                                 because it is server-trusted configuration no principal-writable
--                                 namespace may carry.
--
--   "Agent"."managedBy"           The id of the SSO connection whose identity provider connected the
--                                 agent, or NULL. Such an agent was made without the owner's
--                                 approval step, and its permissions are bounded on every request by
--                                 the connection's group map (auth/effective-scopes.ts).
--   "Agent"."managedGroups"       A JSON list in TEXT, as "taskStartFloor" is: the mapped groups the
--                                 last accepted assertion carried. NULL on every other agent.
--
-- Mirrors the SQLite columns in schema.ts and schema-columns-agents.ts.

ALTER TABLE "SsoConnection" ADD COLUMN IF NOT EXISTS "mcpAccess" jsonb;

-- The MCP token endpoint's auth read: an assertion's issuer -> this index -> the connection. Unique,
-- because one issuer resolving to two connections would leave open whose accounts an assertion
-- reaches.
CREATE UNIQUE INDEX IF NOT EXISTS "SsoConnection_mcpIssuer_key"
  ON "SsoConnection" (("mcpAccess"->>'issuer')) WHERE "mcpAccess" IS NOT NULL;

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "managedBy" TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "managedGroups" TEXT;
