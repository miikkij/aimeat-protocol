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
 *   network and MAX_ASKS_PER_HUB of them from one hub, each for PROPOSAL_WAITS_DAYS (agreement.ts), and
 *   nothing of it reaches a member before the approver signs. While it waits it does not change: another
 *   proposal under its id is refused, so an approval by id answers what the approver read.
 *
 *   WHOSE KEY. A hub this node knows by one key (a direct link, a network, an agreement that holds) is not
 *   taken under another, neither when it proposes nor when it is proposed to (hubKeyRefusal).
 *
 *   ONE DECISION. An approval is final only with the proposer's signature, so it is written down before it
 *   is sent (`approving`): nobody else decides meanwhile. When the proposer does not answer, it may have
 *   signed all the same: approving again sends the same text, which it answers with the same signature, and
 *   a refusal ends what it may hold, told again until the proposer has taken it (tellRefusals). A proposer on an older version answers AGREEMENT_DECIDED there; it
 *   gets the signed ending, and the two hubs start again from a new proposal.
 * @structure MAX_ASKS · MAX_ASKS_PER_HUB · agreementDecider() · agreementToDecide() · AgreementMessage · agreementMessageRefusal() · hubKeyRefusal() · proposeAgreement() · receiveProposal() ·
 *   approveAgreement() · refuseAgreement() · tellRefusals() · receiveAnswer() · endAgreement() · receiveEnd() · agreementsForMembers()
 * @usage await proposeAgreement(deps, { network, partnerUrl, partnerNetwork, map, validDays }, by)
 * @version-history
 *   2026-12-30 — receiveAnswer reads the partner's role map and time before it signs, and an ending that names no
 *     readable time ends the agreement now (security review portion 98).
 *   2026-12-26 — agreementToDecide: an agreement named by its id answers a stranger as one that does not
 *     exist; REST and MCP both told 403 NOT_THE_DECIDER for one that is there.
 *   2026-12-23 — propose and approve take `askHandover`, this network's own choice that a handover waits for
 *     its decider (handover-ask.ts); sendToHub moved to agreement-send.ts (security review portion 47).
 *   2026-12-23 — An approval answers the proposal that was read; a proposal has a bound for each hub and an
 *     end in time; a hub known by one key is not taken under another; an approval and a refusal at the same
 *     moment leave one state on both hubs (security review portion 47).
 *   2026-12-15 — A proposal may name settlement terms (period_days, cap_morsels), which go into the signed agreement and must come back
 *     unchanged in the answer (federation phase 5.4).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { dateValue, objectValue } from '../../../utils/stored-value.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { readNodeCard } from '../../node/card.js';
import { deriveNodeMlDsaKey } from '../../../auth/node-pq-key.js';
import { checkNodeRequest } from '../../signed-node-request.js';
import { bodyHash, nextTry, sendToHub, type AgreementDeps } from './internal/agreement-send.js';
import { closeHandoverQuestion } from './handover-ask.js';
import { getHubNetwork } from './store.js';
import { newcomerKeyRefusal } from './node-keys.js';
import type { CallerContext } from '../../caller-context.js';
import { isOrganismOwner } from '../../place/owners.js';
import { isOrganismMember } from '../../audience.js';
import { actsForOperatorAccount } from '../../operator/override.js';
import {
  AGREEMENT_END_KIND, AGREEMENT_KIND, agreementHolds, dropAgreement, getAgreement, listAgreements, mapProblem, moveAgreement, proposalLapsesAt, proposalWaits,
  PROPOSAL_WAITS_DAYS, putAgreement, readAgreement, readAgreementEnd, signAgreement,
  type AgreementRecord, type AgreementSettlement, type NetworkAgreement, type SignedAgreement, type SignedEnd,
} from './agreement.js';

export type { AgreementDeps } from './internal/agreement-send.js';
type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** What is wrong with the partner's own role map. This hub does not know the partner's roles, so only its form is read. */
const theirMapProblem = (map: unknown): string | null => mapProblem(map, Object.values(objectValue(map) ?? {}).filter((x): x is string => typeof x === 'string'));

/** At most this many proposals from other hubs wait for a decision on one network. */
export const MAX_ASKS = 20;
/** At most this many of them from one hub: one key, or one address, whatever key its card shows. */
export const MAX_ASKS_PER_HUB = 5;
const MAX_TERM_DAYS = 3650;
/** A proposal that ran out stays this long before the next one that arrives removes it. */
const LAPSED_KEPT_MS = 86_400_000;
const sameMap = (a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
/** The same settlement terms, whatever the order of the keys: PostgreSQL gives a stored object's keys back in its own. */
const sameTerms = (a: AgreementSettlement | undefined, b: AgreementSettlement | undefined): boolean =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort());
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : url);
/** What somebody who does not decide a network's agreements reads (code NOT_THE_DECIDER). */
export const NOT_THE_DECIDER = 'Only this node\'s operator, or an owner of the network\'s organism, decides its agreements.';
const isLiveClaim = (a: AgreementRecord): boolean => !!a.approving && Date.parse(a.approving.until) > Date.now();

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

/**
 * The agreement a caller names by its id, for the one who decides it. A member of the network's organism
 * and whoever acts for the operator's account may know of it, so they read that they do not decide. To
 * everybody else it answers as an agreement that does not exist.
 */
export async function agreementToDecide(
  storage: Storage, caller: Pick<CallerContext, 'visitor' | 'anonymous' | 'owner' | 'has' | 'operator' | 'auth'>, id: string,
): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const none = refuse(404, 'NOT_FOUND', 'No such agreement here.');
  const agreement = await getAgreement(storage, id);
  if (!agreement) return none;
  if (await agreementDecider(storage, caller, agreement.network)) return { ok: true, agreement };
  if (caller.visitor || caller.anonymous) return none;
  const organismId = (await getHubNetwork(storage, agreement.network))?.organismId;
  const known = (!!organismId && await isOrganismMember(storage, organismId, caller.auth))
    || await actsForOperatorAccount(storage, caller.auth);
  return known ? refuse(403, 'NOT_THE_DECIDER', NOT_THE_DECIDER) : none;
}

/** A hub-to-hub agreement message, checked: who signed it, its kind, the body and what it is about. */
export interface AgreementMessage {
  kind: 'proposal' | 'answer' | 'end' | 'handover' | 'handover-answer' | 'lookup' | 'relay';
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
  const KINDS = ['proposal', 'answer', 'end', 'handover', 'handover-answer', 'lookup', 'relay'] as const;
  const kind = KINDS.find(k => k === body.kind) ?? null;
  if (!kind) return refuse(400, 'VALIDATION_ERROR', 'An agreement message names its kind: proposal, answer, end, handover, handover-answer, lookup or relay.');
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

/**
 * Whether the hub `hub` may be the partner of an agreement under `key`: not under this node's own id, and
 * not when this node knows that id by another key, from a direct link, from a network (node-keys.ts) or from
 * an agreement that holds. Its members would then take credentials signed by somebody else.
 */
async function hubKeyRefusal(deps: AgreementDeps, hub: string, key: string): Promise<Refusal | null> {
  if (hub === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'An agreement joins two hubs.');
  const known = (await listAgreements(deps.storage)).find(a => agreementHolds(a) && a.partner.hub === hub && a.partner.hub_key !== key);
  if (known) {
    return refuse(409, 'PEER_KEY_MISMATCH', `This hub has the agreement ${known.id} with ${hub} under another key. When ${hub} really changed its key, end that agreement first; otherwise this is not ${hub}.`);
  }
  const refused = await newcomerKeyRefusal(deps, { node: hub, key, via: 'network agreement' });
  if (refused?.code !== 'PEER_KEY_MISMATCH') return refused;
  return refuse(refused.status, refused.code, `This node knows "${hub}" by another key than the card at that address shows. Its operator decides which is right (Security page); no agreement is made meanwhile.`);
}

/** Hub A proposes an agreement to the hub at `partnerUrl`. */
export async function proposeAgreement(
  deps: AgreementDeps, input: { network: string; partnerUrl: string; partnerNetwork: string; map: Record<string, string>; validDays: number; settlement?: AgreementSettlement; askHandover?: boolean }, by: string,
): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const n = await getHubNetwork(deps.storage, input.network);
  if (!n) return refuse(404, 'NOT_FOUND', 'This node is not the hub of that network.');
  const problem = mapProblem(input.map, n.roles.map(r => r.id));
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const days = Math.min(MAX_TERM_DAYS, Math.max(1, Math.floor(input.validDays)));
  const card = await readNodeCard(input.partnerUrl, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'HUB_UNREACHABLE', `The other hub did not answer with its card: ${card.detail}`);
  const otherKey = await hubKeyRefusal(deps, card.nodeId, card.publicKey);
  if (otherKey) return otherKey;
  const id = `agr-${randomBytes(12).toString('base64url')}`;
  const at = new Date().toISOString();
  const record: AgreementRecord = {
    id, network: n.id, outgoing: true, state: 'proposed', our_map: input.map,
    partner: { network: input.partnerNetwork, hub: card.nodeId, hub_url: stripTrailingSlashes(input.partnerUrl), hub_key: card.publicKey, hub_pq_key: card.pqPublicKey ?? null },
    valid_until: new Date(Date.now() + days * 86_400_000).toISOString(), proposed_at: at, by,
    ...(input.settlement ? { settlement: input.settlement } : {}),
    // This network's own choice: it stays here and is no part of what the other hub reads or signs.
    ...(input.askHandover ? { ask_handover: true } : {}),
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

/** What an approver reads of a proposal, as one text: two proposals with the same one are the same proposal. */
const proposalText = (a: AgreementRecord): string => JSON.stringify([
  a.network, a.partner.network, a.partner.hub, a.partner.hub_url, a.partner.hub_key, Object.entries(a.their_map ?? {}).sort(), a.valid_until, a.settlement?.period_days ?? null, a.settlement?.cap_morsels ?? null,
]);

/**
 * The refusal when `rec` finds no place among the proposals that wait. Before it is written every other one
 * counts; once it is `written`, the ones before it do, so of those that came together the first ones stay.
 */
function roomRefusal(waiting: AgreementRecord[], rec: AgreementRecord, written = false): Refusal | null {
  const before = waiting.filter(a => a.id !== rec.id && (!written || a.proposed_at < rec.proposed_at || (a.proposed_at === rec.proposed_at && a.id < rec.id)));
  if (before.length >= MAX_ASKS) return refuse(429, 'TOO_MANY_PROPOSALS', `${MAX_ASKS} proposals already wait for a decision on this network.`);
  const sameHub = before.filter(a => a.partner.hub_key === rec.partner.hub_key || originOf(a.partner.hub_url) === originOf(rec.partner.hub_url));
  if (sameHub.length >= MAX_ASKS_PER_HUB) return refuse(429, 'TOO_MANY_PROPOSALS', `${MAX_ASKS_PER_HUB} proposals of your hub already wait for a decision on this network. Each waits at most ${PROPOSAL_WAITS_DAYS} days.`);
  return null;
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
  const problem = theirMapProblem(theirMap);
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const validUntil = Date.parse(str(body.valid_until));
  if (!Number.isFinite(validUntil) || validUntil <= Date.now()) return refuse(400, 'VALIDATION_ERROR', 'The term has ended already.');
  // The bound every version holds its own proposals to, with a day for clocks that differ.
  if (validUntil > Date.now() + (MAX_TERM_DAYS + 1) * 86_400_000) return refuse(400, 'VALIDATION_ERROR', `An agreement runs ${MAX_TERM_DAYS} days at most.`);
  const settlement = settlementTerms(body.settlement);
  if (settlement === false) return refuse(400, 'VALIDATION_ERROR', 'The settlement terms are { period_days (1 to 366), cap_morsels (0 or more) }.');
  const rec: AgreementRecord = {
    id, network: n.id, outgoing: false, state: 'asked', our_map: {}, their_map: theirMap,
    partner: { network: str(body.network), hub: card.nodeId, hub_url: stripTrailingSlashes(str(body.hub_url)), hub_key: card.publicKey, hub_pq_key: card.pqPublicKey ?? null },
    valid_until: new Date(validUntil).toISOString(), proposed_at: new Date().toISOString(),
    ...(settlement ? { settlement } : {}),
  };
  // What waits under an id stays as the approver read it: the same proposal again is that one.
  const answerFor = (held: AgreementRecord) => (proposalWaits(held) && proposalText(held) === proposalText(rec)
    ? { ok: true as const, state: 'asked' }
    : refuse(409, 'AGREEMENT_EXISTS', 'An agreement of that id exists here already.'));
  const held = await getAgreement(deps.storage, id);
  if (held) return answerFor(held);
  const waitingNow = async () => (await listAgreements(deps.storage, n.id)).filter(a => proposalWaits(a));
  const full = roomRefusal(await waitingNow(), rec);
  if (full) return full;
  const otherKey = await hubKeyRefusal(deps, card.nodeId, card.publicKey);
  if (otherKey) return otherKey;
  // Asking about the key takes as long as other hubs take to answer: the room is read again, and the
  // proposal is dated as it is written, so one that waited longer does not count as an earlier one.
  const fullNow = roomRefusal(await waitingNow(), rec);
  if (fullNow) return fullNow;
  const kept = await moveAgreement(deps.storage, id, cur => (cur ? null : { ...rec, proposed_at: new Date().toISOString() }));
  if (!kept) {
    const first = await getAgreement(deps.storage, id);
    return first ? answerFor(first) : refuse(409, 'AGREEMENT_EXISTS', 'An agreement of that id exists here already.');
  }
  // Read again after the write: of proposals that came at the same moment, the ones past the room go.
  const late = roomRefusal(await waitingNow(), kept, true);
  if (late) { await dropAgreement(deps.storage, id); return late; }
  for (const old of await listAgreements(deps.storage)) {
    if (old.state === 'asked' && proposalLapsesAt(old) + LAPSED_KEPT_MS < Date.now()) await dropAgreement(deps.storage, old.id);
  }
  emitChange('federation');
  logger.info('A network agreement waits for a decision', { network: n.id, from: card.nodeId });
  return { ok: true, state: 'asked' };
}

/** This hub's signed ending of agreement `id`, or null when it has no key yet. */
async function signedEnd(deps: AgreementDeps, id: string): Promise<SignedEnd | null> {
  const text = JSON.stringify({ kind: AGREEMENT_END_KIND, id, hub: deps.config.nodeId, at: new Date().toISOString() });
  const sig = await signAgreement(deps.storage, text);
  return sig ? { text, ...sig } : null;
}

/** Send the ending of `rec` to the other hub; answers whether it took it. */
async function tellEnded(deps: AgreementDeps, rec: AgreementRecord, end: SignedEnd): Promise<boolean> {
  const told = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/end', { kind: 'end', agreement_id: rec.id, end });
  if (!told.ok) logger.warn('The other hub was not told an agreement ended; its members learn it from ours', { agreement: rec.id, code: told.code });
  return told.ok;
}

/** The other hub's own word that it has no such agreement; a 404 page of a proxy before it has another code. */
const hasNone = (r: Refusal): boolean => r.status === 404 && r.code === 'NOT_FOUND';

/**
 * Tell the proposer that `rec` was refused here, and end what it holds of it: it may have signed an approval
 * whose answer never arrived. True when it holds nothing after this.
 */
async function closeAtProposer(deps: AgreementDeps, rec: AgreementRecord): Promise<boolean> {
  const told = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/answer', { kind: 'answer', agreement_id: rec.id, decision: 'refuse' });
  if (told.ok || hasNone(told)) return true;
  if (told.code !== 'AGREEMENT_DECIDED') return false;
  const end = await signedEnd(deps, rec.id);
  if (!end) return false;
  const ended = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/end', { kind: 'end', agreement_id: rec.id, end });
  return ended.ok || hasNone(ended);
}

/** The record of a refusal that the proposer has yet to learn. */
const refused = (cur: AgreementRecord, by?: string): AgreementRecord => ({
  ...withoutClaim(cur), state: 'refused', decided_at: new Date().toISOString(), ...(by ? { by } : {}), untold: { next: nextTry(0), tries: 0 },
});

/** Tell the proposer of a refusal written here, and write down whether it knows; answers that. */
async function tellRefused(deps: AgreementDeps, rec: AgreementRecord): Promise<boolean> {
  const told = await closeAtProposer(deps, rec);
  if (!told) logger.warn('The proposing hub was not told of a refusal; it is told again later', { agreement: rec.id });
  await moveAgreement(deps.storage, rec.id, cur => {
    if (cur?.state !== 'refused' || !cur.untold) return null;
    return told ? withoutUntold(cur) : { ...cur, untold: { next: nextTry(cur.untold.tries + 1), tries: cur.untold.tries + 1 } };
  });
  return told;
}

/** Tell again, in the hub's own round, the refusals a proposer has not taken, until the term they were for ends. */
export async function tellRefusals(deps: AgreementDeps, now = Date.now()): Promise<number> {
  let told = 0;
  for (const rec of await listAgreements(deps.storage)) {
    if (rec.state !== 'refused' || !rec.untold || Date.parse(rec.untold.next) > now || Date.parse(rec.valid_until) <= now) continue;
    if (await tellRefused(deps, rec)) told++;
  }
  return told;
}

const NOTHING_WAITS = refuse(404, 'NOT_FOUND', 'No agreement waits for a decision under that id.');
const BEING_DECIDED = refuse(409, 'AGREEMENT_BEING_DECIDED', 'An approval of this proposal is on its way to the proposing hub. Read the list in a moment.');
const withoutClaim = ({ approving: _sent, ...rec }: AgreementRecord): AgreementRecord => rec;
const withoutUntold = ({ untold: _owed, ...rec }: AgreementRecord): AgreementRecord => rec;

/**
 * Hub B approves with its own role map: it signs the agreement, A countersigns, both hold it. With
 * `askHandover` a handover of the other network waits for this network's decider (handover-ask.ts); left
 * out, an approval that is finished by a second call keeps the choice of the first.
 */
export async function approveAgreement(deps: AgreementDeps, id: string, map: Record<string, string>, by: string, askHandover?: boolean): Promise<{ ok: true; agreement: AgreementRecord } | Refusal> {
  const rec = await getAgreement(deps.storage, id);
  if (!rec || rec.state !== 'asked') return NOTHING_WAITS;
  if (!proposalWaits(rec)) return refuse(409, 'PROPOSAL_EXPIRED', `This proposal ran out: one waits ${PROPOSAL_WAITS_DAYS} days, and never past its own term. Ask the other hub to propose again.`);
  const n = await getHubNetwork(deps.storage, rec.network);
  if (!n) return refuse(404, 'NOT_FOUND', 'This node no longer runs that network.');
  const problem = mapProblem(map, n.roles.map(r => r.id));
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  const otherKey = await hubKeyRefusal(deps, rec.partner.hub, rec.partner.hub_key);
  if (otherKey) return otherKey;
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const doc: NetworkAgreement = {
    kind: AGREEMENT_KIND, id, version: 1, valid_until: rec.valid_until, ...(rec.settlement ? { settlement: rec.settlement } : {}), at: new Date().toISOString(),
    sides: [
      { network: rec.partner.network, hub: rec.partner.hub, hub_url: rec.partner.hub_url, hub_key: rec.partner.hub_key, hub_pq_key: rec.partner.hub_pq_key ?? null, map: rec.their_map ?? {} },
      { network: rec.network, hub: deps.config.nodeId, hub_url: deps.config.baseUrl, hub_key: key.publicKey, hub_pq_key: deriveNodeMlDsaKey(key.privateKey).publicKey, map },
    ],
  };
  const fresh = JSON.stringify(doc);
  const freshSignature = await signAgreement(deps.storage, fresh);
  if (!freshSignature) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  // The claim, before anything is sent: from here to `until` this approval is the only decision.
  const until = new Date(Date.now() + deps.config.federationTimeoutMs * 4 + 60_000).toISOString();
  let notNow: Refusal = NOTHING_WAITS;
  const claimed = await moveAgreement(deps.storage, id, cur => {
    if (cur?.state !== 'asked') { notNow = NOTHING_WAITS; return null; }
    if (isLiveClaim(cur)) { notNow = BEING_DECIDED; return null; }
    if (cur.approving && !sameMap(cur.approving.map, map)) {
      notNow = refuse(409, 'APPROVAL_SENT', `An approval with the role map ${JSON.stringify(cur.approving.map)} was sent and the other hub did not answer, so it may have taken it. Approve with that map to finish, or refuse the proposal.`);
      return null;
    }
    const choice = askHandover === undefined ? {} : { ask_handover: askHandover };
    return { ...cur, approving: cur.approving ? { ...cur.approving, until, ...choice } : { until, map, text: fresh, ...freshSignature, ...choice } };
  });
  if (!claimed?.approving) return notNow;
  const { text, signature, pq_signature, ask_handover: asksFirst } = claimed.approving;
  /** Write the outcome, only while the proposal still waits under this approval. */
  const settle = (next: (cur: AgreementRecord) => AgreementRecord): Promise<AgreementRecord | null> =>
    moveAgreement(deps.storage, id, cur => (cur?.state === 'asked' && cur.approving?.text === text ? next(cur) : null));
  /** The outcome is not known: the text stays for the next try, and another decision may be made now. */
  const release = () => settle(cur => ({ ...cur, approving: { ...cur.approving!, until: new Date().toISOString() } }));
  /**
   * The answer when another approval of this proposal is what both hubs hold: one that a process on the
   * version before 2026-12-23, which writes no claim, made at the same moment. It holds, so nothing ends it.
   */
  const alreadyActive = async (): Promise<{ ok: true; agreement: AgreementRecord } | Refusal | null> => {
    const cur = await getAgreement(deps.storage, id);
    if (cur?.state !== 'active') return null;
    return sameMap(cur.our_map, map) ? { ok: true, agreement: cur }
      : refuse(409, 'AGREEMENT_DECIDED', `This proposal was approved at the same moment with the role map ${JSON.stringify(cur.our_map)}, and that agreement holds.`);
  };

  const answer = await sendToHub(deps, rec.partner.hub_url, rec.partner.hub, '/v1/federation/agreements/answer', { kind: 'answer', agreement_id: id, decision: 'approve', text, signature, pq_signature });
  if (!answer.ok) {
    if (answer.code === 'AGREEMENT_DECIDED') {
      const active = await alreadyActive();
      if (active) return active;
      const closed = await settle(cur => refused(cur, by));
      if (closed) await tellRefused(deps, closed);
      emitChange('federation');
      return refuse(409, 'AGREEMENT_DECIDED', 'The other hub had decided this proposal already, or signed an earlier approval of yours whose answer did not arrive. It is closed on both sides; ask the other hub to propose again.');
    }
    // An answer that refuses this approval settles it; a hub that is away or busy may have taken it. It
    // says nothing of an earlier send of the same text, so that one stays written down.
    if (text === fresh && answer.status >= 400 && answer.status < 500 && answer.status !== 408 && answer.status !== 429) { await settle(withoutClaim); return answer; }
    await release();
    return { ...answer, message: `${answer.message} Your approval is kept: approve again with the same role map to finish, or refuse the proposal.` };
  }
  const signed: SignedAgreement = { text, signatures: { [deps.config.nodeId]: { signature, pq_signature }, [rec.partner.hub]: { signature: str(answer.data.signature), pq_signature: str(answer.data.pq_signature) || undefined } } };
  const read = await readAgreement(signed, { network: rec.network, hub: deps.config.nodeId, hubKey: key.publicKey });
  if (!read.ok) {
    await release();
    return refuse(502, read.code, `The other hub's signature does not hold: ${read.message}`);
  }
  const out = await settle(cur => ({ ...withoutClaim(cur), state: 'active', our_map: map, signed, decided_at: read.document.at, by, ...(asksFirst ? { ask_handover: true } : {}) }));
  if (!out) {
    const active = await alreadyActive();
    if (active) return active;
    // It was ended or refused while the answer was on its way: what the proposer just signed ends too.
    const closed = await moveAgreement(deps.storage, id, cur => (cur?.state === 'refused' ? refused(cur, cur.by) : null));
    if (closed) await tellRefused(deps, closed);
    return refuse(409, 'AGREEMENT_DECIDED', 'This proposal was closed while the approval was on its way. It holds on neither side.');
  }
  emitChange('federation');
  return { ok: true, agreement: out };
}

/**
 * Hub B refuses a proposal. The refusal holds here at once; `partner_told` says whether the proposer took it.
 * When it did not, the hub tells it again in its own round (tellRefusals), because after an approval whose
 * answer was lost the proposer holds the agreement as active until it learns otherwise.
 */
export async function refuseAgreement(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord; partner_told: boolean } | Refusal> {
  let notNow: Refusal = NOTHING_WAITS;
  const out = await moveAgreement(deps.storage, id, cur => {
    if (cur?.state !== 'asked') { notNow = NOTHING_WAITS; return null; }
    if (isLiveClaim(cur)) { notNow = BEING_DECIDED; return null; }
    return refused(cur, by);
  });
  if (!out) return notNow;
  const partner_told = await tellRefused(deps, out);
  emitChange('federation');
  return { ok: true, agreement: withoutUntold(out), partner_told };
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
  const decided = refuse(409, 'AGREEMENT_DECIDED', 'This agreement was decided already.');
  // The approval this hub signed, sent again because its answer did not arrive: the same signature again.
  const theirs0 = rec.signed?.signatures[rec.partner.hub];
  if (rec.state === 'active' && body.decision === 'approve' && rec.signed?.text === body.text && theirs0?.signature === body.signature) {
    return { ok: true, state: 'active', ...rec.signed!.signatures[deps.config.nodeId]! };
  }
  if (rec.state !== 'proposed') return decided;
  if (body.decision === 'refuse') {
    if (!await moveAgreement(deps.storage, id, cur => (cur?.state === 'proposed' ? { ...cur, state: 'refused', decided_at: new Date().toISOString() } : null))) return decided;
    emitChange('federation');
    return { ok: true, state: 'refused' };
  }
  const key = await deps.storage.getNodeKey();
  if (!key) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const text = str(body.text);
  let doc: NetworkAgreement;
  try { doc = JSON.parse(text) as NetworkAgreement; } catch (e) { return refuse(400, 'VALIDATION_ERROR', `The agreement is not JSON (${(e as Error).message}).`); }
  const [ours, theirs] = Array.isArray(doc?.sides) ? doc.sides : [];
  if (doc?.kind !== AGREEMENT_KIND || doc.id !== id || doc.valid_until !== rec.valid_until || !ours || !theirs
    || !sameTerms(doc.settlement, rec.settlement)
    || ours.network !== rec.network || ours.hub !== deps.config.nodeId || ours.hub_key !== key.publicKey || !sameMap(ours.map, rec.our_map)
    || theirs.network !== rec.partner.network || theirs.hub !== rec.partner.hub || theirs.hub_key !== rec.partner.hub_key) {
    return refuse(409, 'AGREEMENT_CHANGED', 'The agreement is not the one this hub proposed.');
  }
  // The partner chose these two, so they are read before this hub signs them.
  const theirProblem = theirMapProblem(theirs.map);
  if (theirProblem) return refuse(400, 'VALIDATION_ERROR', theirProblem);
  const at = dateValue(doc.at);
  if (!at) return refuse(400, 'VALIDATION_ERROR', 'The agreement names the time it was made (at).');
  const mine = await signAgreement(deps.storage, text);
  if (!mine) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const full: SignedAgreement = { text, signatures: { [deps.config.nodeId]: mine, [rec.partner.hub]: { signature: str(body.signature), pq_signature: str(body.pq_signature) || undefined } } };
  const read = await readAgreement(full, { network: rec.network, hub: deps.config.nodeId, hubKey: key.publicKey });
  if (!read.ok) return read;
  if (!await moveAgreement(deps.storage, id, cur => (cur?.state === 'proposed' ? { ...cur, state: 'active', their_map: theirs.map, signed: full, decided_at: at } : null))) return decided;
  emitChange('federation');
  return { ok: true, state: 'active', ...mine };
}

/** Either hub ends an active agreement: a signed ending, kept here and sent to the other hub. */
export async function endAgreement(deps: AgreementDeps, id: string, by: string): Promise<{ ok: true; agreement: AgreementRecord; partner_told: boolean } | Refusal> {
  const none = refuse(404, 'NOT_FOUND', 'No active agreement under that id.');
  if ((await getAgreement(deps.storage, id))?.state !== 'active') return none;
  const end = await signedEnd(deps, id);
  if (!end) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const out = await moveAgreement(deps.storage, id, cur => (cur?.state === 'active' ? { ...cur, state: 'ended', end, ended_at: new Date().toISOString(), ended_by: deps.config.nodeId, by } : null));
  if (!out) return none;
  await closeHandoverQuestion(deps, out, 'outdated', by);
  const told = await tellEnded(deps, out, end);
  emitChange('federation');
  return { ok: true, agreement: out, partner_told: told };
}

/** The other hub ended an agreement: its signed ending is checked against the agreement and kept. */
export async function receiveEnd(deps: AgreementDeps, msg: AgreementMessage): Promise<{ ok: true; state: string } | Refusal> {
  if (msg.kind !== 'end' || !msg.record) return refuse(400, 'VALIDATION_ERROR', 'This route takes an ending.');
  const body = msg.body;
  const id = str(body.agreement_id);
  const rec = msg.record;
  // The proposer may end what it signed before its signature arrived here: the text this hub sent it.
  const text = rec.signed?.text ?? rec.approving?.text;
  if (!text) return refuse(404, 'NOT_FOUND', 'No such agreement here.');
  if (rec.state === 'ended') return { ok: true, state: 'ended' };
  const doc = JSON.parse(text) as NetworkAgreement;
  const end = await readAgreementEnd(body.end, doc);
  if (!end.ok) return end;
  if (end.end.hub !== rec.partner.hub) return refuse(401, 'UNAUTHORIZED', 'The ending is signed by another hub.');
  // The partner signed that it ends: that holds whatever time the text names, and an unreadable one is now.
  const at = dateValue(end.end.at) ?? new Date().toISOString();
  const closed = await moveAgreement(deps.storage, id, cur => {
    if (cur?.state === 'active') return { ...cur, state: 'ended', end: body.end as SignedEnd, ended_at: at, ended_by: rec.partner.hub };
    return cur?.state === 'asked' ? { ...withoutClaim(cur), state: 'refused', decided_at: at } : null;
  });
  if (closed) await closeHandoverQuestion(deps, closed, 'outdated', null);
  emitChange('federation');
  return { ok: true, state: 'ended' };
}

/** What a member of `network` gets with its documents: the agreements its hub signed, active or ended. */
export async function agreementsForMembers(storage: Storage, network: string): Promise<Array<{ id: string; signed: SignedAgreement; end?: SignedEnd; handover?: SignedEnd }>> {
  return (await listAgreements(storage, network))
    .filter(a => a.signed && (a.state === 'active' || a.state === 'ended'))
    .map(a => ({ id: a.id, signed: a.signed!, ...(a.end ? { end: a.end } : {}), ...(a.handover ? { handover: a.handover } : {}) }));
}
