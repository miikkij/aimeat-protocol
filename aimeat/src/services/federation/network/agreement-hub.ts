/**
 * @file src/services/federation/network/agreement-hub.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hub's side of a network agreement (federation phase 4, 4.4; agreement.ts has the
 *   document): proposing one, deciding one, ending one, and the hub-to-hub messages between them.
 *
 *   THE FLOW. Hub A proposes to hub B: A names its network, B's address and network, A's role map and
 *   the term; A reads B's node card and sends the proposal signed with its node key, and B checks it
 *   against the key on A's own card. B's approver sees it waiting (state `asked`) and approves with
 *   B's role map, or refuses. Approving builds the agreement text with both maps; B signs it and sends
 *   it to A; A takes it only when its own side is exactly what it proposed, signs the same text and
 *   answers its signature; both hold the doubly signed agreement and give it to their members with the
 *   rules (W9). Either hub ends it with a signed ending the other takes.
 *
 *   WHO DECIDES (W10). On the hub: its operator, or an owner of the network's organism, in person or
 *   through their agent holding organism:write on it (routes/federation-peer/agreements.ts asks).
 *
 *   A proposal is a stranger's request until it is approved: a hub keeps at most MAX_ASKS waiting per
 *   network, and nothing of it reaches a member before the approver signs.
 * @structure MAX_ASKS · AgreementMessage · agreementMessageRefusal() · proposeAgreement() · receiveProposal() · approveAgreement() · refuseAgreement() ·
 *   receiveAnswer() · endAgreement() · receiveEnd() · agreementsForMembers()
 * @usage await proposeAgreement(deps, { network, partnerUrl, partnerNetwork, map, validDays }, by)
 * @version-history
 *   2026-12-15 — A proposal may name settlement terms (period_days, cap_morsels), which go into the signed agreement and must come back
 *     unchanged in the answer (federation phase 5.4).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { readNodeCard } from '../../node/card.js';
import { deriveNodeMlDsaKey } from '../../../auth/node-pq-key.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { getHubNetwork } from './store.js';
import type { CallerContext } from '../../caller-context.js';
import { isOrganismOwner } from '../../organism/ownership.js';
import {
  AGREEMENT_END_KIND, AGREEMENT_KIND, getAgreement, listAgreements, mapProblem, putAgreement, readAgreement, readAgreementEnd, signAgreement,
  type AgreementRecord, type AgreementSettlement, type NetworkAgreement, type SignedAgreement, type SignedEnd,
} from './agreement.js';

export interface AgreementDeps { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl' | 'federationTimeoutMs'> }
type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** At most this many proposals from other hubs wait for a decision on one network. */
export const MAX_ASKS = 20;
const MAX_TERM_DAYS = 3650;
const bodyHash = (b: unknown): string => createHash('sha256').update(JSON.stringify(b ?? {})).digest('hex');

/**
 * Who decides this hub's agreements of `network` (W10): the operator, or an owner of the network's
 * organism, in person or through their agent holding organism:write. A visitor from another node never.
 */
export async function agreementDecider(
  storage: Storage, caller: Pick<CallerContext, 'visitor' | 'anonymous' | 'owner' | 'has' | 'operator'>, network: string,
): Promise<boolean> {
  if (caller.visitor || caller.anonymous) return false;
  if (await caller.operator()) return true;
  const n = await getHubNetwork(storage, network);
  if (!n?.organismId) return false;
  const org = await storage.getOrganism(n.organismId);
  return !!org && isOrganismOwner(org, caller.owner) && caller.has('organism:write');
}

/** Send a hub-to-hub agreement message to `url`, signed for `hub`. */
async function sendToHub(deps: AgreementDeps, url: string, hub: string, path: string, body: Record<string, unknown>): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
  const headers = await signNodeRequest(deps.storage, deps.config, hub, { agreement_id: str(body.agreement_id), body_hash: bodyHash(body) });
  if (!headers['x-signature']) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const answer = await peerFetch(`${stripTrailingSlashes(url)}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', `The other hub did not answer (${answer.reason}).`);
  const env = (answer.json ?? {}) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  if (answer.status >= 400 || !env.data) return refuse(answer.status >= 400 ? answer.status : 502, env.error?.code ?? 'REFUSED', env.error?.message ?? 'The other hub refused.');
  return { ok: true, data: env.data };
}

/** A hub-to-hub agreement message, checked: who signed it, its kind, the body and what it is about. */
export interface AgreementMessage {
  kind: 'proposal' | 'answer' | 'end' | 'handover' | 'lookup' | 'relay';
  /** The hub that signed it. */
  from: string;
  body: Record<string, unknown>;
  /** A proposal: the proposing hub's card, read from the address the proposal names. */
  card?: { nodeId: string; publicKey: string; pqPublicKey?: string | null };
  /** An answer or an ending: this hub's record of the agreement. */
  record?: AgreementRecord;
}

/**
 * The verifier of the 'network-agreement' credential (auth/credential-strategies-node.ts): a proposal
 * is signed with the key on the card at the address it names; an answer or an ending with the key
 * this hub read for the partner when the agreement began. Nothing is written.
 */
export async function agreementMessageRefusal(
  deps: AgreementDeps, headers: Record<string, string | string[] | undefined>, body: Record<string, unknown>,
): Promise<{ ok: true; message: AgreementMessage } | Refusal> {
  // lookup and relay carry a message between members of the two networks (relay-agreement.ts, phase 5.2).
  const KINDS = ['proposal', 'answer', 'end', 'handover', 'lookup', 'relay'] as const;
  const kind = KINDS.find(k => k === body.kind) ?? null;
  if (!kind) return refuse(400, 'VALIDATION_ERROR', 'An agreement message names its kind: proposal, answer, end, handover, lookup or relay.');
  const id = str(body.agreement_id);
  if (!/^agr-[A-Za-z0-9_-]{8,64}$/.test(id)) return refuse(400, 'VALIDATION_ERROR', 'An agreement id is agr-….');
  let card: AgreementMessage['card'];
  let record: AgreementRecord | undefined;
  let key: { publicKey: string; pqPublicKey?: string | null; hub: string };
  if (kind === 'proposal') {
    const read = await readNodeCard(str(body.hub_url), deps.config.federationTimeoutMs);
    if (!read.ok) return refuse(502, 'HUB_UNREACHABLE', `The proposing hub's card did not answer: ${read.detail}`);
    card = { nodeId: read.nodeId, publicKey: read.publicKey, pqPublicKey: read.pqPublicKey ?? null };
    key = { publicKey: read.publicKey, pqPublicKey: read.pqPublicKey ?? null, hub: read.nodeId };
  } else {
    record = (await getAgreement(deps.storage, id)) ?? undefined;
    if (!record) return refuse(404, 'NOT_FOUND', 'No such agreement here.');
    key = { publicKey: record.partner.hub_key, pqPublicKey: record.partner.hub_pq_key ?? null, hub: record.partner.hub };
  }
  const checked = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: { agreement_id: id, body_hash: bodyHash(body) },
    keyOf: source => (source === key.hub ? key : refuse(401, 'UNAUTHORIZED', 'The agreement message is not from the hub it names.')),
    missingMessage: 'An agreement message is signed by the hub it comes from (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The agreement message is not signed with that hub\'s key.',
  });
  if (!checked.ok) return checked;
  return { ok: true, message: { kind, from: checked.nodeId, body, ...(card ? { card } : {}), ...(record ? { record } : {}) } };
}

/** The settlement terms of a proposal: valid terms, null when it names none, false when they are wrong. */
export function settlementTerms(v: unknown): AgreementSettlement | null | false {
  if (v === undefined || v === null) return null;
  const t = v as { period_days?: unknown; cap_morsels?: unknown };
  if (typeof t !== 'object' || !Number.isInteger(t.period_days) || (t.period_days as number) < 1 || (t.period_days as number) > 366) return false;
  if (t.cap_morsels !== undefined && (!Number.isInteger(t.cap_morsels) || (t.cap_morsels as number) < 0)) return false;
  return { period_days: t.period_days as number, ...(t.cap_morsels !== undefined ? { cap_morsels: t.cap_morsels as number } : {}) };
}

/** Hub A proposes an agreement to the hub at `partnerUrl`. */
export async function proposeAgreement(
  deps: AgreementDeps, input: { network: string; partnerUrl: string; partnerNetwork: string; map: Record<string, string>; validDays: number; settlement?: AgreementSettlement }, by: string,
): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const n = await getHubNetwork(deps.storage, input.network);
  if (!n) return refuse(404, 'NOT_FOUND', 'This node is not the hub of that network.');
  const problem = mapProblem(input.map, n.roles.map(r => r.id));
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const days = Math.min(MAX_TERM_DAYS, Math.max(1, Math.floor(input.validDays)));
  const card = await readNodeCard(input.partnerUrl, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'HUB_UNREACHABLE', `The other hub did not answer with its card: ${card.detail}`);
  if (card.nodeId === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'An agreement joins two hubs.');
  const id = `agr-${randomBytes(12).toString('base64url')}`;
  const at = new Date().toISOString();
  const record: AgreementRecord = {
    id, network: n.id, outgoing: true, state: 'proposed', our_map: input.map,
    partner: { network: input.partnerNetwork, hub: card.nodeId, hub_url: stripTrailingSlashes(input.partnerUrl), hub_key: card.publicKey, hub_pq_key: card.pqPublicKey ?? null },
    valid_until: new Date(Date.now() + days * 86_400_000).toISOString(), proposed_at: at, by,
    ...(input.settlement ? { settlement: input.settlement } : {}),
  };
  const sent = await sendToHub(deps, input.partnerUrl, card.nodeId, '/v1/federation/agreements/proposal', {
    kind: 'proposal', agreement_id: id, network: n.id, hub_url: deps.config.baseUrl, partner_network: input.partnerNetwork, map: input.map, valid_until: record.valid_until,
    ...(input.settlement ? { settlement: input.settlement } : {}),
  });
  if (!sent.ok) return sent;
  await putAgreement(deps.storage, id, () => record);
  emitChange('federation');
  return { ok: true, agreement: record };
}

/** Hub B takes a proposal: signed with the key on the proposer's own card, for a network B runs. */
export async function receiveProposal(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'proposal' || !msg.card) return refuse(400, 'VALIDATION_ERROR', 'This route takes a proposal.');
  const body = msg.body;
  const card = msg.card;
  const id = str(body.agreement_id);
  const n = await getHubNetwork(deps.storage, str(body.partner_network));
  if (!n) return refuse(404, 'NOT_FOUND', `This node is not the hub of ${str(body.partner_network)}.`);
  const theirMap = body.map as Record<string, string>;
  const theirRoles = Object.values(theirMap ?? {}).filter((x): x is string => typeof x === 'string');
  const problem = mapProblem(theirMap, theirRoles);
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const waiting = (await listAgreements(deps.storage, n.id)).filter(a => a.state === 'asked');
  if (waiting.length >= MAX_ASKS && !waiting.some(a => a.id === id)) return refuse(429, 'TOO_MANY_PROPOSALS', `${MAX_ASKS} proposals already wait for a decision on this network.`);
  const held = await getAgreement(deps.storage, id);
  if (held && held.state !== 'asked') return refuse(409, 'AGREEMENT_EXISTS', 'An agreement of that id exists here already.');
  const validUntil = Date.parse(str(body.valid_until));
  if (!Number.isFinite(validUntil) || validUntil <= Date.now()) return refuse(400, 'VALIDATION_ERROR', 'The term has ended already.');
  const settlement = settlementTerms(body.settlement);
  if (settlement === false) return refuse(400, 'VALIDATION_ERROR', 'The settlement terms are { period_days (1 to 366), cap_morsels (0 or more) }.');
  await putAgreement(deps.storage, id, () => ({
    id, network: n.id, outgoing: false, state: 'asked', our_map: {}, their_map: theirMap,
    partner: { network: str(body.network), hub: card.nodeId, hub_url: stripTrailingSlashes(str(body.hub_url)), hub_key: card.publicKey, hub_pq_key: card.pqPublicKey ?? null },
    valid_until: new Date(validUntil).toISOString(), proposed_at: new Date().toISOString(),
    ...(settlement ? { settlement } : {}),
  }));
  emitChange('federation');
  logger.info('A network agreement waits for a decision', { network: n.id, from: card.nodeId });
  return { ok: true, state: 'asked' };
}

/** Hub B approves with its own role map: it signs the agreement, A countersigns, both hold it. */
export async function approveAgreement(deps: AgreementDeps, id: string, map: Record<string, string>, by: string): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec || rec.state !== 'asked') return refuse(404, 'NOT_FOUND', 'No agreement waits for a decision under that id.');
  const n = await getHubNetwork(deps.storage, rec.network);
  if (!n) return refuse(404, 'NOT_FOUND', 'This node no longer runs that network.');
  const problem = mapProblem(map, n.roles.map(r => r.id));
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id, version: 1, valid_until: rec.valid_until, ...(rec.settlement ? { settlement: rec.settlement } : {}), at: new Date().toISOString(),
    sides: [
      { network: rec.partner.network, hub: rec.partner.hub, hub_url: rec.partner.hub_url, hub_key: rec.partner.hub_key, hub_pq_key: rec.partner.hub_pq_key ?? null, map: rec.their_map ?? {} },
      { network: rec.network, hub: deps.config.nodeId, hub_url: deps.config.baseUrl, hub_key: key.publicKey, hub_pq_key: deriveNodeMlDsaKey(key.privateKey).publicKey, map },
    ],
  };
  const text = JSON.stringify(doc);
  const mine = await signAgreement(deps.storage, text);
  if (!mine) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const answer = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/answer', { kind: 'answer', agreement_id: id, decision: 'approve', text, ...mine });
  if (!answer.ok) return answer;
  const signed: SignedAgreement = { text, signatures: { [deps.config.nodeId]: mine, [rec.partner.hub]: { signature: str(answer.data.signature), pq_signature: str(answer.data.pq_signature) || undefined } } };
  const read = await readAgreement(signed, { network: rec.network, hub: deps.config.nodeId, hubKey: key.publicKey });
  if (!read.ok) return refuse(502, read.code, `The other hub's signature does not hold: ${read.message}`);
  const out = await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'active', our_map: map, signed, decided_at: doc.at, by }));
  emitChange('federation');
  return { ok: true, agreement: out };
}

/** Hub B refuses a proposal; the proposer is told when it answers. */
export async function refuseAgreement(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec || rec.state !== 'asked') return refuse(404, 'NOT_FOUND', 'No agreement waits for a decision under that id.');
  const out = await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'refused', decided_at: new Date().toISOString(), by }));
  const told = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/answer', { kind: 'answer', agreement_id: id, decision: 'refuse' });
  if (!told.ok) logger.warn('The proposing hub was not told of a refusal', { agreement: id, code: told.code });
  emitChange('federation');
  return { ok: true, agreement: out };
}

/**
 * Hub A takes B's answer. An approval is countersigned only when A's own side is exactly what A
 * proposed (its network, hub, address, key, map and term), and B's side is B under the key A read.
 */
export async function receiveAnswer(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; signature?: string; pq_signature?: string; state: string } | Refusal> {
  if (msg.kind !== 'answer' || !msg.record) return refuse(400, 'VALIDATION_ERROR', 'This route takes an answer.');
  const body = msg.body;
  const id = str(body.agreement_id);
  const rec = msg.record;
  if (!rec.outgoing) return refuse(404, 'NOT_FOUND', 'This hub proposed no such agreement.');
  if (rec.state !== 'proposed') return refuse(409, 'AGREEMENT_DECIDED', 'This agreement was decided already.');
  if (body.decision === 'refuse') {
    await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'refused', decided_at: new Date().toISOString() }));
    emitChange('federation');
    return { ok: true, state: 'refused' };
  }
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const text = str(body.text);
  let doc: NetworkAgreement;
  try { doc = JSON.parse(text) as NetworkAgreement; } catch (e) { return refuse(400, 'VALIDATION_ERROR', `The agreement is not JSON (${(e as Error).message}).`); }
  const [ours, theirs] = Array.isArray(doc?.sides) ? doc.sides : [];
  const sameMap = (a: Record<string, string> | undefined, b: Record<string, string>) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b).sort());
  if (doc?.kind !== AGREEMENT_KIND || doc.id !== id || doc.valid_until !== rec.valid_until || !ours || !theirs
    || JSON.stringify(doc.settlement ?? null) !== JSON.stringify(rec.settlement ?? null)
    || ours.network !== rec.network || ours.hub !== deps.config.nodeId || ours.hub_key !== key.publicKey || !sameMap(ours.map, rec.our_map)
    || theirs.network !== rec.partner.network || theirs.hub !== rec.partner.hub || theirs.hub_key !== rec.partner.hub_key) {
    return refuse(409, 'AGREEMENT_CHANGED', 'The agreement is not the one this hub proposed.');
  }
  const mine = await signAgreement(deps.storage, text);
  if (!mine) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const full: SignedAgreement = { text, signatures: { [deps.config.nodeId]: mine, [rec.partner.hub]: { signature: str(body.signature), pq_signature: str(body.pq_signature) || undefined } } };
  const read = await readAgreement(full, { network: rec.network, hub: deps.config.nodeId, hubKey: key.publicKey });
  if (!read.ok) return read;
  await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'active', their_map: theirs.map, signed: full, decided_at: doc.at }));
  emitChange('federation');
  return { ok: true, state: 'active', ...mine };
}

/** Either hub ends an active agreement: a signed ending, kept here and sent to the other hub. */
export async function endAgreement(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord; partner_told: boolean } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec || rec.state !== 'active') return refuse(404, 'NOT_FOUND', 'No active agreement under that id.');
  const text = JSON.stringify({ kind: AGREEMENT_END_KIND, id, hub: deps.config.nodeId, at: new Date().toISOString() });
  const sig = await signAgreement(deps.storage, text);
  if (!sig) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const end: SignedEnd = { text, ...sig };
  const out = await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'ended', end, ended_at: new Date().toISOString(), ended_by: deps.config.nodeId, by }));
  const told = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/end', { kind: 'end', agreement_id: id, end });
  if (!told.ok) logger.warn('The other hub was not told an agreement ended; its members learn it from ours', { agreement: id, code: told.code });
  emitChange('federation');
  return { ok: true, agreement: out, partner_told: told.ok };
}

/** The other hub ended an agreement: its signed ending is checked against the agreement and kept. */
export async function receiveEnd(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'end' || !msg.record) return refuse(400, 'VALIDATION_ERROR', 'This route takes an ending.');
  const body = msg.body;
  const id = str(body.agreement_id);
  const rec = msg.record;
  if (!rec.signed) return refuse(404, 'NOT_FOUND', 'No such agreement here.');
  if (rec.state === 'ended') return { ok: true, state: 'ended' };
  const doc = JSON.parse(rec.signed.text) as NetworkAgreement;
  const end = await readAgreementEnd(body.end, doc);
  if (!end.ok) return end;
  if (end.end.hub !== rec.partner.hub) return refuse(401, 'UNAUTHORIZED', 'The ending is signed by another hub.');
  await putAgreement(deps.storage, id, cur => ({ ...(cur ?? rec), state: 'ended', end: body.end as SignedEnd, ended_at: end.end.at, ended_by: rec.partner.hub }));
  emitChange('federation');
  return { ok: true, state: 'ended' };
}

/** What a member of `network` gets with its documents: the agreements its hub signed, active or ended. */
export async function agreementsForMembers(storage: Storage, network: string): Promise<Array<{ id: string; signed: SignedAgreement; end?: SignedEnd; handover?: SignedEnd }>> {
  return (await listAgreements(storage, network))
    .filter(a => a.signed && (a.state === 'active' || a.state === 'ended'))
    .map(a => ({ id: a.id, signed: a.signed!, ...(a.end ? { end: a.end } : {}), ...(a.handover ? { handover: a.handover } : {}) }));
}
