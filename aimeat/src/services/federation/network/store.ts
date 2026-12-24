/**
 * @file src/services/federation/network/store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a node keeps its networks: as HUB, one record per network it runs (roles, the
 *   signed rules and revocations, the members it issued credentials to); as MEMBER, one record per
 *   network it belongs to (its credential, the hub's address and keys, the latest rules and
 *   revocations it fetched).
 *
 *   One memory record per network on each side (a memory value is a record: CLAUDE.md, namespaces),
 *   under a system identity no person holds, written on its version (record-cas.ts) so two writers
 *   never lose each other's change. A hub's record grows with its members: at a few hundred bytes a
 *   member, the 1024 kB value ceiling holds a few thousand members, which is the scale phase 1 is
 *   built for; a larger network moves the member list to its own records (design doc-mxlf8fkmob3a).
 *
 *   The rules a member works by are the signed text it last fetched, never a copy rebuilt locally,
 *   so a member cannot be made to act on rules the hub did not sign.
 * @structure NETWORK_GAII · HubNetwork · HubMember · Membership · createNetwork() · getHubNetwork() ·
 *   listHubNetworks() · setNetworkDistributionGroup() · setHubOwnNodes() · forgetOwnNodeOwner() · markRequestSigned() · isLiveMember() · publishRoles() · issueCredential() · revokeMember() · renewCredential() ·
 *   saveMembership() · getMembership() · listMemberships() · updateMembershipDocuments() ·
 *   recordConnection() · markConnectionsDropped() · dropMembership()
 * @usage
 *   const net = await createNetwork(storage, config, { id: 'acme', name: 'Acme', createdBy: 'alice' });
 *   const credential = await issueCredential(storage, config, 'acme', { nodeId, nodeUrl, publicKey, role: 'sisainen' });
 * @version-history
 *   2026-12-23 — An admission nobody here decided (an open role, a handover) never replaces a live member
 *     under another key; a handover brings back nobody this network withdrew after it; early renewals
 *     are bounded and entries long expired are dropped; a membership keeps the documents it refused;
 *     markRequestSigned records when a member last signed a whole request, to the hour (security review portion 47).
 *   2026-12-23 — A withdrawal may hold until a new code (HubMember.newCodeFrom, needsNewCode), and publishRoles
 *     takes the rules version the caller read (security review portion 47).
 *   2026-12-16 — A person's own node: the member carries owner and ownKind, issueCredential holds the person's room in the same write, a renewal keeps them, and setHubOwnNodes sets the rule for the hub's own people (federation phase C.1).
 *   v1.4.0 — 2026-12-14 — Network agreements and merging (federation phase 4, 4.4 and 4.5): a membership
 *     keeps the agreements the hub gave, the partner's withdrawals and the last handover refusal; a
 *     link records its agreement; a hub member records where it moved (markMemberMoved).
 *   v1.3.0 — 2026-12-14 — A membership is keyed by its hub and network (MembershipRef): two hubs that
 *     run networks of one id are two memberships, and a phase 1 record is read and written where it
 *     is when it names that hub, never moved. Membership.hubSeenAt, the last signed status from the hub
 *     (findings L1 and L3 of federation phase 4, doc-mxmp8be9l8tj).
 *   v1.2.0 — 2026-12-13 — HubNetwork.distributionGroupId and setNetworkDistributionGroup: the package
 *     distribution group a network's members are kept in (federation phase 3, V9).
 *   v1.1.0 — 2026-12-13 — A renewal supersedes the old credential instead of revoking it; it holds only
 *     while the member is still live in the same conditional write, so a withdraw at the same moment
 *     wins; an admission revokes every earlier credential, the superseded ones included (change-prover).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import type { AppliedLink } from './links.js';
import {
  MEMBERSHIP_KIND, RULES_KIND, REVOCATIONS_KIND, SIGNED_TEXT_MAX, defaultRoles, signDocument,
  type MembershipCredential, type NetworkRevocations, type NetworkRole, type NetworkRules, type SignedDocument,
  type OwnNodeKind, type OwnNodesRule,
} from './documents.js';

/** The system identity a node's network records live under. Not an owner: no person holds them. */
export const NETWORK_GAII = '__federation_network__';
const HUB_PREFIX = 'network.hub.';
const MEMBER_PREFIX = 'network.member.';
const TAG = 'federation-network';

export interface HubMember {
  nodeId: string;
  nodeUrl: string;
  publicKey: string;
  role: string;
  tags: string[];
  serial: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string;
  /**
   * A renewal issued a newer credential to the same node. The old one is not revoked: it still holds
   * until its own expiry, so the links other members made with it stay up while the member shows
   * them the new one (member.ts renewOwnCredential).
   */
  supersededAt?: string;
  /** The member moved to the partner network of a handover (agreement-handover.ts), and when. */
  movedTo?: string;
  movedAt?: string;
  /** A person's own node (federation phase C.1, own-nodes.ts): the person's home GHII and the node's kind. */
  owner?: string;
  ownKind?: OwnNodeKind;
  /** When this member last signed a whole request (member-request.ts), to the hour: for a day after it the hub requires that signature (hub-requests.ts). */
  requestSignedAt?: string;
  /**
   * The operator withdrew this server "only with a new code" at this time: only a code the operator made
   * at or after it, which names the server, admits it again (needsNewCode). An admission takes it away.
   */
  newCodeFrom?: string;
}

/** A network this node runs as hub. */
export interface HubNetwork {
  id: string;
  name: string;
  createdAt: string;
  createdBy: string;
  /** The organism whose workspace holds the roles (decision P6), when one is bound. */
  organismId?: string;
  /** The workspace of that organism whose row space holds the roles (roles-organism.ts). */
  rolesWorkspace?: string;
  roles: NetworkRole[];
  rulesVersion: number;
  rules: SignedDocument;
  revocationsVersion: number;
  revocations: SignedDocument;
  members: HubMember[];
  /** The package distribution group the network's live members are kept in (distribution.ts, decision V9). */
  distributionGroupId?: string;
  /** The own nodes this hub's own people may attach (federation phase C.1); people of a member node follow its role. */
  hubOwnNodes?: OwnNodesRule;
}

/** A network this node belongs to as member. */
export interface Membership {
  network: string;
  hub: string;
  hubUrl: string;
  hubPublicKey: string;
  hubPqPublicKey?: string | null;
  role: string;
  serial: string;
  expiresAt: string;
  credential: SignedDocument;
  rulesVersion: number;
  rules: SignedDocument;
  revocationsVersion: number;
  revocations?: SignedDocument;
  joinedAt: string;
  renewedAt?: string;
  /** The join made this node's link to the hub (not an operator's own link from before). */
  hubLinkMadeByNetwork?: boolean;
  /** What the network last applied to that link (links.ts). */
  hubLinkApplied?: AppliedLink;
  /** The members this node connected to through the network, by the credential each showed. */
  connections?: MemberConnection[];
  /**
   * When the hub last answered a sync with its signed status naming the versions this node holds:
   * how fresh the rules and revocations are (finding L3 of phase 4). Absent until the first such
   * answer.
   */
  hubSeenAt?: string;
  /**
   * The agreements of this network with other networks, as the hub gave them with the documents
   * (agreement.ts): each doubly signed, with its ending when it ended. Checked again where used
   * (agreement-member.ts), never trusted as stored.
   */
  agreements?: Array<{ id: string; signed: unknown; end?: unknown; handover?: unknown }>;
  /** The partner network's revocations under each agreement, as its hub signed them, and when fetched. */
  partnerRevocations?: Record<string, { signed: SignedDocument; version: number; at: string }>;
  /**
   * Under each agreement whose handover this node follows, the last refusal of the new network's hub
   * and when (agreement-handover.ts followHandovers); taken away when the join succeeds. Shown to the
   * operator, so a node that did not move says why.
   */
  handoverRefusals?: Record<string, { code: string; message: string; at: string }>;
  /**
   * The documents the hub gave in the last round that this node did not take, and since when: while
   * `revocations` stands here, no withdrawal of the network reaches this node. Shown to the operator.
   */
  documentRefusals?: DocumentRefusals;
}

/** A refusal per kind of document (member.ts syncOne). */
export type DocumentRefusals = Partial<Record<'rules' | 'revocations', { code: string; message: string; at: string }>>;

/** One relation a member made through the network. */
export interface MemberConnection {
  nodeId: string;
  /** Where the member answers, so a renewal can show it the new credential. */
  nodeUrl?: string;
  role: string;
  /** The tier and flags the network last applied to the link (links.ts). */
  applied?: AppliedLink;
  serial: string;
  expiresAt: string;
  at: string;
  /** The network made the peer row; false when an operator's own link was already there and stands. */
  madeByNetwork: boolean;
  /** Made across a network agreement (agreement-member.ts): `role` is then the role the agreement maps the partner's to. */
  agreement?: string;
  /** The member's role in its own network, for a relation across an agreement. */
  partnerRole?: string;
  /** The tags of the member's credential, which a `tag:<t>` visibility reads (federation phase C.2). */
  tags?: string[];
  droppedAt?: string;
  /** frozen: the partner network's revocations are older than the agreement allows (W11), and it comes back when they are fresh. */
  droppedWhy?: 'revoked' | 'expired' | 'left' | 'rules' | 'frozen' | 'agreement';
}

export class NetworkStoreError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

const parseHub = (v: unknown): HubNetwork | null => (v && typeof v === 'object' && (v as HubNetwork).id ? v as HubNetwork : null);
const parseMember = (v: unknown): Membership | null => (v && typeof v === 'object' && (v as Membership).network ? v as Membership : null);
const now = (): string => new Date().toISOString();

async function signOrThrow(storage: Storage, doc: NetworkRules | MembershipCredential | NetworkRevocations): Promise<SignedDocument> {
  const signed = await signDocument(storage, doc);
  if (!signed) throw new NetworkStoreError(503, 'NODE_KEY_MISSING', 'This node has no signing key yet.');
  if (signed.text.length > SIGNED_TEXT_MAX) {
    logger.warn('A network document is longer than members on an older version of the software read; they keep the last one they took', {
      network: doc.network, kind: doc.kind, length: signed.text.length, limit: SIGNED_TEXT_MAX,
    });
  }
  return signed;
}

const rulesDoc = (config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, net: Pick<HubNetwork, 'id' | 'name' | 'roles'>, version: number): NetworkRules => ({
  kind: RULES_KIND, network: net.id, hub: config.nodeId, hub_url: config.baseUrl, name: net.name, version, issued_at: now(), roles: net.roles,
});

/** The serials still worth listing: revoked and not yet past their own expiry. */
const liveRevokedSerials = (members: HubMember[], at = Date.now()): string[] =>
  members.filter(m => m.revokedAt && Date.parse(m.expiresAt) > at).map(m => m.serial);

const revocationsDoc = (config: Pick<AimeatConfig, 'nodeId'>, id: string, version: number, members: HubMember[]): NetworkRevocations => ({
  kind: REVOCATIONS_KIND, network: id, hub: config.nodeId, version, issued_at: now(), serials: liveRevokedSerials(members),
});

/** Create a network this node runs, with the template roles unless `roles` is given. */
export async function createNetwork(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  input: { id: string; name: string; createdBy: string; roles?: NetworkRole[]; organismId?: string; rolesWorkspace?: string },
): Promise<HubNetwork> {
  const roles = input.roles?.length ? input.roles : defaultRoles();
  const base = { id: input.id, name: input.name, roles };
  const rules = await signOrThrow(storage, rulesDoc(config, base, 1));
  const revocations = await signOrThrow(storage, revocationsDoc(config, input.id, 1, []));
  const created: HubNetwork = {
    ...base, createdAt: now(), createdBy: input.createdBy,
    ...(input.organismId ? { organismId: input.organismId } : {}),
    ...(input.rolesWorkspace ? { rolesWorkspace: input.rolesWorkspace } : {}),
    rulesVersion: 1, rules, revocationsVersion: 1, revocations, members: [],
  };
  let existed = false;
  const stored = await updateRecord(storage, NETWORK_GAII, HUB_PREFIX + input.id, parseHub, cur => {
    if (cur) { existed = true; return UNCHANGED; }
    return created;
  }, { tag: TAG });
  if (existed) throw new NetworkStoreError(409, 'NETWORK_EXISTS', `This node already runs a network "${input.id}".`);
  return stored as HubNetwork;
}

export async function getHubNetwork(storage: Storage, id: string): Promise<HubNetwork | null> {
  return parseHub((await storage.getMemory(NETWORK_GAII, HUB_PREFIX + id))?.value);
}

export async function listHubNetworks(storage: Storage): Promise<HubNetwork[]> {
  const records = await storage.listMemory(NETWORK_GAII, { prefix: HUB_PREFIX });
  return records.map(r => parseHub(r.value)).filter((n): n is HubNetwork => !!n);
}

/** An entry is kept so long past its own expiry; the newest entry of a node is kept for good. */
const KEEP_EXPIRED_MS = 30 * 86_400_000;

/**
 * The members without the entries that expired more than KEEP_EXPIRED_MS ago, the newest of each node
 * kept: it says how the node was last a member (mayRejoinNetwork, own-nodes.ts). Every write of the
 * record does this, so a hub that holds thousands of old entries gets small again by itself.
 */
function withoutOldEntries(members: HubMember[], at = Date.now()): HubMember[] {
  const newest = new Map<string, HubMember>();
  for (const m of members) {
    const seen = newest.get(m.nodeId);
    if (!seen || m.issuedAt >= seen.issuedAt) newest.set(m.nodeId, m);
  }
  return members.filter(m => newest.get(m.nodeId) === m || Date.parse(m.expiresAt) > at - KEEP_EXPIRED_MS);
}

async function updateHub(storage: Storage, id: string, mutate: (cur: HubNetwork) => Promise<HubNetwork | typeof UNCHANGED> | HubNetwork | typeof UNCHANGED): Promise<HubNetwork> {
  let missing = false;
  const out = await updateRecord(storage, NETWORK_GAII, HUB_PREFIX + id, parseHub, async cur => {
    if (!cur) { missing = true; return UNCHANGED; }
    const next = await mutate(cur);
    return next === UNCHANGED ? next : { ...next, members: withoutOldEntries(next.members) };
  }, { tag: TAG });
  if (missing || !out) throw new NetworkStoreError(404, 'NETWORK_NOT_FOUND', `This node runs no network "${id}".`);
  return out;
}

/** Tie a distribution group to the network, or untie it with null (distribution.ts). */
export async function setNetworkDistributionGroup(storage: Storage, id: string, groupId: string | null): Promise<HubNetwork> {
  return updateHub(storage, id, cur => {
    if ((cur.distributionGroupId ?? null) === groupId) return cur;
    const next: HubNetwork = { ...cur };
    if (groupId) next.distributionGroupId = groupId;
    else delete next.distributionGroupId;
    return next;
  });
}

/** Set, or with null clear, the own nodes this hub's own people may attach (own-nodes.ts). */
export async function setHubOwnNodes(storage: Storage, id: string, rule: OwnNodesRule | null): Promise<HubNetwork> {
  return updateHub(storage, id, cur => {
    const next: HubNetwork = { ...cur };
    if (rule) next.hubOwnNodes = { kinds: [...rule.kinds], max: rule.max, as_role: rule.as_role };
    else delete next.hubOwnNodes;
    return next;
  });
}

/**
 * Take a person's address off the withdrawn own-node entries that name it, once that person's account
 * here is erased (own-nodes.ts sweepOwnNodes): the entry stays as the record that the node was admitted
 * and withdrawn, and names no person any more. Answers how many entries changed.
 */
export async function forgetOwnNodeOwner(storage: Storage, id: string, person: string): Promise<number> {
  let n = 0;
  await updateHub(storage, id, cur => {
    n = cur.members.filter(m => m.owner === person && m.revokedAt).length;
    if (n === 0) return cur;
    return { ...cur, members: cur.members.map(m => (m.owner === person && m.revokedAt ? { ...m, owner: 'erased' } : m)) };
  });
  return n;
}

/** How often the time of a member's last whole-request signature is written, at most: it asks every five minutes. */
const REQUEST_SIGNED_WRITE_MS = 3_600_000;
/** Whether the time `m` last signed a whole request is missing or old enough to write again. */
export const requestSignedIsOld = (m: HubMember): boolean => !m.requestSignedAt || Date.now() - Date.parse(m.requestSignedAt) >= REQUEST_SIGNED_WRITE_MS;

/** Record that the member with credential `serial` signed a whole request now (hub-requests.ts). */
export async function markRequestSigned(storage: Storage, id: string, serial: string): Promise<void> {
  await updateHub(storage, id, cur => {
    if (!cur.members.some(m => m.serial === serial && requestSignedIsOld(m))) return UNCHANGED;
    const at = now();
    return { ...cur, members: cur.members.map(m => (m.serial === serial ? { ...m, requestSignedAt: at } : m)) };
  });
}

/** A live member: not withdrawn, not superseded by a renewal, not expired. */
export const isLiveMember = (m: HubMember, at = Date.now()): boolean => !m.revokedAt && !m.supersededAt && Date.parse(m.expiresAt) > at;

/**
 * Replace the roles and publish the rules as the next version. With `expected`, only while that is the
 * version in force, read in the same write (operations.ts publishRulesOp).
 */
export async function publishRoles(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, id: string, roles: NetworkRole[], expected?: number,
): Promise<HubNetwork> {
  return updateHub(storage, id, async cur => {
    if (expected !== undefined && cur.rulesVersion !== expected) {
      throw new NetworkStoreError(409, 'RULES_CHANGED', `The rules of "${id}" are now version ${cur.rulesVersion}, not ${expected}. Look at the difference again.`);
    }
    const version = cur.rulesVersion + 1;
    const rules = await signOrThrow(storage, rulesDoc(config, { ...cur, roles }, version));
    return { ...cur, roles, rulesVersion: version, rules };
  });
}

const serial = (): string => randomBytes(16).toString('base64url');

const credentialOf = (config: Pick<AimeatConfig, 'nodeId'>, cur: HubNetwork, entry: HubMember): MembershipCredential => ({
  kind: MEMBERSHIP_KIND, network: cur.id, hub: config.nodeId, node_id: entry.nodeId, node_url: entry.nodeUrl,
  public_key: entry.publicKey, role: entry.role, tags: entry.tags, serial: entry.serial,
  rules_version: cur.rulesVersion, issued_at: entry.issuedAt, expires_at: entry.expiresAt,
  ...(entry.owner && entry.ownKind ? { owner: entry.owner, own_kind: entry.ownKind } : {}),
});

/** So many superseded credentials of one member may still hold at once before an early renewal gets the present one. */
const EARLY_RENEWALS = 3;

/** How an admission differs from the operator's own code, which may replace a member's key. */
export interface IssueOptions {
  renewal?: boolean;
  /** The room of a person's own nodes. */
  ownMax?: number;
  /**
   * An admission no operator of this network decided for this node (an open role, a handover): it never
   * takes the place of a live member that holds another key, and a live member that asks again under the
   * same key and role gets the credential it has.
   */
  sameKeyOnly?: boolean;
  /** A handover, and when it was made: a node this network withdrew after it does not come back by it. */
  handoverAt?: string;
  /** The code of this network's operator the admission presents: when it was made, and the server it names. */
  code?: OperatorCode;
}

/** A one-time code of the network's operator, as an admission is held to it (needsNewCode). */
export interface OperatorCode { madeAt: string; nodeId?: string }

/** The entries of `cur` that belong to this server: its node id, or its key under another node id. */
const entriesOf = (cur: HubNetwork, node: { nodeId: string; publicKey: string }): HubMember[] =>
  cur.members.filter(m => m.nodeId === node.nodeId || m.publicKey === node.publicKey);

/**
 * The refusal of a server the operator withdrew "only with a new code", or null. `code` is the
 * operator's code it presents; an open role, a handover and a person's own-node code present none.
 */
export function needsNewCode(cur: HubNetwork, node: { nodeId: string; publicKey: string }, code?: OperatorCode): NetworkStoreError | null {
  const from = entriesOf(cur, node).map(m => m.newCodeFrom).filter((x): x is string => !!x).sort().pop();
  if (!from || (code && code.nodeId === node.nodeId && Date.parse(code.madeAt) >= Date.parse(from))) return null;
  return new NetworkStoreError(403, 'MEMBER_WITHDRAWN', `This network withdrew ${node.nodeId}, and it comes back only with a new code. The network's operator makes a code that names ${node.nodeId}.`);
}

/** The refusal of an admission to `cur`, read in the write that would issue it. */
function admissionRefusal(cur: HubNetwork, config: Pick<AimeatConfig, 'nodeId'>, node: { nodeId: string; publicKey: string }, opts: IssueOptions, at: number): NetworkStoreError | null {
  if (node.nodeId === config.nodeId) return new NetworkStoreError(409, 'OWN_NODE_ID', 'That is the node id of this network\'s hub. The hub is not a member of its own network.');
  const barred = needsNewCode(cur, node, opts.code);
  if (barred) return barred;
  if (!opts.sameKeyOnly) return null;
  const entries = cur.members.filter(m => m.nodeId === node.nodeId);
  if (entries.some(m => isLiveMember(m, at) && m.publicKey !== node.publicKey)) {
    return new NetworkStoreError(409, 'MEMBER_KEY_MISMATCH', `${node.nodeId} is a member of this network under another key. The network's operator decides, and gives a new code when the key really changed.`);
  }
  if (opts.handoverAt && !entries.some(m => isLiveMember(m, at))) {
    const last = entries.reduce<HubMember | null>((a, b) => (!a || b.issuedAt > a.issuedAt ? b : a), null);
    if (last?.revokedAt && Date.parse(last.revokedAt) > Date.parse(opts.handoverAt)) {
      return new NetworkStoreError(403, 'MEMBER_WITHDRAWN', `This network withdrew ${node.nodeId} after the handover. The network's operator lets it back with a new code.`);
    }
  }
  return null;
}

/**
 * Issue a membership credential to `member` under `role`, and record the member. A node admitted
 * again (a new code) has its earlier credentials revoked, so only the newest one holds. A RENEWAL
 * supersedes the earlier one without revoking it: it holds until its own expiry, while the member
 * shows the new one to the members it is linked to.
 *
 * A renewal long before it is needed is answered with the present credential once EARLY_RENEWALS
 * superseded ones still hold: every one of them is listed when the member is withdrawn, so a member
 * must not decide how long that list gets.
 */
export async function issueCredential(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, id: string,
  member: { nodeId: string; nodeUrl: string; publicKey: string; role: string; tags?: string[]; owner?: string; ownKind?: OwnNodeKind },
  opts: IssueOptions = {},
): Promise<{ network: HubNetwork; credential: SignedDocument; member: HubMember; present?: true }> {
  // `present`: the member was answered with the credential it holds, and nothing was issued.
  let issued: { credential: SignedDocument; member: HubMember; present?: true } | null = null;
  const network = await updateHub(storage, id, async cur => {
    const role = cur.roles.find(r => r.id === member.role);
    if (!role) throw new NetworkStoreError(400, 'ROLE_UNKNOWN', `The network has no role "${member.role}".`);
    const at = Date.now();
    const refused = opts.renewal ? null : admissionRefusal(cur, config, member, opts, at);
    if (refused) throw refused;
    const present = cur.members.find(m => m.nodeId === member.nodeId && m.publicKey === member.publicKey && isLiveMember(m, at));
    const early = !!present && Date.parse(present.expiresAt) - at > (Date.parse(present.expiresAt) - Date.parse(present.issuedAt)) / 2
      && cur.members.filter(m => m.nodeId === member.nodeId && m.supersededAt && !m.revokedAt && Date.parse(m.expiresAt) > at).length >= EARLY_RENEWALS;
    const again = !!present && opts.sameKeyOnly && present.role === role.id && present.nodeUrl === member.nodeUrl;
    if (present && (opts.renewal ? early : again)) {
      issued = { credential: await signOrThrow(storage, credentialOf(config, cur, present)), member: present, present: true };
      return UNCHANGED;
    }
    const entry: HubMember = {
      nodeId: member.nodeId, nodeUrl: member.nodeUrl, publicKey: member.publicKey, role: role.id,
      tags: member.tags ?? [], serial: serial(), issuedAt: new Date(at).toISOString(),
      expiresAt: new Date(at + Math.max(1, role.ttl_days) * 86_400_000).toISOString(),
      ...(member.owner && member.ownKind ? { owner: member.owner, ownKind: member.ownKind } : {}),
    };
    // A person's own nodes are counted in this same conditional write, so two admitted at once cannot
    // both pass the room (federation phase C.1). A renewal keeps the node it renews.
    if (entry.owner && opts.ownMax !== undefined && !opts.renewal
        && cur.members.filter(m => m.owner === entry.owner && m.nodeId !== entry.nodeId && isLiveMember(m, at)).length >= opts.ownMax) {
      throw new NetworkStoreError(409, 'OWN_NODE_LIMIT', `${entry.owner} already has ${opts.ownMax} own nodes in this network, the most its rules allow. Remove one first.`);
    }
    // A renewal holds only while the member still holds a live credential under the same key, read
    // in this same conditional write: a withdraw that landed after the caller's own check wins.
    if (opts.renewal && !cur.members.some(m => m.nodeId === entry.nodeId && m.publicKey === entry.publicKey
        && !m.revokedAt && !m.supersededAt && Date.parse(m.expiresAt) > at)) {
      throw new NetworkStoreError(403, 'NOT_A_MEMBER', 'This node holds no live membership of the network under this key. Join again with a new code.');
    }
    const credential = await signOrThrow(storage, credentialOf(config, cur, entry));
    // A renewal supersedes the newest credential; an admission revokes every one not yet revoked,
    // the ones a renewal superseded included, so a credential under an old key stops holding at once.
    const earlier = (m: HubMember) => m.nodeId === entry.nodeId && !m.revokedAt && (!opts.renewal || !m.supersededAt);
    const previous = cur.members.filter(earlier);
    // An admission that got this far answers the choice "only with a new code": it is taken away.
    const cleared = new Set(opts.renewal ? [] : entriesOf(cur, entry).filter(m => m.newCodeFrom));
    const members = cur.members.map(m => {
      const next: HubMember = cleared.has(m) ? { ...m, newCodeFrom: undefined } : m;
      return earlier(m) ? (opts.renewal ? { ...next, supersededAt: entry.issuedAt } : { ...next, revokedAt: entry.issuedAt }) : next;
    });
    members.push(entry);
    issued = { credential, member: entry };
    if (previous.length === 0 || opts.renewal) return { ...cur, members };
    const version = cur.revocationsVersion + 1;
    return { ...cur, members, revocationsVersion: version, revocations: await signOrThrow(storage, revocationsDoc(config, cur.id, version, members)) };
  });
  return { network, ...(issued as unknown as { credential: SignedDocument; member: HubMember; present?: true }) };
}

/**
 * Withdraw every live credential of `nodeId`, or with `only` the one of that serial, and publish the
 * revocations as the next version. With `newCode` the server comes back only with a new code
 * (needsNewCode); that also holds one whose membership ended before, and `held` says it was written.
 */
export async function revokeMember(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, id: string, nodeId: string, only?: string, opts: { newCode?: boolean } = {},
): Promise<{ network: HubNetwork; revoked: number; held: boolean }> {
  let revoked = 0;
  let held = false;
  const network = await updateHub(storage, id, async cur => {
    const at = now();
    const meant = (m: HubMember): boolean => m.nodeId === nodeId && !m.revokedAt && (only === undefined || m.serial === only);
    revoked = cur.members.filter(meant).length;
    held = !!opts.newCode && cur.members.some(m => m.nodeId === nodeId);
    if (revoked === 0 && !held) return UNCHANGED;
    // The time goes on every entry of the server: the newest one is kept for good (withoutOldEntries).
    const members = cur.members.map(m => {
      const next: HubMember = held && m.nodeId === nodeId ? { ...m, newCodeFrom: at } : m;
      return meant(m) ? { ...next, revokedAt: at } : next;
    });
    if (revoked === 0) return { ...cur, members };
    const version = cur.revocationsVersion + 1;
    return { ...cur, members, revocationsVersion: version, revocations: await signOrThrow(storage, revocationsDoc(config, cur.id, version, members)) };
  });
  return { network, revoked, held };
}

/**
 * Renew the credential of a member that still holds a live one, under the same key. A revoked or
 * expired member, or one presenting another key, is refused: it joins again with a new code.
 */
export async function renewCredential(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>, id: string, nodeId: string, publicKey: string,
): Promise<{ credential: SignedDocument; member: HubMember; network: HubNetwork }> {
  const net = await getHubNetwork(storage, id);
  if (!net) throw new NetworkStoreError(404, 'NETWORK_NOT_FOUND', `This node runs no network "${id}".`);
  const live = net.members.find(m => m.nodeId === nodeId && !m.revokedAt && !m.supersededAt && Date.parse(m.expiresAt) > Date.now());
  if (!live || live.publicKey !== publicKey) {
    throw new NetworkStoreError(403, 'NOT_A_MEMBER', 'This node holds no live membership of the network under this key. Join again with a new code.');
  }
  return issueCredential(storage, config, id, {
    nodeId, nodeUrl: live.nodeUrl, publicKey, role: live.role, tags: live.tags,
    ...(live.owner && live.ownKind ? { owner: live.owner, ownKind: live.ownKind } : {}),
  }, { renewal: true });
}

/* ------------------------------------------------------------------ member side */

/** A network as a member names it: its id and the hub that runs it. Two hubs may run networks of one id. */
export interface MembershipRef { network: string; hub: string }

/**
 * The record of a membership is keyed by the hub and the network: two hubs that both run a network
 * "acme" are two memberships (finding L1 of phase 4, doc-mxmp8be9l8tj). A node id has no dot
 * (NODE_ID_SCHEMA), so the first dot after the prefix ends the hub.
 */
const memberKey = (ref: MembershipRef): string => `${MEMBER_PREFIX}${ref.hub}.${ref.network}`;
/** The key phase 1 wrote, by the network alone (keyOf reads it where it is; nothing moves it). */
const legacyMemberKey = (network: string): string => MEMBER_PREFIX + network;

/**
 * The key the membership of `ref` is kept under: its key by hub, or the key phase 1 wrote when that
 * record names this hub and no record by hub exists. A phase 1 record is read and written where it
 * is, never moved: a move could write back a membership a leave had just deleted (change-prover run
 * on phase 4, 2026-12-14).
 */
async function keyOf(storage: Storage, ref: MembershipRef): Promise<string> {
  if (await storage.getMemory(NETWORK_GAII, memberKey(ref))) return memberKey(ref);
  const old = parseMember((await storage.getMemory(NETWORK_GAII, legacyMemberKey(ref.network)))?.value);
  return old && old.hub === ref.hub && old.network === ref.network ? legacyMemberKey(ref.network) : memberKey(ref);
}

export async function saveMembership(storage: Storage, membership: Membership): Promise<Membership> {
  return updateRecord(storage, NETWORK_GAII, await keyOf(storage, membership), parseMember, () => membership, { tag: TAG }) as Promise<Membership>;
}

/**
 * The membership of `network`. With `hub` it is that hub's network. Without it, the only network of
 * that id this node belongs to; two of one id answer NETWORK_AMBIGUOUS, naming the hubs, so the
 * caller says which.
 */
export async function getMembership(storage: Storage, network: string, hub?: string): Promise<Membership | null> {
  if (hub) {
    return parseMember((await storage.getMemory(NETWORK_GAII, await keyOf(storage, { network, hub })))?.value);
  }
  const matches = (await listMemberships(storage)).filter(m => m.network === network);
  if (matches.length > 1) {
    throw new NetworkStoreError(409, 'NETWORK_AMBIGUOUS', `This node belongs to ${matches.length} networks "${network}", of the hubs ${matches.map(m => m.hub).join(', ')}. Name the hub.`);
  }
  return matches[0] ?? null;
}

export async function listMemberships(storage: Storage): Promise<Membership[]> {
  const records = await storage.listMemory(NETWORK_GAII, { prefix: MEMBER_PREFIX });
  // A membership under both keys (a phase 1 record, and a later join by hub) is one: the key by hub wins.
  const byId = new Map<string, { m: Membership; current: boolean }>();
  for (const r of records) {
    const m = parseMember(r.value);
    if (!m) continue;
    const id = `${m.hub}\u0000${m.network}`;
    const current = r.key === memberKey(m);
    if (!byId.has(id) || current) byId.set(id, { m, current });
  }
  return [...byId.values()].map(x => x.m);
}

/** Store newer rules or revocations a member fetched; an older or equal version writes nothing. */
export async function updateMembershipDocuments(
  storage: Storage, ref: MembershipRef,
  update: {
    rules?: { version: number; signed: SignedDocument }; revocations?: { version: number; signed: SignedDocument };
    credential?: { signed: SignedDocument; serial: string; expiresAt: string }; hubSeenAt?: string;
    agreements?: Membership['agreements'];
    partnerRevocations?: { id: string; signed: SignedDocument; version: number; at: string };
    /** The hub of a handover's new network refused (a refusal) or took (null) this node, under agreement `id`. */
    handoverRefusal?: { id: string; refusal: { code: string; message: string } | null };
    /** What this node refused of the documents of this round; an empty object says it took them all. */
    documentRefusals?: Partial<Record<keyof DocumentRefusals, { code: string; message: string }>>;
  },
): Promise<Membership | null> {
  return updateRecord(storage, NETWORK_GAII, await keyOf(storage, ref), parseMember, cur => {
    if (!cur) return UNCHANGED;
    let next = cur;
    if (update.rules && update.rules.version > cur.rulesVersion) next = { ...next, rulesVersion: update.rules.version, rules: update.rules.signed };
    if (update.revocations && update.revocations.version > cur.revocationsVersion) next = { ...next, revocationsVersion: update.revocations.version, revocations: update.revocations.signed };
    if (update.credential) next = { ...next, credential: update.credential.signed, serial: update.credential.serial, expiresAt: update.credential.expiresAt, renewedAt: now() };
    if (update.hubSeenAt && (!cur.hubSeenAt || Date.parse(update.hubSeenAt) > Date.parse(cur.hubSeenAt))) next = { ...next, hubSeenAt: update.hubSeenAt };
    if (update.agreements && JSON.stringify(update.agreements) !== JSON.stringify(cur.agreements ?? [])) next = { ...next, agreements: update.agreements };
    if (update.partnerRevocations) {
      const p = update.partnerRevocations;
      const held = cur.partnerRevocations?.[p.id];
      if (!held || p.version >= held.version) next = { ...next, partnerRevocations: { ...(cur.partnerRevocations ?? {}), [p.id]: { signed: p.signed, version: p.version, at: p.at } } };
    }
    if (update.handoverRefusal) {
      const { id, refusal } = update.handoverRefusal;
      const rest = Object.fromEntries(Object.entries(cur.handoverRefusals ?? {}).filter(([k]) => k !== id));
      if (refusal) next = { ...next, handoverRefusals: { ...rest, [id]: { code: refusal.code.slice(0, 64), message: refusal.message.slice(0, 500), at: now() } } };
      else if (cur.handoverRefusals?.[id]) next = { ...next, handoverRefusals: rest };
    }
    if (update.documentRefusals) {
      const held = cur.documentRefusals ?? {};
      const kept: DocumentRefusals = {};
      for (const kind of ['rules', 'revocations'] as const) {
        const r = update.documentRefusals[kind];
        if (r) kept[kind] = held[kind]?.code === r.code ? held[kind] : { code: r.code.slice(0, 64), message: r.message.slice(0, 500), at: now() };
      }
      if (JSON.stringify(kept) !== JSON.stringify(held)) {
        next = { ...next, documentRefusals: kept };
        if (Object.keys(kept).length === 0) delete next.documentRefusals;
      }
    }
    return next === cur ? UNCHANGED : next;
  }, { tag: TAG });
}

/** Record (or refresh) the relation to `conn.nodeId` made through `ref`. */
export async function recordConnection(storage: Storage, ref: MembershipRef, conn: MemberConnection): Promise<Membership | null> {
  return updateRecord(storage, NETWORK_GAII, await keyOf(storage, ref), parseMember, cur => {
    if (!cur) return UNCHANGED;
    const rest = (cur.connections ?? []).filter(c => c.nodeId !== conn.nodeId);
    return { ...cur, connections: [...rest, conn] };
  }, { tag: TAG });
}

/** Mark relations dropped (revoked, expired, left). */
export async function markConnectionsDropped(
  storage: Storage, ref: MembershipRef, nodeIds: string[], why: NonNullable<MemberConnection['droppedWhy']>,
): Promise<Membership | null> {
  if (nodeIds.length === 0) return getMembership(storage, ref.network, ref.hub);
  return updateRecord(storage, NETWORK_GAII, await keyOf(storage, ref), parseMember, cur => {
    if (!cur) return UNCHANGED;
    const at = now();
    return { ...cur, connections: (cur.connections ?? []).map(c => (nodeIds.includes(c.nodeId) && !c.droppedAt ? { ...c, droppedAt: at, droppedWhy: why } : c)) };
  }, { tag: TAG });
}

/** Bring back relations a freeze dropped (agreement-member.ts), when the partner's revocations are fresh again. */
export async function restoreConnections(storage: Storage, ref: MembershipRef, nodeIds: string[]): Promise<Membership | null> {
  if (nodeIds.length === 0) return getMembership(storage, ref.network, ref.hub);
  return updateRecord(storage, NETWORK_GAII, await keyOf(storage, ref), parseMember, cur => {
    if (!cur) return UNCHANGED;
    return { ...cur, connections: (cur.connections ?? []).map(c => (nodeIds.includes(c.nodeId) && c.droppedWhy === 'frozen' ? { ...c, droppedAt: undefined, droppedWhy: undefined } : c)) };
  }, { tag: TAG });
}

/** Mark the member `nodeId` of `network` as moved to `movedTo` (a handover, agreement-handover.ts). */
export async function markMemberMoved(storage: Storage, network: string, nodeId: string, movedTo: string): Promise<HubNetwork | null> {
  return updateRecord(storage, NETWORK_GAII, HUB_PREFIX + network, parseHub, cur => {
    if (!cur) return UNCHANGED;
    const at = now();
    let changed = false;
    const members = cur.members.map(m => {
      if (m.nodeId !== nodeId || m.movedTo) return m;
      changed = true;
      return { ...m, movedTo, movedAt: at };
    });
    return changed ? { ...cur, members } : UNCHANGED;
  }, { tag: TAG });
}

export async function dropMembership(storage: Storage, ref: MembershipRef): Promise<boolean> {
  const key = await keyOf(storage, ref);
  const rec = await storage.getMemory(NETWORK_GAII, key);
  if (!rec) return false;
  await storage.deleteMemory(NETWORK_GAII, key);
  return true;
}
