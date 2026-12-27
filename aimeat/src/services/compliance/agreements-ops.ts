/**
 * @file src/services/compliance/agreements-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operations on data processing agreements (plan doc-mvmr4i2wdk0p, D1–D4), written
 *   once for both doors: the REST routes (routes/compliance-agreements.ts) and the MCP tool
 *   aimeat_compliance_agreement (mcp/compliance-agreements.ts). A door names the caller; the access
 *   check, the validation, the versions and the notices are here. Signing is in
 *   compliance-agreements-sign.ts.
 *
 *   THE LIFE OF A VERSION. draft → sent → (review) → signed → superseded. A draft is edited in place;
 *   sending fixes its text, its hash and its PDF, and from then on it never changes. A change after an
 *   agreement is in force is a new version: when only the measures (Annex III) or the sub-processors
 *   (Annex IV) change and the agreement uses the general authorisation of Clause 7.7(a), it is
 *   announced (`notice`) and takes effect when the objection period ends; anything else is signed again.
 * @structure listOp · mineOp · getOp · createOp · patchOp · newVersionOp · sendOp · noticeOp · objectOp ·
 *   endOp · deletionDoneOp · breachNoticeOp · documentOp · changedParts
 * @usage const out = await createOp(deps, caller, body, { dryRun: true });
 * @version-history
 *   2026-12-25 — The counterparty is answered from an allow list, with the versions sent to it
 *     (agreements-counterparty.ts; security review, item 52.2). The contact e-mail alone may be corrected
 *     at any time before the end, and on a draft without generating its annexes again (item 52.5);
 *     a second correction reaches the versions the first one changed.
 *   2026-12-24 — Security review portion 52. A send and an announcement hold the draft before anything
 *     is stored or told (F-38c65dc645); a breach notice and an announcement count only when they reached
 *     the counterparty, the ids a breach notice left out are named, and a breach that did not touch an
 *     agreement can be recorded (F-b19b13a63e, F-375cfdc746, F-145db9f461, F-d54dd6f725); a repeated step
 *     is not told again (F-c0ad584a9a) and an agreement that has ended takes none, its signing request
 *     closed with it (F-c400e5f3db, F-709e0d9a1a); a change of subject, language, product or account
 *     needs a signature (F-e387024963); the source of a measure is decided from who writes it
 *     (F-394719e198); the PDF is served only while it is the one sent (F-ea2b5edcaa); a released account
 *     signs nothing (F-f738d526f4). After the change proof: a new version builds the sub-processors
 *     again only when the node wrote them, and the contact e-mail of a sent version may be corrected
 *     while a notice is recorded as not delivered.
 *   2026-11-05 — Moved unchanged from src/services/compliance-agreements-ops.ts to src/services/compliance/agreements-ops.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-10-27 — createOp and patchOp record when the counterparty account was named
 *     (counterpartyNamedAt); patchOp checks a new counterparty account as createOp does; mineOp lists
 *     only agreements whose counterparty is the account that holds the name now (secaudit2026oct26,
 *     compliance-agreements:counterparty-bound-by-reusable-account-name).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D1–D4).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import type { CallerContext } from '../caller-context.js';
import { UNCHANGED } from '../record-cas.js';
import { writeStorageFile } from '../stored-files/write.js';
import { changeRequest, createRequest, documentHash } from '../docsign/records.js';
import { forgetSigned } from '../docsign/public-lookup.js';
import { SCC_2021_915_SHA256 } from '../../data/legal/eu-scc-2021-915.js';
import {
  CreateInputSchema, PatchInputSchema, OptionsSchema,
  type Agreement, type AgreementAnnexes, type AgreementCreateInput, type AgreementPatchInput, type AgreementVersion,
} from './internal/agreements-schemas.js';
import {
  asInForce, changedTerms, ended, fixTerms, historyEntry, inForce, listAgreements, newAgreementId, newest, readAgreement, sameParty, statusOf,
  summaryOf, termsOf, updateAgreement, viewForAccount, withHistory, writeNewAgreement,
} from './agreements.js';
import { AgreementError, agreementAccess, counterpartyHolds, operatorAccess, ownerGhiiOf, releasedAccounts, type AgreementRole } from './agreements-access.js';
import { counterpartyAnswer, counterpartySummary } from './internal/agreements-counterparty.js';
import { generateAnnexes, measuresFromConfig, operatorParty, subprocessorsFor } from './internal/agreements-generate.js';
import { canonicalText, renderAgreementPdf, textHashOf } from './internal/agreements-render.js';
import { howReached, reached, tellAgreement, type Told } from './internal/agreements-notify.js';
import { storedPdf, syncDocsign, tellLapsed } from './agreements-sign.js';
import { readDoc } from '../compliance-record/docs.js';
import { derivedProcessors, processorsView } from './derived.js';

export type Deps = { storage: Storage; config: AimeatConfig };

const invalid = (what: string, issues: Array<{ path: PropertyKey[]; message: string }>): AgreementError =>
  new AgreementError(400, 'VALIDATION_ERROR', `${what}: ${issues.map(i => `${i.path.map(String).join('.')}: ${i.message}`).join('; ')}`);

async function load(deps: Deps, id: string): Promise<Agreement> {
  const a = await readAgreement(deps.storage, deps.config.nodeId, id);
  if (!a) throw new AgreementError(404, 'NOT_FOUND', 'No such agreement, or it is not one of yours.');
  return a;
}

/** The agreement is gone between the read and the write. */
const notFound = (): AgreementError => new AgreementError(404, 'NOT_FOUND', 'No such agreement.');

/** JSON with object keys sorted, so two values compare equal whatever order a database gave the keys in. A field set to undefined is a field left out. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/**
 * Which parts of version `b` differ from `a`, the one before it: I, II, III, IV and the options. A party
 * whose account was erased and left Annex I is the same party: the account is not in the text.
 */
export function changedParts(a: AgreementVersion, b: AgreementVersion): Set<'I' | 'II' | 'III' | 'IV' | 'options'> {
  const out = new Set<'I' | 'II' | 'III' | 'IV' | 'options'>();
  const before = {
    ...a.annexes,
    I: Object.fromEntries((['controller', 'processor'] as const).map(side => [side, b.annexes.I[side].account ? a.annexes.I[side] : { ...a.annexes.I[side], account: undefined }])),
  };
  for (const k of ['I', 'II', 'III', 'IV'] as const) if (stable(before[k]) !== stable(b.annexes[k])) out.add(k);
  if (stable(a.options) !== stable(b.options)) out.add('options');
  return out;
}

/** What draft `v` changes against the version in force: the parts, and the agreement's own fields the text prints. */
const changesOf = (a: Agreement, prev: AgreementVersion, v: AgreementVersion): string[] => [...changedParts(prev, v), ...changedTerms(a, prev, v)];

/** Such a change is announced; every other one is signed. */
const announced = (changed: string[]): boolean => changed.every(c => c === 'III' || c === 'IV');

/**
 * The agreement as its reader sees it: everything, with the state, what waits, and where the newest
 * version is signed in the signing app (passkey or the EU wallet) when the node names that app.
 */
function view(a: Agreement, role: 'operator' | 'counterparty', config?: AimeatConfig): Record<string, unknown> {
  return { ...a, status: statusOf(a), summary: summaryOf(a), viewer: role, sign_link: signLink(a, config) };
}

function signLink(a: Agreement, config?: AimeatConfig): string | null {
  const v = newest(a);
  return config?.docsignAppUrl && v.docsignId && (v.status === 'sent' || v.status === 'review')
    ? `${config.docsignAppUrl}/?request=${encodeURIComponent(v.docsignId)}` : null;
}

/** The agreement as this caller reads it: whoever runs the node all of it, the other party what was sent to it. */
function answerFor(who: AgreementRole, a: Agreement, config?: AimeatConfig): Record<string, unknown> {
  const seen = who.sees(a);
  return who.full ? view(seen, who.role, config) : { ...counterpartyAnswer(seen, who.ownerGhii), sign_link: signLink(seen, config) };
}

/** Who wrote the text a caller sends: what the caller says, else a model when an agent sends it. */
const writerOf = (caller: CallerContext, said: 'human' | 'ai' | undefined): 'human' | 'ai' =>
  said ?? (caller.kind === 'agent' || caller.kind === 'ecosystem' ? 'ai' : 'human');

/**
 * Apply a caller's annex overrides, marking each written part with who wrote it. A measure is `evidence`
 * only when the node reads it about itself: its text is the one `reads` holds, or it was stored as
 * evidence and comes back unchanged. The caller's word for it is not taken (security review portion 52,
 * F-394719e198).
 */
function applyOverrides(
  base: AgreementAnnexes, sources: Record<string, 'evidence' | 'ai' | 'human'>, input: AgreementCreateInput['annexes'], by: 'human' | 'ai',
  reads: Array<{ area: string; text: string }>,
): AgreementAnnexes {
  if (!input) return base;
  const out: AgreementAnnexes = structuredClone(base);
  if (input.II) { out.II = { ...out.II, ...input.II }; for (const k of Object.keys(input.II)) sources[`II.${k}`] = by; }
  if (input.III?.measures) {
    const given = new Set(input.III.measures.map(m => m.area));
    const measures = input.III.measures.map(m => {
      const same = (x: { area: string; text: string }) => x.area === m.area && x.text.trim() === m.text.trim();
      const kept = base.III.measures.find(same)?.source;
      return { ...m, source: kept ?? (reads.some(same) ? 'evidence' as const : m.source === 'evidence' ? by : m.source ?? by) };
    });
    out.III.measures = [...out.III.measures.filter(m => !given.has(m.area)), ...measures];
    for (const m of measures) sources[`III.${m.area}`] = m.source;
  }
  if (input.III?.assistance !== undefined) { out.III.assistance = input.III.assistance; sources['III.assistance'] = by; }
  if (input.IV?.subprocessors) { out.IV.subprocessors = input.IV.subprocessors; sources.IV = by; }
  return out;
}

// ── reading ──

export async function listOp(deps: Deps, caller: CallerContext): Promise<Record<string, unknown>> {
  await operatorAccess(deps, caller.auth, 'read');
  const all = await Promise.all((await listAgreements(deps.storage, deps.config.nodeId)).map(a => syncDocsign(deps, a)));
  const items = all.map(summaryOf);
  const counts: Record<string, number> = {};
  for (const i of items) counts[i.status as string] = (counts[i.status as string] ?? 0) + 1;
  return { items, total: items.length, counts };
}

export async function mineOp(deps: Deps, caller: CallerContext): Promise<Record<string, unknown>> {
  const me = ownerGhiiOf(caller.auth, deps.config.nodeId);
  const all = await listAgreements(deps.storage, deps.config.nodeId);
  const out = [];
  for (const a of all) {
    const own = me ? viewForAccount(a, me) : null;
    // A later holder of a released name is not the counterparty (counterpartyHolds).
    if (!own || !await counterpartyHolds(deps.storage, own)) continue;
    const who = await agreementAccess(deps, caller.auth, a, 'read').catch((err: unknown) => {
      // Nothing of it was sent to them yet: it is not in their list.
      if (err instanceof AgreementError && err.status === 404) return null;
      throw err;
    });
    if (!who) continue;
    const seen = who.sees(await syncDocsign(deps, a));
    out.push(who.full ? summaryOf(seen) : counterpartySummary(seen, who.ownerGhii));
  }
  return { items: out, total: out.length };
}

export async function getOp(deps: Deps, caller: CallerContext, id: string): Promise<Record<string, unknown>> {
  const a0 = await load(deps, id);
  const who = await agreementAccess(deps, caller.auth, a0, 'read');
  const a = await syncDocsign(deps, a0);
  return answerFor(who, a, deps.config);
}

// ── making and changing ──

export async function createOp(deps: Deps, caller: CallerContext, body: unknown, opts: { dryRun?: boolean } = {}): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const parsed = CreateInputSchema.safeParse(body);
  if (!parsed.success) throw invalid('That agreement was not made', parsed.error.issues);
  const input = parsed.data;
  if (input.counterparty.account && !input.counterparty.account.endsWith(`@${deps.config.nodeId}`)) {
    throw new AgreementError(400, 'INVALID_INPUT', `counterparty.account is an account on this node (name@${deps.config.nodeId}). A party on another node is reached by its e-mail.`);
  }
  if (input.counterparty.account && !await deps.storage.getGHII(input.counterparty.account)) {
    throw new AgreementError(404, 'NOT_FOUND', `No one is registered as ${input.counterparty.account}.`);
  }
  const gen = await generateAnnexes(deps, input);
  const sources = { ...gen.sources };
  const annexes = applyOverrides(gen.annexes, sources, input.annexes, writerOf(caller, input.written_by), measuresFromConfig(deps.config, input.language));
  const now = new Date().toISOString();
  const options = OptionsSchema.parse(input.options ?? {});
  const subject = input.subject ?? (input.language === 'fi'
    ? { place: 'Hostattu AIMEAT-ympäristö', box: 'AIMEAT asiakkaan omalla palvelimella, etäylläpito', managed: 'AIMEAT-ympäristö ja sovitut palvelimet, ylläpito', custom: 'Henkilötietojen käsittely sovitun palvelun tuottamiseksi' }[input.product]
    : { place: 'Hosted AIMEAT environment', box: "AIMEAT on the customer's own server, remote care", managed: 'AIMEAT environment and agreed servers, care', custom: 'Processing of personal data to provide the agreed service' }[input.product]);
  const agreement: Agreement = {
    id: newAgreementId(), type: 'dpa-art28', template: 'eu-scc-2021-915', language: input.language, ourRole: input.ourRole,
    product: input.product, subject, counterparty: input.counterparty,
    ...(input.counterparty.account ? { counterpartyNamedAt: now } : {}), operatorAccount: who.ownerGhii,
    ...(input.registerId ? { registerId: input.registerId } : {}), ...(input.externalRef ? { externalRef: input.externalRef } : {}),
    versions: [{ n: 1, status: 'draft', annexes, sources, options, createdAt: now, createdBy: who.by, signatures: [], remindersSent: [] }],
    history: [historyEntry(who.ownerGhii, 'created', `Version 1 drafted from ${input.registerId ? `register ${input.registerId}` : `the ${input.product} defaults`}.`)],
    createdAt: now, updatedAt: now,
  };
  if (opts.dryRun) return { would_store: agreement, stored: false, missing_measures: gen.missing, note: 'Nothing was stored. Show this to the person, and send it again without dry_run to make the agreement.' };
  const saved = await writeNewAgreement(deps.storage, deps.config.nodeId, agreement);
  return { ...view(saved, 'operator'), stored: true, missing_measures: gen.missing };
}

export async function patchOp(deps: Deps, caller: CallerContext, id: string, body: unknown): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const parsed = PatchInputSchema.safeParse(body);
  if (!parsed.success) throw invalid('That change was not stored', parsed.error.issues);
  const p = parsed.data;
  const cur = await load(deps, id);
  const email = correctedEmail(cur, p);
  if (email && !cur.endedAt) return correctContact(deps, who.ownerGhii, id, p, email);
  // Asked here, before the annexes are generated, and again on the record the change is written to.
  const mustBeOpen = (a: Agreement): void => {
    if (a.endedAt) throw ended();
    if (newest(a).status !== 'draft') throw new AgreementError(409, 'NOT_A_DRAFT', `Version ${newest(a).n} has been sent and does not change. Make a new version (POST /v1/compliance/agreements/${id}/versions).`);
    if (isSending(newest(a))) throw sendingNow(newest(a));
  };
  mustBeOpen(cur);
  // A new counterparty account gets the checks a new agreement's does: an account on this node that
  // someone holds now, so the name cannot be claimed later by whoever registers it.
  const newAccount = p.counterparty?.account;
  if (newAccount && !newAccount.endsWith(`@${deps.config.nodeId}`)) {
    throw new AgreementError(400, 'INVALID_INPUT', `counterparty.account is an account on this node (name@${deps.config.nodeId}). A party on another node is reached by its e-mail.`);
  }
  if (newAccount && !await deps.storage.getGHII(newAccount)) {
    throw new AgreementError(404, 'NOT_FOUND', `No one is registered as ${newAccount}.`);
  }
  const namedAt = new Date().toISOString();
  const regenerate = (p.product && p.product !== cur.product) || (p.language && p.language !== cur.language) || (p.registerId !== undefined && p.registerId !== cur.registerId) || !!p.counterparty;
  const gen = regenerate ? await generateAnnexes(deps, {
    counterparty: p.counterparty ?? cur.counterparty, product: p.product ?? cur.product, language: p.language ?? cur.language,
    ourRole: cur.ourRole, registerId: p.registerId ?? cur.registerId,
  }) : null;
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, stored => {
    mustBeOpen(stored);
    // The versions already sent keep their terms before the agreement's fields change.
    const a = fixTerms(stored);
    const v = newest(a);
    const sources = gen ? { ...gen.sources } : { ...v.sources };
    const annexes = applyOverrides(gen ? gen.annexes : v.annexes, sources, p.annexes, writerOf(caller, p.written_by), measuresFromConfig(deps.config, p.language ?? a.language));
    const options = OptionsSchema.parse({ ...v.options, ...(p.options ?? {}) });
    const next: AgreementVersion = { ...v, annexes, sources, options, sending: undefined };
    return {
      ...a,
      ...(p.counterparty ? { counterparty: p.counterparty, counterpartyNamedAt: p.counterparty.account ? namedAt : undefined } : {}),
      ...(p.product ? { product: p.product } : {}),
      ...(p.language ? { language: p.language } : {}), ...(p.subject ? { subject: p.subject } : {}),
      ...(p.registerId !== undefined ? { registerId: p.registerId } : {}), ...(p.externalRef !== undefined ? { externalRef: p.externalRef } : {}),
      versions: [...a.versions.slice(0, -1), next],
      history: withHistory(a, historyEntry(who.ownerGhii, 'edited', `Version ${v.n} draft changed${gen ? ', annexes generated again' : ''}.`)),
    };
  });
  if (!w) throw notFound();
  return view(w.agreement, 'operator');
}

/**
 * The contact e-mail this change corrects, or null: the change names the counterparty with another
 * `contactEmail` and no other difference. A mail server may take a notice and never deliver it, so the
 * operator may correct the address at any time, not only after a notice recorded as undelivered.
 */
function correctedEmail(a: Agreement, p: AgreementPatchInput): string | null {
  const email = p.counterparty?.contactEmail;
  if (!p.counterparty || !email || email === a.counterparty.contactEmail) return null;
  if (Object.entries(p).some(([k, x]) => x !== undefined && k !== 'counterparty' && k !== 'written_by')) return null;
  const now: Record<string, unknown> = a.counterparty;
  if (Object.entries(p.counterparty).some(([k, x]) => x !== undefined && k !== 'contactEmail' && x !== now[k])) return null;
  return email;
}

/** Was the version made with the agreement's present counterparty: by its terms, or by the address its notices go to since a correction? */
const madeWith = (a: Agreement, v: AgreementVersion): boolean =>
  sameParty(termsOf(a, v).counterparty, a.counterparty) || (!!v.noticeEmail && v.noticeEmail === a.counterparty.contactEmail);

/** The versions, with `email` as the address of notices on each sent one that was made with this counterparty. */
const withNoticeEmail = (a: Agreement, email: string): AgreementVersion[] =>
  a.versions.map(v => (v.status !== 'draft' && madeWith(a, v) ? { ...v, noticeEmail: email } : v));

/** A draft's Annex I with `email` as the counterparty's contact address; the rest of the draft stays as it was written. */
function withAnnexEmail(a: Agreement, v: AgreementVersion, email: string): AgreementVersion {
  const side = a.ourRole === 'processor' ? 'controller' : 'processor';
  return { ...v, annexes: { ...v.annexes, I: { ...v.annexes.I, [side]: { ...v.annexes.I[side], contactEmail: email } } } };
}

/**
 * Correct the contact e-mail of an agreement. On a version that was sent the text, the terms and the
 * signatures stay as they are and only the notices go to the new address; an open draft gets it in
 * Annex I. The history says who changed it.
 */
async function correctContact(deps: Deps, by: string, id: string, p: AgreementPatchInput, email: string): Promise<Record<string, unknown>> {
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, stored => {
    if (isSending(newest(stored))) throw sendingNow(newest(stored));
    if (stored.counterparty.contactEmail === email) return UNCHANGED;
    if (!correctedEmail(stored, p)) throw new AgreementError(409, 'NOT_A_DRAFT', 'The agreement changed meanwhile. Read it again.');
    const a = fixTerms(stored);
    const draft = newest(a).status === 'draft';
    const text = !draft ? 'The text of the agreement is unchanged.'
      : `Annex I of the draft (version ${newest(a).n}) has the new address${a.versions.length > 1 ? '; the versions sent are unchanged' : ''}.`;
    return {
      ...a, counterparty: { ...a.counterparty, contactEmail: email },
      versions: withNoticeEmail(a, email).map(v => (v.status === 'draft' ? withAnnexEmail(a, v, email) : v)),
      history: withHistory(a, historyEntry(by, 'contact-corrected', `Notices go to ${email}${a.counterparty.contactEmail ? ` in place of ${a.counterparty.contactEmail}` : ''}. ${text}`)),
    };
  });
  if (!w) throw notFound();
  await tellLapsed(deps, w);
  return view(w.agreement, 'operator');
}

/** A new draft from the newest version, with what the node reads about itself read again. */
export async function newVersionOp(deps: Deps, caller: CallerContext, id: string): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const cur = await load(deps, id);
  const stored = (await readDoc(deps.storage, deps.config.nodeId, 'processors', { kind: 'node' })).items;
  const processors = processorsView(derivedProcessors(deps.config), stored);
  const released = await releasedAccounts(deps.storage, cur);
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, before => {
    const a = fixTerms(before);
    const v = newest(a);
    if (v.status === 'draft') throw new AgreementError(409, 'DRAFT_OPEN', `Version ${v.n} is still a draft: change it instead.`);
    if (v.status === 'sent' || v.status === 'review') throw new AgreementError(409, 'SIGNING_OPEN', `Version ${v.n} waits for signatures. Wait for it, or end the agreement.`);
    const sources = { ...v.sources };
    const annexes: AgreementAnnexes = structuredClone(v.annexes);
    // An account nobody holds for the party any more signs no later version (agreements-access.ts).
    for (const side of ['controller', 'processor'] as const) {
      const account = annexes.I[side].account;
      if (account && released.has(account)) annexes.I[side].account = undefined;
    }
    if (a.ourRole === 'processor') annexes.I.processor = { ...annexes.I.processor, ...operatorParty(deps.config, a.language) };
    const fresh = measuresFromConfig(deps.config, a.language);
    const keep = annexes.III.measures.filter(m => m.source !== 'evidence');
    annexes.III.measures = [...fresh.filter(f => !keep.some(k => k.area === f.area)).map(m => ({ ...m, source: 'evidence' as const })), ...keep];
    // Only the node's own list is read again: one a person or an agent wrote stays as it was written.
    if (a.ourRole === 'processor' && sources.IV === 'evidence') {
      const manual = annexes.IV.subprocessors.filter(s => !s.processorId);
      annexes.IV.subprocessors = [...subprocessorsFor(a.product, processors, a.language), ...manual];
    }
    const next: AgreementVersion = {
      n: v.n + 1, status: 'draft', annexes, sources, options: v.options, createdAt: new Date().toISOString(), createdBy: who.by, signatures: [], remindersSent: [],
    };
    return { ...a, versions: [...a.versions, next], history: withHistory(a, historyEntry(who.ownerGhii, 'version', `Version ${next.n} drafted from version ${v.n}.`)) };
  });
  if (!w) throw notFound();
  await tellLapsed(deps, w);
  const saved = w.agreement;
  const v = newest(saved);
  const prev = inForce(saved);
  const changed = prev ? changesOf(saved, prev, v) : [];
  return { ...view(saved, 'operator'), changed, can_notice: !!prev && v.options.subprocessorAuthorisation === 'general' && changed.length > 0 && announced(changed) };
}

// ── sending and announcing ──

/** How long a send or an announcement may hold a draft; after it the call that held it has stopped. */
const SENDING_MS = 10 * 60_000;

const isSending = (v: AgreementVersion): boolean => !!v.sending && Date.now() - Date.parse(v.sending.at) < SENDING_MS;
const sendingNow = (v: AgreementVersion): AgreementError =>
  new AgreementError(409, 'SENDING', `Version ${v.n} is being sent now. Read the agreement again in a moment; if the sending stopped, it can be sent again after ${SENDING_MS / 60_000} minutes.`);

const replaceNewest = (a: Agreement, v: AgreementVersion): AgreementVersion[] => [...a.versions.slice(0, -1), v];

interface Claim { token: string; agreement: Agreement; version: AgreementVersion }

/**
 * Hold the newest version for one send, before a file is stored, a signing request made or anybody told:
 * of two calls at once one holds it and the other is refused, and the draft does not change under the
 * call that holds it (security review portion 52, F-38c65dc645). `check` refuses on the very record held.
 */
async function claimNewest(deps: Deps, id: string, check: (a: Agreement, v: AgreementVersion) => void): Promise<Claim> {
  const token = randomUUID();
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, a => {
    const v = newest(a);
    check(a, v);
    if (isSending(v)) throw sendingNow(v);
    return { ...a, versions: replaceNewest(a, { ...v, sending: { id: token, at: new Date().toISOString() } }) };
  });
  if (!w) throw notFound();
  return { token, agreement: w.agreement, version: newest(w.agreement) };
}

/** Write what the call that holds the version did, and let go of it. Refused when another call holds it by now. */
async function writeClaimed(deps: Deps, id: string, token: string, fn: (a: Agreement, v: AgreementVersion) => Agreement, opts: { afterEnd?: boolean } = {}): Promise<Agreement> {
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, a => {
    const v = newest(a);
    if (v.sending?.id !== token) throw sendingNow(v);
    return fn(a, v);
  }, opts);
  if (!w) throw notFound();
  return w.agreement;
}

/** Let go of a version whose send failed. Never throws: the failure itself is what the caller answers. */
async function letGo(deps: Deps, id: string, token: string): Promise<void> {
  try {
    await updateAgreement(deps.storage, deps.config.nodeId, id, a => {
      const v = newest(a);
      return v.sending?.id === token ? { ...a, versions: replaceNewest(a, { ...v, sending: undefined }) } : UNCHANGED;
    }, { afterEnd: true });
  } catch (err) {
    logger.warn('agreements: a draft whose sending failed stays held until its time runs out', { agreement: id, error: String(err) });
  }
}

/** Close a signing request that belongs to no waiting version any more, so nobody signs on it. */
async function closeRequest(deps: Deps, agreementId: string, requestId: string): Promise<void> {
  try {
    const rec = await changeRequest(deps, requestId, r => {
      if (r.state !== 'open') return UNCHANGED;
      return { ...r, state: 'cancelled' as const, cancelledAt: new Date().toISOString() };
    });
    if (rec.state === 'cancelled') await forgetSigned(deps.storage, rec);
  } catch (err) {
    logger.warn('agreements: the signing request could not be closed; a signature on it changes nothing', { agreement: agreementId, request: requestId, error: String(err) });
  }
}

/** Refuse a step that has to reach the counterparty when nothing could. */
function mustReach(a: Agreement, released: Set<string>): void {
  const account = a.counterparty.account;
  if (!a.counterparty.contactEmail && (!account || released.has(account))) {
    throw new AgreementError(400, 'NO_RECIPIENT', 'The counterparty has neither an account on this node nor a contact e-mail, so nothing could reach them. Add counterparty.contactEmail.');
  }
}

/** Fix a draft's text, hash and PDF, and store the PDF in the caller's files. */
async function freeze(deps: Deps, caller: CallerContext, a: Agreement, v: AgreementVersion): Promise<{ v: AgreementVersion; pdf: Buffer; name: string }> {
  const text = canonicalText(a, v);
  const fixed: AgreementVersion = { ...v, textHash: textHashOf(text), sccSha256: SCC_2021_915_SHA256[a.language] };
  const pdf = await renderAgreementPdf(a, fixed);
  const name = `${a.id}-v${v.n}.pdf`;
  const key = `agreements/${name}`;
  const owner = ownerGhiiOf(caller.auth, deps.config.nodeId)!;
  const w = await writeStorageFile(deps, owner, { key, data: pdf, mimeType: 'application/pdf', visibility: 'private', tags: ['agreement'] });
  if (!w.ok) throw new AgreementError(w.status, w.code, `The agreement's PDF could not be stored: ${w.message}`);
  return { v: { ...fixed, pdfKey: `${owner}:${key}`, pdfSha256: documentHash(pdf) }, pdf, name };
}

/** Send the newest draft to be signed by both parties. */
export async function sendOp(deps: Deps, caller: CallerContext, id: string, body: { message?: string } = {}): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const released = await releasedAccounts(deps.storage, await load(deps, id));
  const { token, agreement: cur, version: v } = await claimNewest(deps, id, (a, n) => {
    if (n.status !== 'draft') throw new AgreementError(409, 'NOT_A_DRAFT', `Version ${n.n} has already been sent.`);
    mustReach(a, released);
  });
  let docsignId: string | undefined;
  let frozen: Awaited<ReturnType<typeof freeze>>;
  let saved: Agreement;
  try {
    frozen = await freeze(deps, caller, cur, v);
    // AIMEAT signing (passkey, EUDI wallet) for whoever has an account here; the others sign by PDF or on paper.
    const parties = [frozen.v.annexes.I.processor.account, frozen.v.annexes.I.controller.account, caller.ownerGhii, cur.counterparty.account]
      .filter((x): x is string => !!x && x.endsWith(`@${deps.config.nodeId}`) && !released.has(x));
    if (deps.config.docsignEnabled) try {
      const owner = ownerGhiiOf(caller.auth, deps.config.nodeId)!;
      const rec = await createRequest({ storage: deps.storage, config: deps.config }, caller, {
        title: `${cur.language === 'fi' ? 'Käsittelysopimus' : 'Data processing agreement'} ${cur.id} v${v.n}`,
        message: body.message ?? null,
        document: { sha256: documentHash(frozen.pdf), name: frozen.name, size: frozen.pdf.length, mediaType: 'application/pdf', source: { owner, key: `agreements/${frozen.name}` } },
        parties: [...new Set(parties)],
      });
      docsignId = rec.id;
    } catch (err) {
      logger.warn('agreements: no AIMEAT signing request was made; the PDF and paper paths remain', { agreement: id, error: String(err) });
    }
    const now = new Date().toISOString();
    const sent: AgreementVersion = { ...frozen.v, status: 'sent', sentAt: now, sending: undefined, ...(docsignId ? { docsignId } : {}) };
    saved = await writeClaimed(deps, id, token, a => ({
      ...a, versions: replaceNewest(a, sent),
      history: withHistory(a, historyEntry(who.ownerGhii, 'sent', `Version ${v.n} sent for signature${docsignId ? ` (AIMEAT signing ${docsignId})` : ''}.`)),
    }));
  } catch (err) {
    if (docsignId) await closeRequest(deps, id, docsignId);
    await letGo(deps, id, token);
    throw err;
  }
  const told = await tellAgreement(deps, saved, 'sent', { pdf: { data: frozen.pdf, name: frozen.name } });
  return { ...view(saved, 'operator'), told };
}

/** An announced change whose notice reached nobody, so its period has not started. */
const undelivered = (v: AgreementVersion): boolean => v.status === 'sent' && v.notice?.delivered === false && !v.notice.objectedAt;

/**
 * Announce a change of Annex III or IV under the general authorisation; it takes effect after the period.
 *
 * THE PERIOD RUNS FROM A NOTICE THAT WAS DELIVERED (security review portion 52, F-375cfdc746). When no
 * e-mail and no notice on an account got through, the change waits, the gaps name it, and the same
 * action announces it again with a new period. `delivered_by` says how the operator delivered the
 * notice another way (a letter, a message), which starts the period too.
 */
export async function noticeOp(deps: Deps, caller: CallerContext, id: string, body: { delivered_by?: unknown } = {}): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const by = typeof body.delivered_by === 'string' ? body.delivered_by.trim().slice(0, 300) : '';
  const released = await releasedAccounts(deps.storage, await load(deps, id));
  let changed: string[] = [];
  const { token, agreement: cur, version: v } = await claimNewest(deps, id, (a, n) => {
    if (undelivered(n)) { if (!by) mustReach(a, released); return; }
    const prev = inForce(a);
    if (n.status !== 'draft') throw new AgreementError(409, 'NOT_A_DRAFT', 'Only a new draft version can be announced.');
    if (!prev) throw new AgreementError(409, 'NOT_IN_FORCE', 'Nothing is in force yet: send the agreement for signature instead.');
    if (n.options.subprocessorAuthorisation !== 'general') throw new AgreementError(409, 'SPECIFIC_AUTHORISATION', 'This agreement uses prior specific authorisation (Clause 7.7(a), option 1): send the new version for signature.');
    changed = changesOf(a, prev, n);
    if (!changed.length) throw new AgreementError(409, 'NOTHING_CHANGED', 'The draft is the same as the version in force.');
    if (!announced(changed)) throw new AgreementError(409, 'NEEDS_SIGNATURE', `The draft changes ${changed.join(', ')}; only changes to Annex III and IV are announced. Send it for signature.`);
    if (!by) mustReach(a, released);
  });
  let told: Told;
  try {
    const now = new Date();
    const until = new Date(now.getTime() + v.options.noticeDays * 86_400_000).toISOString();
    const notice = { sentAt: now.toISOString(), objectionUntil: until, delivered: false };
    let pdf: Buffer | null;
    let sent: AgreementVersion;
    if (v.status === 'draft') {
      const frozen = await freeze(deps, caller, cur, v);
      pdf = frozen.pdf;
      sent = { ...frozen.v, status: 'sent', sentAt: now.toISOString(), notice };
    } else {
      pdf = await storedPdf(deps, cur, v);
      sent = { ...v, notice, remindersSent: [] };
    }
    const again = v.status === 'draft' ? '' : ' again';
    const open = await writeClaimed(deps, id, token, a => ({
      ...a, versions: replaceNewest(a, sent),
      history: withHistory(a, historyEntry(who.ownerGhii, 'notice', `Version ${v.n} announced${again}${changed.length ? ` (${changed.join(', ')})` : ''}; in force on ${until} unless objected to.`)),
    }));
    told = await tellAgreement(deps, open, 'notice', pdf ? { pdf: { data: pdf, name: `${open.id}-v${v.n}.pdf` } } : {});
  } catch (err) {
    await letGo(deps, id, token);
    throw err;
  }
  const ok = !!by || reached(told);
  // The counterparty may have objected already, and the agreement may have ended: both stay as they are.
  const saved = await writeClaimed(deps, id, token, (a, n) => ({
    ...a, versions: replaceNewest(a, { ...n, sending: undefined, notice: n.notice ? { ...n.notice, delivered: ok || !!n.notice.objectedAt } : undefined }),
    history: withHistory(a, historyEntry(who.ownerGhii, ok ? 'notice-delivered' : 'notice-undelivered',
      ok ? `The notice of version ${v.n} was delivered${by ? `: ${by}` : ` ${howReached(told)}`}.` : `The notice of version ${v.n} reached nobody, so the objection period has not started.`)),
  }), { afterEnd: true });
  return { ...view(saved, 'operator'), told, delivered: ok };
}

/** The counterparty objects to an announced change, inside its period. */
export async function objectOp(deps: Deps, caller: CallerContext, id: string, body: { reason?: unknown }): Promise<Record<string, unknown>> {
  const cur = await load(deps, id);
  const who = await agreementAccess(deps, caller.auth, cur, 'write');
  if (who.role !== 'counterparty') throw new AgreementError(403, 'NOT_THE_COUNTERPARTY', 'Only the counterparty objects to a change.');
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : '';
  if (!reason) throw new AgreementError(400, 'INVALID_INPUT', 'reason says why, in a sentence or two.');
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, a => {
    const n = newest(a);
    if (!n.notice || newest(who.sees(a)).n !== n.n) throw new AgreementError(409, 'NO_NOTICE', 'No change is announced on this agreement.');
    // An objection on record is answered as it is: it neither changes nor is told again.
    if (n.notice.objectedAt) return UNCHANGED;
    if (Date.parse(n.notice.objectionUntil) <= Date.now()) throw new AgreementError(409, 'PERIOD_ENDED', 'The objection period has ended.');
    if (n.status !== 'sent') throw new AgreementError(409, 'NO_NOTICE', 'No change is announced on this agreement.');
    // Whoever objects has read the notice, however it reached them.
    const next: AgreementVersion = { ...n, notice: { ...n.notice, objectedAt: new Date().toISOString(), objection: reason, delivered: true } };
    return { ...a, versions: replaceNewest(a, next), history: withHistory(a, historyEntry(who.ownerGhii, 'objection', reason)) };
  });
  if (!w) throw notFound();
  const seen = answerFor(who, w.agreement);
  if (!w.changed) return { ...seen, already_objected: true };
  return { ...seen, told: await tellAgreement(deps, w.agreement, 'objection', { reason }) };
}

/** End the agreement; the deletion or return clock starts. */
export async function endOp(deps: Deps, caller: CallerContext, id: string, body: { choice?: unknown; reason?: unknown }): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const choice = body.choice === 'return' ? 'return' : 'delete';
  const now = new Date();
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, a => {
    const days = (inForce(a) ?? newest(a)).options.deletionDays;
    return {
      ...a, endedAt: now.toISOString(), ...(typeof body.reason === 'string' && body.reason.trim() ? { endReason: body.reason.trim().slice(0, 1000) } : {}),
      deletion: { choice, dueAt: new Date(now.getTime() + days * 86_400_000).toISOString() },
      history: withHistory(a, historyEntry(who.ownerGhii, 'ended', `Ended; data to be ${choice === 'return' ? 'returned' : 'deleted'} within ${days} days.`)),
    };
  });
  if (!w) throw notFound();
  await tellLapsed(deps, w);
  const saved = w.agreement;
  const v = newest(saved);
  if (v.docsignId && (v.status === 'sent' || v.status === 'review')) await closeRequest(deps, id, v.docsignId);
  const told = await tellAgreement(deps, saved, 'ended');
  return { ...view(saved, 'operator'), told };
}

/** Record that the data was deleted or returned; the counterparty gets the confirmation. */
export async function deletionDoneOp(deps: Deps, caller: CallerContext, id: string, body: { note?: unknown }): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const cur = await load(deps, id);
  if (!cur.deletion) throw new AgreementError(409, 'NOT_ENDED', 'End the agreement first.');
  const alreadyDeleted = () => new AgreementError(409, 'ALREADY_DONE', 'The deletion is already recorded.');
  if (cur.deletion.doneAt) throw alreadyDeleted();
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : undefined;
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, a => (!a.deletion || a.deletion.doneAt ? UNCHANGED : {
    ...a, deletion: { ...a.deletion, doneAt: new Date().toISOString(), ...(note ? { note } : {}) },
    history: withHistory(a, historyEntry(who.ownerGhii, 'deletion-done', note)),
  }), { afterEnd: true });
  if (!w) throw notFound();
  if (!w.changed) throw alreadyDeleted();
  const told = await tellAgreement(deps, w.agreement, 'deletion-done');
  return { ...view(w.agreement, 'operator'), told };
}

/** Agreements one breach notice handles; the answer names the rest (`not_handled`). */
const BREACH_AGREEMENTS_MAX = 200;

/**
 * Tell the counterparties of a personal data breach, within the agreed hours.
 *
 * SENT MEANS THAT IT REACHED SOMEBODY. The counterparty is told first and the history written after it,
 * as `breach-notice` when an e-mail or a notice on the account got through and as
 * `breach-notice-undelivered` when nothing did, which the gaps do not count as told (security review
 * portion 52, F-b19b13a63e). `not_affected` records that a breach did not touch these agreements'
 * data: nobody is told, and the gaps stop asking for it (F-d54dd6f725).
 */
export async function breachNoticeOp(
  deps: Deps, caller: CallerContext,
  body: { agreements?: unknown; title?: unknown; discovered_at?: unknown; summary?: unknown; breach_id?: unknown; not_affected?: unknown },
): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const all = [...new Set(Array.isArray(body.agreements) ? body.agreements.filter((x): x is string => typeof x === 'string') : [])];
  const notAffected = body.not_affected === true;
  const given = typeof body.breach_id === 'string' ? body.breach_id.slice(0, 120) : '';
  const titleGiven = typeof body.title === 'string' ? body.title.trim().slice(0, 300) : '';
  const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, 4000) : '';
  const discoveredGiven = typeof body.discovered_at === 'string' && !Number.isNaN(Date.parse(body.discovered_at)) ? body.discovered_at : '';
  // The breach in the node's own list: the one named, else the one with this title and time.
  const listed = (await readDoc(deps.storage, deps.config.nodeId, 'breaches', { kind: 'node' })).items
    .find(b => (given ? b.id === given : !!discoveredGiven && b.title === titleGiven && Date.parse(b.discoveredAt) === Date.parse(discoveredGiven)));
  const title = titleGiven || (notAffected ? listed?.title ?? '' : '');
  const discoveredAt = discoveredGiven || (notAffected ? listed?.discoveredAt ?? '' : '');
  if (notAffected && (!all.length || !listed)) throw new AgreementError(400, 'INVALID_INPUT', 'not_affected needs agreements (ids) and breach_id, a breach in the node\'s list.');
  if (!all.length || !title || (!summary && !notAffected) || !discoveredAt) throw new AgreementError(400, 'INVALID_INPUT', 'agreements (ids), title, discovered_at (ISO time) and summary are all needed.');
  const breachRef = given ? ` (breach ${given})` : '';
  const ref = listed?.id ?? (given || undefined);
  const results: Array<Record<string, unknown>> = [];
  const note = (id: string, event: string, detail: string) => updateAgreement(deps.storage, deps.config.nodeId, id, cur => ({
    ...cur, history: withHistory(cur, historyEntry(who.ownerGhii, event, detail, ref)),
  }), { afterEnd: true });
  for (const id of all.slice(0, BREACH_AGREEMENTS_MAX)) {
    const a = await readAgreement(deps.storage, deps.config.nodeId, id);
    if (!a) { results.push({ id, sent: false, reason: 'not found' }); continue; }
    if (notAffected) {
      const w = await note(id, 'breach-not-affecting', `${title}${breachRef}; discovered ${discoveredAt}. The data under this agreement was not affected${summary ? `: ${summary}` : '.'}`);
      if (w) await tellLapsed(deps, w);
      results.push({ id, sent: false, not_affected: true });
      continue;
    }
    const hours = (inForce(a) ?? newest(a)).options.breachNoticeHours;
    const late = Date.now() - Date.parse(discoveredAt) > hours * 3_600_000;
    const party = asInForce(a).counterparty;
    const told = await tellAgreement(deps, a, 'breach', { breach: { title, discoveredAt, summary } });
    const sent = reached(told);
    const w = await note(id, sent ? 'breach-notice' : 'breach-notice-undelivered',
      `${title}${breachRef}; discovered ${discoveredAt}${sent && late ? `; later than the agreed ${hours} hours` : ''}${sent ? '' : '; the notice reached nobody'}.`);
    if (w) await tellLapsed(deps, w);
    results.push({
      id, sent, told, late,
      ...(sent ? {} : { reason: party.contactEmail || party.account
        ? 'No e-mail and no notice on an account got through. Correct counterparty.contactEmail (PATCH of the agreement), or tell them another way and send this again.'
        : 'The agreement has neither a contact e-mail nor an account for the counterparty. Tell them another way.' }),
    });
  }
  const rest = all.slice(BREACH_AGREEMENTS_MAX);
  return { results, not_handled: rest, ...(rest.length ? { note: `One call handles ${BREACH_AGREEMENTS_MAX} agreements. Send the notice again for the ids in not_handled.` } : {}) };
}

/**
 * A version's canonical text or PDF. A draft is rendered on the spot; a sent version is the stored PDF,
 * as long as it is the file that was sent. When it is not, the version's text is printed again, and the
 * name of the file says so.
 */
export async function documentOp(deps: Deps, caller: CallerContext, id: string, q: { version?: unknown; format?: unknown }): Promise<{ data: Buffer | string; mediaType: string; name: string }> {
  const a = await load(deps, id);
  const who = await agreementAccess(deps, caller.auth, a, 'read');
  const own = who.sees(a).versions;
  const n = Number(q.version ?? own[own.length - 1]!.n);
  const v = own.find(x => x.n === n);
  if (!v) throw new AgreementError(404, 'NOT_FOUND', `No version ${String(q.version)}.`);
  if (q.format === 'text' || q.format === 'md') return { data: canonicalText(a, v), mediaType: 'text/markdown; charset=utf-8', name: `${a.id}-v${v.n}.md` };
  const stored = await storedPdf(deps, a, v);
  if (stored) return { data: stored, mediaType: 'application/pdf', name: `${a.id}-v${v.n}.pdf` };
  const suffix = v.status === 'draft' ? '-draft' : v.pdfSha256 ? '-printed-again' : '';
  return { data: await renderAgreementPdf(a, v), mediaType: 'application/pdf', name: `${a.id}-v${v.n}${suffix}.pdf` };
}
