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
import { peerFetch } from '../../../utils/peer-fetch.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { readNodeCard } from '../../node/card.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import {
  MEMBERSHIP_KIND, RULES_KIND, REVOCATIONS_KIND, checkMembership, readSignedDocument, relationBetween,
  type HubKeys, type MembershipCredential, type NetworkRevocations, type NetworkRules, type SignedDocument,
} from './documents.js';
import { hubSideFlags } from './admission.js';
import {
  dropMembership, getMembership, listMemberships, markConnectionsDropped, recordConnection, saveMembership, updateMembershipDocuments,
  type MemberConnection, type Membership,
} from './store.js';
import { applyRelation, appliedOf, type AppliedLink } from './links.js';
import { coerceTier, type TierFlags } from '../tiers.js';

export interface MemberDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'>;
  peers: Map<string, PeerInfo>;
}

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const hubKeysOf = (m: Pick<Membership, 'hubPublicKey' | 'hubPqPublicKey'>): HubKeys => ({ publicKey: m.hubPublicKey, pqPublicKey: m.hubPqPublicKey ?? null });

/** The rules and revocations a member holds, read again from their signed text. */
async function memberDocuments(m: Membership): Promise<{ rules: NetworkRules; revocations: NetworkRevocations | null } | Refusal> {
  const rules = await readSignedDocument<NetworkRules>(m.rules, RULES_KIND, hubKeysOf(m));
  if (!rules.ok) return rules;
  if (!m.revocations) return { rules: rules.document, revocations: null };
  const rev = await readSignedDocument<NetworkRevocations>(m.revocations, REVOCATIONS_KIND, hubKeysOf(m));
  return rev.ok ? { rules: rules.document, revocations: rev.document } : rev;
}

/** Statuses an operator sets to park a link; the network never brings such a link back by itself. */
const OPERATOR_PARKED = new Set(['suspended', 'depeering']);

/**
 * Make the peer row for a member, keep the operator's own, or bring the relation of a link the
 * network made up to date (links.ts). `prior` is this node's record of an earlier relation with the
 * same node through this network. Refuses when this node holds that node id under another key (that
 * is somebody else's link, as introduce.ts refuses), and when an operator parked their own link.
 */
async function linkPeer(
  deps: MemberDeps, peer: { nodeId: string; url: string; publicKey: string; tier: PeerInfo['tier']; flags: TierFlags },
  prior?: MemberConnection,
): Promise<{ ok: true; madeByNetwork: boolean; applied?: AppliedLink } | Refusal> {
  const held = deps.peers.get(peer.nodeId) ?? await deps.storage.getFederationPeer(peer.nodeId) as PeerInfo | null;
  if (held?.publicKey && held.publicKey !== peer.publicKey) {
    return refuse(409, 'PEER_KEY_MISMATCH', `This node holds ${peer.nodeId} as a peer under another key. Its operator decides.`);
  }
  const relation = { tier: coerceTier(peer.tier), flags: peer.flags };
  if (held && held.status === 'active') {
    if (!prior?.madeByNetwork) return { ok: true, madeByNetwork: false };
    const out = await applyRelation(deps, peer.nodeId, prior.applied, relation);
    return { ok: true, madeByNetwork: true, applied: out.applied ?? prior.applied };
  }
  // A parked link comes back only when the network itself parked it (a withdrawn, expired or
  // rules-dropped relation, which the record marks dropped). A link an operator parked stays parked,
  // whoever made it (federation.ts OPERATOR_PARKED, audit H-13).
  if (held && OPERATOR_PARKED.has(held.status) && !(prior?.madeByNetwork && prior.droppedAt)) {
    return refuse(409, 'PEER_PARKED', `This node's operator parked the link to ${peer.nodeId}. They bring it back; the network does not.`);
  }
  const now = new Date().toISOString();
  const row = {
    ...(held ?? {}), nodeId: peer.nodeId, url: peer.url, publicKey: peer.publicKey, status: 'active',
    addedAt: held?.addedAt ?? now, lastSeen: now, ...peer.flags, tier: relation.tier,
  } as PeerInfo;
  deps.peers.set(peer.nodeId, row);
  await deps.storage.saveFederationPeer(row);
  emitChange('federation');
  return { ok: true, madeByNetwork: true, applied: appliedOf(relation) };
}

/** Join the network the hub at `hubUrl` runs, with the one-time code its operator gave. */
export async function joinNetwork(
  deps: MemberDeps, input: { hubUrl: string; code: string },
): Promise<{ ok: true; membership: Membership } | Refusal> {
  const hubUrl = stripTrailingSlashes(input.hubUrl.trim());
  const urlCheck = await validateOutboundUrl(hubUrl);
  if (!urlCheck.valid) return refuse(400, 'INVALID_URL', `The hub's address is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(hubUrl, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'HUB_UNREACHABLE', `The hub did not answer with its card: ${card.detail}`);
  if (card.nodeId === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'This node cannot join a network it runs itself.');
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
    message: 'Joining the network with the code its operator gave.',
    signature: await sign(nodeKey.privateKey, signed), timestamp,
    ...(await audienceProof(nodeKey.privateKey, signed, card.nodeId)),
    invite_token: input.code.trim(),
  };
  const answer = await peerFetch(`${hubUrl}/v1/federation/peer/introduce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs * 3 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', answer.message);
  const data = answer.json as { data?: { status?: string; network?: { id?: string; role?: string; membership?: unknown; rules?: unknown; revocations?: unknown } }; error?: { code?: string; message?: string } } | undefined;
  const net = data?.data?.network;
  if (answer.status !== 200 || data?.data?.status !== 'active' || !net) {
    if (answer.status === 202) return refuse(400, 'INVALID_CODE', 'The hub did not accept the code (unknown, used or expired); it filed an ordinary peering request instead. Ask the network\'s operator for a new code.');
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
  return { ok: true, membership: await saveMembership(deps.storage, membership) };
}

/** A member that showed a live credential in a request signed with the key it names. */
export interface ConnectingMember { membership: Membership; rules: NetworkRules; credential: MembershipCredential }

/**
 * The verifier of the 'network-connect' credential (auth/credential-strategies-node.ts): the credential
 * `body.credential` is the hub's, live, of a network this node belongs to, and the request is signed
 * with the key it names. Nothing is written.
 */
export async function connectRequestRefusal(
  deps: MemberDeps, headers: Record<string, string | string[] | undefined>, body: { network?: unknown; credential?: unknown },
): Promise<({ ok: true } & ConnectingMember) | Refusal> {
  const network = typeof body.network === 'string' ? body.network : '';
  const m = network ? await getMembership(deps.storage, network) : null;
  if (!m) return refuse(404, 'NOT_A_MEMBER', 'This node is not a member of that network.');
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  const cred = await readSignedDocument<MembershipCredential>(body.credential, MEMBERSHIP_KIND, hubKeysOf(m));
  if (!cred.ok) return cred;
  const live = checkMembership(cred.document, { network, hub: m.hub, rules: docs.rules, revocations: docs.revocations });
  if (!live.ok) return live;
  const theirs = live.credential;
  if (theirs.node_id === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'A node does not connect to itself.');
  const signedBy = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: { network, serial: theirs.serial },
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
): Promise<{ ok: true; answer: { network: string; credential: SignedDocument; tier: string } } | Refusal> {
  const { membership: m, rules, credential: theirs } = checked;
  const relation = relationBetween(rules, m.role, theirs.role);
  if (!relation) return refuse(403, 'ROLES_DO_NOT_CONNECT', `The network's rules do not connect the role ${theirs.role} to ${m.role}.`);
  const prior = m.connections?.find(c => c.nodeId === theirs.node_id);
  const linked = await linkPeer(deps, { nodeId: theirs.node_id, url: theirs.node_url, publicKey: theirs.public_key, tier: relation.tier, flags: relation.flags }, prior);
  if (!linked.ok) return linked;
  await recordConnection(deps.storage, m.network, {
    nodeId: theirs.node_id, nodeUrl: theirs.node_url, role: theirs.role, serial: theirs.serial, expiresAt: theirs.expires_at,
    at: new Date().toISOString(), madeByNetwork: linked.madeByNetwork, ...(linked.applied ? { applied: linked.applied } : {}),
  });
  return { ok: true, answer: { network: m.network, credential: m.credential, tier: relation.tier } };
}

/** Connect to the member at `memberUrl` through `network`. */
export async function connectToMember(
  deps: MemberDeps, input: { network: string; memberUrl: string },
): Promise<{ ok: true; nodeId: string; tier: string; madeByNetwork: boolean } | Refusal> {
  const m = await getMembership(deps.storage, input.network);
  if (!m) return refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${input.network}".`);
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  const url = stripTrailingSlashes(input.memberUrl.trim());
  const urlCheck = await validateOutboundUrl(url);
  if (!urlCheck.valid) return refuse(400, 'INVALID_URL', `The member's address is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(url, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'MEMBER_UNREACHABLE', `The member did not answer with its card: ${card.detail}`);
  const headers = await signNodeRequest(deps.storage, deps.config, card.nodeId, { network: m.network, serial: m.serial });
  const answer = await peerFetch(`${url}/v1/federation/network/connect`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ network: m.network, credential: m.credential }),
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
  const relation = relationBetween(docs.rules, m.role, theirs.role);
  if (!relation) return refuse(403, 'ROLES_DO_NOT_CONNECT', `The network's rules do not connect the role ${theirs.role} to ${m.role}.`);
  const prior = m.connections?.find(c => c.nodeId === theirs.node_id);
  const linked = await linkPeer(deps, { nodeId: theirs.node_id, url, publicKey: theirs.public_key, tier: relation.tier, flags: relation.flags }, prior);
  if (!linked.ok) return linked;
  await recordConnection(deps.storage, m.network, {
    nodeId: theirs.node_id, nodeUrl: url, role: theirs.role, serial: theirs.serial, expiresAt: theirs.expires_at,
    at: new Date().toISOString(), madeByNetwork: linked.madeByNetwork, ...(linked.applied ? { applied: linked.applied } : {}),
  });
  return { ok: true, nodeId: theirs.node_id, tier: relation.tier, madeByNetwork: linked.madeByNetwork };
}

/** Park the peer rows the network made for `nodeIds`; an operator's own link stays. */
async function parkNetworkPeers(deps: MemberDeps, m: Membership, nodeIds: string[]): Promise<void> {
  for (const id of nodeIds) {
    const conn = m.connections?.find(c => c.nodeId === id);
    const row = deps.peers.get(id);
    if (!conn?.madeByNetwork || !row || row.status !== 'active') continue;
    const parked = { ...row, status: 'suspended' } as PeerInfo;
    deps.peers.set(id, parked);
    await deps.storage.saveFederationPeer(parked);
  }
  if (nodeIds.length) emitChange('federation');
}

/** Apply `rules` to every live link the network made, and to the link to the hub. */
async function applyRulesToLinks(deps: MemberDeps, m: Membership, rules: NetworkRules, skip: Set<string>): Promise<void> {
  const dropped: string[] = [];
  for (const c of (m.connections ?? []).filter(x => !x.droppedAt && x.madeByNetwork && !skip.has(x.nodeId))) {
    const out = await applyRelation(deps, c.nodeId, c.applied, relationBetween(rules, m.role, c.role));
    if (out.outcome === 'parked') dropped.push(c.nodeId);
    else if (out.applied) await recordConnection(deps.storage, m.network, { ...c, applied: out.applied });
  }
  await markConnectionsDropped(deps.storage, m.network, dropped, 'rules');
  if (m.hubLinkMadeByNetwork) {
    const mine = rules.roles.find(r => r.id === m.role);
    const out = await applyRelation(deps, m.hub, m.hubLinkApplied, mine ? hubSideFlags(mine) : null);
    if (out.applied) await saveMembership(deps.storage, { ...(await getMembership(deps.storage, m.network) ?? m), hubLinkApplied: out.applied });
  }
}

/** One round for one membership: fetch moved documents, drop withdrawn and expired relations, renew. */
async function syncOne(deps: MemberDeps, m: Membership): Promise<void> {
  let rulesMoved = false;
  const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
  const answer = await peerFetch(`${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/documents`
    + `?rules_version=${m.rulesVersion}&revocations_version=${m.revocationsVersion}`, { headers }, { timeoutMs: deps.config.federationTimeoutMs });
  if (answer.ok && answer.status === 200) {
    const data = (answer.json as { data?: { rules?: unknown; revocations?: unknown } } | undefined)?.data;
    const update: Parameters<typeof updateMembershipDocuments>[2] = {};
    if (data?.rules) {
      const r = await readSignedDocument<NetworkRules>(data.rules, RULES_KIND, hubKeysOf(m));
      if (r.ok && r.document.network === m.network) update.rules = { version: r.document.version, signed: r.signed };
    }
    if (data?.revocations) {
      const r = await readSignedDocument<NetworkRevocations>(data.revocations, REVOCATIONS_KIND, hubKeysOf(m));
      if (r.ok && r.document.network === m.network) update.revocations = { version: r.document.version, signed: r.signed };
    }
    if (update.rules || update.revocations) m = (await updateMembershipDocuments(deps.storage, m.network, update)) ?? m;
    rulesMoved = !!update.rules;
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
  await parkNetworkPeers(deps, m, [...withdrawn, ...expired]);
  await markConnectionsDropped(deps.storage, m.network, withdrawn, 'revoked');
  await markConnectionsDropped(deps.storage, m.network, expired, 'expired');
  // A new rules version reaches the links the network made: each gets the relation the new rules
  // give, or is parked when the roles no longer connect (links.ts says how an operator's own change
  // to such a link is kept).
  if (rulesMoved) await applyRulesToLinks(deps, m, docs.rules, new Set([...withdrawn, ...expired]));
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
  const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
  const renewed = await peerFetch(`${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/renew`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ network: m.network }),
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
  await updateMembershipDocuments(deps.storage, m.network, { credential: { signed: r.signed, serial: r.document.serial, expiresAt: r.document.expires_at } });
  // Show the new credential to every member this node is linked to, so their record of it moves to
  // the new serial and expiry before the old one runs out. A member that does not answer now gets it
  // at a later renewal or connect; the old credential still holds until its own expiry.
  for (const c of (m.connections ?? []).filter(x => !x.droppedAt)) {
    const url = c.nodeUrl ?? deps.peers.get(c.nodeId)?.url;
    if (!url) continue;
    const again = await connectToMember(deps, { network: m.network, memberUrl: url });
    if (!again.ok) logger.warn('A linked member did not take the renewed credential', { network: m.network, node: c.nodeId, code: again.code });
  }
  return { ok: true, expiresAt: r.document.expires_at };
}

/**
 * Leave the network: tell the hub (it withdraws this node's membership, so the other members cut
 * their links at their next round), park the links the network made, and forget the membership. A
 * hub that does not answer does not keep this node in: the membership is forgotten here anyway, and
 * its credential runs out at its expiry.
 */
export async function leaveNetwork(deps: MemberDeps, network: string): Promise<{ ok: true; hubTold: boolean; parked: number } | Refusal> {
  const m = await getMembership(deps.storage, network);
  if (!m) return refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${network}".`);
  const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
  const told = await peerFetch(`${m.hubUrl}/v1/federation/networks/${encodeURIComponent(m.network)}/leave`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ network: m.network }),
  }, { timeoutMs: deps.config.federationTimeoutMs });
  const hubTold = told.ok && told.status === 200;
  if (!hubTold) logger.warn('The network hub was not told that this node left', { network: m.network, status: told.ok ? told.status : told.reason });
  const ids = (m.connections ?? []).filter(c => !c.droppedAt && c.madeByNetwork).map(c => c.nodeId);
  if (m.hubLinkMadeByNetwork) ids.push(m.hub);
  let parked = 0;
  for (const id of ids) {
    const out = await applyRelation(deps, id, undefined, null);
    if (out.outcome === 'parked') parked++;
  }
  await dropMembership(deps.storage, m.network);
  return { ok: true, hubTold, parked };
}

/** One round over every network this node belongs to. A hub that does not answer is asked next round. */
export async function syncMemberships(deps: MemberDeps): Promise<void> {
  for (const m of await listMemberships(deps.storage)) {
    try {
      await syncOne(deps, m);
    } catch (err) {
      logger.warn('Network sync round failed', { network: m.network, error: (err as Error).message });
    }
  }
}
