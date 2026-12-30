/**
 * @file src/services/federation/network/agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A network agreement: two networks trust each other through their hubs (federation
 *   phase 4, 4.4, plan doc-mxmp8be9l8tj chapter 5, decisions W9 to W11).
 *
 *   THE DOCUMENT (`aimeat.network-agreement/v1`) names both networks, each with its hub, the hub's
 *   address and keys, and that side's ROLE MAP: which of its own roles a role of the other network
 *   gets there. A side's map can only name its own roles, so a member of the other network never gets
 *   more than a role this network already has (W9: the map only tightens). Both hubs sign the same
 *   text, each with its node key (Ed25519 and ML-DSA-65); a member checks both signatures with the
 *   keys the text names and checks that one side is its own network, under the hub key it holds.
 *
 *   NO CHAIN. An agreement joins exactly two networks. A member takes a credential only from the
 *   partner network of an agreement its own hub signed (agreement-member.ts); an agreement the partner
 *   holds with a third network gives this network nothing.
 *
 *   THE ENDING (`aimeat.network-agreement-end/v1`) is signed by either hub alone, since either may end
 *   it; a member takes it under the key the agreement names for that hub.
 *
 *   THE HUB'S RECORD of one agreement is a memory record of the network system identity, one per
 *   agreement (`network.agreement.<id>`), so its state moves on its version (updateRecord).
 * @structure AGREEMENT_KIND · AGREEMENT_END_KIND · AgreementSide · NetworkAgreement · SignedAgreement ·
 *   AgreementRecord · signAgreement() · readAgreement() · readAgreementEnd() · mapProblem() ·
 *   agreementHolds() · proposalLapsesAt() · proposalWaits() · getAgreement() · putAgreement() · moveAgreement() ·
 *   listAgreements() · handedWay() · handoverWaits() · handoverWaitsView() · agreementView() · agreementListView() · sideOf()
 * @usage
 *   const read = await readAgreement(signed, { network, hub, hubKey });
 *   const mine = sideOf(read.document, hub); mine.map[theirRole] // the role a partner member gets here
 * @version-history
 *   2026-12-30 — readAgreement checks the form of both sides before it reads them (security review portion 98).
 *   2026-12-23 — `ask_handover`: a handover of the partner waits for this network's decider (handover-ask.ts), and
 *     the list says who waits, how many servers would join and in which roles (security review portion 47).
 *   2026-12-23 — A proposal from another hub waits PROPOSAL_WAITS_DAYS at most (proposalWaits), the record says
 *     when an approval of it is on its way (`approving`) and when a refusal is still to be told (`untold`), and moveAgreement writes a state only from the one
 *     it was decided on (security review portion 47).
 *   2026-12-23 — agreementHolds, the one rule of whether an agreement holds now (security review portion 47).
 *   2026-12-16 — agreementListView: the sorted list with `handed`, moved out of routes/federation-peer/agreements.ts
 *     so aimeat_network_agreement "list" answers it too (portion 17 coherence remark 23).
 *   2026-12-15 — AgreementSettlement: the period of a money statement and the cap on morsels credited per period, signed with the agreement (federation phase 5.4).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { sign, verify } from '../../../auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign, mlDsaVerify } from '../../../auth/node-pq-key.js';
import type { Storage } from '../../../storage/interface.js';
import { objectValue } from '../../../utils/stored-value.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { NETWORK_GAII } from './store.js';

export const AGREEMENT_KIND = 'aimeat.network-agreement/v1';
export const AGREEMENT_END_KIND = 'aimeat.network-agreement-end/v1';

/** One network of an agreement, as the text carries it. */
export interface AgreementSide {
  network: string;
  hub: string;
  hub_url: string;
  hub_key: string;
  hub_pq_key?: string | null;
  /** The other network's role id → this network's own role id: what a member of the other network gets here. */
  map: Record<string, string>;
}

/**
 * How the members of the two networks settle work between their servers (federation phase 5.4): the
 * length of the period a money statement covers, and the most morsels a server may credit in one period
 * for work a server of the other network asked for.
 */
export interface AgreementSettlement { period_days: number; cap_morsels?: number }

export interface NetworkAgreement {
  kind: typeof AGREEMENT_KIND;
  id: string;
  version: number;
  /** [proposer, partner]. */
  sides: [AgreementSide, AgreementSide];
  valid_until: string;
  /** The settlement terms, signed with the rest; absent means the servers' own defaults. */
  settlement?: AgreementSettlement;
  at: string;
}

export interface AgreementEnd { kind: typeof AGREEMENT_END_KIND; id: string; hub: string; at: string }

/** The agreement text and each hub's signature over it, by hub node id. */
export interface SignedAgreement {
  text: string;
  signatures: Record<string, { signature: string; pq_signature?: string }>;
}

/** An ending, signed by the hub that ended it. */
export interface SignedEnd { text: string; signature: string; pq_signature?: string }

/** The hub's record of one agreement of one of its networks. */
export interface AgreementRecord {
  id: string;
  /** This hub's network. */
  network: string;
  partner: { network: string; hub: string; hub_url: string; hub_key: string; hub_pq_key?: string | null };
  /** proposed: this hub asked and waits; asked: the partner asked and this hub decides; then active, refused or ended. */
  state: 'proposed' | 'asked' | 'active' | 'refused' | 'ended';
  /** This hub proposed it. */
  outgoing: boolean;
  /** This network's map: the partner's role → our role. */
  our_map: Record<string, string>;
  /** The partner's map, once it answered. */
  their_map?: Record<string, string>;
  valid_until: string;
  /** The settlement terms the proposer named (federation phase 5.4). */
  settlement?: AgreementSettlement;
  signed?: SignedAgreement;
  end?: SignedEnd;
  /** The handover of this network to the partner (agreement-handover.ts), signed by the hub that handed over. */
  handover?: SignedEnd;
  /** When this hub first took a handover from the partner; a handover sent again does not move it. */
  handover_received_at?: string;
  /**
   * This network's own choice (Jouni, 2026-12-23; handover-ask.ts): a handover of the partner waits for this
   * network's decider, and no server joins before the yes. Absent or false, its members join at once. It is
   * no part of the signed text, and the partner is not asked.
   */
  ask_handover?: boolean;
  /** The decision on the handover that waited, with ask_handover. */
  handover_decision?: { state: 'accepted' | 'refused'; at: string; by: string };
  /** On the hub that handed over: what the partner answered to the handover last. */
  handover_answer?: { state: 'waiting' | 'accepted' | 'refused'; at: string };
  /**
   * Servers of the partner that asked to join while the handover waited, each with its role there: the
   * count when the partner's version names none. Left out of agreementListView.
   */
  handover_asked?: Record<string, string>;
  /** The handover, or the answer to it, that the partner has not taken yet (tellHandovers). Left out of agreementListView. */
  handover_untold?: { next: string; tries: number };
  proposed_at: string;
  decided_at?: string;
  ended_at?: string;
  ended_by?: string;
  /** The person or agent who proposed, decided or ended it here. */
  by?: string;
  /**
   * An approval that was sent and is not finished: the text this hub signed, with which role map. Until
   * `until` nobody else decides the proposal; after that a second approval sends this same text, since the
   * proposer may have signed it already. `ask_handover` is the choice made with it, which a second approval
   * that names none keeps. Kept to the hub: agreementListView leaves it out.
   */
  approving?: { until: string; map: Record<string, string>; text: string; signature: string; pq_signature: string; ask_handover?: boolean };
  /**
   * A refusal the proposer has not taken yet, and when it is told again (agreement-hub.ts tellRefusals): it
   * may hold the agreement, from an approval whose answer was lost. Left out of agreementListView.
   */
  untold?: { next: string; tries: number };
}

/** A proposal from another hub waits so long for a decision, and never past its own term. */
export const PROPOSAL_WAITS_DAYS = 30;
/** When a proposal another hub sent runs out. One with an approval on its way waits its whole term: the proposer may hold it already. */
export const proposalLapsesAt = (a: AgreementRecord): number => (a.approving
  ? Date.parse(a.valid_until)
  : Math.min(Date.parse(a.valid_until), Date.parse(a.proposed_at) + PROPOSAL_WAITS_DAYS * 86_400_000));
/** Whether a proposal from another hub waits for this hub's decision now. */
export const proposalWaits = (a: AgreementRecord, now = Date.now()): boolean => a.state === 'asked' && proposalLapsesAt(a) > now;

/** Whether the agreement holds now: active, signed by both, not ended, inside its term. */
export const agreementHolds = (a: AgreementRecord, now = Date.now()): boolean =>
  a.state === 'active' && !!a.signed && !a.end && Date.parse(a.valid_until) > now;

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

const ROLE_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** A role map is ids to ids, at most 200 entries, and names only `ownRoles` as targets. */
export function mapProblem(map: unknown, ownRoles: readonly string[]): string | null {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return 'The role map is { "<their role>": "<our role>" }.';
  const entries = Object.entries(map as Record<string, unknown>);
  if (entries.length === 0) return 'The role map names at least one role of the other network.';
  if (entries.length > 200) return 'The role map names at most 200 roles.';
  for (const [from, to] of entries) {
    if (!ROLE_ID.test(from)) return `"${from}" is not a role id.`;
    if (typeof to !== 'string' || !ownRoles.includes(to)) return `"${String(to)}" is not a role of this network (its roles: ${ownRoles.join(', ')}).`;
  }
  return null;
}

/** This hub's signature over `text`, as the agreement carries it. */
export async function signAgreement(storage: Pick<Storage, 'getNodeKey'>, text: string): Promise<{ signature: string; pq_signature: string } | null> {
  const key = await storage.getNodeKey();
  if (!key) return null;
  return { signature: await sign(key.privateKey, text), pq_signature: mlDsaSign(deriveNodeMlDsaKey(key.privateKey), text) };
}

async function sideSigned(side: AgreementSide, text: string, sig: { signature?: unknown; pq_signature?: unknown } | undefined): Promise<boolean> {
  if (!sig || typeof sig.signature !== 'string' || !await verify(side.hub_key, text, sig.signature)) return false;
  if (side.hub_pq_key) return typeof sig.pq_signature === 'string' && mlDsaVerify(side.hub_pq_key, text, sig.pq_signature);
  return true;
}

/** Whether one side of an agreement's text has the form AgreementSide says; other fields are left alone. */
function isSide(raw: unknown): raw is AgreementSide {
  const x = objectValue(raw);
  const map = objectValue(x?.map);
  return !!x && !!map && [x.network, x.hub, x.hub_url, x.hub_key].every(v => typeof v === 'string')
    && (x.hub_pq_key == null || typeof x.hub_pq_key === 'string') && Object.values(map).every(v => typeof v === 'string');
}

/**
 * Read a signed agreement: both hubs signed its text, each with the key the text names for it, and
 * the side `ours` names is in it under the key this node holds for that hub. Answers the document,
 * which side is ours and which the partner's.
 */
export async function readAgreement(
  signed: unknown, ours: { network: string; hub: string; hubKey: string },
): Promise<{ ok: true; document: NetworkAgreement; mine: AgreementSide; theirs: AgreementSide; signed: SignedAgreement } | Refusal> {
  const s = signed as Partial<SignedAgreement> | null;
  if (!s || typeof s.text !== 'string' || s.text.length > 65536 || !s.signatures || typeof s.signatures !== 'object') {
    return refuse(400, 'VALIDATION_ERROR', 'A signed agreement is { text, signatures }.');
  }
  let doc: NetworkAgreement;
  try { doc = JSON.parse(s.text) as NetworkAgreement; } catch (e) { return refuse(400, 'VALIDATION_ERROR', `The agreement is not JSON (${(e as Error).message}).`); }
  if (doc?.kind !== AGREEMENT_KIND || !Array.isArray(doc.sides) || doc.sides.length !== 2) return refuse(400, 'VALIDATION_ERROR', 'This is not a network agreement.');
  if (!doc.sides.every(isSide)) return refuse(400, 'VALIDATION_ERROR', 'A side of the agreement names its network, hub, address, key and role map as texts.');
  const mine = doc.sides.find(x => x.network === ours.network && x.hub === ours.hub);
  const theirs = doc.sides.find(x => x !== mine);
  if (!mine || !theirs) return refuse(403, 'NOT_OUR_AGREEMENT', 'The agreement is not one of this network.');
  if (mine.hub_key !== ours.hubKey) return refuse(401, 'INVALID_SIGNATURE', 'The agreement names another key for this network\'s hub.');
  if (theirs.hub === mine.hub && theirs.network === mine.network) return refuse(400, 'VALIDATION_ERROR', 'An agreement joins two networks.');
  for (const side of doc.sides) {
    if (!await sideSigned(side, s.text, s.signatures[side.hub])) return refuse(401, 'INVALID_SIGNATURE', `The agreement is not signed by the hub ${side.hub}.`);
  }
  return { ok: true, document: doc, mine, theirs, signed: { text: s.text, signatures: s.signatures } };
}

/** Read an ending: signed by one of the agreement's hubs, with the key the agreement names for it. */
export async function readAgreementEnd(end: unknown, agreement: NetworkAgreement): Promise<{ ok: true; end: AgreementEnd } | Refusal> {
  const e = end as Partial<SignedEnd> | null;
  if (!e || typeof e.text !== 'string' || e.text.length > 4096) return refuse(400, 'VALIDATION_ERROR', 'A signed ending is { text, signature }.');
  let doc: AgreementEnd;
  try { doc = JSON.parse(e.text) as AgreementEnd; } catch (err) { return refuse(400, 'VALIDATION_ERROR', `The ending is not JSON (${(err as Error).message}).`); }
  if (doc?.kind !== AGREEMENT_END_KIND || doc.id !== agreement.id) return refuse(400, 'VALIDATION_ERROR', 'This is not the ending of this agreement.');
  const side = agreement.sides.find(x => x.hub === doc.hub);
  if (!side || !await sideSigned(side, e.text, e)) return refuse(401, 'INVALID_SIGNATURE', 'The ending is not signed by a hub of the agreement.');
  return { ok: true, end: doc };
}

const KEY = (id: string) => `network.agreement.${id}`;
const parse = (v: unknown): AgreementRecord | null => (v && typeof v === 'object' && typeof (v as AgreementRecord).id === 'string' ? v as AgreementRecord : null);

export async function getAgreement(storage: Storage, id: string): Promise<AgreementRecord | null> {
  return parse((await storage.getMemory(NETWORK_GAII, KEY(id)))?.value);
}

/** Write an agreement record on its version; `mutate` sees the record as stored now. */
export async function putAgreement(storage: Storage, id: string, mutate: (cur: AgreementRecord | null) => AgreementRecord): Promise<AgreementRecord> {
  let out: AgreementRecord | null = null;
  await updateRecord(storage, NETWORK_GAII, KEY(id), parse, cur => { out = mutate(cur); return out; }, { tag: 'federation-network' });
  return out!;
}

/**
 * Move an agreement from the state it is stored in now: `next` sees that record and answers the new one,
 * or null when this move does not apply to it, and then nothing is written. Answers the record written,
 * or null. Two decisions at the same moment are settled here: the second sees what the first wrote.
 */
export async function moveAgreement(storage: Storage, id: string, next: (cur: AgreementRecord | null) => AgreementRecord | null): Promise<AgreementRecord | null> {
  let moved: AgreementRecord | null = null;
  await updateRecord(storage, NETWORK_GAII, KEY(id), parse, cur => { moved = next(cur); return moved ?? UNCHANGED; }, { tag: 'federation-network' });
  return moved;
}

/** Remove the record of a proposal nobody answered. */
export async function dropAgreement(storage: Storage, id: string): Promise<void> {
  await storage.deleteMemory(NETWORK_GAII, KEY(id));
}

/** Every agreement of this hub's networks (a hub has a handful). */
export async function listAgreements(storage: Storage, network?: string): Promise<AgreementRecord[]> {
  const rows = await storage.listMemory(NETWORK_GAII, { prefix: 'network.agreement.', limit: 500 });
  return rows.map(r => parse(r.value)).filter((x): x is AgreementRecord => !!x && (!network || x.network === network));
}

/** Which way a stored handover goes, seen from this hub; null without one. Its text was read and verified when stored. */
export function handedWay(handover: { text: string } | undefined, nodeId: string): 'out' | 'in' | null {
  if (!handover) return null;
  return (JSON.parse(handover.text) as { from?: { hub?: string } }).from?.hub === nodeId ? 'out' : 'in';
}

/**
 * What of the handover this hub still owes the partner, and when to try. This hub's own handover from a version
 * before 2026-12-23 has neither an answer nor a word that one is owed, so the partner may never have got it:
 * it is owed now. One the partner has already is taken again without a change.
 */
export const handoverOwed = (a: AgreementRecord, nodeId: string): { next: string; tries: number } | undefined =>
  a.handover_untold ?? (!a.handover_answer && handedWay(a.handover, nodeId) === 'out' ? { next: new Date(0).toISOString(), tries: 0 } : undefined);

/** Whether the partner's handover was asked about here and nobody has decided it, in an agreement of any state. */
export const handoverUndecided = (a: AgreementRecord, nodeId: string): boolean =>
  a.ask_handover === true && !a.handover_decision && handedWay(a.handover, nodeId) === 'in';
/** Whether a handover of the partner waits for this network's decider now. */
export const handoverWaits = (a: AgreementRecord, nodeId: string): boolean => agreementHolds(a) && handoverUndecided(a, nodeId);

/** What the decider of a waiting handover sees: how many servers would join, and in which role each. */
export interface HandoverWaitsView {
  since: string;
  /**
   * Who counted: `hub`, the other network's hub, in the handover it signed; `asked`, this hub, from the
   * servers that have asked to join so far, when the other hub's version names no number.
   */
  counted_from: 'hub' | 'asked';
  /** The servers that would join: the ones whose role the agreement gives a role here. */
  joining: number;
  /** By the other network's role: how many servers, and the role here, null when the agreement gives it none. */
  servers: Array<{ their_role: string; role: string | null; count: number }>;
}

/** The numbers a hub wrote in its handover, or null when it wrote none that can be read. */
function claimedMembers(text: string): Record<string, number> | null {
  const m = (JSON.parse(text) as { members?: unknown }).members;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return null;
  const entries = Object.entries(m).filter(([r, n]) => ROLE_ID.test(r) && Number.isInteger(n) && (n as number) >= 0).slice(0, 200);
  return Object.fromEntries(entries) as Record<string, number>;
}

/** The decider's view of the handover that waits on `a`; null when none does. */
export function handoverWaitsView(a: AgreementRecord, nodeId: string): HandoverWaitsView | null {
  if (!handoverWaits(a, nodeId)) return null;
  const claimed = claimedMembers(a.handover!.text);
  const asked: Record<string, number> = {};
  for (const r of Object.values(a.handover_asked ?? {})) asked[r] = (asked[r] ?? 0) + 1;
  const servers = Object.entries(claimed ?? asked).filter(([, count]) => count > 0)
    .map(([their_role, count]) => ({ their_role, role: a.our_map[their_role] ?? null, count }));
  return {
    since: a.handover_received_at ?? a.proposed_at, counted_from: claimed ? 'hub' : 'asked',
    joining: servers.reduce((sum, s) => sum + (s.role ? s.count : 0), 0), servers,
  };
}

type HubOnly = 'approving' | 'untold' | 'handover_asked' | 'handover_untold';
export type AgreementView = Omit<AgreementRecord, HubOnly> & { handed: 'out' | 'in' | null; handover_waits: HandoverWaitsView | null };

/** One agreement as this hub's deciders read it, without what the hub keeps to itself. */
export function agreementView(rec: AgreementRecord, nodeId: string): AgreementView {
  const a = { ...rec };
  for (const own of ['approving', 'untold', 'handover_asked', 'handover_untold'] satisfies HubOnly[]) delete a[own];
  return { ...a, handed: handedWay(a.handover, nodeId), handover_waits: handoverWaitsView(rec, nodeId) };
}

/**
 * A network's agreements as GET /v1/federation/networks/:id/agreements and aimeat_network_agreement
 * "list" answer them: the ones that wait for this hub's decision first (a proposal, or a handover), then
 * the newest, each with `handed` ('out' when this network was handed over to the partner, 'in' when the
 * partner's was handed to it, null without a handover) and `handover_waits` when a handover waits for this
 * network's decider. A proposal that ran out before anybody decided is left out: it can no longer be approved.
 */
export async function agreementListView(storage: Storage, network: string, nodeId: string): Promise<AgreementView[]> {
  const now = Date.now();
  const waits = (a: AgreementRecord): number => Number(a.state === 'asked' || handoverWaits(a, nodeId));
  const list = (await listAgreements(storage, network)).filter(a => a.state !== 'asked' || proposalWaits(a, now))
    .sort((a, b) => waits(b) - waits(a) || b.proposed_at.localeCompare(a.proposed_at));
  return list.map(a => agreementView(a, nodeId));
}

/** The side of an agreement document whose hub is `hub`. */
export const sideOf = (doc: NetworkAgreement, hub: string): AgreementSide | undefined => doc.sides.find(x => x.hub === hub);
