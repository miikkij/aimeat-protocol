/**
 * @file src/services/federation/network/relations.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The relation a node keeps with another node when more than one network links the two
 *   (finding L4 of federation phase 4, doc-mxmp8be9l8tj).
 *
 *   ONE PEER ROW, MANY NETWORKS. A node has one peer row per other node. Before this module the first
 *   network to link a pair owned the row: a second network that also linked the pair recorded it as
 *   an operator's link and left it alone, so it neither widened the relation its own rules gave nor
 *   kept the link when the first network withdrew its member. Now every network that links the pair
 *   gives its part, and the row gets their sum: the highest of their tiers and every flag one of
 *   them allows, held to that tier (the roles' rule: when several rules match, the rights add up).
 *   When one network drops its part the row falls back to what the others still give, and it is
 *   parked only when none does.
 *
 *   THE PARTS. A network links this node with another in three ways, and each counts:
 *     - as a MEMBER, a relation this node made with another member (Membership.connections);
 *     - as a MEMBER, the link to the network's hub that the join made (Membership.hubLinkMadeByNetwork);
 *     - as the HUB, the link to a member of a network this node runs (HubNetwork.members).
 *   The rules a member part comes from are read again from the signed text the membership holds, so a
 *   relation is never computed from rules the hub did not sign.
 *
 *   WHAT THE NETWORKS LAST APPLIED is kept per row in one record (`network.applied.<nodeId>`), so a
 *   change by one network sees the row as the networks left it, and an operator's change by hand is
 *   only tightened (links.ts applyRelation). An operator's own link, made by no network, stays theirs:
 *   the callers do not bring such a row under the networks.
 * @structure hubKeysOf() · memberDocuments() · NetworkPart · networkRelations() · applyNetworkRelations()
 *   · networkMadeRow() · recordApplied()
 * @usage
 *   const out = await applyNetworkRelations(deps, nodeId, { add: { ref: m, role: theirs.role } });
 * @version-history
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.0.1 — 2026-12-14 — A row a network makes records what it applied at once, and a row phase 1 made
 *     takes its prior from the network that made it: a second network's connect no longer undoes an
 *     operator's change by hand (change-prover run).
 *   v1.0.0 — 2026-12-14 — Initial (finding L4 of federation phase 4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { clampFlagsToTier, coerceTier, tierRank, type PeerTier, type TierFlags } from '../tiers.js';
import {
  REVOCATIONS_KIND, RULES_KIND, ROLE_FLAG_NAMES, readSignedDocument, relationBetween,
  type HubKeys, type NetworkRevocations, type NetworkRules,
} from './documents.js';
import { updateRecord } from '../../record-cas.js';
import { hubSideFlags } from './admission.js';
import { cappedForMembership, type UnvouchedSetting } from '../anchor/store.js';
import { applyRelation, type AppliedLink } from './links.js';
import { NETWORK_GAII, listHubNetworks, listMemberships, recordConnection, type Membership, type MembershipRef } from './store.js';

type Refusal = { ok: false; status: number; code: string; message: string };
type Relation = { tier: PeerTier; flags: TierFlags };

export const hubKeysOf = (m: Pick<Membership, 'hubPublicKey' | 'hubPqPublicKey'>): HubKeys => ({ publicKey: m.hubPublicKey, pqPublicKey: m.hubPqPublicKey ?? null });

/** The rules and revocations a member holds, read again from their signed text. */
export async function memberDocuments(m: Membership): Promise<{ rules: NetworkRules; revocations: NetworkRevocations | null } | Refusal> {
  const rules = await readSignedDocument<NetworkRules>(m.rules, RULES_KIND, hubKeysOf(m));
  if (!rules.ok) return rules;
  if (!m.revocations) return { rules: rules.document, revocations: null };
  const rev = await readSignedDocument<NetworkRevocations>(m.revocations, REVOCATIONS_KIND, hubKeysOf(m));
  return rev.ok ? { rules: rules.document, revocations: rev.document } : rev;
}

const sameRef = (a: MembershipRef, b: MembershipRef): boolean => a.network === b.network && a.hub === b.hub;

/** The sum of relations: the highest tier, every flag one of them allows, held to that tier. */
function sumOf(relations: Relation[]): Relation | null {
  if (relations.length === 0) return null;
  let tier = relations[0].tier;
  for (const r of relations) if (tierRank(coerceTier(r.tier)) > tierRank(coerceTier(tier))) tier = r.tier;
  const flags: TierFlags = { ...relations[0].flags, federationAuthScopes: [] };
  for (const n of ROLE_FLAG_NAMES) flags[n] = relations.some(r => r.flags[n] === true);
  flags.peerMode = relations.every(r => r.flags.peerMode === 'private') ? 'private' : relations[0].flags.peerMode;
  return { tier, flags: clampFlagsToTier(tier, flags) };
}

/** One network's part in the row with a node. */
export interface NetworkPart { ref: MembershipRef; as: 'member' | 'member-hub' | 'hub'; relation: Relation }

interface PartOptions {
  /** Networks whose part is being dropped. */
  except?: MembershipRef[];
  /** A relation a network makes now as a member, not yet recorded. */
  add?: { ref: MembershipRef; role: string; agreement?: string };
}

/** Every part the networks give the row with `nodeId` now. */
export async function networkRelations(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'> & UnvouchedSetting, nodeId: string, opts: PartOptions = {},
): Promise<NetworkPart[]> {
  const parts: NetworkPart[] = [];
  const skip = (ref: MembershipRef) => opts.except?.some(e => sameRef(e, ref)) ?? false;
  for (const m of await listMemberships(storage)) {
    const ref = { network: m.network, hub: m.hub };
    if (skip(ref)) continue;
    const docs = await memberDocuments(m);
    if ('ok' in docs) continue;
    const adding = opts.add && sameRef(opts.add.ref, ref) ? opts.add : null;
    const conn = (m.connections ?? []).find(c => c.nodeId === nodeId && !c.droppedAt && c.madeByNetwork);
    const role = adding?.role ?? conn?.role;
    // Held to the ceiling the anchors give this network (and across an agreement, the partner's too).
    const relation = await cappedForMembership(storage, config, m, role ? relationBetween(docs.rules, m.role, role) : null, adding ? adding.agreement : conn?.agreement);
    if (relation) parts.push({ ref, as: 'member', relation });
    if (m.hub === nodeId && m.hubLinkMadeByNetwork) {
      const mine = docs.rules.roles.find(r => r.id === m.role);
      const toHub = await cappedForMembership(storage, config, m, mine ? hubSideFlags(mine) : null);
      if (toHub) parts.push({ ref, as: 'member-hub', relation: toHub });
    }
  }
  const at = Date.now();
  for (const n of await listHubNetworks(storage)) {
    const ref = { network: n.id, hub: config.nodeId };
    if (skip(ref)) continue;
    const member = n.members.find(x => x.nodeId === nodeId && !x.revokedAt && !x.supersededAt && Date.parse(x.expiresAt) > at);
    const role = member ? n.roles.find(r => r.id === member.role) : undefined;
    if (role) parts.push({ ref, as: 'hub', relation: hubSideFlags(role) });
  }
  return parts;
}

const APPLIED_PREFIX = 'network.applied.';
const appliedKey = (nodeId: string) => APPLIED_PREFIX + nodeId;

async function readApplied(storage: Storage, nodeId: string): Promise<AppliedLink | undefined> {
  const v = (await storage.getMemory(NETWORK_GAII, appliedKey(nodeId)))?.value as AppliedLink | undefined;
  return v && typeof v === 'object' && typeof v.tier === 'string' ? v : undefined;
}

/**
 * What the network that made the row with `nodeId` applied to it, for a row no record holds yet (a
 * row phase 1 made): the relation a network recorded on its connection, or the link to its hub. A
 * second network that connects the pair must see an operator's change to that row as a change
 * (change-prover run on phase 4, 2026-12-14).
 */
async function madeByApplied(storage: Storage, nodeId: string): Promise<AppliedLink | undefined> {
  for (const m of await listMemberships(storage)) {
    const conn = (m.connections ?? []).find(c => c.nodeId === nodeId && !c.droppedAt && c.madeByNetwork && c.applied);
    if (conn?.applied) return conn.applied;
    if (m.hub === nodeId && m.hubLinkMadeByNetwork && m.hubLinkApplied) return m.hubLinkApplied;
  }
  return undefined;
}

/** Record what the networks applied to the row with `nodeId`, for a row a network just made. */
export async function recordApplied(storage: Storage, nodeId: string, applied: AppliedLink): Promise<void> {
  await updateRecord(storage, NETWORK_GAII, appliedKey(nodeId), v => v, () => applied, { tag: 'federation-network' });
}

/**
 * Whether the row with `nodeId` is one the networks made: some network gives it a part now, or the
 * networks applied a relation to it before. A row neither holds is an operator's own link.
 */
export async function networkMadeRow(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, nodeId: string, opts: PartOptions = {}): Promise<boolean> {
  if (await readApplied(storage, nodeId)) return true;
  return (await networkRelations(storage, config, nodeId, { except: opts.except })).length > 0;
}

/**
 * Give the row with `nodeId` the sum of the parts the networks give it now. `prior` is what was
 * applied before when no record holds it yet (a row phase 1 made). Parks the row when no part is
 * left. Records the applied sum, and on every member relation to the node, what was applied.
 */
export async function applyNetworkRelations(
  deps: { storage: Storage; peers: Map<string, PeerInfo>; config: Pick<AimeatConfig, 'nodeId'> }, nodeId: string,
  opts: PartOptions & { prior?: AppliedLink } = {},
): Promise<{ outcome: 'parked' | 'updated' | 'unchanged' | 'no-link'; applied?: AppliedLink; parts: NetworkPart[] }> {
  const parts = await networkRelations(deps.storage, deps.config, nodeId, opts);
  const sum = sumOf(parts.map(p => p.relation));
  const prior = (await readApplied(deps.storage, nodeId)) ?? opts.prior ?? await madeByApplied(deps.storage, nodeId);
  const out = await applyRelation(deps, nodeId, prior, sum);
  if (out.outcome === 'parked' || !sum) {
    if (await deps.storage.getMemory(NETWORK_GAII, appliedKey(nodeId))) await deps.storage.deleteMemory(NETWORK_GAII, appliedKey(nodeId));
  } else if (out.applied) {
    const applied = out.applied;
    await updateRecord(deps.storage, NETWORK_GAII, appliedKey(nodeId), v => v, () => applied, { tag: 'federation-network' });
    for (const m of await listMemberships(deps.storage)) {
      const conn = (m.connections ?? []).find(c => c.nodeId === nodeId && !c.droppedAt && c.madeByNetwork);
      if (conn && parts.some(p => p.as === 'member' && sameRef(p.ref, m))) {
        await recordConnection(deps.storage, { network: m.network, hub: m.hub }, { ...conn, applied: out.applied });
      }
    }
  }
  return { ...out, parts };
}
