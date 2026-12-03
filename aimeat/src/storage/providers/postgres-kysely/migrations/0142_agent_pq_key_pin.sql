-- 0142_agent_pq_key_pin.sql
--
-- A v2 agent's ML-DSA-65 public key, pinned from its first token exchange whose post-quantum
-- assertion verified, and when it was pinned (routes/agents-v2/token.ts).
--
-- WHY. A v2 agent exchanges a signed assertion for a short-lived token. From 2026-12-03 the agent
-- may sign it with its ML-DSA-65 key too, beside its Ed25519 key; once this node has verified one
-- such assertion, an exchange without it is refused, so an attacker who can break Ed25519 cannot
-- mint the agent's tokens (decision of 2026-12-03, "Once a peer has published an ML-DSA key, an
-- Ed25519-only message from it is refused").
--
-- NULL for every existing agent. Enrolment, which pins a new Ed25519 key, sets both back to NULL.
-- TEXT, as credentialsValidAfter is. Mirrors the SQLite columns in schema-columns-agents.ts.

ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "pqPublicKey" TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "pqPinnedAt" TEXT;
