-- 0180_federation_peer_end_and_address.sql
-- Two times on a federation peer (security review portion 46, 2026-12-23).
--
-- "depeerGraceEnd": when the grace of a peer the operator is removing ends. It was kept in memory
-- only, so after a restart the peer stayed in its grace for ever and could go on settling here. NULL
-- for a peer that is not being removed; a row that is already 'depeering' without it gets an end from
-- the heartbeat cycle (services/federation/peer-end.ts), because nothing says when its grace began.
--
-- "reachedPublicAt": when this node first reached the peer at a public address. From then on a private
-- address behind the same name is refused (utils/peer-fetch.ts). NULL for every existing row: the
-- first request that reaches the peer at a public address writes it.
-- Mirrors the SQLite columns added in schema.ts. This file only adds.

ALTER TABLE "FederationPeer" ADD COLUMN IF NOT EXISTS "depeerGraceEnd" TIMESTAMPTZ;
ALTER TABLE "FederationPeer" ADD COLUMN IF NOT EXISTS "reachedPublicAt" TIMESTAMPTZ;
