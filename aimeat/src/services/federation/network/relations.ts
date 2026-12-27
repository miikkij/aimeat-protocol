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
 *   · networkMadeRow() · recordApplied() · setByOperator() · plainVisitor() · parkWithdrawnWhileDown()
 * @usage
 *   const out = await applyNetworkRelations(deps, nodeId, { add: { ref: m, role: theirs.role } });
 * @version-history
 *   2026-12-23 — parkWithdrawnWhileDown: a link withdrawn while the node was down is parked before it
 *     comes back (security review portion 47).
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.0.1 — 2026-12-14 — A row a network makes records what it applied at once, and a row phase 1 made
 *     takes its prior from the network that made it: a second network's connect no longer undoes an
 *     operator's change by hand (change-prover run).
 *   v1.0.0 — 2026-12-14 — Initial (finding L4 of federation phase 4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { clampFlagsToTier, coerceTier, deriveTierFlags, tierRank, type PeerTier, type TierFlags } from '../../federation-record/tiers.js';
import {
  REVOCATIONS_KIND, RULES_KIND, ROLE_FLAG_NAMES, readSignedDocument, relationBetween,
  type HubKeys, type NetworkRevocations, type NetworkRules,
} from './documents.js';
import { updateRecord } from '../../record-cas.js';
import { hubSideFlags } from './admission.js';
import { cappedForMembership, type UnvouchedSetting } from '../anchor/internal/store.js';
import { LIVENESS_RECOVERABLE } from '../../peer/registry.js';
import { appliedOf, applyRelation, sameAs, type AppliedLink } from './links.js';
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
 * Whether `row` holds rights the operator gave: they made the link themselves, or it allows more than the networks last
 * applied. A return of such a peer leaves its rights alone. A link the operator only tightened is not one of
 * these: the relation of its new role is applied to it, and it only tightens the link further (links.ts).
 */
export async function setByOperator(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, row: PeerInfo): Promise<boolean> {
  const applied = await readApplied(storage, row.nodeId) ?? await madeByApplied(storage, row.nodeId);
  if (!applied) return !await networkMadeRow(storage, config, row.nodeId);
  return applied.own === true || tierRank(coerceTier(row.tier)) > tierRank(coerceTier(applied.tier))
    || ROLE_FLAG_NAMES.some(n => row[n] === true && applied.flags[n] !== true)
    || (applied.flags.peerMode === 'private' && row.peerMode !== 'private');
}

/** What an open join leaves a peer with: the lowest tier that browses, and the rights that tier starts with. */
export const VISITOR: AppliedLink = appliedOf({ tier: 'visiting', flags: deriveTierFlags('visiting') });

/**
 * Whether `row` is as an open join leaves a peer. Nobody raised it, so a network that admits the peer with a
 * higher role gives it that role's relation.
 */
export const plainVisitor = (row: PeerInfo): boolean => sameAs(row, VISITOR);

/**
 * Park the links a network withdrew while the node was down, before 2026-12-23: a withdrawal then
 * reached only a link that was up, so such a row is still waiting for the node with the rights the
 * network gave. Done ONCE on a node, in the first sync round of this version, and noted: a withdrawal
 * now reaches such a link by itself, and a link the operator brings back afterwards is theirs. Acts only
 * on a row that is down, was last seen before the withdrawal, carries exactly what the network applied,
 * and gets nothing from any network now; every other row is left as it is. Answers the node ids it parked.
 */
export async function parkWithdrawnWhileDown(deps: { storage: Storage; peers: Map<string, PeerInfo>; config: Pick<AimeatConfig, 'nodeId'> }): Promise<string[]> {
  if (await deps.storage.getMemory(NETWORK_GAII, DOWN_LINKS_READ)) return [];
  const parked = await parkDownLinks(deps);
  await updateRecord(deps.storage, NETWORK_GAII, DOWN_LINKS_READ, v => v as { at: string; parked: string[] } | null,
    cur => cur ?? { at: new Date().toISOString(), parked }, { tag: 'federation-network' });
  return parked;
}

const DOWN_LINKS_READ = 'downlinks.read';

async function parkDownLinks(deps: { storage: Storage; peers: Map<string, PeerInfo>; config: Pick<AimeatConfig, 'nodeId'> }): Promise<string[]> {
  const down = [...deps.peers.values()].filter(p => p.status !== 'active' && LIVENESS_RECOVERABLE.has(p.status));
  if (down.length === 0) return [];
  const [memberships, hubs] = [await listMemberships(deps.storage), await listHubNetworks(deps.storage)];
  const parked: string[] = [];
  for (const row of down) {
    const withdrawn: Array<{ at: string; applied: AppliedLink }> = [];
    for (const m of memberships) {
      const c = (m.connections ?? []).find(x => x.nodeId === row.nodeId && x.madeByNetwork && x.droppedAt && x.applied);
      if (c?.droppedAt && c.applied) withdrawn.push({ at: c.droppedAt, applied: c.applied });
    }
    for (const n of hubs) {
      const last = n.members.filter(x => x.nodeId === row.nodeId).reduce<(typeof n.members)[number] | null>((a, b) => (!a || b.issuedAt > a.issuedAt ? b : a), null);
      const role = last?.revokedAt ? n.roles.find(r => r.id === last.role) : undefined;
      if (last?.revokedAt && role) withdrawn.push({ at: last.revokedAt, applied: appliedOf(hubSideFlags(role)) });
    }
    if (!withdrawn.some(w => row.lastSeen < w.at && row.addedAt < w.at && sameAs(row, w.applied))) continue;
    if ((await networkRelations(deps.storage, deps.config, row.nodeId)).length > 0) continue;
    if ((await applyRelation(deps, row.nodeId, undefined, null)).outcome === 'parked') parked.push(row.nodeId);
  }
  return parked;
}

/**
 * Give the row with `nodeId` the sum of the parts the networks give it now. `prior` is what was
 * applied before when no record holds it yet (a row phase 1 made). Parks the row when no part is
 * left. Records the applied sum, and on every member relation to the node, what was applied.
 */
export async function applyNetworkRelations(
  deps: { storage: Storage; peers: Map<string, PeerInfo>; config: Pick<AimeatConfig, 'nodeId'> }, nodeId: string,
  opts: PartOptions & { prior?: AppliedLink; newRow?: boolean } = {},
): Promise<{ outcome: 'parked' | 'updated' | 'unchanged' | 'no-link'; applied?: AppliedLink; parts: NetworkPart[] }> {
  const parts = await networkRelations(deps.storage, deps.config, nodeId, opts);
  const sum = sumOf(parts.map(p => p.relation));
  const noted = (await readApplied(deps.storage, nodeId)) ?? opts.prior ?? await madeByApplied(deps.storage, nodeId);
  // A link the operator made stays marked as theirs, until an admission writes the row anew.
  const prior = noted?.own && opts.newRow ? { tier: noted.tier, flags: noted.flags } : noted;
  const out = await applyRelation(deps, nodeId, prior, sum);
  if (out.outcome === 'parked' || !sum) {
    if (await deps.storage.getMemory(NETWORK_GAII, appliedKey(nodeId))) await deps.storage.deleteMemory(NETWORK_GAII, appliedKey(nodeId));
  } else if (out.applied) {
    const applied: AppliedLink = prior?.own ? { ...out.applied, own: true } : out.applied;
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
