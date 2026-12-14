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
 *     2. Hub A takes it (receiveHandover) when B's key from the agreement signs it.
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
 *   v1.0.1 — 2026-12-14 — receiveMoved and retireMoved take only a handover this hub signed: a
 *     handover the partner sent here no longer marks or withdraws this hub's own members (FED-45).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.5).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { PeerInfo } from '../../federation.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import {
  MEMBERSHIP_KIND, REVOCATIONS_KIND, RULES_KIND, readSignedDocument,
  type HubKeys, type MembershipCredential, type NetworkRevocations, type NetworkRules,
} from './documents.js';
import { hubSideFlags } from './admission.js';
import { applyNetworkRelations } from './relations.js';
import {
  getHubNetwork, getMembership, issueCredential, listMemberships, markMemberMoved, NetworkStoreError, saveMembership, updateMembershipDocuments,
  type Membership,
} from './store.js';
import { getAgreement, listAgreements, putAgreement, signAgreement, type AgreementRecord, type NetworkAgreement, type SignedEnd } from './agreement.js';
import type { AgreementDeps, AgreementMessage } from './agreement-hub.js';
import { usableAgreements } from './agreement-member.js';
import { leaveNetwork, linkPeer, refOf, type MemberDeps } from './member.js';
import { verify } from '../../../auth/keypair.js';

export const HANDOVER_KIND = 'aimeat.network-handover/v1';
export interface NetworkHandover { kind: typeof HANDOVER_KIND; id: string; from: { network: string; hub: string }; to: { network: string; hub: string }; at: string }

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Read a handover: of agreement `doc`, signed by the hub of its `from` side with the key the agreement names. */
async function readHandover(signed: unknown, doc: NetworkAgreement): Promise<{ ok: true; handover: NetworkHandover } | Refusal> {
  const s = signed as Partial<SignedEnd> | null;
  if (!s || typeof s.text !== 'string' || s.text.length > 4096 || typeof s.signature !== 'string') return refuse(400, 'VALIDATION_ERROR', 'A signed handover is { text, signature }.');
  let h: NetworkHandover;
  try { h = JSON.parse(s.text) as NetworkHandover; } catch (e) { return refuse(400, 'VALIDATION_ERROR', `The handover is not JSON (${(e as Error).message}).`); }
  if (h?.kind !== HANDOVER_KIND || h.id !== doc.id) return refuse(400, 'VALIDATION_ERROR', 'This is not a handover of this agreement.');
  const from = doc.sides.find(x => x.hub === h.from?.hub && x.network === h.from?.network);
  const to = doc.sides.find(x => x.hub === h.to?.hub && x.network === h.to?.network);
  if (!from || !to || from === to) return refuse(400, 'VALIDATION_ERROR', 'The handover does not name the two networks of the agreement.');
  if (!await verify(from.hub_key, s.text, s.signature)) return refuse(401, 'INVALID_SIGNATURE', 'The handover is not signed by the hub that hands over.');
  return { ok: true, handover: h };
}

const sendToHub = async (deps: AgreementDeps, rec: AgreementRecord, path: string, body: Record<string, unknown>) => {
  const headers = await signNodeRequest(deps.storage, deps.config, rec.partner.hub, { agreement_id: str(body.agreement_id), body_hash: createHash('sha256').update(JSON.stringify(body)).digest('hex') });
  return peerFetch(`${stripTrailingSlashes(rec.partner.hub_url)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
};

/** 1. Hub B hands its network over to the partner of the active agreement `id`. */
export async function handOver(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord; partner_told: boolean } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec?.signed || rec.state !== 'active') return refuse(404, 'NOT_FOUND', 'No active agreement under that id.');
  if (rec.handover) return { ok: true, agreement: rec, partner_told: true };
  const text = JSON.stringify({ kind: HANDOVER_KIND, id, from: { network: rec.network, hub: deps.config.nodeId }, to: { network: rec.partner.network, hub: rec.partner.hub }, at: new Date().toISOString() });
  const sig = await signAgreement(deps.storage, text);
  if (!sig) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const handover: SignedEnd = { text, ...sig };
  const out = await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), handover, by }));
  const told = await sendToHub(deps, rec, '/v1/federation/agreements/handover', { kind: 'handover', agreement_id: id, handover });
  if (!told.ok || told.status !== 200) logger.warn('The partner hub was not told of a handover; its members still show it the handover', { agreement: id });
  emitChange('federation');
  return { ok: true, agreement: out, partner_told: told.ok && told.status === 200 };
}

/** 2. Hub A takes the partner's handover, signed by the partner hub with the key the agreement names. */
export async function receiveHandover(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'handover' || !msg.record?.signed) return refuse(400, 'VALIDATION_ERROR', 'This route takes a handover of an agreement this hub holds.');
  const rec = msg.record;
  if (rec.state !== 'active') return refuse(409, 'AGREEMENT_NOT_ACTIVE', 'The agreement is not active.');
  const doc = JSON.parse(rec.signed!.text) as NetworkAgreement;
  const read = await readHandover(msg.body.handover, doc);
  if (!read.ok) return read;
  if (read.handover.from.hub !== rec.partner.hub || read.handover.to.hub !== deps.config.nodeId) return refuse(403, 'NOT_A_HANDOVER_TO_US', 'The handover is not of the partner network to this hub\'s network.');
  await putAgreement(deps.storage, rec.id, cur => ({ ...(cur ?? rec), handover: msg.body.handover as SignedEnd }));
  emitChange('federation');
  return { ok: true, state: 'handed-over' };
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
  if (!rec?.signed || rec.state !== 'active' || !rec.handover) return refuse(404, 'NO_HANDOVER', 'This hub holds no handover under that agreement.');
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
  const rev = await peerFetch(`${stripTrailingSlashes(rec.partner.hub_url)}/v1/federation/networks/${encodeURIComponent(rec.partner.network)}/revocations`, {}, { timeoutMs: deps.config.federationTimeoutMs });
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
  const n = await getHubNetwork(deps.storage, join.agreement.network);
  const role = n?.roles.find(r => r.id === join.role);
  if (!n || !role) return refuse(409, 'ROLE_UNKNOWN', `This network no longer has the role ${join.role}.`);
  try {
    const issued = await issueCredential(deps.storage, deps.config as AimeatConfig, n.id, { nodeId: join.credential.node_id, nodeUrl: join.nodeUrl, publicKey: join.credential.public_key, role: role.id });
    const side = hubSideFlags(role);
    const linked = await linkPeer({ ...deps, config: deps.config as AimeatConfig } as MemberDeps, { nodeId: join.credential.node_id, url: join.nodeUrl, publicKey: join.credential.public_key, tier: side.tier, flags: side.flags });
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
  const headers = await signNodeRequest(deps.storage, deps.config, h.to.hub, { network: h.to.network, agreement: h.id, serial: m.serial });
  const answer = await peerFetch(`${stripTrailingSlashes(h.to.hub_url)}/v1/federation/networks/${encodeURIComponent(h.to.network)}/handover-join`, {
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
  const headers = await signNodeRequest(deps.storage, deps.config, m.hub, { network: m.network });
  const answer = await peerFetch(`${stripTrailingSlashes(m.hubUrl)}/v1/federation/networks/${encodeURIComponent(m.network)}/moved`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ network: m.network, moved_to: to }),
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
    for (const h of await handoversToFollow(m)) {
      if (!(await getMembership(deps.storage, h.to.network, h.to.hub))) {
        const joined = await joinByHandover(deps, m, h);
        await updateMembershipDocuments(deps.storage, refOf(m), { handoverRefusal: { id: h.id, refusal: joined.ok ? null : { code: joined.code, message: joined.message } } });
        emitChange('federation');
        if (!joined.ok) { logger.warn('Joining the network a hub handed over to failed', { network: m.network, to: h.to.network, code: joined.code }); continue; }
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
}
