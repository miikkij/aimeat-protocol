/**
 * @file src/services/compliance/lia-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a write of the balancing tests of an app or of the node, an app's trial mark or an organism's privacy
 *   contact becomes before it is stored, and how a balancing test is approved. docs-ops.ts calls the
 *   three prepare functions from its one write path, so REST and MCP store the same document.
 *
 *   A SAVED TEST IS A DRAFT. A write never approves: `status`, the approval fields and the facts in a
 *   caller's document are ignored. The node writes the facts again from the app as it stands, and
 *   marks each answer, note and outcome with who gave it: `ai` when an agent or an app wrote it,
 *   `human` when the account holder did in person, `evidence` for a fact answer the node can see.
 *   An approved test sent back unchanged stays approved; one sent back changed is a draft again,
 *   because the person approved other content.
 *
 *   APPROVAL (approveLiaAs) records who approved: the account holder or an agent or app acting for
 *   them (lia-ops.ts decides who may). It is refused while a question is unanswered or the
 *   outcome is missing: the node checks that the test is complete and never what it concludes. The
 *   approval keeps who could see the data and the regulated data at that moment (lia-need.ts reads a
 *   later change as "open again"), and tells the privacy contact of each organism the app is shared
 *   with, when that organism asked to hear.
 *
 *   No import of docs-ops.ts: that file imports this one. A refusal is returned, and the caller
 *   raises it in its own error type.
 *
 *   balancingTestStep() is the sentence a publish, a data map write or a register write adds to its
 *   answer when the app needs a test and has no approved one. Null for every other app, so a demo
 *   hears nothing.
 * @structure LiaScope · LiaRefusal · liaDigest() · liaUnfinished() · liaIncomplete() · prepareLiasWrite() · prepareTrialWrite() ·
 *   prepareContactWrite() · liasForRead() · trialForRead() · approveLiaAs() · BalancingTestStep · balancingTestStepOf() · balancingTestStep()
 * @usage const p = await prepareLiasWrite(deps, caller, scope, doc); if (!p.ok) throw new ComplianceDocError(p.status, p.code, p.message);
 * @version-history
 *   v1.3.0 — 2026-12-24 — Security review portion 52. A write: the owner's choice follows the register
 *     and a test they approve themselves is removed by them alone (F-e8d4c706b2), and who prepared the
 *     content is recorded (F-4ea32d1a7a). An approval: refused when the test changed between the check
 *     and the write (F-275ec2aeaf), stores the facts of its moment (F-09aca2a0cb) and what the register
 *     said (F-df6df630bc), and tells only organisms the owner belongs to, once per outcome
 *     (F-56f93b1dca). A read answers each test's digest (F-21a5d03c9a).
 *   v1.2.0 — 2026-12-17 — The node's own balancing tests (LiaScope): prepareLiasWrite and approveLiaAs
 *     read a node register's reading (lia-need.ts nodeLiaReading); a node test never carries
 *     `ownerApproves`, records no reach and tells no organism; liasForRead takes either reading.
 *   v1.1.0 — 2026-11-14 — The operator's setting compliance.balancing_test: off refuses every write and
 *     approval (liaOff), and only required makes a publish or a map or register write say a test is
 *     due. An approval records its kind (person, agent, app); only the owner in person sets or clears
 *     `ownerApproves` (Jouni, 2026-11-14).
 *   v1.0.0 — 2026-11-13 — Initial.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { LIA_QUESTION_IDS } from '../../data/compliance-lia.js';
import { stableStringify } from '../../utils/stable-json.js';
import { logger } from '../../utils/logger.js';
import { notify } from '../notify.js';
import { actsForSomeone, type OperatorCaller } from '../operator/principal.js';
import { patchDocItem, readDoc, type ComplianceScope } from '../compliance-record/docs.js';
import { DOC_SCHEMAS, type ComplianceDocs, type ComplianceRegister } from '../compliance-record/docs-schemas.js';
import { factAnswers, liaFacts, nodeLiaFacts } from './internal/lia-draft.js';
import {
  appLiaReading, isNodeReading, liaStanding, nodeLiaReading, registerDigest, trialState,
  type AppLiaReading, type LiaReading, type LiaStanding, type TrialState,
} from './lia-need.js';
import { TRIAL_DEFAULT_DAYS, TRIAL_MAX_DAYS, type ComplianceLia, type ComplianceLiaFacts, type ComplianceTrial } from '../compliance-record/lia-schemas.js';

type Deps = { storage: Storage; config: AimeatConfig };
type AppScope = Extract<ComplianceScope, { kind: 'app' }>;
/** Where a balancing test is kept: an app, or the node for its own registers. */
export type LiaScope = AppScope | Extract<ComplianceScope, { kind: 'node' }>;

/** The reading of the scope a test is kept in. */
const readingOf = (deps: Deps, scope: LiaScope, now?: number): Promise<LiaReading> =>
  scope.kind === 'node' ? nodeLiaReading(deps) : appLiaReading(deps, scope, now === undefined ? {} : { now });

export type LiaRefusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): LiaRefusal => ({ ok: false, status, code, message });

export const LIA_CHANGED = refuse(409, 'LIA_CHANGED', 'The balancing test changed after it was read for this approval, so it was not approved. Read it as it is now, then approve it or ask again.');

const DAY = 86_400_000;
export const LIA_REVIEW_MONTHS = 12;

/** What a person approves: everything but the node's stamps and the approval itself. */
const contentOf = (l: ComplianceLia) => ({
  registerId: l.registerId, language: l.language ?? null, facts: l.facts ?? null,
  answers: l.answers ?? {}, notes: l.notes ?? {}, outcome: l.outcome ?? null,
});

/** The digest an approval request binds, so the owner approves the content that was there when it was asked. */
export function liaDigest(l: ComplianceLia): string {
  return createHash('sha256').update(stableStringify(contentOf(l))).digest('hex');
}

/** What a caller can change: the answers, the notes, the outcome, the language and which register it is about. */
const editable = (l: ComplianceLia) => stableStringify({
  registerId: l.registerId, language: l.language ?? null, answers: l.answers ?? {},
  notes: Object.fromEntries(Object.entries(l.notes ?? {}).filter(([, v]) => v.trim())), outcome: l.outcome ?? null,
});

/** What keeps a test from being approved: the unanswered questions and a missing outcome. Empty when it is complete. */
export function liaUnfinished(l: ComplianceLia): { unanswered: string[]; outcome: boolean; summary: boolean } {
  return {
    unanswered: LIA_QUESTION_IDS.filter(q => !l.answers?.[q]),
    outcome: !l.outcome?.result,
    summary: !l.outcome?.summary?.trim(),
  };
}

/** The refusal for a test that is not complete, naming what is open. Null when it is complete. */
export function liaIncomplete(l: ComplianceLia): LiaRefusal | null {
  const open = liaUnfinished(l);
  if (!open.unanswered.length && !open.outcome && !open.summary) return null;
  return refuse(409, 'LIA_INCOMPLETE', 'The balancing test is not complete, so it cannot be approved: '
    + [
      open.unanswered.length ? `${open.unanswered.length === 1 ? 'one question is' : `${open.unanswered.length} questions are`} unanswered (${open.unanswered.join(', ')})` : '',
      open.outcome ? 'the outcome says neither "suitable" nor "not-suitable"' : '',
      open.summary ? 'the outcome has no summary' : '',
    ].filter(Boolean).join('; ') + '.');
}

/**
 * The refusal of a write on a server whose operator switched the balancing test off
 * (AIMEAT_COMPLIANCE_BALANCING_TEST, config/data-access.ts). Null in the other two modes.
 */
export function liaOff(config: Pick<AimeatConfig, 'balancingTest'>): LiaRefusal | null {
  return config.balancingTest === 'off'
    ? refuse(409, 'BALANCING_TEST_OFF', 'The operator of this server has switched the balancing test off (the setting compliance.balancing_test), so no test is drafted, written or approved here. Tests stored before can still be read.')
    : null;
}

export const SPECIAL_REFUSAL = (title: string) => refuse(409, 'LIA_SPECIAL_CATEGORY',
  `The register "${title}" holds special category data (health, biometric or genetic data, or another special category). Legitimate interests alone do not cover that data: GDPR art. 9(2) names the grounds. `
  + 'No balancing test is written for it. Choose the ground in the register (specialBasis, and the legal basis that goes with it), and write the impact assessment (part "dpias").');

/**
 * The tests a write stores: each a draft with fresh facts and marked sources, an unchanged approved one
 * as it was. A test of the node's own register reads its facts from that register, and never carries
 * `ownerApproves`: the node has no owner to keep the approval, only its operator.
 */
export async function prepareLiasWrite(
  deps: Deps, caller: OperatorCaller, scope: LiaScope, doc: ComplianceDocs['lias'],
): Promise<{ ok: true; doc: ComplianceDocs['lias'] } | LiaRefusal> {
  const off = liaOff(deps.config);
  if (off) return off;
  const reading = await readingOf(deps, scope);
  const node = isNodeReading(reading);
  const who = actsForSomeone(caller) ? 'ai' as const : 'human' as const;
  const seen = new Set<string>();
  const items: ComplianceLia[] = [];
  for (const inc of doc.items) {
    const reg = reading.registers.find(r => r.id === inc.registerId);
    if (!reg) {
      return refuse(400, 'INVALID_INPUT', node
        ? `registerId "${inc.registerId}" names no register of the node. Read part "registers" with scope "node" for its ids.`
        : `registerId "${inc.registerId}" names no register of this app. Read part "registers" for its ids.`);
    }
    if (seen.has(reg.id)) return refuse(400, 'INVALID_INPUT', `Two tests name the register "${reg.id}". A register has one balancing test.`);
    seen.add(reg.id);
    const need = reading.needs.find(n => n.register.id === reg.id);
    if (!need) {
      return refuse(409, 'LIA_NOT_APPLICABLE', `The register "${reg.title}" does not name legitimate interests as its legal basis, so it has no balancing test. The basis is set in the register (part "registers", legalBasis).`);
    }
    if (need.need === 'not-allowed') return SPECIAL_REFUSAL(reg.title);
    // A register has one test, so a test sent under another id is that register's test written again.
    const prev = reading.lias.find(s => s.id === inc.id) ?? reading.lias.find(s => s.registerId === reg.id);
    // The owner's choice to approve this test themselves: only they set or clear it, and only by sending
    // the field. A write by an agent or an app, or one that leaves the field out, keeps what was stored
    // for the register, whatever id the writer chose.
    const ownerApproves = node ? false : who === 'human' && inc.ownerApproves !== undefined ? inc.ownerApproves
      : reading.lias.some(s => (s.id === inc.id || s.registerId === reg.id) && s.ownerApproves);
    const withChoice = (l: ComplianceLia): ComplianceLia => {
      const next = { ...l };
      if (ownerApproves) next.ownerApproves = true;
      else delete next.ownerApproves;
      return next;
    };
    const same = prev?.id === inc.id && editable(prev) === editable({ ...inc, language: inc.language ?? prev.language });
    if (prev?.status === 'approved' && prev.id === inc.id && editable(prev) === editable(inc)) { items.push(withChoice(prev)); continue; }
    const lang = inc.language ?? prev?.language ?? 'en';
    const facts = factsOf(deps, reading, reg, lang);
    // A draft sent back as it is, about an app that is as it was, stays the entry it is, stamps included.
    if (same && prev.status === 'draft' && prev.facts && !factsChanged(prev.facts, facts).length) { items.push(withChoice(prev)); continue; }
    const evidence = factAnswers(facts);
    const sources: NonNullable<ComplianceLia['answerSources']> = { facts: 'evidence' };
    // What the node read stays "evidence" only while it still reads it.
    const kept = (key: string, holds = true) => (prev?.answerSources?.[key] === 'evidence' && !holds ? undefined : prev?.answerSources?.[key]);
    for (const [q, a] of Object.entries(inc.answers ?? {})) {
      const key = `answers.${q}`;
      sources[key] = (prev?.answers?.[q] === a && kept(key, evidence[q] === a)) || (!prev?.answers?.[q] && evidence[q] === a ? 'evidence' : who);
    }
    const notes = Object.fromEntries(Object.entries(inc.notes ?? {}).filter(([, v]) => v.trim()));
    for (const [k, v] of Object.entries(notes)) {
      const key = `notes.${k}`;
      sources[key] = prev?.notes?.[k] === v && kept(key) ? kept(key)! : who;
    }
    if (inc.outcome) sources.outcome = prev?.outcome && stableStringify(prev.outcome) === stableStringify(inc.outcome) && kept('outcome') ? kept('outcome')! : who;
    items.push(withChoice({
      id: inc.id, registerId: reg.id, status: 'draft', language: lang, facts,
      ...(inc.answers && Object.keys(inc.answers).length ? { answers: inc.answers } : {}),
      ...(Object.keys(notes).length ? { notes } : {}),
      ...(inc.outcome ? { outcome: inc.outcome } : {}),
      answerSources: sources,
      ...(same ? preparedOf(prev) : { preparedBy: caller.sub, preparedAt: new Date().toISOString() }),
      ...(prev?.contactTold ? { contactTold: prev.contactTold } : {}),
    }));
  }
  // A test whose owner approves it themselves is removed by them alone: left out of a write by an agent
  // or an app it stays, or the choice would go with it. The answer names it (docs-ops.ts kept_tests).
  if (who === 'ai' && !node) {
    for (const stay of reading.lias.filter(s => s.ownerApproves && !seen.has(s.registerId))) {
      if (items.some(i => i.id === stay.id)) {
        return refuse(409, 'LIA_OWNER_APPROVES', `The id "${stay.id}" is a balancing test of the register "${stay.registerId}" that the owner approves themselves, so it stays. Send the new test under another id.`);
      }
      items.push(stay);
    }
  }
  return { ok: true, doc: { items } };
}

/** Who wrote the content of a test: the recorded preparer, or for an older draft the one who last wrote it. */
export function preparedOf(l: ComplianceLia): Pick<ComplianceLia, 'preparedBy' | 'preparedAt'> {
  if (l.preparedBy || l.status !== 'draft') return { ...(l.preparedBy ? { preparedBy: l.preparedBy } : {}), ...(l.preparedAt ? { preparedAt: l.preparedAt } : {}) };
  return { ...(l.updatedBy ? { preparedBy: l.updatedBy } : {}), ...(l.updatedAt ? { preparedAt: l.updatedAt } : {}) };
}

/** What the node reads for the test of one register, now. */
const factsOf = (deps: Deps, reading: LiaReading, reg: ComplianceRegister, lang: 'en' | 'fi' | 'es'): ComplianceLiaFacts =>
  (isNodeReading(reading) ? nodeLiaFacts(deps.config, reg, lang) : liaFacts(deps.config, reading, reg, lang));

/** The facts that differ between two readings, by name; when each was read does not count. */
function factsChanged(before: ComplianceLiaFacts | undefined, now: ComplianceLiaFacts): string[] {
  const was = (before ?? {}) as Record<string, unknown>, is = now as Record<string, unknown>;
  return [...new Set([...Object.keys(was), ...Object.keys(is)])]
    .filter(k => k !== 'readAt' && stableStringify(was[k] ?? null) !== stableStringify(is[k] ?? null));
}

const TrialInput = z.object({
  days: z.number().int().min(1).max(TRIAL_MAX_DAYS).optional(),
  note: z.string().max(500).optional(),
  end: z.literal(true).optional(),
}).strict();

/**
 * The trial mark a write stores. `{ days, note }` starts a trial from now (60 days when no number is
 * given, at most 180); sent again it starts the count again and is counted as a renewal. `{ end: true }`
 * says the app goes into use. The dates are the node's clock, never the caller's.
 */
export async function prepareTrialWrite(
  deps: Deps, scope: AppScope, body: unknown, now = Date.now(),
): Promise<{ ok: true; doc: ComplianceTrial } | LiaRefusal> {
  const off = liaOff(deps.config);
  if (off) return off;
  const parsed = TrialInput.safeParse(body ?? {});
  if (!parsed.success) {
    return refuse(400, 'VALIDATION_ERROR', `That trial mark was not stored: send { "days": 1 to ${TRIAL_MAX_DAYS}, "note": "..." } to start a trial, or { "end": true } when the app goes into use. `
      + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const stored = await readDoc(deps.storage, deps.config.nodeId, 'trial', scope);
  const at = new Date(now).toISOString();
  if (parsed.data.end) {
    if (trialState(stored, now) === 'none') return refuse(409, 'NO_TRIAL', 'This app is not marked as a trial, so there is nothing to end.');
    // The open question to the owner is answered, so its date goes.
    const ended: ComplianceTrial = { ...stored, endedAt: stored.endedAt ?? at };
    delete ended.askedAt;
    return { ok: true, doc: ended };
  }
  const days = parsed.data.days ?? TRIAL_DEFAULT_DAYS;
  return {
    ok: true,
    doc: {
      startedAt: at, expiresAt: new Date(now + days * DAY).toISOString(), days,
      ...(parsed.data.note?.trim() ? { note: parsed.data.note.trim() } : {}),
      renewals: stored.startedAt ? (stored.renewals ?? 0) + 1 : 0,
    },
  };
}

/** An organism's privacy contact: the account named is one of its active members. */
export async function prepareContactWrite(
  deps: Deps, scope: Extract<ComplianceScope, { kind: 'organism' }>, body: unknown,
): Promise<{ ok: true; doc: ComplianceDocs['contact'] } | LiaRefusal> {
  const parsed = DOC_SCHEMAS.contact.safeParse(body ?? {});
  if (!parsed.success) {
    return refuse(400, 'VALIDATION_ERROR', 'That privacy contact was not stored: ' + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  // The two fields a caller sets; the stamp is the node's (docs.ts writeDoc).
  const doc: ComplianceDocs['contact'] = {
    ...(parsed.data.privacyContact ? { privacyContact: parsed.data.privacyContact } : {}),
    ...(parsed.data.notifyApprovedLia !== undefined ? { notifyApprovedLia: parsed.data.notifyApprovedLia } : {}),
  };
  if (doc.privacyContact) {
    const m = await deps.storage.getMembership(scope.organismId, doc.privacyContact);
    if (!m || m.status !== 'active') return refuse(400, 'INVALID_INPUT', `privacyContact "${doc.privacyContact}" is not an active member of this organism. Send a member's account name.`);
  }
  return { ok: true, doc };
}

/**
 * A scope's tests as a read answers them: each with where it stands against the app, or the node's
 * register, as it is now, and with the digest of its content, which an approval may name to say which
 * text was read.
 */
export function liasForRead(reading: LiaReading, now = Date.now()): Array<ComplianceLia & { standing: LiaStanding; digest: string }> {
  return reading.lias.map((l) => {
    const need = reading.needs.find(n => n.register.id === l.registerId);
    const reg = reading.registers.find(r => r.id === l.registerId);
    const register = reg ? { register: registerDigest(reg) } : {};
    const current = isNodeReading(reading)
      ? { domains: need?.domains ?? [], ...register }
      : { reach: reading.reach.reach, domains: need?.domains ?? reading.mapDomains, ...register };
    return { ...l, standing: liaStanding(l, now, current), digest: liaDigest(l) };
  });
}

/** A trial mark as a read answers it. */
export function trialForRead(trial: ComplianceTrial, now = Date.now()): ComplianceTrial & { state: TrialState } {
  return { ...trial, state: trialState(trial, now) };
}

/**
 * The privacy contacts to tell of an approval: of the organism the app's access names, and of each
 * organism a register of it names as a container and the app's owner belongs to. A register's
 * containers are the owner's own words, so an organism they are no member of is not told.
 */
async function contactsOf(deps: Deps, scope: AppScope, reading: AppLiaReading): Promise<Array<{ organismId: string; contact: string }>> {
  const { storage, config } = deps;
  const access = reading.app?.access;
  const shared = typeof access === 'string' && access.startsWith('organism:') ? access.slice('organism:'.length) : null;
  const named = new Set(reading.registers.flatMap(r => (r.containers ?? []).flatMap(c => (c.organism_id ? [c.organism_id] : []))));
  const active = async (organismId: string, name: string) => (await storage.getMembership(organismId, name))?.status === 'active';
  const out: Array<{ organismId: string; contact: string }> = [];
  for (const organismId of new Set([...(shared ? [shared] : []), ...named])) {
    try {
      if (organismId !== shared && !await active(organismId, scope.ownerName)) continue;
      const doc = await readDoc(storage, config.nodeId, 'contact', { kind: 'organism', organismId });
      if (!doc.privacyContact || doc.notifyApprovedLia === false || !await active(organismId, doc.privacyContact)) continue;
      out.push({ organismId, contact: doc.privacyContact });
    } catch (err) {
      logger.warn('compliance: an organism\'s privacy contact could not be read', { organismId, error: String(err) });
    }
  }
  return out;
}

/** A refusal decided while the test is written: the test changed between the check and the write. */
class LiaMeanwhile extends Error {
  constructor(public refusal: LiaRefusal) { super(refusal.message); this.name = 'LiaMeanwhile'; }
}

/**
 * Approve one test as `approvedBy`: the account holder (`kind` person) or one of their agents or apps;
 * for a test of the node's own register, the operator or something acting for them.
 * `digest`, when given, is the content the person was shown: a test changed since is not approved.
 * The caller decides who may approve (lia-ops.ts); this records it. Answers the stored test or why not.
 *
 * The checks count for the test that is stored: one written between them and the approval is refused.
 * The facts are read again, so the approved file prints what the node read then, and `factsChanged`
 * names the ones that differ from the last save.
 */
export async function approveLiaAs(
  deps: Deps, scope: LiaScope, liaId: string,
  by: { approvedBy: string; kind: 'person' | 'agent' | 'app'; requestedBy?: string; digest?: string; reviewMonths?: number; now?: number },
): Promise<{ ok: true; item: ComplianceLia; factsChanged: string[] } | LiaRefusal> {
  const { storage, config } = deps;
  const off = liaOff(config);
  if (off) return off;
  const now = by.now ?? Date.now();
  const reading = await readingOf(deps, scope, now);
  const where = scope.kind === 'node' ? 'of the node' : 'for this app';
  const lia = reading.lias.find(l => l.id === liaId);
  if (!lia) return refuse(404, 'NOT_FOUND', `No balancing test ${liaId} ${where}.`);
  const checked = liaDigest(lia);
  if (by.digest && checked !== by.digest) return LIA_CHANGED;
  const need = reading.needs.find(n => n.register.id === lia.registerId);
  if (!need) return refuse(409, 'LIA_NOT_APPLICABLE', 'The register of this test no longer names legitimate interests as its legal basis.');
  if (need.need === 'not-allowed') return SPECIAL_REFUSAL(need.register.title);
  const incomplete = liaIncomplete(lia);
  if (incomplete) return incomplete;
  const months = Math.min(Math.max(Math.round(by.reviewMonths ?? LIA_REVIEW_MONTHS), 1), 60);
  const review = new Date(now);
  review.setUTCMonth(review.getUTCMonth() + months);
  const reg = reading.registers.find(r => r.id === lia.registerId)!;
  const facts = factsOf(deps, reading, reg, lia.language ?? 'en');
  const evidence = factAnswers(facts);
  // The node's own test is shared with no organism, so nobody's privacy contact is told.
  const contacts = isNodeReading(reading) || scope.kind !== 'app' ? [] : await contactsOf(deps, scope, reading);
  let tell: typeof contacts = [];
  const saved = await patchDocItem(storage, config.nodeId, 'lias', scope, liaId, (item) => {
    const cur = item as unknown as ComplianceLia;
    if (liaDigest(cur) !== checked) throw new LiaMeanwhile(LIA_CHANGED);
    if (cur.ownerApproves && !lia.ownerApproves && by.kind !== 'person') {
      throw new LiaMeanwhile(refuse(409, 'LIA_CHANGED', 'The owner now approves this balancing test themselves, so it was not approved. Send the approval again: it asks them.'));
    }
    // An answer the node read and no longer reads is the approver's own statement now.
    const sources = Object.fromEntries(Object.entries(cur.answerSources ?? {}).map(([k, s]) => {
      const q = k.startsWith('answers.') ? k.slice('answers.'.length) : null;
      return [k, q && s === 'evidence' && evidence[q] !== cur.answers?.[q] ? (by.kind === 'person' ? 'human' : 'ai') : s];
    }));
    const outcome = cur.outcome!.result;
    tell = contacts.filter(c => cur.contactTold?.[c.organismId] !== `${c.contact}:${outcome}`);
    const next: Record<string, unknown> = {
      ...item, ...preparedOf(cur), facts, ...(cur.answerSources ? { answerSources: sources } : {}),
      status: 'approved', approvedBy: by.approvedBy, approvedByKind: by.kind, approvedAt: new Date(now).toISOString(), reviewAt: review.toISOString(),
      // A node test has no reach: only new regulated data in its register opens it again.
      approvedOn: { ...(isNodeReading(reading) ? {} : { reach: reading.reach.reach }), domains: need.domains }, approvedRegister: registerDigest(reg),
      // Recorded before the notices go out, so a second approval of the same outcome sends none.
      ...(tell.length ? { contactTold: { ...cur.contactTold, ...Object.fromEntries(tell.map(c => [c.organismId, `${c.contact}:${outcome}`])) } } : {}),
    };
    // Who asked for this approval; an earlier approval's asker does not carry over.
    if (by.requestedBy) next.requestedBy = by.requestedBy;
    else delete next.requestedBy;
    return next;
  }, d => DOC_SCHEMAS.lias.parse(d), by.approvedBy).catch((err: unknown) => {
    if (err instanceof LiaMeanwhile) return err.refusal;
    throw err;
  });
  if (!saved) return refuse(404, 'NOT_FOUND', `No balancing test ${liaId} ${where}.`);
  if (saved.ok === false) return saved as LiaRefusal;
  const item = saved as unknown as ComplianceLia;
  const done = { ok: true as const, item, factsChanged: factsChanged(lia.facts, facts) };
  if (isNodeReading(reading) || scope.kind !== 'app') return done;

  // The privacy contact of each organism the app is shared with, when that organism asked to hear.
  for (const { organismId, contact } of tell) {
    try {
      const title = reading.app?.manifest?.name || scope.app;
      await notify(storage, `${contact}@${config.nodeId}`, {
        type: 'compliance_lia_approved',
        title: `The balancing test of the app ${title} was approved`,
        body: `${by.approvedBy}${by.kind === 'agent' ? ', an AI agent of the app\'s owner,' : by.kind === 'app' ? ', an app acting for the app\'s owner,' : ''} approved it. The outcome: legitimate interests ${item.outcome?.result === 'suitable' ? 'fit' : 'do not fit'} the processing in the register "${need.register.title}".`,
        link: `/v1/appcat?app=${scope.ownerName}/${scope.app}`,
        i18n: { key: item.outcome?.result === 'suitable' ? 'compliance_lia_approved' : 'compliance_lia_approved_unsuitable', vars: { app: title, by: by.approvedBy, register: need.register.title } },
      });
    } catch (err) {
      logger.warn('compliance: the privacy contact could not be told of an approved balancing test', { organismId, error: String(err) });
    }
  }
  return done;
}

export interface BalancingTestStep {
  state: 'missing' | 'draft' | 'open-again' | 'choose-another-basis';
  registers: string[];
  /** What to tell the person, in one or two sentences. */
  text: string;
  draft?: { tool: string; rest: string };
  url: string;
}

/**
 * What an answer about an app adds when the app needs a balancing test and has no approved one.
 * Null when nothing is asked: no register on legitimate interests, data only its user sees, a trial.
 */
export function balancingTestStepOf(config: AimeatConfig, scope: AppScope, reading: AppLiaReading, now = Date.now()): BalancingTestStep | null {
  // Only a server that requires the test asks for it (AIMEAT_COMPLIANCE_BALANCING_TEST).
  if (config.balancingTest !== 'required') return null;
  const url = `${(config.baseUrl || '').replace(/\/$/, '')}/v1/appcat?app=${scope.ownerName}/${scope.app}`;
  const special = reading.needs.filter(n => n.need === 'not-allowed');
  if (special.length) {
    return {
      state: 'choose-another-basis', registers: special.map(n => n.register.title), url,
      text: `The register ${special.map(n => `"${n.register.title}"`).join(', ')} names legitimate interests for special category data. That basis alone does not cover such data (GDPR art. 9). Choose the ground in the register and write the impact assessment; no balancing test is drafted.`,
    };
  }
  const required = reading.needs.filter(n => n.need === 'required');
  if (!required.length) return null;
  const stored = liasForRead(reading, now);
  const open = required.map(n => ({ n, lia: stored.find(l => l.registerId === n.register.id) }))
    .filter(x => !x.lia || x.lia.standing.state === 'draft' || x.lia.standing.state === 'reopened');
  if (!open.length) return null;
  const state = open.some(x => !x.lia) ? 'missing' : open.some(x => x.lia!.standing.state === 'reopened') ? 'open-again' : 'draft';
  const q = `scope=app&app=${encodeURIComponent(scope.app)}`;
  return {
    state, registers: open.map(x => x.n.register.title), url,
    draft: { tool: `aimeat_compliance_register_read { part: "lia_draft", app: "${scope.app}" }`, rest: `GET /v1/compliance/lia/draft?${q}` },
    text: state === 'missing'
      ? `This app needs a balancing test: others can see its personal data or it holds regulated data, and its register names legitimate interests. A draft is ready, filled from the app's data map and register. Nothing is blocked; the open test shows in the compliance gaps until its owner approves it.`
      : state === 'open-again'
        ? 'The approved balancing test of this app is open again: more people can see the data, or the app holds new regulated data. Its owner reads it and approves it again.'
        : 'The balancing test of this app is a draft. Its owner answers the open questions and approves it.',
  };
}

/** balancingTestStepOf for an app named by its owner and filename. Never throws: an answer is not failed by a hint. */
export async function balancingTestStep(deps: Deps, ownerName: string, app: string): Promise<BalancingTestStep | null> {
  if (deps.config.balancingTest !== 'required') return null;
  try {
    const scope: AppScope = { kind: 'app', ownerName, app };
    return balancingTestStepOf(deps.config, scope, await appLiaReading(deps, scope));
  } catch (err) {
    logger.warn('compliance: the balancing test step could not be read', { ownerName, app, error: String(err) });
    return null;
  }
}
