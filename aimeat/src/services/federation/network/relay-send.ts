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
 * @structure relaySend() · targetBundle() · keepBundle() · findMember() · RelayOutcome
 * @version-history
 *   v1.3.0 — 2026-12-16 — A target that is away is sealed for with the bundle last read from its card, so the hub can keep the envelope (federation phase B.4).
 *   v1.2.0 — 2026-12-15 — A sent outcome names the target's key, which a signed work step's answer is read with (federation phase 5.3).
 *   v1.1.0 — 2026-12-15 — A member of a partner network across an agreement (federation phase 5.2).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { signNodeRequest } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { readNodeCard } from '../../node/card.js';
import { verifyEncryptionBundle, type EncryptionBundle } from '../../../auth/node-enc-key.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { MEMBERSHIP_KIND, readSignedDocument, type MembershipCredential } from './documents.js';
import { listMemberships, NETWORK_GAII, type Membership } from './store.js';
import { hubKeysOf } from './relations.js';
import { buildEnvelope, type RelayType } from './relay-envelope.js';
import { usableAgreements } from './agreement-member.js';

/** What came of a relayed send: the target's answer through the hub, or no network that knows the target. */
export type RelayOutcome =
  /** `key`: the target node's key, as its membership credential names it, for a signed answer inside `json`. */
  | { route: true; network: string; hub: string; ok: true; status: number; json: unknown; key: string; agreement?: string }
  | { route: true; network: string; hub: string; ok: false; message: string }
  | { route: false; reason: string };

type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> };

/** Where the hub found the target: in its own network, or in a partner network of an agreement. */
type Found = { credential: MembershipCredential; across?: { network: string; hub: string; agreement: string } };

/** The partner credential of an answer with `via`, checked with the partner hub's key from this node's copy of the agreement. */
async function acrossCredential(m: Membership, via: unknown, signed: unknown, targetNode: string): Promise<Found | null> {
  const v = via as { network?: unknown; hub?: unknown; agreement?: unknown } | null;
  if (!v || typeof v.network !== 'string' || typeof v.hub !== 'string' || typeof v.agreement !== 'string') return null;
  const a = (await usableAgreements(m)).find(x => x.id === v.agreement && x.theirs.network === v.network && x.theirs.hub === v.hub);
  if (!a) return null;
  const cred = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null });
  if (!cred.ok) return null;
  const c = cred.document;
  if (c.node_id !== targetNode || c.network !== a.theirs.network || c.hub !== a.theirs.hub || Date.parse(c.expires_at) <= Date.now()) return null;
  return { credential: c, across: { network: a.theirs.network, hub: a.theirs.hub, agreement: a.id } };
}

/** The target's credential from the hub of `m`, checked, or null when that network has no such member for this node. */
async function lookup(deps: Deps, m: Membership, targetNode: string): Promise<Found | null> {
  const hub = stripTrailingSlashes(m.hubUrl);
  const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
  const r = await peerFetch(`${hub}/v1/federation/networks/${encodeURIComponent(m.network)}/members/${encodeURIComponent(targetNode)}`, { headers }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!r.ok || r.status !== 200) return null;
  const data = (r.json as { data?: { credential?: unknown; via?: unknown } } | undefined)?.data;
  if (data?.via) return acrossCredential(m, data.via, data.credential, targetNode);
  const cred = await readSignedDocument<MembershipCredential>(data?.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!cred.ok || cred.document.node_id !== targetNode || cred.document.network !== m.network || cred.document.hub !== m.hub) return null;
  return { credential: cred.document };
}

/**
 * The first network of this node whose hub knows `targetNode` as a member this node may message: the
 * membership and the target's credential, checked. Null when none does. Never throws.
 */
export async function findMember(deps: Deps, targetNode: string): Promise<{ membership: Membership; credential: MembershipCredential; across?: Found['across'] } | null> {
  let memberships: Membership[];
  try {
    memberships = (await listMemberships(deps.storage)).filter(m => Date.parse(m.expiresAt) > Date.now());
  } catch (err) {
    logger.warn('relay-send: the memberships could not be read', { error: (err as Error).message });
    return null;
  }
  for (const m of memberships) {
    try {
      const found = await lookup(deps, m, targetNode);
      if (found) return { membership: m, ...found };
    } catch (err) {
      logger.warn('relay-send: a hub lookup failed', { network: m.network, hub: m.hub, error: (err as Error).message });
    }
  }
  return null;
}

/**
 * Send `payload` of `type` to node `targetNode` through the first network whose hub knows it. Never
 * throws: a failure on the way is an outcome the caller files.
 */
export async function relaySend(deps: Deps, type: RelayType, targetNode: string, payload: unknown): Promise<RelayOutcome> {
  let memberships: Membership[];
  try {
    memberships = (await listMemberships(deps.storage)).filter(m => Date.parse(m.expiresAt) > Date.now());
  } catch (err) {
    logger.warn('relay-send: the memberships could not be read', { error: (err as Error).message });
    return { route: false, reason: 'memberships_unreadable' };
  }
  for (const m of memberships) {
    let found: Found | null;
    try {
      found = await lookup(deps, m, targetNode);
    } catch (err) {
      logger.warn('relay-send: a hub lookup failed', { network: m.network, hub: m.hub, error: (err as Error).message });
      continue;
    }
    if (!found) continue;
    const cred = found.credential;
    const base = { route: true as const, network: m.network, hub: m.hub };
    const bundle = await targetBundle(deps, targetNode, cred);
    if (typeof bundle === 'string') return { ...base, ok: false, message: bundle };
    const envelope = await buildEnvelope(deps.storage, deps.config.nodeId, { membership: m, type, toNode: targetNode, toBundle: bundle, payload, ...(found.across ? { across: found.across } : {}) });
    if (!envelope) return { ...base, ok: false, message: 'no_node_key' };
    const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
    const sent = await peerFetch(`${stripTrailingSlashes(m.hubUrl)}/v1/federation/networks/${encodeURIComponent(m.network)}/relay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ envelope }),
    }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
    if (!sent.ok) return { ...base, ok: false, message: sent.message };
    return { ...base, ok: true, status: sent.status, json: sent.json ?? null, key: cred.public_key, ...(found.across ? { agreement: found.across.agreement } : {}) };
  }
  return { route: false, reason: 'no_network_knows_the_target' };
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
