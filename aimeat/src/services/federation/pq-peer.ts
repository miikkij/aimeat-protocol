/**
 * @file src/services/federation/pq-peer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The receiving side of a peer's post-quantum request signature (auth/pq-request.ts):
 *   check it, pin the peer's ML-DSA-65 key from the first one that verifies, and from then on refuse
 *   a request from that peer without one (decision of 2026-12-03, "Once a peer has published an
 *   ML-DSA key, an Ed25519-only message from it is refused").
 *
 *   ORDER. Called after the request's own Ed25519 signature verified, so the peer is who it says.
 *   - No ML-DSA signature: refused when the peer's key is pinned (PQ_SIGNATURE_REQUIRED), passes
 *     otherwise, which is how a peer on an older version keeps working.
 *   - A signature and a pinned key: verified against the pinned key, refused when it fails.
 *   - A signature and no pinned key: the key is read from the peer's own /.well-known/aimeat, taken
 *     only when that document names the peer's Ed25519 key as its `public_key`, and pinned when the
 *     signature verifies under it. A peer whose key cannot be read passes on its Ed25519 signature
 *     alone, as before, and is asked again after ten minutes.
 *
 *   THE PIN is stored on the peer (FederationPeerRecord.pqPublicKey, pqPinnedAt; migration 0141).
 *   A save without it keeps it while the peer's Ed25519 key is unchanged; a new node key drops it.
 *   A genesis peer (GenesisPeerRecord) is pinned the same way, through `save`.
 * @structure PqRefusal · PinnablePeer · genesisPinnable(storage, gp) · pqPeerRefusal(req, peer, deps) ·
 *   learnPeerPqKey(peer)
 * @usage
 *   const refusal = await pqPeerRefusal(req, gate.peer, { storage });
 *   if (refusal) return send(res, config, refusal);
 * @version-history
 *   v1.2.0 — 2026-12-23 — The pin is written to a row that is still there; it wrote the whole row and could
 *     bring a removed peer back (security review portion 46, F-14f2e8edd6).
 *   v1.1.0 — 2026-12-14 — A verified ML-DSA-65 signature is spent (auth/pq-request.ts spendPqSignature):
 *     the same signed request a second time is refused REPLAYED (F-93f1a2fa79).
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import type { Storage } from '../../storage/interface.js';
import type { FederationPeerRecord, GenesisPeerRecord } from '../../storage/interface.js';
import { checkPqRequest, carriesPqSignature, spendPqSignature, type PqSignedRequest } from '../../auth/pq-request.js';
import { ML_DSA_65, mlDsaPublicKeyProblem } from '../../auth/node-pq-key.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { logger } from '../../utils/logger.js';

export interface PqRefusal { status: number; code: string; message: string }

/** How long a peer whose ML-DSA key could not be read is not asked again. */
const RETRY_MS = 10 * 60_000;

// process-local: a second process asks the peer once more; nothing else breaks.
const unreadable = new Map<string, number>();

/**
 * The peer's ML-DSA-65 key from its own /.well-known/aimeat, or null: unreachable, no such key, or a
 * document whose `public_key` is not the Ed25519 key this node holds for the peer.
 */
export async function learnPeerPqKey(peer: Pick<PinnablePeer, 'nodeId' | 'url' | 'publicKey'>, now = Date.now()): Promise<string | null> {
  const last = unreadable.get(peer.nodeId);
  if (last !== undefined && now - last < RETRY_MS) return null;
  const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/.well-known/aimeat`, {}, { timeoutMs: 5_000, maxBytes: 256 * 1024 });
  const data = answer.ok ? (answer.json as { data?: { public_key?: unknown; public_keys?: Array<{ alg?: unknown; public_key?: unknown }> } } | undefined)?.data : undefined;
  const key = data?.public_key === peer.publicKey
    ? data.public_keys?.find(k => k.alg === ML_DSA_65)?.public_key
    : undefined;
  if (typeof key !== 'string' || mlDsaPublicKeyProblem(key) !== null) {
    unreadable.set(peer.nodeId, now);
    logger.info('federation: no ML-DSA-65 key read from the peer; its requests pass on Ed25519 alone for now', { peer: peer.nodeId });
    return null;
  }
  unreadable.delete(peer.nodeId);
  return key;
}

/** A peer whose ML-DSA-65 key can be pinned: a federation peer, or a genesis peer seen through these fields. */
export interface PinnablePeer {
  nodeId: string;
  url: string;
  publicKey: string;
  pqPublicKey?: string | null;
  pqPinnedAt?: string | null;
}

/** A genesis peer as pqPeerRefusal reads it, and the save that writes its pin back. */
export function genesisPinnable(
  storage: Pick<Storage, 'updateGenesisPeer'>, gp: GenesisPeerRecord,
): { peer: PinnablePeer; save: (peer: PinnablePeer) => Promise<unknown> } {
  return {
    peer: { nodeId: gp.genesisNodeId, url: gp.genesisUrl, publicKey: gp.publicKey, pqPublicKey: gp.pqPublicKey ?? null, pqPinnedAt: gp.pqPinnedAt ?? null },
    save: (p) => storage.updateGenesisPeer(gp.id, { pqPublicKey: p.pqPublicKey ?? null, pqPinnedAt: p.pqPinnedAt ?? null }),
  };
}

/**
 * The refusal for a request from `peer`, or null when it may pass. See the file header for the order.
 * The pin is saved with `save` when given (a genesis peer), else as the federation peer it is.
 */
export async function pqPeerRefusal(
  req: PqSignedRequest, peer: PinnablePeer,
  deps: { storage?: Pick<Storage, 'saveFederationPeer'>; save?: (peer: PinnablePeer) => Promise<unknown>; now?: number; learn?: typeof learnPeerPqKey },
): Promise<PqRefusal | null> {
  const now = deps.now ?? Date.now();
  if (!carriesPqSignature(req)) {
    if (!peer.pqPublicKey) return null;
    return {
      status: 401, code: 'PQ_SIGNATURE_REQUIRED',
      message: `The sending node has signed its requests with ML-DSA-65 since ${peer.pqPinnedAt ?? 'earlier'}, so this node refuses one from it without that signature.`,
    };
  }
  const key = peer.pqPublicKey ?? await (deps.learn ?? learnPeerPqKey)(peer, now);
  if (!key) return null;
  const check = checkPqRequest(req, key, now);
  if (check.present && !check.ok) return { status: 401, code: 'PQ_SIGNATURE_INVALID', message: check.reason };
  // Single use: the same signed request again within its window is a replay (auth/pq-request.ts).
  if (check.present && !await spendPqSignature(req, now)) {
    return { status: 401, code: 'REPLAYED', message: 'This signed request was already received. A node signs every request anew.' };
  }
  if (!peer.pqPublicKey) {
    peer.pqPublicKey = key;
    peer.pqPinnedAt = new Date(now).toISOString();
    if (deps.save) await deps.save(peer);
    // Only the pin, and only of a row that is still there under this key: the peer took time to answer,
    // and the operator may have removed it meanwhile (security review portion 46, F-14f2e8edd6).
    else if (deps.storage) await deps.storage.saveFederationPeer(peer as FederationPeerRecord, { fields: ['pqPublicKey', 'pqPinnedAt'] });
    else throw new Error('pqPeerRefusal: no way to save the pin was given');
    logger.info('federation: pinned the peer\'s ML-DSA-65 key; its requests now need that signature', { peer: peer.nodeId });
  }
  return null;
}
