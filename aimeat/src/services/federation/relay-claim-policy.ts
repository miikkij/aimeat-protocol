/**
 * @file src/services/federation/relay-claim-policy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The relay-claim setting of a peer, and which peers relay here with a signed claim.
 *
 *   EVERY RELAY CARRIES A CLAIM. The gate (src/middleware/relay-gate.ts) refuses a relayed request
 *   without a signed relay claim, whatever `federation.relay_claim` or a peer's own `relayClaim`
 *   holds. A peer row can still hold `optional` from a 3.x node: it is shown as the peer's setting,
 *   has no effect, and cannot be set again (parsePeerRelayClaim).
 *
 *   Each peer records when it last relayed here with a verified claim and when a relay naming it last
 *   arrived without one, so the operator can see which peers still send none and are refused.
 *
 *   WHAT THE ANSWER SAYS ABOUT A NAME. A relay without a claim is recorded on the peer it names, and
 *   that name is unproven, so the answer marks that record "name not verified" (NAME_NOT_VERIFIED) and
 *   the record of a relay with a verified claim as verified. The field a time sits in says which one it
 *   is, so records written before the mark existed read the same way.
 *
 *   WHY THE TIMES ARE COARSE. An unclaimed relay's name is typed by whoever sends it, so writing the
 *   peer row on every such request would let anyone make this node write. Each time is written at
 *   most every ten minutes, and the operator's question ("has this peer updated?") needs no more.
 * @structure
 *   - RelayClaimSetting · RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN · RELAY_CLAIM_OPTIONAL_REMOVED_IN
 *   - parsePeerRelayClaim(raw) -- the words the endpoint and the tool take: `required` and `node`
 *   - setPeerRelayClaim(storage, peers, nodeId, raw) -- the one write behind the REST route and the tool
 *   - noteRelay(storage, peer, claimed) -- the gate's record of a relay, at most every ten minutes
 *   - peerRelayClaimView / relayClaimSummary -- what the Federation answer says
 * @usage
 *   const view = peerRelayClaimView(peer);
 * @version-history
 *   v1.3.0 — 2026-12-25 — The question about this node's version is gone: effectiveRelayClaim is
 *     removed, a peer's `effective` is always `required`, and RELAY_CLAIM_OPTIONAL_REMOVED_IN is
 *     declared here again.
 *   v1.2.1 — 2026-12-23 — The setting and the relay times are written to a peer row that is still there;
 *     a removed peer is not written back (security review portion 46, F-14f2e8edd6).
 *   v1.2.0 — 2026-12-15 — The relay picture marks each record: the time of a relay with a verified
 *     claim says the name was verified, the time of one without a claim says "name not verified" and
 *     why, and the not-ready list carries the same note. The unproven record is kept (finding
 *     F-29cf179106, the developer's decision of 2026-12-15).
 *   v1.1.0 — 2026-10-12 — RELAY_CLAIM_OPTIONAL_REMOVED_IN is a version gate (Core 2026-11 FED-10,
 *     HTTP-08): from it effectiveRelayClaim answers `required` whatever the node or the peer says, and
 *     parsePeerRelayClaim refuses `optional`. The constant moved to config-federation.ts and is
 *     re-exported here.
 *   v1.0.1 — 2026-09-29 — The header says `required` is the default from 3.20.0 (config-federation.ts
 *     applies it). No code change.
 *   v1.0.0 — 2026-09-25 — Initial: the peer's own setting, the two relay times, and the versions.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { logger } from '../../utils/logger.js';

export type RelayClaimSetting = 'optional' | 'required';

/** The release from which the node-wide default is `required`; named in the Federation answer. */
export const RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN = '3.20.0';
/** The release that removed `optional`, the node's and every peer's; named in the refusal and the Federation answer. */
export const RELAY_CLAIM_OPTIONAL_REMOVED_IN = '4.0.0';
/** At most one write of each relay time per peer in this window. */
export const RELAY_SEEN_WRITE_INTERVAL_MS = 10 * 60_000;
/** The word for "follow this node's setting". The REST route also takes null. */
export const FOLLOW_NODE = 'node';

export function parsePeerRelayClaim(raw: unknown):
  { ok: true; value: RelayClaimSetting | null } | { ok: false; message: string } {
  if (raw === null || raw === FOLLOW_NODE) return { ok: true, value: null };
  if (raw === 'optional') {
    return {
      ok: false,
      message: `relay_claim 'optional' was removed in ${RELAY_CLAIM_OPTIONAL_REMOVED_IN}: a relayed request carries a signed relay claim. Set 'required' or '${FOLLOW_NODE}'.`,
    };
  }
  if (raw === 'required') return { ok: true, value: raw };
  return {
    ok: false,
    message: `relay_claim is 'optional', 'required' or '${FOLLOW_NODE}' (follow this node's federation.relay_claim).`,
  };
}

export type SetPeerRelayClaimResult =
  | { ok: true; peer: PeerInfo }
  | { ok: false; status: number; code: 'INVALID_INPUT' | 'NOT_FOUND'; message: string };

/**
 * The one implementation behind PUT /v1/federation/peers/:nodeId/relay-claim and
 * aimeat_admin_federation_relay_claim_set. Refuses before it writes; a missing value is refused
 * rather than read as "follow the node", which has its own word.
 */
export async function setPeerRelayClaim(
  storage: Storage,
  peers: Map<string, PeerInfo>,
  nodeId: string,
  raw: unknown,
): Promise<SetPeerRelayClaimResult> {
  const parsed = parsePeerRelayClaim(raw);
  if (!parsed.ok) return { ok: false, status: 400, code: 'INVALID_INPUT', message: parsed.message };
  const peer = peers.get(nodeId) ?? [...peers.values()].find(p => p.nodeId === nodeId);
  if (!peer) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Peer not found: ${nodeId}` };
  peer.relayClaim = parsed.value;
  await storage.saveFederationPeer(peer, { fields: ['relayClaim'] });
  return { ok: true, peer };
}

function isStale(iso: string | null | undefined, now: number): boolean {
  const then = iso ? Date.parse(iso) : NaN;
  return !Number.isFinite(then) || now - then >= RELAY_SEEN_WRITE_INTERVAL_MS;
}

/**
 * Record that a relayed request naming `peer` arrived, with a verified claim or without one. On a
 * verified claim it also pins `relayClaimAt`, the first one, which is what keeps a peer that has
 * signed from going back to sending none. Fire and forget: recording a relay must never fail it.
 */
export function noteRelay(storage: Storage, peer: PeerInfo, claimed: boolean, now: number = Date.now()): void {
  const at = new Date(now).toISOString();
  let dirty = false;
  if (claimed && !peer.relayClaimAt) { peer.relayClaimAt = at; dirty = true; }
  if (claimed && isStale(peer.lastClaimedRelayAt, now)) { peer.lastClaimedRelayAt = at; dirty = true; }
  if (!claimed && isStale(peer.lastUnclaimedRelayAt, now)) { peer.lastUnclaimedRelayAt = at; dirty = true; }
  if (!dirty) return;
  Promise.resolve(storage.saveFederationPeer(peer, { fields: ['relayClaimAt', 'lastClaimedRelayAt', 'lastUnclaimedRelayAt'] })).catch(err => {
    logger.warn('relay: could not record a relay on the peer', { peer: peer.nodeId, claimed, error: String(err) });
  });
}

/**
 * What the answer says beside a relay record written without proof. The record is kept (the
 * operator's question "has this peer updated?" needs it), but the name on it is the sender's own
 * `x-forwarded-from`, which anyone can write (F-29cf179106).
 */
export const NAME_NOT_VERIFIED = 'name not verified';
const UNCLAIMED_NOTE = `${NAME_NOT_VERIFIED}: a relay without a signed claim named this peer in x-forwarded-from, which any sender can write`;

/** One peer's relay picture, as the Federation answer shows it. */
export interface PeerRelayClaimView {
  /** The peer's own setting, or null when it follows the node. */
  setting: RelayClaimSetting | null;
  /** What the gate applies to an unclaimed relay naming this peer. */
  effective: RelayClaimSetting;
  /** When it first presented a valid claim. */
  first_signed_at: string | null;
  last_claimed_at: string | null;
  last_unclaimed_at: string | null;
  /** True beside `last_claimed_at`: the claim was signed with the peer's pinned key. Null without a record. */
  last_claimed_name_verified: true | null;
  /** False beside `last_unclaimed_at`: the record was written from the name the sender gave. Null without a record. */
  last_unclaimed_name_verified: false | null;
  /** NAME_NOT_VERIFIED and why, beside `last_unclaimed_at`; null without a record. */
  last_unclaimed_note: string | null;
  /** `signs`: it has relayed with a valid claim. `sends_none`: relays naming it arrive without one
   *  and none has ever come with one, so it is not ready for `required`; the name on those relays is
   *  not verified. `unseen`: nothing relayed. */
  state: 'signs' | 'sends_none' | 'unseen';
}

export function peerRelayClaimView(peer: PeerInfo): PeerRelayClaimView {
  // The two records tell proof apart by where they are written: the claimed time only after a
  // verified signature (relay-gate.ts), the unclaimed time from the header alone. So every record,
  // an old one included, is marked by its field, and no stored flag is needed.
  const unclaimed = peer.lastUnclaimedRelayAt ?? null;
  const claimed = peer.lastClaimedRelayAt ?? null;
  return {
    setting: peer.relayClaim ?? null,
    effective: 'required',
    first_signed_at: peer.relayClaimAt ?? null,
    last_claimed_at: claimed,
    last_unclaimed_at: unclaimed,
    last_claimed_name_verified: claimed ? true : null,
    last_unclaimed_name_verified: unclaimed ? false : null,
    last_unclaimed_note: unclaimed ? UNCLAIMED_NOTE : null,
    state: peer.relayClaimAt ? 'signs' : peer.lastUnclaimedRelayAt ? 'sends_none' : 'unseen',
  };
}

/** The node's answer, the two versions, and the peers sorted by what the operator would do. */
export interface RelayClaimSummary {
  node_setting: RelayClaimSetting;
  default_becomes_required_in: string;
  optional_removed_in: string;
  /** Relays naming these arrive without a claim and none ever came with one. */
  not_ready: string[];
  /** NAME_NOT_VERIFIED and why, when `not_ready` names a peer: the list comes from unproven names. */
  not_ready_note: string | null;
  /** These have relayed here with a valid claim. */
  ready: string[];
  /** Nothing has been relayed from these either way. */
  unseen: string[];
  /** Peers on their own setting, which a change of the node's leaves as it is. */
  kept_optional: string[];
  kept_required: string[];
}

export function relayClaimSummary(config: Pick<AimeatConfig, 'federationRelayClaim'>, peers: PeerInfo[]): RelayClaimSummary {
  const views = peers.map(p => ({ id: p.nodeId, v: peerRelayClaimView(p) }));
  const pick = (f: (v: PeerRelayClaimView) => boolean): string[] => views.filter(x => f(x.v)).map(x => x.id);
  const notReady = pick(v => v.state === 'sends_none');
  return {
    node_setting: config.federationRelayClaim,
    default_becomes_required_in: RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN,
    optional_removed_in: RELAY_CLAIM_OPTIONAL_REMOVED_IN,
    not_ready: notReady,
    not_ready_note: notReady.length
      ? `${NAME_NOT_VERIFIED}: these peers are listed from relays without a signed claim, and the name on such a relay is the sender's own word, so the list is a sign, not proof`
      : null,
    ready: pick(v => v.state === 'signs'),
    unseen: pick(v => v.state === 'unseen'),
    kept_optional: pick(v => v.setting === 'optional'),
    kept_required: pick(v => v.setting === 'required'),
  };
}
