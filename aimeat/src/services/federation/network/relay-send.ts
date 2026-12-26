/**
 * @file src/services/federation/network/relay-send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sender's half of a relayed envelope (federation phase 5.1, decision V1): a message,
 *   read receipt or reaction for a node this node has no direct link with goes through the hub of a
 *   network both are in.
 *
 *   For each network this node is a member of, it asks the hub where the target is
 *   (GET /v1/federation/networks/:id/members/:nodeId, signed as a member). A hub that knows the target
 *   as a member this node may message answers its credential; this node checks the hub signed it,
 *   reads the target's encryption bundle from the target's card and checks the target's node key
 *   signed it (auth/node-enc-key.ts verifyEncryptionBundle), so neither the hub nor anyone between can
 *   put a key of its own in. Then it seals the inside for the target and hands the envelope to the hub
 *   (POST /v1/federation/networks/:id/relay). The hub's answer is the target's answer.
 *
 *   ACROSS AN AGREEMENT (phase 5.2, decision V4). A hub with no member of that id asks the partner hubs
 *   of its network's agreements, and an answer from one of them comes with `via` (the partner network,
 *   its hub and the agreement). Then the credential is checked with the partner hub's key from this
 *   node's own copy of that agreement, never with a key the answer brings, and the envelope names the
 *   partner network as the receiver's (relay-envelope.ts buildEnvelope `across`). It still goes to
 *   this node's own hub, which passes it to the partner hub.
 *
 *   No route at all (no network knows the target) answers `no_route`, which the caller treats as it
 *   treated a missing peer before: the message stays queued for the retry job.
 * @structure relaySend() · targetBundle() · keepBundle() · findMember() · networkKeysOf() · RelayOutcome
 * @version-history
 *   2026-12-24 — networkKeysOf(): the keys this node's networks name for a node id, and whether every hub answered.
 *   2026-12-23 — A target is sent to by the key that is its own, whichever network names it first
 *     (node-keys.ts); the hub lookup moved to hub-lookup.ts; the request to the hub is signed whole
 *     (member-request.ts) (security review portion 47).
 *   v1.3.0 — 2026-12-16 — A target that is away is sealed for with the bundle last read from its card, so the hub can keep the envelope (federation phase B.4).
 *   v1.2.0 — 2026-12-15 — A sent outcome names the target's key, which a signed work step's answer is read with (federation phase 5.3).
 *   v1.1.0 — 2026-12-15 — A member of a partner network across an agreement (federation phase 5.2).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { signMemberRequest } from './member-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readNodeCard } from '../../node/card.js';
import { verifyEncryptionBundle, type EncryptionBundle } from '../../../auth/node-enc-key.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import type { MembershipCredential } from './documents.js';
import { listMemberships, NETWORK_GAII, type Membership } from './store.js';
import { askHub, type Found } from './internal/hub-lookup.js';
import { checkNodeKey, claimOf, voucherFirst } from './node-keys.js';
import { buildEnvelope, type RelayType } from './internal/relay-envelope.js';

/** What came of a relayed send: the target's answer through the hub, or no network that knows the target. */
export type RelayOutcome =
  /** `key`: the target node's key, as its membership credential names it, for a signed answer inside `json`. */
  | { route: true; network: string; hub: string; ok: true; status: number; json: unknown; key: string; agreement?: string }
  | { route: true; network: string; hub: string; ok: false; message: string }
  | { route: false; reason: string };

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> };

type Member = { membership: Membership } & Found;

/**
 * The first network of this node whose hub knows `targetNode` as a member this node may message, and
 * names it by the key that is that node's (node-keys.ts): the membership and the target's credential,
 * checked. The network that vouched for the key is asked first. `refused` is the reason when a network
 * knows the node but the key is not taken from it; null when none knows it. Never throws.
 */
async function route(deps: Deps, targetNode: string): Promise<Member | { membership: Membership; refused: string } | null> {
  let refused: { membership: Membership; refused: string } | null = null;
  try {
    const live = (await listMemberships(deps.storage)).filter(m => Date.parse(m.expiresAt) > Date.now());
    for (const m of await voucherFirst(deps.storage, live, targetNode)) {
      const out = await askHub(deps, m, targetNode);
      if (out.answer !== 'found') continue;
      const key = await checkNodeKey(deps, claimOf(out.found.credential, m));
      if (key.ok) return { membership: m, ...out.found };
      refused = refused ?? { membership: m, refused: key.code.toLowerCase() };
    }
  } catch (err) {
    logger.warn('relay-send: no route to the node could be worked out', { node: targetNode, error: (err as Error).message });
  }
  return refused;
}

/** route() for a caller that only needs the member: null when no network knows it by its own key. */
export async function findMember(deps: Deps, targetNode: string): Promise<Member | null> {
  const found = await route(deps, targetNode);
  return found && !('refused' in found) ? found : null;
}

/**
 * The keys this node's networks name for `nodeId`. `unanswered` when a hub could not be asked or its
 * answer could not be read, so a member of that id may exist. A hub that says it has no such member, or
 * that this node is no member any more, gives this node no route to one, so it counts as an answer. Memberships that cannot be read throw.
 */
export async function networkKeysOf(deps: Deps, nodeId: string): Promise<{ keys: string[]; unanswered: boolean }> {
  const keys: string[] = [];
  let unanswered = false;
  for (const m of (await listMemberships(deps.storage)).filter(x => Date.parse(x.expiresAt) > Date.now())) {
    try {
      const r = await askHub(deps, m, nodeId);
      if (r.answer === 'found') keys.push(r.found.credential.public_key);
      else if (r.answer === 'unreachable') unanswered = true;
    } catch (err) {
      logger.warn('relay-send: a hub could not be asked for a node id', { network: m.network, hub: m.hub, error: (err as Error).message });
      unanswered = true;
    }
  }
  return { keys, unanswered };
}

/**
 * Send `payload` of `type` to node `targetNode` through the first network whose hub knows it. Never
 * throws: a failure on the way is an outcome the caller files.
 */
export async function relaySend(deps: Deps, type: RelayType, targetNode: string, payload: unknown): Promise<RelayOutcome> {
  const found = await route(deps, targetNode);
  if (!found) return { route: false, reason: 'no_network_knows_the_target' };
  const m = found.membership;
  const base = { route: true as const, network: m.network, hub: m.hub };
  if ('refused' in found) return { ...base, ok: false, message: found.refused };
  const cred = found.credential;
  const bundle = await targetBundle(deps, targetNode, cred);
  if (typeof bundle === 'string') return { ...base, ok: false, message: bundle };
  const envelope = await buildEnvelope(deps.storage, deps.config.nodeId, { membership: m, type, toNode: targetNode, toBundle: bundle, payload, ...(found.across ? { across: found.across } : {}) });
  if (!envelope) return { ...base, ok: false, message: 'no_node_key' };
  const url = `${stripTrailingSlashes(m.hubUrl)}/v1/federation/networks/${encodeURIComponent(m.network)}/relay`;
  const body = JSON.stringify({ envelope });
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url, body });
  const sent = await peerFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!sent.ok) return { ...base, ok: false, message: sent.message };
  return { ...base, ok: true, status: sent.status, json: sent.json ?? null, key: cred.public_key, ...(found.across ? { agreement: found.across.agreement } : {}) };
}

/**
 * The target's encryption bundle: from its card, and when the card cannot be read (the node is away),
 * the one last read from it. The bundle is signed with the target's node key, so a kept one is checked
 * against the key the hub's credential names exactly as a fresh one is; an envelope sealed with it
 * reaches the hub, which keeps it until the node is back (relay-hold.ts, federation phase B.4).
 */
async function targetBundle(deps: Deps, targetNode: string, cred: MembershipCredential): Promise<EncryptionBundle | string> {
  const card = await readNodeCard(cred.node_url, deps.config.federationTimeoutMs);
  if (card.ok) {
    if (card.nodeId !== targetNode || card.publicKey !== cred.public_key) return 'target_card_unreadable';
    const fresh = await verifyEncryptionBundle(card.encryption, targetNode, cred.public_key);
    if (!fresh) return 'target_encryption_key_unverified';
    await keepBundle(deps.storage, targetNode, cred.public_key, fresh);
    return fresh;
  }
  const kept = (await deps.storage.getMemory(NETWORK_GAII, bundleKey(targetNode)))?.value as KeptBundle | null | undefined;
  if (!kept || kept.public_key !== cred.public_key) return 'target_card_unreadable';
  return await verifyEncryptionBundle(kept.encryption, targetNode, cred.public_key) ?? 'target_card_unreadable';
}

interface KeptBundle { public_key: string; encryption: EncryptionBundle }
const bundleKey = (node: string) => `enc.${node}`;

/** Keep the last verified bundle of a node; written only when it changed. Never throws. */
async function keepBundle(storage: Storage, node: string, publicKey: string, encryption: EncryptionBundle): Promise<void> {
  try {
    await updateRecord(storage, NETWORK_GAII, bundleKey(node), v => v as KeptBundle | null,
      cur => cur && cur.public_key === publicKey && JSON.stringify(cur.encryption) === JSON.stringify(encryption)
        ? UNCHANGED : { public_key: publicKey, encryption },
      { tag: 'federation-enc', ttlHours: 24 * 30 });
  } catch (err) {
    logger.warn('relay-send: the target\'s encryption key could not be kept', { node, error: (err as Error).message });
  }
}
