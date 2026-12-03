-- 0141_peer_pq_key_pin.sql
--
-- A federation peer's ML-DSA-65 public key, pinned from the first post-quantum request signature
-- this node verified from it, and when it was pinned.
--
-- WHY. From 2026-12-03 a node signs every request to a peer with its ML-DSA-65 key beside the
-- Ed25519 signature (auth/pq-request.ts). Once this node has verified one such signature from a
-- peer, a request from that peer without it is refused, so an attacker who can break Ed25519 cannot
-- strip the post-quantum half (decision of 2026-12-03, "Once a peer has published an ML-DSA key, an
-- Ed25519-only message from it is refused").
--
-- NULL for every existing row: no peer has been pinned yet. A save that carries no key keeps the
-- stored one while the peer's Ed25519 key is unchanged (methods/federation.ts); a new Ed25519 key
-- drops it, because the ML-DSA key is derived from the same seed.
-- Mirrors the SQLite columns added in schema.ts.

ALTER TABLE "FederationPeer" ADD COLUMN IF NOT EXISTS "pqPublicKey" TEXT;
ALTER TABLE "FederationPeer" ADD COLUMN IF NOT EXISTS "pqPinnedAt" TIMESTAMPTZ;
-- The same pin for a genesis peer; an update that changes its publicKey drops it.
ALTER TABLE "GenesisPeer" ADD COLUMN IF NOT EXISTS "pqPublicKey" TEXT;
ALTER TABLE "GenesisPeer" ADD COLUMN IF NOT EXISTS "pqPinnedAt" TIMESTAMPTZ;
