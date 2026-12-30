/**
 * @file src/services/federation/network/member.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member node's side of a network: joining with the hub's one-time code, connecting to
 *   another member by showing each other the hub's credential, and keeping the rules and the
 *   revocations current (decisions P3, P4, P13 of 2026-12-13).
 *
 *   JOIN (joinNetwork). The node reads the hub's card, introduces itself with the code (the same
 *   signed introduction a support link makes, support-upstream.ts), and checks every document the
 *   answer carries against the key the card named before it stores anything. The hub becomes its peer
 *   with the role's tier and flags.
 *
 *   CONNECT (connectToMember, acceptConnection). Node A sends its credential to node B in a request
 *   signed with A's node key. B checks the credential against the hub's key it holds from its own
 *   membership, that the credential is live and of the network, and that the request was signed with
 *   the key the credential names; the rules decide the relation (relationBetween). B answers with its
 *   own credential and A checks it the same way. Neither operator presses anything. An operator's own
 *   link to that node stays as the operator made it: a member may tighten, and the network does not
 *   loosen what an operator set (design doc-mxlf8fkmob3a, section 4).
 *
 *   SYNC (syncMemberships). Every few minutes each member asks its hub, with a signed request, for the
 *   rules and revocations when their versions moved, drops the relations whose credential the hub
 *   withdrew or that expired, and renews its own credential when a third of its time is left.
 * @structure MemberDeps · ConnectingMember · joinNetwork() · connectToMember() ·
 *   connectRequestRefusal() · acceptConnection() · renewOwnCredential() · leaveNetwork() · syncMemberships()
 * @usage
 *   const joined = await joinNetwork(deps, { hubUrl, code });
 *   const linked = await connectToMember(deps, { network: 'acme', memberUrl });
 * @version-history
 *   2026-12-30 — syncMemberships goes over every network also when the links withdrawn while the node was
 *     down cannot be read (security review portion 98, V3-6).
 *   2026-12-24 — A join and a connect go through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   2026-12-23 — A join the hub keeps waiting says when to join again with the same code (security review portion 47).
 *   2026-12-23 — An operator's own link stays theirs while it is down too, a withdrawal reaches a link
 *     that is down, and a network's link is made only under the node's own key (node-keys.ts); the
 *     requests to the hub are signed whole (member-request.ts) (security review portion 47).
 *   2026-12-16 — joinNetwork joins a network's open role with no code (federation phase C.4).
 *   2026-12-16 — A sync tells the hub this node's capabilities for the network (federation phase C.3).
 *   2026-12-16 — A link keeps the tags of the other member's credential, which a tag:<t> visibility reads (federation phase C.2).
 *   2026-12-16 — A sync takes what the hub kept for this node while it was away, runs it and acknowledges it (federation phase B.4).
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.2.0 — 2026-12-14 — Federation phase 4, findings L1 to L4 (doc-mxmp8be9l8tj): a membership is
 *     named by its hub and network, and a connect names the hub; a one-time code carries the hub's
 *     key fingerprint, checked against the card before the join says anything; the hub's signed
 *     status on a sync says how fresh the revocations are (Membership.hubSeenAt); a link two networks
 *     make gets what both give, and dropping one network's part leaves the other's (relations.ts).
 *   v1.1.1 — 2026-12-13 — A link an operator parked stays parked even when the network made it; only a
 *     link the network parked itself comes back (change-prover run).
 *   v1.1.0 — 2026-12-13 — The hub's ML-DSA-65 key from its card is checked on every document; a renewal
 *     shows the new credential to the linked members (the old one is superseded, not revoked, so
 *     their links stay up); a new rules version reaches the links the network made (links.ts); a
 *     member leaves a network (leaveNetwork); an operator's parked link is never brought back.
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { sign } from '../../../auth/keypair.js';
import { audienceProof, checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { signMemberRequest } from './member-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { peerFetchNamed } from '../../../utils/peer-fetch-named.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { readNodeCard } from '../../node/card.js';
import { emitChange } from '../../event-bus.js';
import { LIVENESS_RECOVERABLE } from '../../peer/registry.js';
import { logger } from '../../../utils/logger.js';
import {
  MEMBERSHIP_KIND, RULES_KIND, REVOCATIONS_KIND, STATUS_KIND, checkMembership, hubKeyFingerprint, readSignedDocument, relationBetween,
  type HubKeys, type MembershipCredential, type NetworkRevocations, type NetworkRules, type NetworkStatus, type SignedDocument,
} from './documents.js';
import { hubSideFlags } from './admission.js';
import { cappedForMembership } from '../anchor/internal/store.js';
import {
  dropMembership, getMembership, listMemberships, markConnectionsDropped, recordConnection, saveMembership, updateMembershipDocuments,
  NetworkStoreError, type MemberConnection, type Membership, type MembershipRef,
} from './store.js';
import { appliedOf, type AppliedLink } from './links.js';
import { checkNodeKey, claimOf, type KeyClaim } from './node-keys.js';
import { applyNetworkRelations, hubKeysOf, memberDocuments, networkMadeRow, parkWithdrawnWhileDown, recordApplied } from './relations.js';
import { coerceTier, type TierFlags } from '../../federation-record/tiers.js';
import { HOLD_MS } from './relay-hold.js';
import { sendOwnDirectory } from './directory.js';

export interface MemberDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs' | 'federationUnvouchedNetworkTier'>;
  peers: Map<string, PeerInfo>;
  /**
   * Runs an envelope the hub kept for this node, at the time the hub kept it (relay-receive.ts
   * heldReceiver). Given by the caller, because the receiver's imports lead back here; without it a
   * sync leaves what the hub kept for the next one (federation phase B.4).
   */
  receiveHeld?: ReceiveHeld;
}

/** An envelope the hub kept, run as POST /v1/federation/relayed would have run it at `heldAt`. */
export type ReceiveHeld = (envelope: unknown, heldAt: number) => Promise<{ status: number }>;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The membership of `network` (of `hub` when named), or the refusal: none, or two of one id. */
export async function membershipOf(deps: MemberDeps, network: string, hub?: string): Promise<Membership | Refusal> {
  try {
    const m = await getMembership(deps.storage, network, hub);
    return m ?? refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${network}"${hub ? ` of ${hub}` : ''}.`);
  } catch (err) {
    if (err instanceof NetworkStoreError) return refuse(err.status, err.code, err.message);
    throw err;
  }
}
export const isRefusal = (x: Membership | Refusal): x is Refusal => (x as Refusal).ok === false;
export const refOf = (m: Membership): MembershipRef => ({ network: m.network, hub: m.hub });

/**
 * A one-time code as the hub answers it: the token, then `~` and the fingerprint of the hub's key
 * (finding L2 of federation phase 4). A code without one is a phase 1 code: the join then trusts the
 * key the hub's card names, as phase 1 did.
 */
export function splitJoinCode(code: string): { token: string; fingerprint: string | null } {
  const at = code.lastIndexOf('~');
  return at > 0 ? { token: code.slice(0, at), fingerprint: code.slice(at + 1) } : { token: code, fingerprint: null };
}

/** Statuses an operator sets to park a link; the network never brings such a link back by itself. */
const OPERATOR_PARKED = new Set(['suspended', 'depeering']);

/**
 * Make the peer row for a member, keep the operator's own, or bring the relation of a link the
 * network made up to date (links.ts). `prior` is this node's record of an earlier relation with the
 * same node through this network. Refuses when this node holds that node id under another key (that
 * is somebody else's link, as introduce.ts refuses), and when an operator parked their own link.
 *
 * `via` is the network and the other member's role, for a relation between two members: a row
 * another network made too gets the sum of what both give (relations.ts, finding L4). Without `via`
 * (the link to the hub at a join) the caller applies the sum once the membership is stored.
 *
 * `keyChecked` is this function's own: the other networks were asked about the key. That takes seconds,
 * in which the operator may make, remove or park a link, so everything is read again after it.
 */
export async function linkPeer(
  deps: MemberDeps, peer: { nodeId: string; url: string; publicKey: string; tier: PeerInfo['tier']; flags: TierFlags },
  prior?: MemberConnection, via?: { ref: MembershipRef; role: string; agreement?: string; claim: KeyClaim }, keyChecked = false,
): Promise<{ ok: true; madeByNetwork: boolean; applied?: AppliedLink } | Refusal> {
  // Every question comes before the link is read: nothing waits between that read and the write, so a link
  // the operator makes or parks meanwhile is the one that is read.
  const networkMade = !!prior?.madeByNetwork || await networkMadeRow(deps.storage, deps.config, peer.nodeId);
  const saved = deps.peers.has(peer.nodeId) ? null : await deps.storage.getFederationPeer(peer.nodeId) as PeerInfo | null;
  const held = deps.peers.get(peer.nodeId) ?? saved;
  if (held?.publicKey && held.publicKey !== peer.publicKey) {
    return refuse(409, 'PEER_KEY_MISMATCH', `This node holds ${peer.nodeId} as a peer under another key. Its operator decides.`);
  }
  const relation = { tier: coerceTier(peer.tier), flags: peer.flags };
  if (held && LIVENESS_RECOVERABLE.has(held.status)) {
    // A row no network made is an operator's own link, and it stays as the operator made it, also while
    // it is down: the heartbeat brings it back with the operator's own tier and switches.
    if (!networkMade) return { ok: true, madeByNetwork: false };
    // The member just answered, so a link that was down is up again, at the address it answered from.
    if (held.status !== 'active') {
      const up = { ...held, url: peer.url, status: 'active', lastSeen: new Date().toISOString() } as PeerInfo;
      deps.peers.set(peer.nodeId, up);
      await deps.storage.saveFederationPeer(up);
      emitChange('federation');
    }
    if (!via) return { ok: true, madeByNetwork: true };
    const out = await applyNetworkRelations(deps, peer.nodeId, { add: via, prior: prior?.applied });
    return { ok: true, madeByNetwork: true, applied: out.applied ?? prior?.applied };
  }
  // A parked link comes back only when the network itself parked it (a withdrawn, expired or
  // rules-dropped relation, which the record marks dropped). A link an operator parked stays parked,
  // whoever made it (federation.ts OPERATOR_PARKED, audit H-13).
  if (held && OPERATOR_PARKED.has(held.status) && !(prior?.madeByNetwork && prior.droppedAt)) {
    return refuse(409, 'PEER_PARKED', `This node's operator parked the link to ${peer.nodeId}. They bring it back; the network does not.`);
  }
  // A link pins the key, so one network does not make it under a key another network of this node disputes.
  if (via && !keyChecked) {
    const key = await checkNodeKey(deps, via.claim);
    return key.ok ? linkPeer(deps, peer, prior, via, true) : key;
  }
  const now = new Date().toISOString();
  const row = {
    ...(held ?? {}), nodeId: peer.nodeId, url: peer.url, publicKey: peer.publicKey, status: 'active',
    addedAt: held?.addedAt ?? now, lastSeen: now, ...peer.flags, tier: relation.tier,
  } as PeerInfo;
  deps.peers.set(peer.nodeId, row);
  await deps.storage.saveFederationPeer(row);
  // What the network applied is recorded with the row at once, so a later change by another network
  // tells an operator's change by hand from the network's own (relations.ts).
  await recordApplied(deps.storage, peer.nodeId, appliedOf(relation));
  emitChange('federation');
  return { ok: true, madeByNetwork: true, applied: appliedOf(relation) };
}

/** Join the network the hub at `hubUrl` runs, with the one-time code its operator gave. */
export async function joinNetwork(
  deps: MemberDeps, input: { hubUrl: string; code?: string; network?: string },
): Promise<{ ok: true; membership: Membership } | Refusal> {
  const hubUrl = stripTrailingSlashes(input.hubUrl.trim());
  const urlCheck = await validateOutboundUrl(hubUrl);
  if (!urlCheck.valid) return refuse(400, 'INVALID_URL', `The hub's address is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(hubUrl, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'HUB_UNREACHABLE', `The hub did not answer with its card: ${card.detail}`);
  if (card.nodeId === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'This node cannot join a network it runs itself.');
  // The code names the hub's key: a card that answers with another key is not that hub's, whatever
  // its address says (finding L2 of federation phase 4). Checked before this node says anything.
  // With no code, the network's open role (federation phase C.4): no fingerprint names the hub's key,
  // so this node takes the key the hub's card answers at that address.
  const { token, fingerprint } = input.code ? splitJoinCode(input.code.trim()) : { token: '', fingerprint: null };
  if (fingerprint && hubKeyFingerprint(card.publicKey) !== fingerprint) {
    return refuse(409, 'HUB_KEY_MISMATCH', 'The hub at that address answers with another key than the code names. Ask the network\'s operator; do not join.');
  }
  const held = deps.peers.get(card.nodeId);
  if (held?.publicKey && held.publicKey !== card.publicKey) {
    return refuse(409, 'PEER_KEY_MISMATCH', `This node holds ${card.nodeId} as a peer under another key than its card names.`);
  }
  const nodeKey = await deps.storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const timestamp = new Date().toISOString();
  const signed = `${deps.config.nodeId}${deps.config.baseUrl}${timestamp}`;
  const body = {
    node_id: deps.config.nodeId, node_url: deps.config.baseUrl, public_key: nodeKey.publicKey, role: 'contributor',
    message: input.code ? 'Joining the network with the code its operator gave.' : 'Joining the network\'s open role.',
    signature: await sign(nodeKey.privateKey, signed), timestamp,
    ...(await audienceProof(nodeKey.privateKey, signed, card.nodeId)),
    ...(input.code ? { invite_token: token } : { open_network: input.network }),
  };
  const answer = await peerFetchNamed(`${hubUrl}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs * 3 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', answer.message);
  const data = answer.json as { data?: { status?: string; network?: { id?: string; role?: string; membership?: unknown; rules?: unknown; revocations?: unknown } }; error?: { code?: string; message?: string } } | undefined;
  const net = data?.data?.network;
  if (answer.status !== 200 || data?.data?.status !== 'active' || !net) {
    if (answer.status === 202) return refuse(400, 'INVALID_CODE', 'The hub did not accept the code (unknown, used or expired); it filed an ordinary peering request instead. Ask the network\'s operator for a new code. If this server was installed again and its earlier key is still known there, ask that operator to allow the request, and then join again with the same code.');
    return refuse(answer.status >= 400 ? answer.status : 502, data?.error?.code ?? 'JOIN_REFUSED', data?.error?.message ?? 'The hub did not admit this node to a network.');
  }
  // Every document is checked against the key the hub's card named before anything is stored.
  // Both of the hub's keys from its card: a hub that publishes an ML-DSA-65 key has every document
  // checked against it too, from this first answer on.
  const hubKeys: HubKeys = { publicKey: card.publicKey, pqPublicKey: card.pqPublicKey ?? null };
  const cred = await readSignedDocument<MembershipCredential>(net.membership, MEMBERSHIP_KIND, hubKeys);
  if (!cred.ok) return cred;
  const rules = await readSignedDocument<NetworkRules>(net.rules, RULES_KIND, hubKeys);
  if (!rules.ok) return rules;
  const rev = await readSignedDocument<NetworkRevocations>(net.revocations, REVOCATIONS_KIND, hubKeys);
  if (!rev.ok) return rev;
  const c = cred.document;
  if (c.node_id !== deps.config.nodeId || c.public_key !== nodeKey.publicKey || c.hub !== card.nodeId || rules.document.network !== c.network) {
    return refuse(502, 'INVALID_CREDENTIAL', 'The hub answered a credential that is not for this node.');
  }
  const role = rules.document.roles.find(r => r.id === c.role);
  if (!role) return refuse(502, 'INVALID_CREDENTIAL', `The hub's rules have no role "${c.role}".`);
  const side = hubSideFlags(role);
  const linked = await linkPeer(deps, { nodeId: card.nodeId, url: hubUrl, publicKey: card.publicKey, tier: side.tier, flags: side.flags });
  if (!linked.ok) return linked;
  const membership: Membership = {
    network: c.network, hub: card.nodeId, hubUrl, hubPublicKey: card.publicKey, hubPqPublicKey: hubKeys.pqPublicKey,
    role: c.role, serial: c.serial, expiresAt: c.expires_at, credential: cred.signed,
    rulesVersion: rules.document.version, rules: rules.signed,
    revocationsVersion: rev.document.version, revocations: rev.signed,
    joinedAt: new Date().toISOString(), connections: [], hubLinkMadeByNetwork: linked.madeByNetwork,
    ...(linked.applied ? { hubLinkApplied: linked.applied } : {}),
  };
  const saved = await saveMembership(deps.storage, membership);
  // The link to the hub gets the sum of what every network gives it, this one now included.
  if (linked.madeByNetwork) await applyNetworkRelations(deps, card.nodeId, { prior: linked.applied });
  return { ok: true, membership: saved };
}

/** A member that showed a live credential in a request signed with the key it names. */
export interface ConnectingMember {
  membership: Membership; rules: NetworkRules; credential: MembershipCredential;
  /** Across a network agreement (agreement-member.ts): `credential.role` is then the mapped role. */
  agreement?: { id: string; partnerRole: string };
}

/**
 * The verifier of the 'network-connect' credential (auth/credential-strategies-node.ts): the credential
 * `body.credential` is the hub's, live, of a network this node belongs to, and the request is signed
 * with the key it names. Nothing is written.
 */
export async function connectRequestRefusal(
  deps: MemberDeps, headers: Record<string, string | string[] | undefined>, body: { network?: unknown; hub?: unknown; credential?: unknown },
): Promise<({ ok: true } & ConnectingMember) | Refusal> {
  const network = typeof body.network === 'string' ? body.network : '';
  if (!network) return refuse(404, 'NOT_A_MEMBER', 'This node is not a member of that network.');
  // A member of phase 4 names the hub; one of phase 1 does not, and then the network's id alone must
  // be enough on this node (finding L1).
  const m = await membershipOf(deps, network, typeof body.hub === 'string' ? body.hub : undefined);
  if (isRefusal(m)) return m;
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  const cred = await readSignedDocument<MembershipCredential>(body.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!cred.ok) return cred;
  const live = checkMembership(cred.document, { network, hub: m.hub, rules: docs.rules, revocations: docs.revocations });
  if (!live.ok) return live;
  const theirs = live.credential;
  if (theirs.node_id === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'A node does not connect to itself.');
  const fields = { network, serial: theirs.serial, ...(typeof body.hub === 'string' ? { hub: body.hub } : {}) };
  const signedBy = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields,
    keyOf: (source) => (source === theirs.node_id
      ? { publicKey: theirs.public_key, pqPublicKey: deps.peers.get(source)?.pqPublicKey ?? null }
      : refuse(401, 'UNAUTHORIZED', 'The request is not signed by the node the credential names.')),
    missingMessage: 'A connect request is signed by the member that sends it (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the credential names.',
  });
  if (!signedBy.ok) return signedBy;
  return { ok: true, membership: m, rules: docs.rules, credential: theirs };
}

/**
 * Make the relation the rules give to a member the 'network-connect' credential verified, and answer
 * this node's own credential.
 */
export async function acceptConnection(
  deps: MemberDeps, checked: ConnectingMember,
): Promise<{ ok: true; answer: { network: string; hub: string; credential: SignedDocument; tier: string } } | Refusal> {
  const { membership: m, rules, credential: theirs } = checked;
  const relation = await cappedForMembership(deps.storage, deps.config, m, relationBetween(rules, m.role, theirs.role), checked.agreement?.id);
  if (!relation) return refuse(403, 'ROLES_DO_NOT_CONNECT', `The network's rules do not connect the role ${theirs.role} to ${m.role}.`);
  const prior = m.connections?.find(c => c.nodeId === theirs.node_id);
  const linked = await linkPeer(deps, { nodeId: theirs.node_id, url: theirs.node_url, publicKey: theirs.public_key, tier: relation.tier, flags: relation.flags }, prior, { ref: refOf(m), role: theirs.role, claim: claimOf(theirs, m), ...(checked.agreement ? { agreement: checked.agreement.id } : {}) });
  if (!linked.ok) return linked;
  await recordConnection(deps.storage, refOf(m), {
    nodeId: theirs.node_id, nodeUrl: theirs.node_url, role: theirs.role, serial: theirs.serial, expiresAt: theirs.expires_at,
    at: new Date().toISOString(), madeByNetwork: linked.madeByNetwork, tags: [...(theirs.tags ?? [])], ...(linked.applied ? { applied: linked.applied } : {}),
    ...(checked.agreement ? { agreement: checked.agreement.id, partnerRole: checked.agreement.partnerRole } : {}),
  });
  return { ok: true, answer: { network: m.network, hub: m.hub, credential: m.credential, tier: relation.tier } };
}

/** Connect to the member at `memberUrl` through `network` (of `hub`, when this node belongs to two of one id). */
export async function connectToMember(
  deps: MemberDeps, input: { network: string; hub?: string; memberUrl: string },
): Promise<{ ok: true; nodeId: string; tier: string; madeByNetwork: boolean } | Refusal> {
  const m = await membershipOf(deps, input.network, input.hub);
  if (isRefusal(m)) return m;
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  const url = stripTrailingSlashes(input.memberUrl.trim());
  const urlCheck = await validateOutboundUrl(url);
  if (!urlCheck.valid) return refuse(400, 'INVALID_URL', `The member's address is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(url, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'MEMBER_UNREACHABLE', `The member did not answer with its card: ${card.detail}`);
  const headers = await signNodeRequest(deps.storage, deps.config, card.nodeId, { network: m.network, serial: m.serial, hub: m.hub });
  const answer = await peerFetchNamed(`${url}/v1/federation/network/connect`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ network: m.network, hub: m.hub, credential: m.credential }),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'MEMBER_UNREACHABLE', answer.message);
  const data = answer.json as { data?: { credential?: unknown }; error?: { code?: string; message?: string } } | undefined;
  if (answer.status !== 200) return refuse(answer.status, data?.error?.code ?? 'CONNECT_REFUSED', data?.error?.message ?? 'The member refused the connection.');
  const cred = await readSignedDocument<MembershipCredential>(data?.data?.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!cred.ok) return cred;
  const live = checkMembership(cred.document, { network: m.network, hub: m.hub, rules: docs.rules, revocations: docs.revocations });
  if (!live.ok) return live;
  const theirs = live.credential;
  if (theirs.node_id !== card.nodeId || theirs.public_key !== card.publicKey) {
    return refuse(502, 'INVALID_CREDENTIAL', 'The member answered a credential that is not its own.');
  }
  const relation = await cappedForMembership(deps.storage, deps.config, m, relationBetween(docs.rules, m.role, theirs.role));
  if (!relation) return refuse(403, 'ROLES_DO_NOT_CONNECT', `The network's rules do not connect the role ${theirs.role} to ${m.role}.`);
  const prior = m.connections?.find(c => c.nodeId === theirs.node_id);
  const linked = await linkPeer(deps, { nodeId: theirs.node_id, url, publicKey: theirs.public_key, tier: relation.tier, flags: relation.flags }, prior, { ref: refOf(m), role: theirs.role, claim: claimOf(theirs, m) });
  if (!linked.ok) return linked;
  await recordConnection(deps.storage, refOf(m), {
    nodeId: theirs.node_id, nodeUrl: url, role: theirs.role, serial: theirs.serial, expiresAt: theirs.expires_at,
    at: new Date().toISOString(), madeByNetwork: linked.madeByNetwork, tags: [...(theirs.tags ?? [])], ...(linked.applied ? { applied: linked.applied } : {}),
  });
  return { ok: true, nodeId: theirs.node_id, tier: relation.tier, madeByNetwork: linked.madeByNetwork };
}

/**
 * Drop this network's part in the rows with `nodeIds` (a withdrawn, expired or rules-dropped
 * relation). Each row falls back to what the other networks still give it, and is parked when none
 * does; an operator's own link stays (relations.ts, finding L4).
 */
export async function dropNetworkParts(deps: MemberDeps, m: Membership, nodeIds: string[], why: NonNullable<MemberConnection['droppedWhy']>): Promise<void> {
  if (nodeIds.length === 0) return;
  const was = new Map((m.connections ?? []).filter(c => c.madeByNetwork).map(c => [c.nodeId, c.applied]));
  await markConnectionsDropped(deps.storage, refOf(m), nodeIds, why);
  for (const id of nodeIds) if (was.has(id)) await applyNetworkRelations(deps, id, { prior: was.get(id) });
  emitChange('federation');
}

/** Apply `rules` to every live link the network made, and to the link to the hub. */
async function applyRulesToLinks(deps: MemberDeps, m: Membership, skip: Set<string>): Promise<void> {
  const ref = refOf(m);
  const dropped: string[] = [];
  for (const c of (m.connections ?? []).filter(x => !x.droppedAt && x.madeByNetwork && !skip.has(x.nodeId))) {
    const out = await applyNetworkRelations(deps, c.nodeId, { prior: c.applied });
    // This network's roles no longer connect the two: its relation is dropped, and the row keeps what
    // the other networks give, or is parked.
    if (!out.parts.some(p => p.as === 'member' && p.ref.network === ref.network && p.ref.hub === ref.hub)) dropped.push(c.nodeId);
  }
  await markConnectionsDropped(deps.storage, ref, dropped, 'rules');
  if (m.hubLinkMadeByNetwork) {
    const out = await applyNetworkRelations(deps, m.hub, { prior: m.hubLinkApplied });
    if (out.applied) await saveMembership(deps.storage, { ...(await getMembership(deps.storage, m.network, m.hub) ?? m), hubLinkApplied: out.applied });
  }
}

/** How far the hub's signed status may lie from this node's clock before it is not taken as fresh. */
const STATUS_SKEW_MS = 10 * 60_000;

/**
 * The time the hub's signed status says this node's documents were current, or null: the status is
 * the hub's, for this network and this node, names the versions this node holds now, and is not from
 * far off this node's clock (finding L3 of federation phase 4).
 */
async function freshAt(deps: MemberDeps, m: Membership, status: unknown): Promise<string | null> {
  if (!status) return null;
  const r = await readSignedDocument<NetworkStatus>(status, STATUS_KIND, hubKeysOf(m));
  if (!r.ok) return null;
  const s = r.document;
  if (s.network !== m.network || s.hub !== m.hub || s.member !== deps.config.nodeId) return null;
  if (s.rules_version !== m.rulesVersion || s.revocations_version !== m.revocationsVersion) return null;
  const at = Date.parse(s.at);
  return Number.isFinite(at) && Math.abs(Date.now() - at) <= STATUS_SKEW_MS ? s.at : null;
}

/**
 * Run the envelopes the hub kept for this node and acknowledge those that ran or were refused for good;
 * one that failed on this node's side (5xx) stays with the hub for the next round. Never throws.
 */
async function takeHeld(deps: MemberDeps, m: Membership, held: unknown[]): Promise<void> {
  const receive = deps.receiveHeld;
  if (!receive) return;
  const done: string[] = [];
  for (const h of held.slice(0, 50)) {
    const item = h as { id?: unknown; network?: unknown; held_at?: unknown; envelope?: unknown };
    if (typeof item.id !== 'string' || item.network !== m.network || typeof item.held_at !== 'string') continue;
    const at = Date.parse(item.held_at);
    if (!Number.isFinite(at) || Date.now() - at > HOLD_MS || at > Date.now() + 60_000) continue;
    try {
      const out = await receive(item.envelope, at);
      if (out.status < 500) done.push(item.id);
    } catch (err) {
      logger.warn('An envelope the hub kept could not be run', { network: m.network, id: item.id, error: (err as Error).message });
    }
  }
  if (!done.length) return;
  const url = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/held/ack`;
  const body = JSON.stringify({ network: m.network, ids: done });
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url, body });
  const ack = await peerFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!ack.ok || ack.status >= 400) logger.warn('The hub did not take the acknowledgement of kept envelopes', { network: m.network, status: ack.ok ? ack.status : 0 });
}

/** One round for one membership: fetch moved documents, drop withdrawn and expired relations, renew. */
async function syncOne(deps: MemberDeps, m: Membership): Promise<void> {
  let rulesMoved = false;
  const url = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/documents`
    + `?rules_version=${m.rulesVersion}&revocations_version=${m.revocationsVersion}`;
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'GET', url });
  const answer = await peerFetch(url, { headers }, { timeoutMs: deps.config.federationTimeoutMs });
  if (answer.ok && answer.status === 200) {
    const data = (answer.json as { data?: { rules?: unknown; revocations?: unknown; status?: unknown; agreements?: unknown } } | undefined)?.data;
    const update: Parameters<typeof updateMembershipDocuments>[2] = {};
    // A document this node does not take is kept as a refusal the operator sees (operations.ts): without
    // it a network whose withdrawals stopped arriving looks like one with nothing to withdraw.
    const refusals: NonNullable<typeof update.documentRefusals> = {};
    const otherNetwork = { code: 'OTHER_NETWORK', message: 'The document names another network.' };
    if (data?.rules) {
      const r = await readSignedDocument<NetworkRules>(data.rules, RULES_KIND, hubKeysOf(m));
      if (r.ok && r.document.network === m.network) update.rules = { version: r.document.version, signed: r.signed };
      else refusals.rules = r.ok ? otherNetwork : { code: r.code, message: r.message };
    }
    if (data?.revocations) {
      const r = await readSignedDocument<NetworkRevocations>(data.revocations, REVOCATIONS_KIND, hubKeysOf(m));
      if (r.ok && r.document.network === m.network) update.revocations = { version: r.document.version, signed: r.signed };
      else refusals.revocations = r.ok ? otherNetwork : { code: r.code, message: r.message };
    }
    for (const [kind, why] of Object.entries(refusals)) logger.warn('A document of the network hub was not taken', { network: m.network, hub: m.hub, kind, code: why.code });
    if (Object.keys(refusals).length > 0 || m.documentRefusals) m = (await updateMembershipDocuments(deps.storage, refOf(m), { documentRefusals: refusals })) ?? m;
    // The network's agreements with other networks, as the hub gives them; agreement-member.ts checks them where used.
    if (Array.isArray(data?.agreements)) update.agreements = (data.agreements as Array<{ id?: unknown; signed?: unknown; end?: unknown }>).slice(0, 200)
      .filter(a => typeof a?.id === 'string').map(a => ({ id: a.id as string, signed: a.signed, ...(a.end ? { end: a.end } : {}), ...((a as { handover?: unknown }).handover ? { handover: (a as { handover?: unknown }).handover } : {}) }));
    if (update.rules || update.revocations || update.agreements) m = (await updateMembershipDocuments(deps.storage, refOf(m), update)) ?? m;
    rulesMoved = !!update.rules;
    // What the hub kept for this node while it was away: run each as it would have run when it came,
    // and acknowledge what ran (federation phase B.4, relay-hold.ts).
    if (Array.isArray((data as { held?: unknown } | undefined)?.held)) await takeHeld(deps, m, (data as { held: unknown[] }).held);
    // The capabilities this node offers the network, so the hub's directory shows them while this node
    // is connected (federation phase C.3, directory.ts).
    await sendOwnDirectory(deps, m);
    const seen = await freshAt(deps, m, data?.status);
    if (seen) m = (await updateMembershipDocuments(deps.storage, refOf(m), { hubSeenAt: seen })) ?? m;
  } else if (answer.ok && answer.status === 403) {
    logger.warn('The network hub no longer counts this node as a member', { network: m.network, hub: m.hub });
  }
  const docs = await memberDocuments(m);
  if ('ok' in docs) return;
  const at = Date.now();
  const revoked = new Set(docs.revocations?.serials ?? []);
  const live = (m.connections ?? []).filter(c => !c.droppedAt);
  const withdrawn = live.filter(c => revoked.has(c.serial)).map(c => c.nodeId);
  const expired = live.filter(c => !revoked.has(c.serial) && Date.parse(c.expiresAt) <= at).map(c => c.nodeId);
  await dropNetworkParts(deps, m, withdrawn, 'revoked');
  await dropNetworkParts(deps, (await getMembership(deps.storage, m.network, m.hub)) ?? m, expired, 'expired');
  // A new rules version reaches the links the network made: each gets the relation the networks give
  // now, or is parked when none does (links.ts says how an operator's own change to such a link is kept).
  if (rulesMoved) await applyRulesToLinks(deps, (await getMembership(deps.storage, m.network, m.hub)) ?? m, new Set([...withdrawn, ...expired]));
  // Renew when a third of the credential's time is left.
  const cred = await readSignedDocument<MembershipCredential>(m.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!cred.ok) return;
  const issued = Date.parse(cred.document.issued_at);
  const expires = Date.parse(cred.document.expires_at);
  if (expires - at < (expires - issued) / 3) await renewOwnCredential(deps, m);
}

/**
 * Ask the hub for a new credential under the same key and keep it after checking it. The sync round
 * calls this when a third of the credential's time is left. Answers the new expiry, or the refusal.
 */
export async function renewOwnCredential(deps: MemberDeps, m: Membership): Promise<{ ok: true; expiresAt: string } | Refusal> {
  const hubUrl = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/renew`;
  const body = JSON.stringify({ network: m.network });
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url: hubUrl, body });
  const renewed = await peerFetch(hubUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  }, { timeoutMs: deps.config.federationTimeoutMs });
  if (!renewed.ok) return refuse(502, 'HUB_UNREACHABLE', renewed.message);
  const data = renewed.json as { data?: { credential?: unknown }; error?: { code?: string; message?: string } } | undefined;
  if (renewed.status !== 200 || !data?.data?.credential) {
    logger.warn('The network hub did not renew this node\'s membership', { network: m.network, status: renewed.status, code: data?.error?.code });
    return refuse(renewed.status, data?.error?.code ?? 'RENEW_REFUSED', data?.error?.message ?? 'The hub did not renew the membership.');
  }
  const r = await readSignedDocument<MembershipCredential>(data.data.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!r.ok) return r;
  if (r.document.node_id !== deps.config.nodeId || r.document.network !== m.network) {
    return refuse(502, 'INVALID_CREDENTIAL', 'The hub answered a credential that is not this node\'s.');
  }
  await updateMembershipDocuments(deps.storage, refOf(m), { credential: { signed: r.signed, serial: r.document.serial, expiresAt: r.document.expires_at } });
  // Show the new credential to every member this node is linked to, so their record of it moves to
  // the new serial and expiry before the old one runs out. A member that does not answer now gets it
  // at a later renewal or connect; the old credential still holds until its own expiry.
  for (const c of (m.connections ?? []).filter(x => !x.droppedAt)) {
    const url = c.nodeUrl ?? deps.peers.get(c.nodeId)?.url;
    if (!url) continue;
    const again = await connectToMember(deps, { network: m.network, hub: m.hub, memberUrl: url });
    if (!again.ok) logger.warn('A linked member did not take the renewed credential', { network: m.network, node: c.nodeId, code: again.code });
  }
  return { ok: true, expiresAt: r.document.expires_at };
}

/**
 * Leave the network: tell the hub (it withdraws this node's membership, so the other members cut
 * their links at their next round), take this network's part out of the links it made (a link
 * another network also gives stays, with what that one gives), and forget the membership. A hub
 * that does not answer does not keep this node in: the membership is forgotten here anyway, and its
 * credential runs out at its expiry.
 */
export async function leaveNetwork(deps: MemberDeps, network: string, hub?: string): Promise<{ ok: true; hubTold: boolean; parked: number } | Refusal> {
  const m = await membershipOf(deps, network, hub);
  if (isRefusal(m)) return m;
  const url = `${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/leave`;
  const body = JSON.stringify({ network: m.network });
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url, body });
  const told = await peerFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  }, { timeoutMs: deps.config.federationTimeoutMs });
  const hubTold = told.ok && told.status === 200;
  if (!hubTold) logger.warn('The network hub was not told that this node left', { network: m.network, status: told.ok ? told.status : told.reason });
  const ids = new Map((m.connections ?? []).filter(c => !c.droppedAt && c.madeByNetwork).map(c => [c.nodeId, c.applied]));
  if (m.hubLinkMadeByNetwork) ids.set(m.hub, m.hubLinkApplied);
  let parked = 0;
  for (const [id, prior] of ids) {
    const out = await applyNetworkRelations(deps, id, { except: [refOf(m)], prior });
    if (out.outcome === 'parked') parked++;
  }
  await dropMembership(deps.storage, refOf(m));
  return { ok: true, hubTold, parked };
}

/** One round over every network this node belongs to. A hub that does not answer is asked next round. */
export async function syncMemberships(deps: MemberDeps): Promise<void> {
  try {
    const parked = await parkWithdrawnWhileDown(deps);
    if (parked.length) {
      logger.warn('Links a network withdrew while the node was down are parked now', { nodes: parked });
      emitChange('federation');
    }
  } catch (err) {
    // Not noted as done, so the next round does it; the networks' own rounds go on meanwhile.
    logger.warn('The links withdrawn while the node was down could not be read', { error: (err as Error).message });
  }
  for (const m of await listMemberships(deps.storage)) {
    try {
      await syncOne(deps, m);
    } catch (err) {
      logger.warn('Network sync round failed', { network: m.network, error: (err as Error).message });
    }
  }
}
