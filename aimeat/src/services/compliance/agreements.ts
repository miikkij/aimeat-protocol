/**
 * @file src/services/compliance/agreements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the node keeps its data processing agreements and how one is read and changed
 *   (plan doc-mvmr4i2wdk0p, D1.1, D2.3). Who may do it is decided in compliance-agreements-access.ts;
 *   the operations are in compliance-agreements-ops.ts and compliance-agreements-sign.ts.
 *
 *   ONE RECORD PER AGREEMENT, of `system@<node>` as the other compliance documents are, under
 *   `compliance.agreement.<id>`. An agreement with its versions is one thing a person opens on its
 *   own, and several dozen of them in one value would pass the 1024 kB a value may hold. Every change
 *   is a conditional write (record-cas.ts updateRecord), so two writers never lose each other's step.
 *
 *   THE STATE IS DERIVED, NOT STORED. statusOf() reads the versions: the version in force, a newer
 *   one waiting, a notice whose objection period has run out. finalizeNotices() turns such a notice
 *   into the version in force on the next write, and the sweep does the same once an hour.
 * @structure AGREEMENT_PREFIX · agreementKey() · newAgreementId() · readAgreement() · listAgreements() ·
 *   listStoredAgreements() · writeNewAgreement() · AgreementWrite · updateAgreement() · ended() ·
 *   termsOf() · fixTerms() · changedTerms() · sameParty() · asInForce() · viewForAccount() · erasedAccounts() ·
 *   releaseCounterpartyAccount() · historyEntry() · withHistory() · operatorAccountOf() · inForce() ·
 *   newest() · finalizeNotices() · statusOf() · summaryOf()
 * @usage const w = await updateAgreement(storage, nodeId, id, cur => ({ ...cur, ... })); if (w?.changed) …
 * @version-history
 *   2026-12-25 — asSent(): the agreement as the other party last got it (security review, item 52.2).
 *   2026-12-24 — Security review portion 52: updateAgreement refuses a step on an agreement that has
 *     ended and answers whether this call wrote it (F-c400e5f3db, F-709e0d9a1a, F-c0ad584a9a); every
 *     read answers the version in force after an objection period (coherence C8); a notice that reached
 *     nobody starts no period (F-375cfdc746); a sent version keeps the terms it was sent with
 *     (F-e387024963); a long history loses only passing lines (F-bf7213b48c); an erasure clears the
 *     account in the terms and in Annex I of an open version (F-f738d526f4). asInForce() is the agreement
 *     as its version in force has it, and a version that names no account is the current account's only
 *     when it was made with the same company (after the change proof).
 *   2026-11-05 — Moved unchanged from src/services/compliance-agreements.ts to src/services/compliance/agreements.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-10-29 — statusOf and summaryOf read a version signed only in test (`test-signed`): the agreement
 *     reads `test-signed` unless an earlier version is in force, and the operator acts next
 *     (secaudit2026oct26 round 8c, syncDocsign:test-anchor-wallet-signature-as-advanced).
 *   2026-10-27 — releaseCounterpartyAccount: the account erasure takes the erased account off the
 *     agreements that name it as the counterparty's (secaudit2026oct26,
 *     compliance-agreements:counterparty-bound-by-reusable-account-name).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D1.1, D2.3).
 */
import { randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { emitChange } from '../event-bus.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { AgreementError } from './internal/agreements-error.js';
import { AgreementSchema, HISTORY_MAX, type Agreement, type AgreementParty, type AgreementStatus, type AgreementTerms, type AgreementVersion } from './internal/agreements-schemas.js';

export const AGREEMENT_PREFIX = 'compliance.agreement.';
const ID = /^dpa-[a-z0-9]{6,20}$/;

export const agreementKey = (id: string): string | null => (ID.test(id) ? `${AGREEMENT_PREFIX}${id}` : null);

export function newAgreementId(): string {
  return `dpa-${randomBytes(6).toString('hex')}`;
}

const parse = (v: unknown): Agreement | null => {
  const p = AgreementSchema.safeParse(v);
  if (!p.success && v) {
    logger.warn('agreements: a stored agreement does not read as one; it is left out', {
      id: (v as { id?: unknown }).id, issues: p.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`),
    });
  }
  return p.success ? p.data : null;
};

/**
 * One agreement as it is now: a version whose objection period has ended is the one in force, also
 * before a write has recorded it, so every reader gives the same answer.
 */
export async function readAgreement(storage: Storage, nodeId: string, id: string): Promise<Agreement | null> {
  const key = agreementKey(id);
  if (!key) return null;
  const rec = await storage.getMemory(systemGhiiFor(nodeId), key);
  const a = rec ? parse(rec.value) : null;
  return a ? finalizeNotices(a) : null;
}

/** Every agreement as readAgreement answers one, the last changed first. */
export async function listAgreements(storage: Storage, nodeId: string): Promise<Agreement[]> {
  return (await listStoredAgreements(storage, nodeId)).map(a => finalizeNotices(a));
}

/** The agreements as they are stored: for the hourly pass, which has to know what is not written yet. */
export async function listStoredAgreements(storage: Storage, nodeId: string): Promise<Agreement[]> {
  const owner = systemGhiiFor(nodeId);
  const { items } = await storage.listAllMemory({ ownerPrefix: owner, prefix: AGREEMENT_PREFIX, limit: 2000, excludeVersionRows: true });
  const out: Agreement[] = [];
  for (const r of items) {
    if (r.ownerGaii !== owner || !r.key.startsWith(AGREEMENT_PREFIX)) continue;
    const a = parse(r.value);
    if (a) out.push(a);
  }
  return out.sort((x, y) => y.updatedAt.localeCompare(x.updatedAt));
}

export async function writeNewAgreement(storage: Storage, nodeId: string, a: Agreement): Promise<Agreement> {
  const key = agreementKey(a.id);
  if (!key) throw new Error('bad agreement id');
  // Refuse before the write: a record that would not read back is never stored.
  const checked = AgreementSchema.parse(a);
  const out = await updateRecord(storage, systemGhiiFor(nodeId), key, v => (v ? parse(v) : null),
    cur => { if (cur) throw new Error(`agreement ${a.id} exists`); return checked; },
    { tag: 'compliance', tags: ['compliance', 'agreement'], visibility: 'private' });
  emitChange('compliance');
  return out as Agreement;
}

/** What one updateAgreement call did. */
export interface AgreementWrite {
  /** The agreement as it is after the call, whoever wrote it. */
  agreement: Agreement;
  /** This call wrote it. A step is told to the parties only by the call that made it. */
  changed: boolean;
  /**
   * The agreement as it came into force, when this write is the one that recorded the end of an
   * objection period: the caller tells the parties (agreements-sign.ts tellLapsed).
   */
  lapsed: Agreement | null;
}

/**
 * Change one agreement on its version. `fn` gets the stored agreement with any lapsed notice already
 * turned into the version in force; returning UNCHANGED writes nothing, and throwing refuses the step.
 *
 * AN AGREEMENT THAT HAS ENDED TAKES NO STEP: 409 ENDED, asked here so that no step can leave it out.
 * `afterEnd` is for what is still recorded then: the deletion, a breach of the data it held, an
 * erased account, and a read of the signing request, which decides on its own.
 */
export async function updateAgreement(
  storage: Storage, nodeId: string, id: string, fn: (cur: Agreement) => Agreement | typeof UNCHANGED, opts: { afterEnd?: boolean } = {},
): Promise<AgreementWrite | null> {
  const key = agreementKey(id);
  if (!key) return null;
  let missing = false;
  let changed = false;
  let lapsed: Agreement | null = null;
  const out = await updateRecord(storage, systemGhiiFor(nodeId), key, v => (v ? parse(v) : null), cur => {
    missing = !cur;
    changed = false;
    lapsed = null;
    if (!cur) return UNCHANGED;
    if (cur.endedAt && !opts.afterEnd) throw ended();
    const due = finalizeNotices(cur);
    const next = fn(due);
    if (next === UNCHANGED) return UNCHANGED;
    changed = true;
    if (due !== cur) lapsed = due;
    return AgreementSchema.parse({ ...next, updatedAt: new Date().toISOString() });
  }, { tag: 'compliance', tags: ['compliance', 'agreement'], visibility: 'private' });
  if (missing) return null;
  if (changed) emitChange('compliance');
  return { agreement: finalizeNotices(out as Agreement), changed, lapsed };
}

/** The refusal of a step on an agreement that has ended. */
export const ended = (): AgreementError => new AgreementError(409, 'ENDED', 'This agreement has ended.');

// ── what a version is signed with ──

/** The language, product, subject and counterparty of a version: its own when it keeps them, else the agreement's. */
export function termsOf(a: Agreement, v: AgreementVersion): AgreementTerms {
  return v.terms ?? {
    language: a.language, product: a.product, subject: a.subject, counterparty: a.counterparty,
    ...(a.counterpartyNamedAt ? { counterpartyNamedAt: a.counterpartyNamedAt } : {}),
  };
}

/**
 * The versions that were sent, each with the terms it was sent with. The agreement's own fields are the
 * newest version's: without this a new draft would change the text of the version in force, and who
 * may read it (security review portion 52, F-e387024963). Called before a draft may change them.
 */
export function fixTerms(a: Agreement): Agreement {
  if (a.versions.every(v => v.status === 'draft' || v.terms)) return a;
  return { ...a, versions: a.versions.map(v => (v.status === 'draft' || v.terms ? v : { ...v, terms: termsOf(a, v) })) };
}

/** The agreement's fields that a version in `v`'s place would change against `prev`; each needs a signature. */
export function changedTerms(a: Agreement, prev: AgreementVersion, v: AgreementVersion): Array<'subject' | 'language' | 'product'> {
  const [p, q] = [termsOf(a, prev), termsOf(a, v)];
  return (['subject', 'language', 'product'] as const).filter(k => p[k] !== q[k]);
}

/** Are these one company? The same name, or the same contact e-mail. */
export function sameParty(x: AgreementParty, y: AgreementParty): boolean {
  const same = (p?: string, q?: string) => !!p?.trim() && p.trim().toLowerCase() === q?.trim().toLowerCase();
  return same(x.name, y.name) || same(x.contactEmail, y.contactEmail);
}

/**
 * The agreement as its version in force has it: that version's counterparty, language, product and
 * subject, and no later version. The agreement's own fields are the newest version's, and a draft may
 * name somebody else. Unchanged when nothing is in force.
 */
export function asInForce(a: Agreement): Agreement {
  const v = inForce(a);
  return v ? asOf(a, v) : a;
}

/** The agreement as the other party last got it: the version in force, else the newest one sent; null when none was. */
export function asSent(a: Agreement): Agreement | null {
  const v = inForce(a) ?? a.versions.filter(x => x.status !== 'draft').at(-1);
  return v ? asOf(a, v) : null;
}

/** The agreement with version `v` as its newest, and that version's own fields. */
function asOf(a: Agreement, v: AgreementVersion): Agreement {
  const t = termsOf(a, v);
  return {
    ...a, language: t.language, product: t.product, subject: t.subject, counterpartyNamedAt: t.counterpartyNamedAt,
    counterparty: { ...t.counterparty, ...(v.noticeEmail ? { contactEmail: v.noticeEmail } : {}) },
    versions: a.versions.slice(0, a.versions.indexOf(v) + 1),
  };
}

/**
 * The agreement as the counterparty account `ghii` may see it, or null: the versions made with that
 * account, with the fields and the history of their time. An agreement whose versions name one account
 * is answered whole. A version that names no account belongs to the account the agreement names now
 * when it was made with the same company, else to nobody's account.
 */
export function viewForAccount(a: Agreement, ghii: string): Agreement | null {
  const accountOf = (v: AgreementVersion) => {
    const party = termsOf(a, v).counterparty;
    return party.account ?? (sameParty(party, a.counterparty) ? a.counterparty.account : undefined);
  };
  const mine = a.versions.filter(v => accountOf(v) === ghii);
  if (!mine.length) return null;
  if (mine.length === a.versions.length) return a;
  const first = mine[0]!;
  const last = mine[mine.length - 1]!;
  const t = termsOf(a, last);
  const from = first.n === a.versions[0]!.n ? null : termsOf(a, first).counterpartyNamedAt ?? first.createdAt;
  const after = a.versions.find(v => v.n > last.n);
  const until = after ? termsOf(a, after).counterpartyNamedAt ?? after.createdAt : null;
  return {
    ...a, language: t.language, product: t.product, subject: t.subject,
    counterparty: { ...t.counterparty, account: ghii }, counterpartyNamedAt: t.counterpartyNamedAt ?? a.counterpartyNamedAt,
    versions: mine, history: a.history.filter(h => (!from || h.at >= from) && (!until || h.at < until)),
  };
}

const counterpartySide = (a: Agreement): 'controller' | 'processor' => (a.ourRole === 'processor' ? 'controller' : 'processor');

/** Annex I without the counterparty's account. */
function withoutAnnexAccount(a: Agreement, v: AgreementVersion): AgreementVersion {
  const side = counterpartySide(a);
  return { ...v, annexes: { ...v.annexes, I: { ...v.annexes.I, [side]: { ...v.annexes.I[side], account: undefined } } } };
}

/** The accounts an erasure took off this agreement. Their names are free, so a later holder is somebody else. */
export function erasedAccounts(a: Agreement): Set<string> {
  const out = new Set<string>();
  for (const h of a.history) {
    const m = h.event === ACCOUNT_ERASED ? /^The account (\S+) was erased;/.exec(h.detail ?? '') : null;
    if (m && m[1] !== a.counterparty.account) out.add(m[1]!);
  }
  return out;
}

const ACCOUNT_ERASED = 'counterparty-account-erased';

/**
 * The account erasure of `ghii`: every agreement that names it as the counterparty's account keeps
 * the party (the operator's legal record) without the account, with a history line. The name is
 * released for reuse, and the next holder is not the counterparty (services/owner/internal/name-bound-grants-erasure.ts).
 * Every place that gives a right by the account name lets go of it: the agreement's own field, the terms
 * a sent version keeps, and Annex I of a version that is not signed yet, whose account signs for the
 * party (security review portion 52, F-f738d526f4). Annex I of a signed version stays as it was signed.
 * Answers how many agreements changed.
 */
export async function releaseCounterpartyAccount(storage: Storage, nodeId: string, ghii: string): Promise<number> {
  const open = (v: AgreementVersion) => v.status === 'draft' || v.status === 'sent' || v.status === 'review';
  const inAnnex = (a: Agreement, v: AgreementVersion) => open(v) && v.annexes.I[counterpartySide(a)].account === ghii;
  const names = (a: Agreement) => a.counterparty.account === ghii
    || a.versions.some(v => v.terms?.counterparty.account === ghii || inAnnex(a, v));
  let n = 0;
  for (const a of await listStoredAgreements(storage, nodeId)) {
    if (!names(a)) continue;
    const saved = await updateAgreement(storage, nodeId, a.id, cur => {
      if (!names(cur)) return UNCHANGED;
      return {
        ...cur,
        ...(cur.counterparty.account === ghii ? { counterparty: { ...cur.counterparty, account: undefined }, counterpartyNamedAt: undefined } : {}),
        versions: cur.versions.map(v => {
          const x = inAnnex(cur, v) ? withoutAnnexAccount(cur, v) : v;
          return x.terms?.counterparty.account === ghii
            ? { ...x, terms: { ...x.terms, counterparty: { ...x.terms.counterparty, account: undefined }, counterpartyNamedAt: undefined } } : x;
        }),
        history: withHistory(cur, historyEntry('system', ACCOUNT_ERASED, `The account ${ghii} was erased; the agreement keeps the party without it.`)),
      };
    }, { afterEnd: true });
    if (saved?.changed) n++;
  }
  return n;
}

export function historyEntry(by: string, event: string, detail?: string, ref?: string): AgreementHistoryLine {
  return { at: new Date().toISOString(), by, event, ...(detail ? { detail: detail.slice(0, 600) } : {}), ...(ref ? { ref: ref.slice(0, 200) } : {}) };
}

type AgreementHistoryLine = Agreement['history'][number];

/** Lines that may leave a long history: work on a draft, a copy that came in, a reminder. */
const PASSING = new Set(['edited', 'copy-received', 'reminder', 'notice-reminder']);
/** Above this many lines the oldest passing ones leave. */
const HISTORY_LONG = 500;

/**
 * The history with `lines` added. Who made, sent, signed, objected to and ended the agreement is the
 * legal record, so when the history grows long only PASSING lines leave it, the oldest first
 * (security review portion 52, F-bf7213b48c).
 */
export function withHistory(a: Agreement, ...lines: AgreementHistoryLine[]): AgreementHistoryLine[] {
  const all = [...a.history, ...lines];
  let over = all.length - HISTORY_LONG;
  if (over <= 0) return all;
  const kept = all.filter(h => !(over > 0 && PASSING.has(h.event) && over--));
  return kept.length <= HISTORY_MAX ? kept : [kept[0]!, ...kept.slice(1 - HISTORY_MAX)];
}

/** The account that made the agreement, which signs for the operator's side and gets its notices. */
export function operatorAccountOf(a: Agreement): string | null {
  return a.operatorAccount ?? a.history.find(h => h.event === 'created')?.by ?? null;
}

/** The version in force: the newest signed one. */
export function inForce(a: Agreement): AgreementVersion | null {
  for (let i = a.versions.length - 1; i >= 0; i--) if (a.versions[i]!.status === 'signed') return a.versions[i]!;
  return null;
}

export function newest(a: Agreement): AgreementVersion {
  return a.versions[a.versions.length - 1]!;
}

/**
 * A notice whose objection period ended with no objection makes its version the one in force, and
 * the one before it superseded. A notice that reached nobody has started no period, and an agreement
 * that has ended takes no new version. Pure: the caller writes the result.
 */
export function finalizeNotices(a: Agreement, now = Date.now()): Agreement {
  const v = newest(a);
  if (a.endedAt || v.status !== 'sent' || !v.notice || v.notice.objectedAt || v.notice.delivered === false || Date.parse(v.notice.objectionUntil) > now) return a;
  const at = v.notice.objectionUntil;
  const versions = a.versions.map(x => {
    if (x.n === v.n) return { ...x, status: 'signed' as const, signedAt: at, effectiveFrom: at };
    return x.status === 'signed' ? { ...x, status: 'superseded' as const } : x;
  });
  return { ...a, versions, history: withHistory(a, historyEntry('system', 'notice-lapsed', `Version ${v.n} is in force: no objection by ${at}.`)) };
}

/** The agreement's state as one word, the one the processor list, fleet and the page read. */
export function statusOf(a: Agreement, now = Date.now()): AgreementStatus {
  if (a.endedAt) return 'ended';
  const v = newest(finalizeNotices(a, now));
  if (inForce(a) && (v.status === 'signed' || v.status === 'superseded' || (v.status === 'sent' && v.notice))) return 'signed';
  // A version signed only in test leaves the version in force before it in force (round 8c).
  if (inForce(a) && (v.status === 'draft' || v.status === 'test-signed')) return 'signed';
  return v.status === 'superseded' ? 'expired' : v.status;
}

/** A short view of an agreement for a list, the processor slot and fleet. */
export function summaryOf(a: Agreement): Record<string, unknown> {
  const f = inForce(a);
  const v = newest(a);
  return {
    id: a.id, status: statusOf(a), product: a.product, language: a.language, subject: a.subject,
    counterparty: { name: a.counterparty.name, account: a.counterparty.account ?? null, businessId: a.counterparty.businessId ?? null },
    external_ref: a.externalRef ?? null,
    version_in_force: f?.n ?? null, signed_at: f?.signedAt ?? null, effective_from: f?.effectiveFrom ?? null,
    newest_version: v.n, newest_status: v.status,
    waiting: v.status === 'review' || v.status === 'draft' || v.status === 'test-signed' ? 'operator' : v.status === 'sent' && !v.notice ? 'counterparty' : null,
    notice: v.notice ?? null, ended_at: a.endedAt ?? null, deletion: a.deletion ?? null, updated_at: a.updatedAt,
  };
}
