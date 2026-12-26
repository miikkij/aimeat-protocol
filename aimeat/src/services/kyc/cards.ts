/**
 * @file src/services/kyc/cards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Customer cards: the one write path REST (routes/kyc/routes.ts) and MCP (mcp/kyc.ts) share.
 *
 *   EVERY CHANGE IS RE-ASSESSED. A change to what the card says (a name, an owner, the purpose, the
 *   identity) screens the card again when lists are present and rates the risk again, in the same
 *   version, so a card never shows a rating that its own facts no longer support. The status follows:
 *   `blocked` while something stops onboarding (a possible or confirmed sanctions hit, no identity, an
 *   entity without known beneficial owners) or while a high-risk or PEP customer waits for senior
 *   approval; `active` otherwise; `ended` after the relationship ends, when the five-year retention runs
 *   (AMLR art. 77).
 *
 *   HUMAN DECISIONS stay human: approving a high-risk customer, deciding a screening hit and extending
 *   a hold are made in person (access.ts); an agent prepares them.
 * @structure openCustomer · updateCustomer · recordIdentity · writeNodeIdentity · confirmIdentityName · screenCustomer · decideHit · approveCustomer ·
 *   reviewCustomer · endCustomer · extendHold · readCustomer · customerAsOf · listCustomers · rescreenAll
 *
 *   WHAT WAS DECIDED HOLDS FOR WHAT IT WAS DECIDED ON. When a card is changed to another person (kind,
 *   name, birth date, business id) the verified identity and the senior approval go, and are given again;
 *   the approval also goes when the risk gets a ground the approver did not see. The earlier version
 *   keeps both. A screening decision is bound to its person in card-screening.ts.
 * @version-history
 *   v1.3.0 — 2026-12-24 — After the server stopped customer due diligence, the officer still lists, reads and ends
 *     the old cards and extends the hold of an ended one. An administrator who names themselves an officer is
 *     in the settings' log and the other officers are told (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — The screening moved to card-screening.ts. A changed person or a new risk ground asks
 *     for the identity and the approval again; the rescreening writes on the version it read, one card
 *     that fails stops no other, and every card not yet screened against the current lists is taken
 *     (security review portion 44: F-99ad3f27ba, F-7268fc177c, F-dd539c5c20). An identity the firm records
 *     is kept as stated, one from the identify link is compared with the card's name, and a difference
 *     waits for confirmIdentityName (F-3068854bdf, F-a84057a08d; card-identity.ts).
 *   v1.1.1 — 2026-12-11 — rescreenAll gives other requests a turn between two cards
 *     (secaudit2026nov23 round 1, services/kyc/screening/internal/match.ts:screen:p).
 *   v1.1.0 — 2026-12-05 — readCustomer answers `register` for a company customer: the register checks
 *     and confirmed signatories of the company on this server with the card's business id (NextGen 2026-12 #17).
 *   v1.0.3 — 2026-11-20 — The update schemas are patchOf() schemas (utils/zod-patch.ts), which carry no
 *     defaults, so sentFields is gone; check:partial-defaults refuses .partial() in src/.
 *   v1.0.2 — 2026-11-20 — A settings update keeps the fields it does not send too (sentFields): one
 *     staff change emptied the officers and the country list.
 *   v1.0.1 — 2026-11-19 — An update keeps the fields it does not send: zod 4 fills a field's default
 *     inside .partial(), so a PATCH without pep set it to 'unknown' and one without owners to [].
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import { randomUUID } from 'node:crypto';
import type { CallerContext } from '../caller-context.js';
import { KycError, knownDay, kycContext, requireCards, requireInPerson, requireOfficer, requireSettings, type KycContext, type KycDeps } from './access.js';
import {
  CustomerInputSchema, IdentityInputSchema, KycSettingsSchema, MAX_DECIDED,
  type CustomerHead, type CustomerInput, type CustomerVersion,
} from './contract.js';
import { identityAfterEdit, identityAsStated, nameUndecided, nodeIdentity, provenNameOf } from './internal/card-identity.js';
import { logger } from '../../utils/logger.js';
import { localAccountOf } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { lapsedNames, namedAt, officersNow } from './internal/people.js';
import { rateRisk, retentionUntil, type RiskFacts } from './internal/risk.js';
import { sameOutcome, samePerson, screenCard, statusOf } from './internal/card-screening.js';
import { currentLists, type CurrentLists } from './screening/store.js';
import { normaliseName } from './screening/internal/index.js';
import { appendVersion, listHeads, newestVersion, noteScreened, readHead, readSettings, readVersions, reviewIsDue, versionAsOf, writeSettings } from './store.js';
import type { KycSettings } from './contract.js';
import { patchOf } from '../../utils/zod-patch.js';
import { cardView } from '../company-verification/view.js';

const MAX_HOLD_YEARS = 10;
/** Lines the settings keep of administrators who named themselves an officer. */
const MAX_SELF_NAMED = 100;
/** How long before the card's last recorded fact a relationship may be said to have ended. */
const END_BEFORE_FACTS_MS = 366 * 86_400_000;
const SettingsPatchSchema = patchOf(KycSettingsSchema.pick({ staff: true, officers: true, highRiskCountries: true, reviewMonths: true }));

function newId(): string { return `c-${randomUUID().slice(0, 13)}`; }

function now(): string { return new Date().toISOString(); }

/** The facts the risk rule reads, from the card. */
function factsOf(v: CustomerVersion): RiskFacts {
  const countries = [v.country, v.nationality, ...v.beneficialOwners.map(o => o.country)].filter((c): c is string => !!c);
  return {
    kind: v.kind, pep: v.pep, sanctions: v.screening.status, countries,
    identityLevel: v.identity?.level ?? 'none', faceToFace: v.identity?.faceToFace ?? false, identityNameDiffers: nameUndecided(v),
    beneficialOwnersKnown: v.kind === 'person' || v.beneficialOwners.length > 0,
    ownershipLayers: v.ownershipLayers, nomineeOrBearerShares: v.nomineeOrBearerShares, cashIntensive: v.cashIntensive,
    purposeKnown: !!v.purpose?.trim(), sourceOfFundsKnown: !!v.sourceOfFunds?.trim(), productRisk: v.productRisk,
  };
}

type Reason = { code: string; text: string; points: number };
/** The parts of a reason that names several things ("...: IR, KP"), each a ground of its own. */
const partsOf = (r: Reason): string[] => r.text.slice(r.text.lastIndexOf(': ') + 2).split(', ');

/**
 * Whether a reason in `now` is a ground that a senior approver who saw `seen` did not weigh: a new reason, more
 * points, a country more, or a layer more. The same countries in another order, or one fewer, is none. A
 * sanctions hit has a decision of its own, and a reason without points raises nothing.
 */
function newGround(seen: Reason[], now: Reason[]): boolean {
  return now.some(r => {
    if (r.points <= 0 || r.code.startsWith('sanctions-')) return false;
    const was = seen.filter(s => s.code === r.code);
    if (!was.length || r.points > Math.max(...was.map(s => s.points))) return true;
    if (r.code === 'high-risk-country' || r.code === 'country-not-recognised') {
      const known = new Set(was.flatMap(partsOf));
      return partsOf(r).some(p => !known.has(p));
    }
    if (r.code === 'ownership-layers') return Number.parseInt(r.text, 10) > Math.max(...was.map(s => Number.parseInt(s.text, 10)));
    // Its text names the level. An approved card had one, and a card with none is blocked whatever was approved.
    return r.code !== 'remote-low-identity' && !was.some(s => s.text === r.text);
  });
}

/** Whether an owner stands on `v` who was not on `prev`. */
function newOwner(prev: CustomerVersion, v: CustomerVersion): boolean {
  const who = (o: CustomerVersion['beneficialOwners'][number]) => `${normaliseName(o.name)}|${o.birthDate ?? ''}`;
  const before = new Set(prev.beneficialOwners.map(who));
  return v.beneficialOwners.some(o => !before.has(who(o)));
}

/** Rate the card again and set its status and next review; an approval stays while it covers the same people and no new ground. */
function rated(v: CustomerVersion, prev: CustomerVersion, settings: KycSettings, by: string, at: string): CustomerVersion {
  if (v.status === 'ended') return v;
  const r = rateRisk(factsOf(v), { highRiskCountries: settings.highRiskCountries, reviewMonths: settings.reviewMonths }, new Date(at));
  const order = ['low', 'medium', 'high', 'prohibited'];
  const keep = v.risk?.approvedBy && order.indexOf(r.level) <= order.indexOf(v.risk.level)
    && samePerson(prev, v) && !newOwner(prev, v) && !newGround(v.risk.reasons, r.reasons);
  const risk = {
    level: r.level, score: r.score, dueDiligence: r.dueDiligence, reasons: r.reasons.slice(0, 40),
    needsSeniorApproval: r.needsSeniorApproval, blocking: r.blocking.slice(0, 20), ratedAt: at, ratedBy: by,
    approvedBy: keep ? v.risk?.approvedBy : undefined, approvedAt: keep ? v.risk?.approvedAt : undefined,
  };
  const waiting = r.needsSeniorApproval && !risk.approvedBy;
  const status = r.blocking.length > 0 || waiting ? 'blocked' : 'active';
  return { ...v, risk, status, nextReviewAt: nextReview(v, settings, r.level, status, at) };
}

/**
 * The next review counts from the last review, or from the first time the card became active. A change
 * of the card moves the day nearer, never further, and a card that is blocked keeps it: a customer whose
 * review was due stays due (coherence review of portion 44, C9).
 */
function nextReview(v: CustomerVersion, settings: KycSettings, level: string, status: string, at: string): string | null {
  const day = v.nextReviewAt ?? null;
  if (v.lastReviewedAt) return addFrom(v.lastReviewedAt, settings, level) ?? day;
  if (status !== 'active') return day;
  const from = addFrom(at, settings, level);
  return day && from && day < from ? day : from;
}

function addFrom(base: string, settings: KycSettings, level: string): string | null {
  const months = level === 'high' ? settings.reviewMonths.high : level === 'medium' ? settings.reviewMonths.medium : level === 'low' ? settings.reviewMonths.low : null;
  if (!months) return null;
  const d = new Date(base);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Screen and rate a version that is being built from `prev` (a new card is its own). */
async function assessed(deps: KycDeps, ctx: KycContext, v: CustomerVersion, prev: CustomerVersion): Promise<CustomerVersion> {
  const s = screenCard(v, prev, await currentLists(deps.storage, deps.config), v.at);
  return rated({ ...v, screening: s }, prev, ctx.settings, ctx.by, v.at);
}

/** `oldRecords`: the reads of a card and its end, open to the officer after the server stopped (access.ts kycContext). */
async function cardsContext(deps: KycDeps, caller: CallerContext, org: string, opts: { oldRecords?: boolean } = {}): Promise<KycContext> {
  const ctx = await kycContext(deps, caller, org, opts);
  requireCards(ctx);
  return ctx;
}

function parseInput(input: unknown): CustomerInput {
  // CustomerInputSchema is a patchOf() schema: a field left out stays out, so pep and the owners keep their values.
  const parsed = CustomerInputSchema.safeParse(input ?? {});
  if (!parsed.success) throw new KycError(400, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  return parsed.data;
}

async function current(deps: KycDeps, org: string, id: string): Promise<CustomerVersion> {
  const versions = await readVersions(deps.storage, deps.config.nodeId, org, id);
  const v = versions.at(-1);
  if (!v) throw new KycError(404, 'CUSTOMER_NOT_FOUND', 'No such customer card in this organism.');
  return lastScreened(v, await readHead(deps.storage, deps.config.nodeId, org, id));
}

/** The newest version with the time and lists of a later rescreening that found the same answer and so wrote no version (store.ts noteScreened). */
function lastScreened(v: CustomerVersion, head: CustomerHead | null): CustomerVersion {
  if (head?.n !== v.n || !head.screenedAt || head.screenedAt <= (v.screening.screenedAt ?? '')) return v;
  return { ...v, screening: { ...v.screening, screenedAt: head.screenedAt, lists: head.lists ?? v.screening.lists, listDates: head.listDates } };
}

/** Add a version built from the newest one; refuses on an ended card unless `allowEnded`. */
async function change(deps: KycDeps, ctx: KycContext, id: string, kind: CustomerVersion['change'], note: string | undefined,
  edit: (prev: CustomerVersion, at: string) => CustomerVersion | Promise<CustomerVersion>, opts: { allowEnded?: boolean; assess?: boolean } = {}): Promise<CustomerVersion> {
  const prevNow = await current(deps, ctx.org, id);
  if (prevNow.status === 'ended' && !opts.allowEnded) throw new KycError(409, 'CUSTOMER_ENDED', 'The relationship has ended; the card is kept for its retention and does not change.');
  const at = now();
  const built = await edit(prevNow, at);
  const draft: CustomerVersion = { ...built, n: prevNow.n + 1, at, by: ctx.by, change: kind, note: note?.slice(0, 2000) };
  const next = opts.assess === false ? draft : await assessed(deps, ctx, draft, prevNow);
  return appendVersion(deps.storage, deps.config.nodeId, ctx.org, id, (prev, n) => {
    if (!prev || prev.n !== prevNow.n) throw new KycError(409, 'CUSTOMER_CHANGED', 'The card changed meanwhile; read it again and repeat.');
    return { ...next, n };
  });
}

export async function openCustomer(deps: KycDeps, caller: CallerContext, org: string, input: unknown): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  const data = parseInput(input);
  if (!data.kind || !data.name) throw new KycError(400, 'INVALID_INPUT', 'kind (person or entity) and name are needed to open a card.');
  const id = newId();
  const at = now();
  const base: CustomerVersion = {
    id, organism: org, n: 1, at, by: ctx.by, change: 'opened', kind: data.kind, name: data.name,
    aliases: data.aliases ?? [], birthDate: data.birthDate, nationality: data.nationality, country: data.country,
    businessId: data.businessId, contact: data.contact, identity: null, beneficialOwners: data.beneficialOwners ?? [],
    ownershipLayers: data.ownershipLayers, nomineeOrBearerShares: data.nomineeOrBearerShares, cashIntensive: data.cashIntensive,
    productRisk: data.productRisk, purpose: data.purpose, sourceOfFunds: data.sourceOfFunds, pep: data.pep ?? 'unknown',
    pepDetail: data.pepDetail, screening: { status: 'not-screened', lists: {}, hits: [] }, risk: null, status: 'open',
  };
  const v = await assessed(deps, ctx, base, base);
  return appendVersion(deps.storage, deps.config.nodeId, org, id, (_prev, n) => ({ ...v, n }));
}

export async function updateCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string, input: unknown, note?: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  const data = parseInput(input);
  return change(deps, ctx, id, 'updated', note, (prev) => {
    const next = { ...prev, ...stripUndefined(data) };
    // Another person: what was verified is about the one before, and stays on the version before.
    return { ...next, identity: identityAfterEdit(prev, next, samePerson(prev, next), !ctx.agent) };
  });
}

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Record how the customer's identity was verified (a document seen, a register extract, a bank
 * identification made elsewhere). It is kept as what the firm states; only the customer's own identify
 * link records a verification this node made (F-a84057a08d).
 */
export async function recordIdentity(deps: KycDeps, caller: CallerContext, org: string, id: string, identity: unknown, note?: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  if (identity && typeof identity === 'object' && (identity as { ghii?: unknown }).ghii !== undefined) {
    throw new KycError(400, 'INVALID_INPUT', 'ghii: the customer\'s own account is recorded only when they give their verification through the identify link. Make one with the action "link", or record what you saw without ghii.');
  }
  const parsed = IdentityInputSchema.safeParse(identity);
  if (!parsed.success) throw new KycError(400, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  const stated = identityAsStated(parsed.data, ctx.by);
  return change(deps, ctx, id, 'identified', note, (prev) => {
    if (nameUndecided(prev)) requireInPerson(ctx, 'Replacing a verification that proved another name than the card\'s');
    return { ...prev, identity: stated };
  });
}

/** The customer's own verification from the identify link (identify.ts), compared with the card's name. */
export async function writeNodeIdentity(deps: KycDeps, ctx: KycContext, id: string, given: Parameters<typeof nodeIdentity>[1], note: string): Promise<CustomerVersion> {
  return change(deps, ctx, id, 'identified', note, (prev) => ({ ...prev, identity: nodeIdentity(prev, given) }));
}

/**
 * Decide in person that a verification with another name, or without one, is this customer's.
 * `provenName` is the name the person decided on: a card that got another verification meanwhile is refused.
 */
export async function confirmIdentityName(deps: KycDeps, caller: CallerContext, org: string, id: string, note: string, provenName?: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  requireInPerson(ctx, 'Confirming that a verification with another name is this customer\'s');
  if (!note?.trim()) throw new KycError(400, 'INVALID_INPUT', 'Say why the verification is this customer\'s: the decision is kept with its ground.');
  return change(deps, ctx, id, 'identified', note, (prev, at) => {
    if (!prev.identity || !nameUndecided(prev)) throw new KycError(409, 'NO_NAME_DIFFERENCE', 'This card has no name difference to decide on.');
    if (provenName !== undefined && provenName !== (provenNameOf(prev.identity) ?? '')) {
      throw new KycError(409, 'CUSTOMER_CHANGED', 'The card has another verification now; read it again and decide on what it says.');
    }
    return { ...prev, identity: { ...prev.identity, nameConfirmedBy: ctx.by, nameConfirmedAt: at, nameNote: note.slice(0, 1000) } };
  });
}

export async function screenCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  return change(deps, ctx, id, 'screened', undefined, (prev) => prev);
}

export async function decideHit(deps: KycDeps, caller: CallerContext, org: string, id: string,
  hit: { source: string; id: string; subject: string; person?: string }, verdict: 'false-positive' | 'confirmed', note: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  requireInPerson(ctx, 'Deciding a sanctions hit');
  if (!note?.trim()) throw new KycError(400, 'INVALID_INPUT', 'Say why: the decision on a hit is kept with its ground.');
  const at = now();
  return change(deps, ctx, id, 'hit-decided', note, (prev) => {
    const shown = prev.screening.hits.find(h => h.source === hit.source && h.id === hit.id && h.subject === hit.subject);
    if (hit.person && shown?.person && shown.person !== hit.person) {
      throw new KycError(409, 'CUSTOMER_CHANGED', 'The card changed meanwhile and this hit is about another person now; read it again and decide on what it says.');
    }
    if (shown?.verdict === 'open' && prev.screening.hits.filter(h => h.verdict !== 'open').length >= MAX_DECIDED) {
      throw new KycError(409, 'TOO_MANY_HITS', `This card has ${MAX_DECIDED} decided hits, the most it keeps. Write the birth date and the full name on the card: fewer listed persons match then.`);
    }
    const hits = prev.screening.hits.map(h => (h === shown
      ? { ...h, verdict, decidedBy: ctx.by, decidedAt: at, note: note.slice(0, 1000) } : h));
    if (!hits.some(h => h.decidedAt === at)) throw new KycError(404, 'HIT_NOT_FOUND', 'No such hit on this card.');
    return { ...prev, screening: { ...prev.screening, hits, status: statusOf({ ...prev.screening, hits }) } };
  });
}

/** Senior approval of a high-risk or PEP customer (AMLR art. 34, 43): the officer or an admin, in person. */
export async function approveCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string, note: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  requireInPerson(ctx, 'Approving a customer');
  if (ctx.role !== 'officer' && ctx.role !== 'manager') throw new KycError(403, 'KYC_NOT_MANAGER', 'Senior approval is given by the compliance officer or an admin of the organism.');
  const prev = await current(deps, org, id);
  if (!prev.risk?.needsSeniorApproval) throw new KycError(409, 'NO_APPROVAL_NEEDED', 'This customer does not need senior approval.');
  if ((prev.risk.blocking ?? []).length) throw new KycError(409, 'CUSTOMER_BLOCKED', `Resolve first: ${prev.risk.blocking.join(', ')}.`);
  const at = now();
  return change(deps, ctx, id, 'approved', note, (p) => ({ ...p, risk: p.risk ? { ...p.risk, approvedBy: ctx.by, approvedAt: at } : p.risk }));
}

/** A periodic or event-driven review (AMLR art. 26): screened and rated again, the next review set from today. */
export async function reviewCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string, note: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org);
  return change(deps, ctx, id, 'reviewed', note, (prev, at) => ({ ...prev, lastReviewedAt: at }));
}

/** The relationship ends: the card stops changing and is kept five years (AMLR art. 77), then purged. */
export async function endCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string, note?: string, endedAt?: string): Promise<CustomerVersion> {
  const ctx = await cardsContext(deps, caller, org, { oldRecords: true });
  const end = endedAt ? knownDay(endedAt, 'ended_at') : now();
  const opened = (await readHead(deps.storage, deps.config.nodeId, org, id))?.openedAt;
  return change(deps, ctx, id, 'ended', note, (prev) => {
    // The end sets the day the card is deleted. A relationship may have ended before somebody recorded it,
    // and before it was written on a card here; more than a year before the last thing the card says about
    // the customer is a wrong date, and five years from it would delete that record too early.
    const last = [opened, prev.lastReviewedAt, prev.risk?.approvedAt, prev.identity?.verifiedAt, ...prev.screening.hits.map(h => h.decidedAt)]
      .filter((d): d is string => !!d && Number.isFinite(Date.parse(d)) && Date.parse(d) <= Date.now()).sort().at(-1);
    if (last && Date.parse(end) < Date.parse(last) - END_BEFORE_FACTS_MS) {
      throw new KycError(400, 'INVALID_INPUT', `ended_at is more than a year before the last thing this card records about the customer (${last.slice(0, 10)}). The card is kept five years from the end, so give the day the relationship ended.`);
    }
    return { ...prev, status: 'ended', endedAt: end, nextReviewAt: null, retainUntil: retentionUntil(end), holdBasis: 'AMLR art. 77' };
  }, { assess: false });
}

/** Keep an ended card longer: an authority's request, a proceeding (at most 10 years from the end). */
export async function extendHold(deps: KycDeps, caller: CallerContext, org: string, id: string, until: string, basis: string): Promise<CustomerVersion> {
  const ctx = await kycContext(deps, caller, org, { oldRecords: true });
  requireOfficer(ctx);
  if (!basis?.trim()) throw new KycError(400, 'INVALID_INPUT', 'Name the ground of the longer hold (an authority\'s request, a proceeding).');
  const prev = await current(deps, org, id);
  if (prev.change === 'purging') throw new KycError(409, 'CUSTOMER_ENDED', `The retention of this card ended on ${prev.retainUntil}, and it is being deleted now.`);
  if (prev.status !== 'ended' || !prev.endedAt) throw new KycError(409, 'CUSTOMER_NOT_ENDED', 'Only an ended relationship has a hold to extend.');
  const max = retentionUntil(prev.endedAt, MAX_HOLD_YEARS);
  if (!Number.isFinite(Date.parse(until)) || until > max || until <= (prev.retainUntil ?? '')) {
    throw new KycError(400, 'INVALID_HOLD', `The new date must be after ${prev.retainUntil} and at most ${max} (10 years from the end).`);
  }
  return change(deps, ctx, id, 'hold-extended', basis, (p) => ({ ...p, retainUntil: until.slice(0, 10), holdBasis: basis.slice(0, 500) }), { allowEnded: true, assess: false });
}

export interface CustomerRead {
  card: CustomerVersion; versions: Array<Pick<CustomerVersion, 'n' | 'at' | 'by' | 'change' | 'note'>>;
  /**
   * For a company customer with a business id: what a company registered on this server with that
   * id has checked from the public registers, and its confirmed signatories
   * (services/company-verification/view.ts cardView). Null for a person and for a card without a business id.
   */
  register: Record<string, unknown> | null;
}

export async function readCustomer(deps: KycDeps, caller: CallerContext, org: string, id: string): Promise<CustomerRead> {
  const ctx = await cardsContext(deps, caller, org, { oldRecords: true });
  const versions = await readVersions(deps.storage, deps.config.nodeId, org, id);
  const newest = versions.at(-1);
  if (!newest) throw new KycError(404, 'CUSTOMER_NOT_FOUND', 'No such customer card in this organism.');
  const card = lastScreened(newest, await readHead(deps.storage, deps.config.nodeId, org, id));
  return {
    card, versions: versions.map(v => ({ n: v.n, at: v.at, by: v.by, change: v.change, note: v.note })),
    // An old card on a server that has stopped shows what the firm recorded, and looks nothing new up.
    register: card.kind === 'entity' && !ctx.closed ? await cardView(deps, card.businessId) : null,
  };
}

/** The card as it stood at `at`: what the firm knew that day, who wrote it and why. */
export async function customerAsOf(deps: KycDeps, caller: CallerContext, org: string, id: string, at: string): Promise<{ asOf: string; card: CustomerVersion | null; newer: number }> {
  await cardsContext(deps, caller, org, { oldRecords: true });
  if (!Number.isFinite(Date.parse(at))) throw new KycError(400, 'INVALID_INPUT', 'as_of must be a date or a time (ISO 8601).');
  // A bare date means the end of that day: what was known on it.
  const when = /^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T23:59:59.999Z` : new Date(at).toISOString();
  const versions = await readVersions(deps.storage, deps.config.nodeId, org, id);
  if (versions.length === 0) throw new KycError(404, 'CUSTOMER_NOT_FOUND', 'No such customer card in this organism.');
  const card = versionAsOf(versions, when);
  return { asOf: when, card, newer: versions.filter(v => v.n > (card?.n ?? 0)).length };
}

export async function listCustomers(deps: KycDeps, caller: CallerContext, org: string, opts: { due?: boolean; status?: string } = {}): Promise<CustomerHead[]> {
  await cardsContext(deps, caller, org, { oldRecords: true });
  let heads = await listHeads(deps.storage, deps.config.nodeId, org);
  if (opts.status) heads = heads.filter(h => h.status === opts.status);
  if (opts.due) {
    const today = now().slice(0, 10);
    // Beside the reviews that are due: a card with no review day yet, and one with a hit to decide.
    heads = heads.filter(h => reviewIsDue(h, today) || (h.status !== 'ended' && (!h.nextReviewAt || h.sanctions === 'possible')));
  }
  return heads;
}

/** Settings: who does the work, who the officers are, and the firm's risk rules. */
export async function updateSettings(deps: KycDeps, caller: CallerContext, org: string, patch: Partial<KycSettings>): Promise<KycSettings> {
  const ctx = await kycContext(deps, caller, org);
  requireSettings(ctx);
  // Validated before the write, so a wrong value answers 400 with the field, not a failure inside the write.
  // patchOf: only what the caller sent, so adding one staff member does not empty the officers or the country list.
  const parsed = SettingsPatchSchema.safeParse(stripUndefined((patch ?? {}) as Record<string, unknown>));
  if (!parsed.success) throw new KycError(400, 'INVALID_INPUT', parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  const lapsed = new Set(await lapsedNames(deps.storage, org, ctx.settings));
  // The officers before the change, the ones it takes off included: they are the ones to tell.
  const before = await officersNow(deps.storage, org, ctx.settings);
  let selfNamed = false;
  const saved = await writeSettings(deps.storage, deps.config.nodeId, org, (cur) => {
    const at = now();
    const next = { ...cur, ...parsed.data, updatedAt: at, updatedBy: ctx.by } as KycSettings;
    selfNamed = !!parsed.data.officers?.includes(ctx.by) && (!cur.officers.includes(ctx.by) || lapsed.has(ctx.by));
    if (selfNamed) next.selfNamed = [...(cur.selfNamed ?? []), { ghii: ctx.by, at }].slice(-MAX_SELF_NAMED);
    // A name that was on the list keeps the time it was named; a new one, and one named again after the
    // role lapsed, is named now (people.ts).
    const sent = new Set([...(parsed.data.officers ?? []), ...(parsed.data.staff ?? [])]);
    const had = new Set([...cur.officers, ...cur.staff]);
    const times: Record<string, string> = {};
    for (const g of new Set([...next.officers, ...next.staff])) {
      const was = had.has(g) && !(sent.has(g) && lapsed.has(g)) ? namedAt(cur, g) : at;
      if (was) times[g] = was;
    }
    return { ...next, namedAt: times };
  });
  if (selfNamed) await tellSelfNamed(deps, ctx, before.filter(g => g !== ctx.by));
  return saved;
}

/**
 * An administrator who names themselves a compliance officer may do it, and reads every suspicion from then on.
 * The other officers are told in the bell, and the settings keep who and when (`selfNamed`), also when there
 * is no other officer (Jouni, 2026-12-24). The notice says who was named and no word of a suspicion.
 */
async function tellSelfNamed(deps: KycDeps, ctx: KycContext, officers: string[]): Promise<void> {
  logger.info('[kyc] an administrator named themselves a compliance officer', { org: ctx.org, by: ctx.by, told: officers.length });
  const name = localAccountOf(ctx.by) ?? ctx.by;
  for (const officer of officers) {
    await notify(deps.storage, officer, {
      type: 'kyc.officer', title: `${name} is now a compliance officer`,
      body: `${name} named themselves a compliance officer of ${ctx.organism.name}. If this is not right, open the settings of the customer due diligence page or talk to the organism's admins.`,
      link: `/v1/profile?tab=kyc&org=${encodeURIComponent(ctx.org)}`,
      i18n: { key: 'kyc_officer_self_named', vars: { name }, orgVars: { organism: ctx.org } },
    }).catch((err) => logger.warn('[kyc] the notice of a self-named officer was not stored', { org: ctx.org, error: String(err) }));
    emitChange('notifications', officer);
  }
}

/** The settings as they hold now: the officers and staff whose role is in force, and in `lapsed` the names that must be named again. */
export async function readSettingsFor(deps: KycDeps, caller: CallerContext, org: string): Promise<{ settings: KycSettings; role: string; lapsed: string[] }> {
  const ctx = await kycContext(deps, caller, org);
  if (ctx.role === 'none') throw new KycError(403, 'KYC_NOT_STAFF', 'Only the organism\'s officers, staff and admins read its KYC settings.');
  const lapsed = await lapsedNames(deps.storage, org, ctx.settings);
  const held = (list: string[]) => list.filter(g => !lapsed.includes(g));
  return { settings: { ...ctx.settings, officers: held(ctx.settings.officers), staff: held(ctx.settings.staff) }, role: ctx.role, lapsed };
}

export interface RescreenResult {
  screened: number;
  /** Cards with an open hit they did not have, for the officers' notice. */
  flagged: Array<{ org: string; id: string; name: string }>;
  failed: Array<{ org: string; id: string; error: string }>;
}

/**
 * Screen every open card of every organism again. Writes a version only where the answer changed; the
 * same answer on newer lists is noted on the head (store.ts noteScreened). One card that fails stops no
 * other and is answered in `failed`; the next run takes it again. Run by the list refresh job as the
 * node, with no caller.
 */
export async function rescreenAll(deps: KycDeps, orgs: string[]): Promise<RescreenResult> {
  const out: RescreenResult = { screened: 0, flagged: [], failed: [] };
  const current = await currentLists(deps.storage, deps.config);
  if (current.lists.length === 0) return out;
  for (const org of orgs) {
    const settings = await readSettings(deps.storage, deps.config.nodeId, org);
    for (const head of await listHeads(deps.storage, deps.config.nodeId, org)) {
      if (head.status === 'ended') continue;
      // One card at a time, with a turn for every other request between two cards: a storage read
      // on SQLite resolves without giving one (secaudit2026nov23 round 1).
      await new Promise<void>(resolve => setImmediate(resolve));
      try {
        if (await rescreenOne(deps, org, head.id, settings, current)) out.flagged.push({ org, id: head.id, name: head.name });
        out.screened++;
      } catch (err) {
        logger.error('[kyc] a customer card could not be screened again', { org, card: head.id, error: String(err) });
        out.failed.push({ org, id: head.id, error: String((err as Error).message ?? err).slice(0, 300) });
      }
    }
  }
  return out;
}

const hitKey = (h: { source: string; id: string; person?: string; subject: string }) => `${h.source}|${h.id}|${h.person ?? h.subject}`;

/** Screen one card again on the version it stands at; answers whether it got a new open hit. */
async function rescreenOne(deps: KycDeps, org: string, id: string, settings: KycSettings, current: CurrentLists): Promise<boolean> {
  const by = `system@${deps.config.nodeId}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const prev = await newestVersion(deps.storage, deps.config.nodeId, org, id);
    if (!prev || prev.status === 'ended') return false;
    const at = now();
    const s = screenCard(prev, prev, current, at);
    // The card was clear against a list that is only too old or missing now: that answer stands with
    // its own date. The operator is told of the list; one missed download blocks no customer.
    const onlyListGap = prev.screening.status === 'clear' && s.status === 'not-screened'
      && (s.gaps ?? []).every(g => !!g.source && !!prev.screening.lists[g.source]);
    if (onlyListGap) return false;
    // A verification from before the names were compared: the card says what it always held (card-identity.ts).
    const oldDifference = nameUndecided(prev) && !!prev.risk && !prev.risk.blocking.includes('identity-name-differs');
    if (sameOutcome(prev.screening, s) && !oldDifference) {
      const read = (await readHead(deps.storage, deps.config.nodeId, org, id))?.lists ?? prev.screening.lists;
      const sameLists = JSON.stringify(Object.entries(s.lists).sort()) === JSON.stringify(Object.entries(read).sort());
      if (!sameLists) await noteScreened(deps.storage, deps.config.nodeId, org, id, prev.n, s);
      return false;
    }
    const next = rated({ ...prev, screening: s, n: prev.n + 1, at, by, change: 'screened', note: oldDifference
      ? 'Assessed again by the daily run: the name the customer\'s verification proved is not the card\'s name, so a person decides whether it is this customer.'
      : 'Screened again by the daily run against the current sanctions lists.' }, prev, settings, by, at);
    let moved = false;
    await appendVersion(deps.storage, deps.config.nodeId, org, id, (p, n) => {
      // Somebody changed the card meanwhile: their version is screened instead of this one.
      moved = p?.n !== prev.n;
      if (moved) throw new CardMoved();
      return { ...next, n };
    }).catch((err) => { if (!(err instanceof CardMoved)) throw err; });
    if (moved) continue;
    const before = new Set(prev.screening.hits.filter(h => h.verdict === 'open').flatMap(h => [hitKey(h), hitKey({ ...h, person: undefined })]));
    return s.hits.some(h => h.verdict === 'open' && !before.has(hitKey(h)) && !before.has(hitKey({ ...h, person: undefined })));
  }
  throw new Error('the card changed under every attempt');
}

class CardMoved extends Error {}

export { readHead };
