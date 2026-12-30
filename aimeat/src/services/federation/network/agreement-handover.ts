/**
 * @file src/services/federation/network/agreement-handover.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Merging two networks: a handover (federation phase 4, 4.5, plan doc-mxmp8be9l8tj
 *   chapter 5.4, W13). Network B hands itself over to A, the partner of an active agreement: B's
 *   members join A with no one-time code, each in the role A's side of the agreement maps its B role
 *   to, and B's deciders see who has moved and then withdraw the memberships that moved. The people's
 *   homes move one person at a time, as a home move does (services/identity/move-*.ts); their
 *   identifiers stay.
 *
 *   THE STEPS.
 *     1. Hub B's decider hands over (handOver): hub B signs a handover document naming the agreement,
 *        its network B and the partner A, keeps it on its agreement record, sends it to hub A, and
 *        gives it to its members with the documents (agreement-hub.ts agreementsForMembers).
 *     2. Hub A takes it (receiveHandover) when B's key from the agreement signs it. When A's network asks
 *        first (`ask_handover`, handover-ask.ts), its decider answers before anybody joins.
 *     3. Each member of B, at its round, sees the handover signed by its own hub and joins A
 *        (joinByHandover): it shows hub A its B credential, signed for A with its node key. Hub A
 *        checks the credential with B's key from the agreement and against B's withdrawals, which it
 *        fetches from hub B, and issues the A membership of the mapped role (handoverJoinRefusal,
 *        admitByHandover). The member checks every document against A's keys from the agreement.
 *     4. The member tells hub B it moved (tellMoved, with its B credential); hub B marks it moved.
 *     5. Hub B's decider withdraws the B memberships that moved (retireMoved); while some member has
 *        not moved, B runs on. A moved member then finds itself withdrawn when it tells hub B again,
 *        and leaves B as leaving does (followHandovers).
 * @structure HANDOVER_KIND · handOver() · receiveHandover() · handoverJoinRefusal() · admitByHandover() ·
 *   joinByHandover() · tellMoved() · receiveMoved() · retireMoved() · handoversToFollow()
 * @usage await handOver(deps, agreementId, by)   // on hub B
 * @version-history
 *   2026-12-30 — One log text for every handover that could not be followed, a refused join included (security review portion 98).
 *   2026-12-26 — One network whose handover cannot be followed no longer stops the ones after it (security review portion 77).
 *   2026-12-24 — A request to a partner hub, or to the hub a network was handed to, goes through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   2026-12-23 — An agreement holds one handover: the partner's does not take the place of this network's own,
 *     and of two made at the same moment the one signed first stands on both hubs. A member that is being
 *     checked when the agreement ends is not admitted (change-prover run of portion 47).
 *   2026-12-23 — A handover to a network that asks its decider first waits, and admits nobody before the yes
 *     (handover-ask.ts); the handover names how many members each role has, and one the partner did not take
 *     is sent again in the round (security review portion 47).
 *   2026-12-23 — A handover admits nobody in the place of a live member or a held peer with another key,
 *     nobody this network withdrew after it, and nobody once the agreement's term ran out. Neither side
 *     makes a link under a key another of its networks disputes (node-keys.ts); tellMoved signs its whole
 *     request (member-request.ts) (security review portion 47).
 *   v1.0.1 — 2026-12-14 — receiveMoved and retireMoved take only a handover this hub signed: a
 *     handover the partner sent here no longer marks or withdraws this hub's own members (FED-45).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { peerFetchNamed } from '../../../utils/peer-fetch-named.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { signMemberRequest } from './member-request.js';
import {
  MEMBERSHIP_KIND, REVOCATIONS_KIND, RULES_KIND, readSignedDocument,
  type HubKeys, type MembershipCredential, type NetworkRevocations, type NetworkRules,
} from './documents.js';
import { hubSideFlags } from './admission.js';
import { applyNetworkRelations } from './relations.js';
import {
  getHubNetwork, getMembership, isLiveMember, issueCredential, listMemberships, markMemberMoved, NetworkStoreError, saveMembership, updateMembershipDocuments,
  type Membership,
} from './store.js';
import { agreementHolds, agreementView, getAgreement, handedWay, handoverOwed, handoverWaits, listAgreements, moveAgreement, signAgreement, type AgreementRecord, type NetworkAgreement, type SignedEnd } from './agreement.js';
import { nextTry, type AgreementDeps } from './internal/agreement-send.js';
import { handoverGate, notifyHandoverAsk, notifyHandoverGone, tellHandover } from './handover-ask.js';
import type { AgreementMessage } from './agreement-hub.js';
import { usableAgreements } from './agreement-member.js';
import { leaveNetwork, linkPeer, refOf, type MemberDeps } from './member.js';
import { checkNodeKey, claimOf } from './node-keys.js';
import { verify } from '../../../auth/keypair.js';

export const HANDOVER_KIND = 'aimeat.network-handover/v1';
export interface NetworkHandover { kind: typeof HANDOVER_KIND; id: string; from: { network: string; hub: string }; to: { network: string; hub: string }; at: string; /** Members by role when it was signed; a hub before 2026-12-23 names none. */ members?: Record<string, number> }
/** The longest handover text a hub of any version takes. */
const HANDOVER_MAX_CHARS = 4096;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Read a handover: of agreement `doc`, signed by the hub of its `from` side with the key the agreement names. */
async function readHandover(signed: unknown, doc: NetworkAgreement): Promise<{ ok: true; handover: NetworkHandover } | Refusal> {
  const s = signed as Partial<SignedEnd> | null;
  if (!s || typeof s.text !== 'string' || s.text.length > HANDOVER_MAX_CHARS || typeof s.signature !== 'string') return refuse(400, 'VALIDATION_ERROR', 'A signed handover is { text, signature }.');
  let h: NetworkHandover;
  try { h = JSON.parse(s.text) as NetworkHandover; } catch (e) { return refuse(400, 'VALIDATION_ERROR', `The handover is not JSON (${(e as Error).message}).`); }
  if (h?.kind !== HANDOVER_KIND || h.id !== doc.id) return refuse(400, 'VALIDATION_ERROR', 'This is not a handover of this agreement.');
  const from = doc.sides.find(x => x.hub === h.from?.hub && x.network === h.from?.network);
  const to = doc.sides.find(x => x.hub === h.to?.hub && x.network === h.to?.network);
  if (!from || !to || from === to) return refuse(400, 'VALIDATION_ERROR', 'The handover does not name the two networks of the agreement.');
  if (!await verify(from.hub_key, s.text, s.signature)) return refuse(401, 'INVALID_SIGNATURE', 'The handover is not signed by the hub that hands over.');
  return { ok: true, handover: h };
}

/** How many live members this network has in each role, for the partner's decider. */
async function membersByRole(deps: AgreementDeps, network: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  const seen = new Set<string>();
  for (const m of (await getHubNetwork(deps.storage, network))?.members ?? []) {
    if (!isLiveMember(m) || m.movedTo || seen.has(m.nodeId)) continue;
    seen.add(m.nodeId);
    out[m.role] = (out[m.role] ?? 0) + 1;
  }
  return out;
}

/**
 * Both networks handed themselves over before either had the other's handover: whether this hub's own one
 * stands. The one that was signed first does, and of two signed in the same millisecond the one of the hub
 * whose id sorts first. Both hubs hold the same two texts when they ask, so they answer the same.
 */
function ownHandoverStands(own: SignedEnd, theirs: SignedEnd): boolean {
  const [o, t] = [own, theirs].map(h => {
    const d = JSON.parse(h.text) as Partial<NetworkHandover>;
    const at = Date.parse(str(d.at));
    return { at: Number.isFinite(at) ? at : Infinity, hub: str(d.from?.hub) };
  }) as [{ at: number; hub: string }, { at: number; hub: string }];
  return o.at === t.at ? o.hub < t.hub : o.at < t.at;
}

const partnerHandedOver = (rec: AgreementRecord): Refusal => refuse(409, 'HANDOVER_CROSSED',
  `${rec.partner.network} handed itself over to ${rec.network} under this agreement, and one agreement holds one handover, so ${rec.network} was not handed over. To go the other way, end this agreement and make a new one.`);

/**
 * 1. Hub B hands its network over to the partner of the active agreement `id`. The signed handover says how
 * many members B has in each role; a hub of an older version passes over that. The answer names the
 * partner's state: `waiting` when its network asks its decider first (handover-ask.ts). An agreement holds
 * one handover: when the partner's is here already, or stands against this one, the answer is HANDOVER_CROSSED.
 */
export async function handOver(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord; partner_told: boolean } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec?.signed || !agreementHolds(rec)) return refuse(404, 'NOT_FOUND', 'No active agreement under that id.');
  /** The agreement as it stands: this network's own handover, or the partner's that stands in its place. */
  const view = async (told: boolean) => {
    const cur = (await getAgreement(deps.storage, id)) ?? rec;
    return handedWay(cur.handover, deps.config.nodeId) !== 'out' ? partnerHandedOver(cur)
      : { ok: true as const, agreement: agreementView(cur, deps.config.nodeId) as AgreementRecord, partner_told: told };
  };
  if (rec.handover) return view(!handoverOwed(rec, deps.config.nodeId));
  const doc = { kind: HANDOVER_KIND, id, from: { network: rec.network, hub: deps.config.nodeId }, to: { network: rec.partner.network, hub: rec.partner.hub }, at: new Date().toISOString() };
  const counted = JSON.stringify({ ...doc, members: await membersByRole(deps, rec.network) });
  const text = counted.length <= HANDOVER_MAX_CHARS ? counted : JSON.stringify(doc);
  const sig = await signAgreement(deps.storage, text);
  if (!sig) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const handover: SignedEnd = { text, ...sig };
  let ended = false;
  const out = await moveAgreement(deps.storage, id, cur => {
    ended = !cur || !agreementHolds(cur);
    // Made meanwhile by another call here, or the partner's arrived.
    if (!cur || ended || cur.handover) return null;
    return { ...cur, handover, by, handover_untold: { next: nextTry(0), tries: 0 } };
  });
  if (ended) return refuse(404, 'NOT_FOUND', 'No active agreement under that id.');
  if (!out) return view(false);
  const told = await tellHandover(deps, out);
  emitChange('federation');
  return view(told);
}

/** 2. Hub A takes the partner's handover, signed by the partner hub with the key the agreement names. */
export async function receiveHandover(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'handover' || !msg.record?.signed) return refuse(400, 'VALIDATION_ERROR', 'This route takes a handover of an agreement this hub holds.');
  const rec = msg.record;
  if (!agreementHolds(rec)) return refuse(409, 'AGREEMENT_NOT_ACTIVE', 'The agreement is not active: it ended, or its term ran out.');
  const doc = JSON.parse(rec.signed!.text) as NetworkAgreement;
  const read = await readHandover(msg.body.handover, doc);
  if (!read.ok) return read;
  if (read.handover.from.hub !== rec.partner.hub || read.handover.to.hub !== deps.config.nodeId) return refuse(403, 'NOT_A_HANDOVER_TO_US', 'The handover is not of the partner network to this hub\'s network.');
  const theirs = msg.body.handover as SignedEnd;
  let asks = false;
  let ownStands = false;
  let gaveWay = false;
  const out = await moveAgreement(deps.storage, rec.id, cur => {
    ownStands = false; gaveWay = false;
    if (!cur || !agreementHolds(cur)) return null;
    const own = handedWay(cur.handover, deps.config.nodeId) === 'out' ? cur.handover! : null;
    // The partner took this network's handover already, or this network's was signed first.
    if (own && (!handoverOwed(cur, deps.config.nodeId) || ownHandoverStands(own, theirs))) { ownStands = true; return null; }
    gaveWay = !!own;
    const next: AgreementRecord = { ...cur, handover: theirs, handover_received_at: (own ? null : handoverTaken(cur)) ?? new Date().toISOString() };
    if (own) { delete next.handover_untold; delete next.handover_answer; }
    // Asked once: a handover that is sent again finds the question open, or its answer.
    asks = handoverWaits(next, deps.config.nodeId) && !handoverWaits(cur, deps.config.nodeId);
    if (own) logger.info('Both networks handed themselves over; the partner\'s handover was signed first and stands', { agreement: rec.id });
    return next;
  });
  if (ownStands) return refuse(409, 'HANDOVER_CROSSED', `${rec.network} handed itself over to ${rec.partner.network} under this agreement first, and one agreement holds one handover. That handover stands.`);
  if (!out) return refuse(409, 'AGREEMENT_NOT_ACTIVE', 'The agreement is not active: it ended, or its term ran out.');
  if (gaveWay) await notifyHandoverGone(deps, out);
  if (asks) await notifyHandoverAsk(deps, out);
  emitChange('federation');
  if (handoverWaits(out, deps.config.nodeId)) return { ok: true, state: 'waiting' };
  return { ok: true, state: out.handover_decision?.state === 'refused' ? 'refused' : 'handed-over' };
}

/**
 * When this hub first took the handover: its own time, or for a record from before that was kept, the
 * time the partner wrote. The partner's time is only a word of the partner: one it sets later could
 * bring a withdrawn node back, so a later handover never moves what is recorded.
 */
function handoverTaken(rec: AgreementRecord): string | null {
  if (rec.handover_received_at) return rec.handover_received_at;
  if (!rec.handover) return null;
  const at = Date.parse(str((JSON.parse(rec.handover.text) as Partial<NetworkHandover>).at));
  return new Date(Number.isFinite(at) ? Math.min(at, Date.now()) : 0).toISOString();
}

/** The checked request of a member of the handed-over network to join this hub's network. */
export interface HandoverJoin { agreement: AgreementRecord; credential: MembershipCredential; role: string; nodeUrl: string }

/**
 * The verifier of the 'network-handover' credential (auth/credential-strategies-node.ts): on hub A,
 * a member of the partner network B joins after B's handover; its B credential is signed by B's hub
 * key from the agreement, live, not withdrawn by B, and the request is signed with the key it names.
 */
export async function handoverJoinRefusal(
  deps: AgreementDeps, headers: Record<string, string | string[] | undefined>, body: Record<string, unknown>,
): Promise<{ ok: true; join: HandoverJoin } | Refusal> {
  const rec = await getAgreement(deps.storage, str(body.agreement));
  if (!rec?.signed || !agreementHolds(rec) || !rec.handover) return refuse(404, 'NO_HANDOVER', 'This hub holds no handover under that agreement.');
  const doc = JSON.parse(rec.signed.text) as NetworkAgreement;
  const ho = await readHandover(rec.handover, doc);
  if (!ho.ok || ho.handover.to.hub !== deps.config.nodeId) return refuse(404, 'NO_HANDOVER', 'This hub holds no handover under that agreement.');
  const partnerKeys: HubKeys = { publicKey: rec.partner.hub_key, pqPublicKey: rec.partner.hub_pq_key ?? null };
  const cred = await readSignedDocument<MembershipCredential>(body.credential, MEMBERSHIP_KIND, partnerKeys);
  if (!cred.ok) return cred;
  const c = cred.document;
  if (c.network !== rec.partner.network || c.hub !== rec.partner.hub) return refuse(403, 'INVALID_CREDENTIAL', 'The credential is not of the network that was handed over.');
  if (Date.parse(c.expires_at) <= Date.now()) return refuse(403, 'CREDENTIAL_EXPIRED', 'The credential has expired.');
  // B's withdrawals, from hub B, signed by it: a member B withdrew does not move.
  const rev = await peerFetchNamed(`${stripTrailingSlashes(rec.partner.hub_url)}/v1/federation/networks/${encodeURIComponent(rec.partner.network)}/revocations`, {}, { timeoutMs: deps.config.federationTimeoutMs });
  const revSigned = rev.ok && rev.status === 200 ? (rev.json as { data?: { revocations?: unknown } } | undefined)?.data?.revocations : null;
  const revRead = revSigned ? await readSignedDocument<NetworkRevocations>(revSigned, REVOCATIONS_KIND, partnerKeys) : null;
  if (!revRead?.ok) return refuse(503, 'PARTNER_UNREACHABLE', 'The withdrawals of the handed-over network could not be checked; try again later.');
  if ((revRead.document.serials ?? []).includes(c.serial)) return refuse(403, 'CREDENTIAL_REVOKED', 'The handed-over network withdrew that membership.');
  const role = rec.our_map[c.role];
  if (!role) return refuse(403, 'ROLE_NOT_IN_AGREEMENT', `The agreement gives the role ${c.role} nothing in this network.`);
  const signed = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: { network: rec.network, agreement: rec.id, serial: c.serial },
    keyOf: source => (source === c.node_id ? { publicKey: c.public_key } : refuse(401, 'UNAUTHORIZED', 'The request is not signed by the node the credential names.')),
    missingMessage: 'A handover join is signed by the member that sends it (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the credential names.',
  });
  if (!signed.ok) return signed;
  return { ok: true, join: { agreement: rec, credential: c, role, nodeUrl: c.node_url } };
}

/** 3, on hub A: issue the member its A membership in the mapped role, and link to it as to any member. */
export async function admitByHandover(
  deps: AgreementDeps & { peers: Map<string, PeerInfo> }, join: HandoverJoin,
): Promise<{ ok: true; network: string; role: string; membership: unknown; rules: unknown; revocations: unknown } | Refusal> {
  // A network that asks its decider before a handover admits nobody until the yes.
  const undecided = await handoverGate(deps, join.agreement.id, join.credential.node_id, join.credential.role);
  if (undecided) return undecided;
  const n = await getHubNetwork(deps.storage, join.agreement.network);
  const role = n?.roles.find(r => r.id === join.role);
  if (!n || !role) return refuse(409, 'ROLE_UNKNOWN', `This network no longer has the role ${join.role}.`);
  // The partner hub vouches for the key of its member; it does not decide who a node this hub already
  // links to is, nor who holds a membership here (store.ts sameKeyOnly, in the write that issues).
  const nodeId = join.credential.node_id;
  const held = deps.peers.get(nodeId) ?? await deps.storage.getFederationPeer(nodeId) as PeerInfo | null;
  if (held?.publicKey && held.publicKey !== join.credential.public_key) {
    return refuse(409, 'PEER_KEY_MISMATCH', `This hub holds ${nodeId} as a peer under another key. Its operator decides; nothing was admitted.`);
  }
  // Nor who a member of another network is that this hub's node is in: asked before anything is issued. This
  // hub's own id and a member of this very network are answered by the write that issues, as OWN_NODE_ID and
  // MEMBER_KEY_MISMATCH.
  const here = nodeId === deps.config.nodeId || n.members.some(m => m.nodeId === nodeId && isLiveMember(m));
  const key = here ? null : await checkNodeKey(deps, claimOf(join.credential, { network: n.id, hub: deps.config.nodeId }));
  if (key && !key.ok) return key;
  // Asked again: the agreement may have ended, or the decision fallen, while other servers were asked above.
  const now = await handoverGate(deps, join.agreement.id, join.credential.node_id, join.credential.role);
  if (now) return now;
  try {
    const issued = await issueCredential(deps.storage, deps.config as AimeatConfig, n.id, { nodeId, nodeUrl: join.nodeUrl, publicKey: join.credential.public_key, role: role.id },
      { sameKeyOnly: true, handoverAt: handoverTaken(join.agreement) ?? undefined });
    const side = hubSideFlags(role);
    const linked = await linkPeer({ ...deps, config: deps.config as AimeatConfig } as MemberDeps, { nodeId: join.credential.node_id, url: join.nodeUrl, publicKey: join.credential.public_key, tier: side.tier, flags: side.flags });
    // A link this hub's operator parked stays parked: the membership holds, and the operator brings the link back.
    if (!linked.ok) logger.warn('A member that came by a handover got no link to this hub', { network: n.id, node: nodeId, code: linked.code });
    if (linked.ok && linked.madeByNetwork) await applyNetworkRelations({ ...deps }, join.credential.node_id, { prior: linked.applied });
    emitChange('federation');
    return { ok: true, network: n.id, role: role.id, membership: issued.credential, rules: issued.network.rules, revocations: issued.network.revocations };
  } catch (err) {
    if (err instanceof NetworkStoreError) return refuse(err.status, err.code, err.message);
    throw err;
  }
}

/** The handovers this member's own hub signed, of agreements that hold, whose new network it has not joined. */
export async function handoversToFollow(m: Membership): Promise<Array<{ id: string; to: { network: string; hub: string; hub_url: string; keys: HubKeys } }>> {
  const out: Array<{ id: string; to: { network: string; hub: string; hub_url: string; keys: HubKeys } }> = [];
  for (const a of await usableAgreements(m)) {
    const raw = (m.agreements ?? []).find(x => x.id === a.id)?.handover;
    if (!raw) continue;
    const read = await readHandover(raw, a.document);
    if (!read.ok || read.handover.from.hub !== m.hub || read.handover.from.network !== m.network) continue;
    out.push({ id: a.id, to: { network: a.theirs.network, hub: a.theirs.hub, hub_url: a.theirs.hub_url, keys: { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null } } });
  }
  return out;
}

/** 3, on the member: join the network B was handed over to, checking every document against A's keys. */
export async function joinByHandover(deps: MemberDeps, m: Membership, h: Awaited<ReturnType<typeof handoversToFollow>>[number]): Promise<{ ok: true; membership: Membership } | Refusal> {
  if (await getMembership(deps.storage, h.to.network, h.to.hub)) return refuse(409, 'ALREADY_MEMBER', 'This node is a member of that network already.');
  // This member's hub names the new hub and its key, and the join makes a link to it: the other networks are asked first.
  const key = await checkNodeKey(deps, { node: h.to.hub, key: h.to.keys.publicKey, voucher: refOf(m), via: refOf(m), issuedAt: new Date().toISOString() });
  if (!key.ok) return key;
  const headers = await signNodeRequest(deps.storage, deps.config, h.to.hub, { network: h.to.network, agreement: h.id, serial: m.serial });
  const answer = await peerFetchNamed(`${stripTrailingSlashes(h.to.hub_url)}/v1/federation/networks/${encodeURIComponent(h.to.network)}/handover-join`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ agreement: h.id, credential: m.credential }),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', answer.message);
  const data = answer.json as { data?: { membership?: unknown; rules?: unknown; revocations?: unknown }; error?: { code?: string; message?: string } } | undefined;
  if (answer.status !== 200 || !data?.data) return refuse(answer.status >= 400 ? answer.status : 502, data?.error?.code ?? 'JOIN_REFUSED', data?.error?.message ?? 'The hub did not admit this node.');
  const cred = await readSignedDocument<MembershipCredential>(data.data.membership, MEMBERSHIP_KIND, h.to.keys);
  if (!cred.ok) return cred;
  const rules = await readSignedDocument<NetworkRules>(data.data.rules, RULES_KIND, h.to.keys);
  if (!rules.ok) return rules;
  const rev = await readSignedDocument<NetworkRevocations>(data.data.revocations, REVOCATIONS_KIND, h.to.keys);
  if (!rev.ok) return rev;
  const nodeKey = await deps.storage.getNodeKey();
  const c = cred.document;
  if (c.node_id !== deps.config.nodeId || c.public_key !== nodeKey?.publicKey || c.hub !== h.to.hub || c.network !== h.to.network || rules.document.network !== c.network) {
    return refuse(502, 'INVALID_CREDENTIAL', 'The hub answered a credential that is not for this node.');
  }
  const role = rules.document.roles.find(r => r.id === c.role);
  if (!role) return refuse(502, 'INVALID_CREDENTIAL', `The hub's rules have no role "${c.role}".`);
  const side = hubSideFlags(role);
  const linked = await linkPeer(deps, { nodeId: h.to.hub, url: h.to.hub_url, publicKey: h.to.keys.publicKey, tier: side.tier, flags: side.flags });
  if (!linked.ok) return linked;
  const saved = await saveMembership(deps.storage, {
    network: c.network, hub: h.to.hub, hubUrl: h.to.hub_url, hubPublicKey: h.to.keys.publicKey, hubPqPublicKey: h.to.keys.pqPublicKey ?? null,
    role: c.role, serial: c.serial, expiresAt: c.expires_at, credential: cred.signed,
    rulesVersion: rules.document.version, rules: rules.signed, revocationsVersion: rev.document.version, revocations: rev.signed,
    joinedAt: new Date().toISOString(), connections: [], hubLinkMadeByNetwork: linked.madeByNetwork, ...(linked.applied ? { hubLinkApplied: linked.applied } : {}),
  });
  if (linked.madeByNetwork) await applyNetworkRelations(deps, h.to.hub, { prior: linked.applied });
  return { ok: true, membership: saved };
}

/**
 * 4, on the member: tell hub B it moved, with its B membership (the 'network-member' credential).
 * Answers hub B's status, or null when hub B did not answer.
 */
export async function tellMoved(deps: MemberDeps, m: Membership, to: string): Promise<number | null> {
  const url = `${stripTrailingSlashes(m.hubUrl)}/v1/federation/networks/${encodeURIComponent(m.network)}/moved`;
  const body = JSON.stringify({ network: m.network, moved_to: to });
  const headers = await signMemberRequest(deps.storage, deps.config, m, { method: 'POST', url, body });
  const answer = await peerFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  }, { timeoutMs: deps.config.federationTimeoutMs });
  return answer.ok ? answer.status : null;
}

/**
 * Whether this hub handed its own network over under `rec`: the stored handover names this hub and
 * the agreement's network of this hub as the side that hands over. A handover the partner sent here
 * (receiveHandover) is the other direction and counts not. The text was verified when it was stored.
 */
function handedOverByUs(rec: AgreementRecord, nodeId: string): boolean {
  if (!rec.handover) return false;
  const from = (JSON.parse(rec.handover.text) as Partial<NetworkHandover>).from;
  return from?.hub === nodeId && from?.network === rec.network;
}

/** 4, on hub B: a member says it moved; it is marked, only when B handed over to that network (FED-45). */
export async function receiveMoved(deps: AgreementDeps, network: string, nodeId: string, movedTo: string): Promise<{ ok: true; moved_to: string } | Refusal> {
  const handedTo = (await listAgreements(deps.storage, network)).find(a => a.state === 'active' && a.partner.network === movedTo && handedOverByUs(a, deps.config.nodeId));
  if (!handedTo) return refuse(409, 'NO_HANDOVER', 'This network was not handed over to that network.');
  await markMemberMoved(deps.storage, network, nodeId, `${handedTo.partner.network}@${handedTo.partner.hub}`);
  emitChange('federation');
  return { ok: true, moved_to: movedTo };
}

/**
 * 5, on hub B: withdraw the memberships that moved, each as the operator's withdraw does (`revoke`,
 * operations.ts revokeOp, which also parks the hub's own link); answers how many are left to move.
 */
export async function retireMoved(
  deps: AgreementDeps, id: string, revoke: (network: string, nodeId: string) => Promise<unknown>,
): Promise<{ ok: true; withdrawn: number; remaining: number } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec || !handedOverByUs(rec, deps.config.nodeId)) return refuse(404, 'NO_HANDOVER', 'This agreement has no handover from this hub.');
  const n = await getHubNetwork(deps.storage, rec.network);
  if (!n) return refuse(404, 'NOT_FOUND', 'This node no longer runs that network.');
  let withdrawn = 0;
  for (const m of n.members.filter(x => x.movedTo && !x.revokedAt && !x.supersededAt)) {
    await revoke(n.id, m.nodeId);
    withdrawn++;
  }
  const after = await getHubNetwork(deps.storage, rec.network);
  const remaining = (after?.members ?? []).filter(x => !x.revokedAt && !x.supersededAt && Date.parse(x.expiresAt) > Date.now()).length;
  emitChange('federation');
  return { ok: true, withdrawn, remaining };
}

/**
 * The member's round: follow each handover its hub signed, then tell its hub. A member that joined
 * already tells its old hub again at every round until that hub withdraws the old membership, so a
 * message lost on the way is sent again (receiveMoved marks a member once). When the old hub no
 * longer counts this node as a member (403: it withdrew the memberships that moved), the move is
 * complete and the old membership is left as leaving does (leaveNetwork: the links only the old
 * network gave are taken out, and the membership is forgotten).
 */
export async function followHandovers(deps: MemberDeps): Promise<void> {
  for (const m of await listMemberships(deps.storage)) {
    // What a hub signs is another node's content: one that cannot be read must not stop the networks after it.
    try {
      await followHandoversOf(deps, m);
    } catch (err) {
      logger.warn('Following a network handover failed', { network: m.network, hub: m.hub, error: (err as Error).message });
    }
  }
}

async function followHandoversOf(deps: MemberDeps, m: Membership): Promise<void> {
  const follow = await handoversToFollow(m);
  // A handover its hub took back is refused no more: this node stays, and has nowhere to move.
  for (const id of Object.keys(m.handoverRefusals ?? {})) {
    if (follow.some(h => h.id === id)) continue;
    await updateMembershipDocuments(deps.storage, refOf(m), { handoverRefusal: { id, refusal: null } });
    emitChange('federation');
  }
  for (const h of follow) {
    if (!(await getMembership(deps.storage, h.to.network, h.to.hub))) {
      const joined = await joinByHandover(deps, m, h);
      await updateMembershipDocuments(deps.storage, refOf(m), { handoverRefusal: { id: h.id, refusal: joined.ok ? null : { code: joined.code, message: joined.message } } });
      emitChange('federation');
      if (!joined.ok) { logger.warn('Following a network handover failed', { network: m.network, to: h.to.network, code: joined.code }); continue; }
    }
    const told = await tellMoved(deps, m, h.to.network);
    if (told === 403) {
      await leaveNetwork(deps, m.network, m.hub);
      emitChange('federation');
      break;
    }
    if (told !== 200) logger.warn('The old hub was not told this node moved', { network: m.network, status: told });
  }
}
