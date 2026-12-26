/**
 * @file src/services/compliance/internal/agreements-counterparty.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the other party of a data processing agreement reads of it: the versions that were
 *   sent to it, the state, what it did itself and the dates.
 *
 *   ALLOW LISTS. Every field the counterparty reads is named here, so a field added to the record later
 *   stays with the node until somebody lists it. What stays with the node, by name:
 *   - the agreement: registerId, externalRef, operatorAccount, counterpartyNamedAt, createdAt (a draft's
 *     time), endReason (written for the node's own record, never sent);
 *   - a version: the draft itself, sources, terms, noticeEmail (it is the contact e-mail shown), sending,
 *     pdfKey, createdAt, createdBy, remindersSent; in its annexes the node's own account, the id of a
 *     sub-processor in the node's list and who wrote a measure;
 *   - a signature: who uploaded and confirmed a copy, and where it is stored;
 *   - a returned copy: where it is stored, who checked it and who decided, and the notes of the check,
 *     which are written for the person who decides. The outcome of each check is told to whoever sent it;
 *   - the history: the work on a draft, delivery records, a breach that did not touch the data, and in a
 *     breach notice the id in the node's own list and the note on the agreed hours.
 * @structure sentTo(a, ghii) · counterpartyAnswer(a, ghii) · counterpartySummary(a, ghii) · reviewFor(review, ghii)
 * @usage const own = sentTo(agreement, 'alice@node'); if (own) res.json(counterpartyAnswer(own, 'alice@node'));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, item 52.2).
 */
import { newest, statusOf, summaryOf, termsOf, viewForAccount } from '../agreements.js';
import type { Agreement, AgreementParty, AgreementReview, AgreementSignature, AgreementVersion } from './agreements-schemas.js';

function pick<T extends object, K extends keyof T>(from: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter(k => from[k] !== undefined).map(k => [k, from[k]])) as Pick<T, K>;
}

/** The account behind an identity: an agent's is its person's. */
const accountOf = (identity: string): string => identity.slice(identity.indexOf('#') + 1);

/**
 * The agreement as far as it was sent to the counterparty account `ghii`, or null when nothing was: the
 * versions made with that account (viewForAccount) that are no drafts, with the terms of the last of them.
 */
export function sentTo(a: Agreement, ghii: string): Agreement | null {
  const own = viewForAccount(a, ghii);
  const versions = own?.versions.filter(v => v.status !== 'draft') ?? [];
  const last = versions.at(-1);
  if (!own || !last) return null;
  const t = termsOf(own, last);
  return {
    ...own, versions, language: t.language, product: t.product, subject: t.subject,
    counterparty: { ...t.counterparty, account: ghii, ...(last.noticeEmail ? { contactEmail: last.noticeEmail } : {}) },
    counterpartyNamedAt: t.counterpartyNamedAt ?? own.counterpartyNamedAt,
  };
}

const PARTY = [
  'name', 'type', 'businessId', 'address', 'country', 'contactName', 'contactRole', 'contactEmail', 'signerName', 'signerRole', 'dpo',
] as const satisfies ReadonlyArray<keyof AgreementParty>;

const party = (p: AgreementParty, own: boolean) => ({ ...pick(p, PARTY), ...(own && p.account ? { account: p.account } : {}) });

const EVIDENCE = new Set(['docsign', 'method', 'test', 'trust', 'sha256']);

const signature = (s: AgreementSignature) => ({
  ...pick(s, ['party', 'method', 'level', 'signer', 'at']),
  ...(s.evidence ? { evidence: Object.fromEntries(Object.entries(s.evidence).filter(([k]) => EVIDENCE.has(k))) } : {}),
});

/** A returned copy: what came, when and the decision; whoever sent it also reads how each check went. */
export function reviewFor(r: AgreementReview, ghii: string): Record<string, unknown> {
  return {
    ...pick(r, ['kind', 'sha256', 'uploadedAt', 'party', 'decidedAt', 'decision']),
    ...(r.decision === 'rejected' ? pick(r, ['reason']) : {}),
    ...(accountOf(r.uploadedBy) === ghii ? { verdict: r.verdict, checks: r.checks.map(c => pick(c, ['id', 'ok'])) } : {}),
  };
}

const notice = (n: NonNullable<AgreementVersion['notice']>) => pick(n, ['sentAt', 'objectionUntil', 'objectedAt', 'objection', 'delivered']);

function version(a: Agreement, v: AgreementVersion, ghii: string): Record<string, unknown> {
  const { I, II, III, IV } = v.annexes;
  return {
    ...pick(v, ['n', 'status', 'textHash', 'sccSha256', 'pdfSha256', 'docsignId', 'sentAt', 'signedAt', 'effectiveFrom', 'copiesWaiting']),
    annexes: {
      I: { controller: party(I.controller, a.ourRole === 'processor'), processor: party(I.processor, a.ourRole === 'controller') },
      II: pick(II, ['subjects', 'categories', 'sensitive', 'nature', 'purposes', 'duration', 'subprocessing']),
      III: { measures: III.measures.map(m => pick(m, ['area', 'text'])), assistance: III.assistance },
      IV: { subprocessors: IV.subprocessors.map(s => pick(s, ['name', 'address', 'country', 'contact', 'description'])) },
    },
    options: pick(v.options, ['subprocessorAuthorisation', 'noticeDays', 'breachNoticeHours', 'deletionDays', 'dockingClause']),
    signatures: v.signatures.map(signature),
    ...(v.review ? { review: reviewFor(v.review, ghii) } : {}),
    ...(v.notice ? { notice: notice(v.notice) } : {}),
  };
}

/** What a breach notice said of the breach: the title and when it was discovered. */
const breachDetail = (detail: string): string | undefined => {
  const m = /^(.*); discovered ([0-9TZ:.+-]+?)(?:; later than the agreed \d+ hours)?\.$/s.exec(detail);
  return m ? `${m[1]!.replace(/ \(breach [^)]*\)$/, '')}; discovered ${m[2]}.` : undefined;
};
const whole = (detail: string): string => detail;
const nothing = (): undefined => undefined;

/** The steps the counterparty was part of or told of, each with what of its line it reads. */
const EVENTS: Record<string, (detail: string) => string | undefined> = {
  sent: whole, reminder: nothing, signed: whole, 'copy-received': nothing, 'copy-accepted': whole, 'copy-rejected': whole,
  'in-force': whole, 'test-signed': nothing, notice: whole, 'notice-reminder': nothing, 'notice-lapsed': whole, objection: whole,
  'breach-notice': breachDetail, ended: whole, 'deletion-done': whole,
};

/** The lines of the history the counterparty reads; `by` is itself, `system`, or `operator`. */
function historyFor(a: Agreement, ghii: string): Array<{ at: string; by: string; event: string; detail?: string }> {
  return a.history.filter(h => Object.hasOwn(EVENTS, h.event)).map((h) => {
    const detail = h.detail ? EVENTS[h.event]!(h.detail) : undefined;
    const by = h.by === 'system' || accountOf(h.by) === ghii ? h.by : 'operator';
    return { at: h.at, by, event: h.event, ...(detail ? { detail } : {}) };
  });
}

/** The last time something changed that the counterparty reads: work on a draft moves no date of its. */
function changedAt(a: Agreement, history: Array<{ at: string }>): string {
  const last = newest(a);
  return [last.sentAt, last.signedAt, last.review?.uploadedAt, a.endedAt, a.deletion?.doneAt, ...history.map(h => h.at)]
    .filter((x): x is string => !!x).sort().at(-1) ?? last.createdAt;
}

const deletionFor = (a: Agreement) => (a.deletion ? pick(a.deletion, ['choice', 'dueAt', 'doneAt', 'note']) : null);

/** One line of the counterparty's list. `a` is what sentTo answered. */
export function counterpartySummary(a: Agreement, ghii: string): Record<string, unknown> {
  const n = newest(a).notice;
  const s = summaryOf(a) as Record<'id' | 'status' | 'product' | 'language' | 'subject' | 'counterparty' | 'version_in_force' | 'signed_at'
    | 'effective_from' | 'newest_version' | 'newest_status' | 'waiting' | 'ended_at', unknown>;
  return {
    ...pick(s, ['id', 'status', 'product', 'language', 'subject', 'counterparty', 'version_in_force', 'signed_at', 'effective_from',
      'newest_version', 'newest_status', 'waiting', 'ended_at']),
    notice: n ? notice(n) : null, deletion: deletionFor(a), updated_at: changedAt(a, historyFor(a, ghii)),
  };
}

/** The whole agreement as the counterparty reads it. `a` is what sentTo answered. */
export function counterpartyAnswer(a: Agreement, ghii: string): Record<string, unknown> {
  const history = historyFor(a, ghii);
  const deletion = deletionFor(a);
  return {
    ...pick(a, ['id', 'type', 'template', 'language', 'ourRole', 'product', 'subject', 'endedAt']),
    counterparty: party(a.counterparty, true),
    versions: a.versions.map(v => version(a, v, ghii)),
    ...(deletion ? { deletion } : {}),
    history, updatedAt: changedAt(a, history), status: statusOf(a), summary: counterpartySummary(a, ghii), viewer: 'counterparty',
  };
}
