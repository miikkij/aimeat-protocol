/**
 * @file src/services/compliance/agreements-sign.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a data processing agreement gets its signatures (plan doc-mvmr4i2wdk0p, D3), four
 *   ways, each recorded with the level it proves:
 *
 *   1. AIMEAT signing (passkey, key, session) and 2. the EU Digital Identity Wallet: sending a version
 *      makes a docsign request over its PDF for every party with an account here (sendOp).
 *      syncDocsign() reads which of them have signed and records it; a wallet signature is
 *      `qualified` or `advanced` by its certificate, the others `aimeat`.
 *   3. A PDF signed elsewhere (DocuSign or any PAdES signer): signedCopyOp(kind 'pdf') validates it
 *      (docsign/validate.ts: integrity, chain, EU trusted list, revocation), ties it to the version
 *      (the version's own PDF bytes at its start, which an incremental signature keeps, or the version
 *      tag in the file), and compares the certificate names with the signer Annex I names.
 *   4. A scanned paper copy: signedCopyOp(kind 'scan') asks a model to compare it with the version (its
 *      tag on every page, every page there, a signature, a printed name and a date for the signer, no
 *      handwritten changes), once the content's label lets a model read it.
 *
 *   A COPY THAT CAME BACK WAITS FOR A PERSON. Both 3 and 4 leave the version in `review` with the
 *   checks, and confirmOp() is the operator's yes or no. Nothing the model says signs anything.
 *   The version is signed when both the controller and the processor have a signature; the version
 *   in force before it is superseded.
 * @structure docsignLevel · signedLine · signedPdfLevel · acceptedCopyLevel · testSignaturesInForce · completeIfSigned · syncDocsign · recordSignaturesOf ·
 *   tellInForce · tellLapsed · storedPdf · MAX_COPIES_WAITING · signedCopyOp · confirmOp
 * @usage const a = await syncDocsign(deps, agreement);
 * @version-history
 *   2026-12-28 — The read of a scan asks about the model that will check it, and the check is held to the models
 *     the file allows (security review portion 89).
 *   2026-12-26 — The check of a scan names the app that asks, so the owner's AI settings for that app hold
 *     (security review portion 79).
 *   2026-12-25 — The counterparty's own signed copy is answered from an allow list (agreements-counterparty.ts;
 *     security review, item 52.2), and a refusal names the newest version the caller sees.
 *   2026-12-24 — Security review portion 52. An ended agreement takes no signature and no copy
 *     (F-c400e5f3db); only the call that recorded a step tells it (F-c0ad584a9a); the stored PDF is
 *     compared with the hash of the one sent (F-ea2b5edcaa); a returned PDF is tied to the version only by
 *     the version's own bytes and signatures after them (F-6ff7eb7185); a counterparty sends at most
 *     MAX_COPIES_WAITING undecided copies (F-bf7213b48c); the check of a scan runs as whoever asks
 *     (F-042b94cc58) and reads a workspace file's label where the workspace keeps it; the node's copy
 *     carries its source's label; a released account name signs for nobody (F-f738d526f4), and what the
 *     account signed is recorded before its name is released (recordSignaturesOf, after the change proof).
 *   2026-12-22 — A signed copy whose uploader's account is erased while it is checked is not recorded:
 *     no review, no kept copy, no history line (ai/account-watch.ts; security review portion 31).
 *   2026-12-22 — The review answer's JSON is found by llm-strip.ts jsonObjectIn, in linear time.
 *   2026-11-05 — Moved unchanged from src/services/compliance-agreements-sign.ts to src/services/compliance/agreements-sign.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-10-31 — A PDF signed elsewhere whose only valid signatures chain to the EU reference wallet's test roots is reviewed and recorded with the level `test`, not `advanced` (signedPdfLevel); on production settings the version it completes is `test-signed`, as a test wallet signature's is (secaudit2026oct26 outside-02b).
 *   2026-10-29 — On a node running production settings (test mode and dev mode off), a version a test wallet signature completed is `test-signed`, signed in test and not in force: the version before it stays in force and no in-force notice goes out. Test and development settings keep the round 8 flow (secaudit2026oct26 round 8c, syncDocsign:test-anchor-wallet-signature-as-advanced).
 *   2026-10-27 — A wallet signature on the EU reference wallet's test roots is recorded with the level `test`, not `advanced`, and its history line and the in-force line say it has no legal effect; the flow is unchanged (secaudit2026oct26, syncDocsign:test-anchor-wallet-signature-as-advanced).
 *   2026-10-27 — A returned copy keeps the sha256 of the checked bytes and a copy of them beside the
 *     version's PDF, and the accepted signature's evidence names both; confirmOp takes the reviewed
 *     copy's uploaded_at and answers 409 COPY_CHANGED when another copy replaced it, and a new upload
 *     that replaces a waiting copy says so in the history; a later holder of the counterparty's
 *     released name does not sign for the counterparty (secaudit2026oct26).
 *   v1.0.0 — 2026-10-24 — Initial (plan doc-mvmr4i2wdk0p, D3).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { writeStorageFile } from '../stored-files/write.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import type { CallerContext } from '../caller-context.js';
import { UNCHANGED } from '../record-cas.js';
import { readRequestRecord } from '../docsign/records.js';
import { readOwnFile } from '../docsign-record/files.js';
import { validatePdf, type ValidationReport } from '../docsign/validate.js';
import { PdfChanges } from '../docsign/pdf-changes.js';
import { completeForOwner } from '../ai/completion.js';
import { modelsOfAiCall } from '../ai/call-models.js';
import { watchAccount, type AccountWatch } from '../ai/account-watch.js';
import { aiCallerFromCredential } from '../ai/caller-context.js';
import { readerFor } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';
import { carryFileLabelToCopy, CopyLabelError } from '../classification-answer/exits.js';
import type { Agreement, AgreementReview, AgreementSignature, AgreementVersion } from './internal/agreements-schemas.js';
import { ended, historyEntry, listAgreements, newest, operatorAccountOf, readAgreement, updateAgreement, withHistory, type AgreementWrite } from './agreements.js';
import { AgreementError, agreementAccess, operatorAccess, ownerGhiiOf, releasedAccounts } from './agreements-access.js';
import { reviewFor } from './internal/agreements-counterparty.js';
import { versionTag } from './internal/agreements-render.js';
import { tellAgreement } from './internal/agreements-notify.js';
import { jsonObjectIn } from '../ai/llm-strip.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Party = 'controller' | 'processor';

/**
 * Which side of the agreement an account signs for. `released` are the names nobody holds for the
 * counterparty any more (agreements-access.ts releasedAccounts): their next holder signs for nobody.
 */
function partyOf(a: Agreement, v: AgreementVersion, account: string, released: Set<string>): Party | null {
  if (released.has(account)) return null;
  if (a.counterparty.account === account) return a.ourRole === 'processor' ? 'controller' : 'processor';
  if (v.annexes.I.controller.account === account) return 'controller';
  if (v.annexes.I.processor.account === account) return 'processor';
  // The operator's own account signs for the operator's side.
  if (operatorAccountOf(a) === account) return a.ourRole;
  return null;
}

/**
 * The level a docsign signature proves on the agreement. Pure. A wallet signature on the EU reference
 * wallet's test roots is `test`, never `advanced`: the validator reports it as a test with no legal
 * effect (secaudit2026oct26, syncDocsign:test-anchor-wallet-signature-as-advanced).
 */
export function docsignLevel(wallet?: { validation: { level: string; test: boolean } }): AgreementSignature['level'] {
  if (!wallet) return 'aimeat';
  if (wallet.validation.test) return 'test';
  return wallet.validation.level === 'qualified' ? 'qualified' : 'advanced';
}

const NO_LEGAL_EFFECT = 'a test wallet signature with no legal effect';
const NO_LEGAL_EFFECT_PDF = 'a signature on a test certificate with no legal effect';

/** How a history line names a `test` signature: a wallet one, or a PDF signed elsewhere on a test certificate. */
const noLegalEffect = (tests: Pick<AgreementSignature, 'method'>[]): string =>
  tests.every(s => s.method === 'eudi-wallet') ? NO_LEGAL_EFFECT : NO_LEGAL_EFFECT_PDF;

/** The history line of a recorded signature. Pure. */
export function signedLine(s: AgreementSignature): string {
  return s.level === 'test' ? `${s.party} signed (${s.method}, ${noLegalEffect([s])}).` : `${s.party} signed (${s.method}, ${s.level}).`;
}

/**
 * The level a PDF signed elsewhere proves, from its valid signatures. Pure. A signature whose chain
 * ends at the EU reference wallet's test roots is a test with no legal effect, so a copy whose only
 * valid signatures are such is `test`, never `advanced` (secaudit2026oct26 outside-02b). The validator's
 * own answer (`test`) decides; the source is read only when it gave none.
 */
export function signedPdfLevel(valid: { level: string; test?: boolean; trust: { source: string | null } }[]): 'qualified' | 'advanced' | 'test' {
  const real = valid.filter(s => !(s.test ?? s.trust.source === 'eudi-test-anchor'));
  if (real.some(s => s.level === 'qualified')) return 'qualified';
  if (!real.length && valid.length) return 'test';
  return 'advanced';
}

/** The level an accepted copy is recorded with: the PDF's level from its review, or `scanned`. Pure. */
export function acceptedCopyLevel(review: Pick<AgreementReview, 'kind' | 'level'>): AgreementSignature['level'] {
  if (review.kind !== 'pdf') return 'scanned';
  return review.level === 'qualified' || review.level === 'test' ? review.level : 'advanced';
}

/**
 * May a test wallet signature bring an agreement into force on this node? Only in test or development
 * settings, where trying the wallet flow with the EU reference wallet's test roots is the point. On
 * production settings (test mode and dev mode off) it may not (secaudit2026oct26 round 8c).
 */
export function testSignaturesInForce(config: Pick<AimeatConfig, 'testMode' | 'devMode'>): boolean {
  return config.testMode === true || config.devMode === true;
}

/**
 * Signed by both sides: mark it, supersede the one before, and say so. Pure. A version that a test
 * wallet signature completed comes into force as before, and its in-force line names that signature,
 * unless `testSignaturesInForce` is false (production settings): then it is `test-signed`, signed in
 * test and not in force, and the version in force before it stays in force.
 */
export function completeIfSigned(a: Agreement, v: AgreementVersion, now: string, opts: { testSignaturesInForce?: boolean } = {}): Agreement {
  const sides = new Set(v.signatures.map(s => s.party));
  if (!(sides.has('controller') && sides.has('processor'))) return { ...a, versions: a.versions.map(x => (x.n === v.n ? v : x)) };
  const testSigs = v.signatures.filter(s => s.level === 'test');
  const tests = testSigs.map(s => s.party);
  if (tests.length && opts.testSignaturesInForce === false) {
    const line = `Version ${v.n} signed by both parties in test; not in force. The ${tests.join(' and ')} signature is ${noLegalEffect(testSigs)}, and this node runs production settings.`;
    return {
      ...a,
      versions: a.versions.map(x => (x.n === v.n ? { ...v, status: 'test-signed' as const, signedAt: now } : x)),
      history: withHistory(a, historyEntry('system', 'test-signed', line)),
    };
  }
  const signed: AgreementVersion = { ...v, status: 'signed', signedAt: now, effectiveFrom: now };
  const line = `Version ${v.n} signed by both parties; in force.`
    + (tests.length ? ` The ${tests.join(' and ')} signature is ${noLegalEffect(testSigs)}.` : '');
  return {
    ...a,
    versions: a.versions.map(x => (x.n === v.n ? signed : x.status === 'signed' ? { ...x, status: 'superseded' as const } : x)),
    history: withHistory(a, historyEntry('system', 'in-force', line)),
  };
}

/**
 * Read the AIMEAT signing request of the newest version and record the signatures it holds. Writes
 * only when something new is there; the call that wrote it tells the counterparty's receipt and the
 * version coming into force, so two reads at once tell it once. An agreement that has ended takes no
 * signature: the request is closed when it ends (agreements-ops.ts endOp), and one that came late
 * changes nothing. `tell: false` records without telling anybody.
 */
export async function syncDocsign(deps: Deps, a: Agreement, opts: { tell?: boolean } = {}): Promise<Agreement> {
  const v = newest(a);
  if (a.endedAt || !v.docsignId || (v.status !== 'sent' && v.status !== 'review')) return a;
  const rec = await readRequestRecord({ storage: deps.storage, config: deps.config }, v.docsignId).catch((err: unknown) => {
    logger.warn('agreements: the signing request could not be read; signatures stay as recorded', { agreement: a.id, request: v.docsignId, error: String(err) });
    return null;
  });
  if (!rec) return a;
  const released = await releasedAccounts(deps.storage, a);
  const fresh: AgreementSignature[] = [];
  for (const [identity, sig] of Object.entries(rec.signatures)) {
    if (v.signatures.some(s => (s.evidence as { docsign?: string } | undefined)?.docsign === rec.id && s.signer === identity)) continue;
    const party = partyOf(a, v, identity.includes('#') ? identity.slice(identity.indexOf('#') + 1) : identity, released);
    if (!party || v.signatures.some(s => s.party === party)) continue;
    const wallet = sig.wallet;
    const level = docsignLevel(wallet);
    fresh.push({
      party, method: wallet ? 'eudi-wallet' : 'aimeat', level, signer: identity, at: sig.statement.signedAt,
      evidence: { docsign: rec.id, method: sig.statement.method, ...(wallet ? { test: wallet.validation.test, trust: wallet.validation.trustSource } : {}) },
    });
  }
  if (!fresh.length) return a;
  const before = new Set(v.signatures.map(s => s.party));
  const w = await updateAgreement(deps.storage, deps.config.nodeId, a.id, cur => {
    const n = newest(cur);
    if (cur.endedAt || n.n !== v.n || (n.status !== 'sent' && n.status !== 'review')) return UNCHANGED;
    const add = fresh.filter(f => !n.signatures.some(s => s.party === f.party));
    if (!add.length) return UNCHANGED;
    const next = { ...n, signatures: [...n.signatures, ...add] };
    const noted = { ...cur, history: withHistory(cur, ...add.map(s => historyEntry(s.signer, 'signed', signedLine(s)))) };
    return completeIfSigned(noted, next, new Date().toISOString(), { testSignaturesInForce: testSignaturesInForce(deps.config) });
  }, { afterEnd: true });
  if (!w) return a;
  const saved = w.agreement;
  if (!w.changed || opts.tell === false) return saved;
  const cpSide: Party = a.ourRole === 'processor' ? 'controller' : 'processor';
  const waits = newest(saved).status === 'sent' || newest(saved).status === 'review';
  if (!before.has(cpSide) && fresh.some(f => f.party === cpSide) && waits) await tellAgreement(deps, saved, 'counterparty-signed');
  if (newest(saved).status === 'signed') await tellInForce(deps, saved);
  return saved;
}

/**
 * Before the account `ghii` is erased: record what it has signed on the versions that wait for
 * signatures. Afterwards its name is released and signs for nobody, so a signature that only the signing
 * request holds would never reach the agreement. Nobody is told here: the erasure can still be undone,
 * and the operator reads the signature on the agreement.
 */
export async function recordSignaturesOf(deps: Deps, ghii: string): Promise<void> {
  for (const a of await listAgreements(deps.storage, deps.config.nodeId)) {
    const { controller, processor } = newest(a).annexes.I;
    if ([a.counterparty.account, controller.account, processor.account].includes(ghii)) await syncDocsign(deps, a, { tell: false });
  }
}

/** Tell both sides that the newest version is in force, with its PDF. */
export async function tellInForce(deps: Deps, a: Agreement): Promise<void> {
  const v = newest(a);
  const data = await storedPdf(deps, a, v);
  await tellAgreement(deps, a, 'in-force', data ? { pdf: { data, name: `${a.id}-v${v.n}.pdf` } } : {});
}

/** After a write that recorded the end of an objection period: tell that the version is in force. */
export async function tellLapsed(deps: Deps, w: AgreementWrite): Promise<void> {
  if (w.changed && w.lapsed) await tellInForce(deps, w.lapsed);
}

/**
 * A version's stored PDF, or null when it has none, the read failed, or the file is not the one that was
 * sent (each logged). The PDF is an ordinary file of the operator's account, which whatever acts for the
 * operator may write, so its bytes are compared with the hash the version keeps. A version sent before
 * the hash was kept has nothing to compare (security review portion 52, F-ea2b5edcaa).
 */
export async function storedPdf(deps: Deps, a: Agreement, v: AgreementVersion): Promise<Buffer | null> {
  if (!v.pdfKey) return null;
  const at = v.pdfKey.indexOf(':');
  try {
    const data = (await deps.storage.getStorageFile(v.pdfKey.slice(0, at), v.pdfKey.slice(at + 1)))?.data ?? null;
    if (data && v.pdfSha256 && createHash('sha256').update(data).digest('hex') !== v.pdfSha256) {
      logger.warn('agreements: the stored PDF is not the one that was sent; it is neither served nor mailed', { agreement: a.id, version: v.n, file: v.pdfKey });
      return null;
    }
    return data;
  } catch (err) {
    logger.warn('agreements: the version\'s stored PDF could not be read', { agreement: a.id, version: v.n, error: String(err) });
    return null;
  }
}

/** The bytes of `needle` in `hay`, as Latin-1 or as UTF-16BE (how a PDF writes a non-ASCII info string). */
function bytesContain(hay: Buffer, needle: string): boolean {
  if (hay.includes(Buffer.from(needle, 'latin1'))) return true;
  const be = Buffer.alloc(needle.length * 2);
  for (let i = 0; i < needle.length; i++) be.writeUInt16BE(needle.charCodeAt(i), i * 2);
  return hay.includes(be);
}

const norm = (s: string | null | undefined): string => (s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();

/**
 * Is a returned PDF this version? Yes only for the version's own bytes, alone or followed by an update
 * that holds nothing but signatures (docsign/pdf-changes.ts), every one of them valid. A file that only
 * names the version, and one whose added part changes what a reader sees, can hold another text: the
 * answer is null, so the operator is asked to compare it (security review portion 52, F-6ff7eb7185).
 */
function versionCheck(a: Agreement, v: AgreementVersion, own: Buffer | null, data: Buffer, allValid: boolean): { ok: boolean | null; note: string } {
  if (own && data.equals(own)) return { ok: true, note: 'The file is this version\'s own PDF.' };
  if (own && data.length > own.length && data.subarray(0, own.length).equals(own)) {
    if (allValid && !changesBeyondSignatures(data, own.length)) return { ok: true, note: 'The file is this version\'s own PDF with the signature added after it.' };
    return { ok: null, note: 'The file starts with this version\'s own PDF, and what was added after it is more than a valid signature, so it can show another text. Compare the text before confirming.' };
  }
  return bytesContain(data, `${a.id} v${v.n}`)
    ? { ok: null, note: 'The file has this version\'s tag, but it is not this version\'s own PDF, so its text can differ. Compare the text before confirming.' }
    : { ok: null, note: 'The file could not be tied to this version by the node. Look at it before confirming.' };
}

/** Whether the bytes after `from` change anything a reader sees besides signatures. A file too complex to read counts as yes. */
function changesBeyondSignatures(data: Buffer, from: number): boolean {
  try { return new PdfChanges(data.toString('latin1')).after(from).otherChanges; } catch (err) {
    logger.warn('agreements: what was added to a returned PDF could not be read', { error: String(err) });
    return true;
  }
}

/** The checks of a PDF signed elsewhere. */
async function checkSignedPdf(deps: Deps, a: Agreement, v: AgreementVersion, data: Buffer, party: Party): Promise<Pick<AgreementReview, 'checks' | 'verdict' | 'level'>> {
  let report: ValidationReport | null = null;
  try { report = await validatePdf(deps.config, data, { online: true }); } catch (err) { logger.warn('agreements: signed PDF did not validate', { agreement: a.id, error: String(err) }); }
  const sigs = (report?.signatures ?? []).filter(s => s.kind === 'signature');
  const valid = sigs.filter(s => s.verdict === 'valid');
  const checks: AgreementReview['checks'] = [];
  checks.push({ id: 'signature', ok: report ? valid.length > 0 : false, note: report ? `${valid.length} of ${sigs.length} signatures valid${sigs[0] ? `: ${sigs[0].summary}` : ''}`.slice(0, 600) : 'The file is not a PDF the node can read.' });
  checks.push({ id: 'version', ...versionCheck(a, v, await storedPdf(deps, a, v), data, sigs.length > 0 && valid.length === sigs.length) });
  const expected = norm(party === 'controller' ? v.annexes.I.controller.signerName : v.annexes.I.processor.signerName);
  const names = valid.map(s => norm(s.signer?.commonName ?? s.signer?.name));
  checks.push({
    id: 'signer', ok: expected ? names.some(n => n.includes(expected) || expected.includes(n)) : null,
    note: expected ? `Expected ${expected}; the certificates name ${names.join(', ') || 'nobody'}.` : 'Annex I names no signer, so the certificate names were not compared.',
  });
  const best = signedPdfLevel(valid);
  const verdict = checks[0]!.ok === false ? 'fail' : checks.every(c => c.ok === true) ? 'pass' : 'attention';
  return { checks, verdict, level: best };
}

/** The checks of a scanned copy, by a model, when the content's label lets one read it. */
async function checkScan(deps: Deps, caller: CallerContext, a: Agreement, v: AgreementVersion, file: { data: Buffer; mimeType: string; owner: string; key: string; workspaceRef?: string | null }, party: Party, account: AccountWatch): Promise<Pick<AgreementReview, 'checks' | 'verdict' | 'level' | 'checkedBy'>> {
  const signer = party === 'controller' ? v.annexes.I.controller.signerName : v.annexes.I.processor.signerName;
  const tag = versionTag(a, v);
  const prompt = [
    'You check a scanned, hand-signed copy of a data processing agreement against the version that was sent.',
    `Every page of the sent version has the footer "${tag} · <page>/<pages>".`,
    `The expected signer is ${signer ? `"${signer}"` : 'not named'}.`,
    'Answer with JSON only, no prose: {"tag_on_every_page": true|false, "pages_seen": [numbers], "pages_total": number|null,',
    '"signature_present": true|false, "printed_name": string|null, "date_written": string|null, "date_clear": true|false,',
    '"handwritten_changes": true|false, "notes": string}. Say false or null when you cannot see a thing; never guess.',
  ].join(' ');
  const isPdf = file.mimeType === 'application/pdf';
  const unrun = (note: string): Pick<AgreementReview, 'checks' | 'verdict' | 'level'> => ({
    checks: ['version', 'pages', 'signature', 'date', 'changes'].map(id => ({ id, ok: null, note })),
    verdict: 'attention', level: 'scanned',
  });
  const payer = ownerGhiiOf(caller.auth, deps.config.nodeId)!;
  const who = aiCallerFromCredential(caller, caller.principal);
  const models = modelsOfAiCall(deps.storage, deps.config, payer, { ...who, ...(isPdf ? { capability: 'files' } : { hasImages: true }) });
  try {
    await readerFor({ storage: deps.storage, config: deps.config }, caller.auth)
      .useForAi([fileTarget(file.owner, file.key, file.workspaceRef)], { capability: isPdf ? 'files' : 'image', models });
  } catch (err) {
    return unrun(`No model may read this copy (${String((err as Error).message ?? err).slice(0, 200)}). Look at it yourself.`);
  }
  try {
    const out = await completeForOwner(deps.storage, deps.config, payer, {
      prompt, ...who, temperature: 0, models,
      ...(isPdf ? { files: [{ data: new Uint8Array(file.data), mediaType: 'application/pdf', filename: 'scan.pdf' }] } : { images: [`data:${file.mimeType};base64,${file.data.toString('base64')}`] }),
    });
    const m = jsonObjectIn(out.content);
    const j = (m ? JSON.parse(m) : {}) as Record<string, unknown>;
    const seen = Array.isArray(j.pages_seen) ? (j.pages_seen as unknown[]).filter(n => typeof n === 'number') as number[] : [];
    const total = typeof j.pages_total === 'number' ? j.pages_total : null;
    const name = typeof j.printed_name === 'string' ? j.printed_name : null;
    const checks: AgreementReview['checks'] = [
      { id: 'version', ok: j.tag_on_every_page === true, note: j.tag_on_every_page === true ? `Tag ${tag} on every page.` : `The tag ${tag} was not seen on every page.` },
      { id: 'pages', ok: total !== null && seen.length === total, note: `${seen.length} pages seen${total !== null ? ` of ${total}` : ''}.` },
      { id: 'signature', ok: j.signature_present === true && (!signer || (!!name && (norm(name).includes(norm(signer)) || norm(signer).includes(norm(name))))), note: `Signature ${j.signature_present === true ? 'present' : 'not seen'}; printed name ${name ?? 'not seen'}${signer ? `, expected ${signer}` : ''}.` },
      { id: 'date', ok: j.date_clear === true, note: `Date ${typeof j.date_written === 'string' ? j.date_written : 'not seen'}${j.date_clear === true ? '' : ', not clear'}.` },
      { id: 'changes', ok: j.handwritten_changes === false, note: j.handwritten_changes === false ? 'No handwritten changes to the text.' : 'The text may have handwritten changes.' },
    ];
    if (typeof j.notes === 'string' && j.notes.trim()) checks.push({ id: 'notes', ok: null, note: j.notes.slice(0, 600) });
    const failed = checks.filter(c => c.ok === false).map(c => c.id);
    return { checks, verdict: failed.includes('version') || failed.includes('signature') ? 'fail' : failed.length ? 'attention' : 'pass', level: 'scanned', checkedBy: out.model };
  } catch (err) {
    await account.mustBeThere();
    return unrun(`The model check could not run (${String((err as Error).message ?? err).slice(0, 200)}). Look at the copy yourself.`);
  }
}

/**
 * Keep the bytes the node checked beside the version's PDF (the same owner's files), named by the
 * agreement, the version, the party and the hash. Answers `owner:key`, or undefined when the version
 * has no stored PDF or the write failed (logged; the hash still binds the review). The copy carries the
 * label of the file it is a copy of, as every other copy does (classification-answer/exits.ts), and is not kept
 * when it cannot.
 */
async function keepCheckedCopy(
  deps: Deps, a: Agreement, v: AgreementVersion, party: Party,
  file: { data: Buffer; mimeType: string; sha256: string; owner: string; key: string; workspaceRef?: string | null },
): Promise<string | undefined> {
  if (!v.pdfKey) return undefined;
  const owner = v.pdfKey.slice(0, v.pdfKey.indexOf(':'));
  const ext = file.mimeType === 'application/pdf' ? 'pdf' : (file.mimeType.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin';
  const key = `agreements/${a.id}-v${v.n}-${party}-${file.sha256.slice(0, 16)}.${ext}`;
  try {
    await carryFileLabelToCopy(deps, { ownerGaii: file.owner, key: file.key, workspaceRef: file.workspaceRef }, fileTarget(owner, key));
  } catch (err) {
    if (!(err instanceof CopyLabelError)) throw err;
    logger.warn('agreements: the node\'s copy of the signed copy cannot carry its label, so none is kept; the review keeps its hash', { agreement: a.id, version: v.n, error: err.message });
    return undefined;
  }
  const w = await writeStorageFile(deps, owner, { key, data: file.data, mimeType: file.mimeType, visibility: 'private', tags: ['agreement', 'signed-copy'] });
  if (!w.ok) {
    logger.warn('agreements: the node could not keep a copy of the signed copy; the review keeps its hash', { agreement: a.id, version: v.n, error: w.message });
    return undefined;
  }
  return `${owner}:${key}`;
}

/** Whether the node's copy of a review's bytes is still there and still those bytes. True for a review from before copies were kept. */
async function checkedCopyHolds(deps: Deps, review: AgreementReview): Promise<boolean> {
  if (!review.copyKey || !review.sha256) return true;
  const at = review.copyKey.indexOf(':');
  const file = await deps.storage.getStorageFile(review.copyKey.slice(0, at), review.copyKey.slice(at + 1));
  return !!file && createHash('sha256').update(file.data).digest('hex') === review.sha256;
}

/**
 * The copies a counterparty may send on one version before the operator decides on one: more than
 * anybody needs for a page left out or a poor scan. Each copy is a check, a stored file and a notice
 * for the operator (security review portion 52, F-bf7213b48c).
 */
export const MAX_COPIES_WAITING = 10;

const notWaiting = (n: number): AgreementError => new AgreementError(409, 'NOT_WAITING', `Version ${n} does not wait for a signature.`);

/** Count one more copy of the counterparty's on the version, or refuse it, before anything is checked or stored. */
async function takeCopyPlace(deps: Deps, id: string, n: number): Promise<void> {
  await updateAgreement(deps.storage, deps.config.nodeId, id, cur => {
    const v = newest(cur);
    if (v.n !== n || (v.status !== 'sent' && v.status !== 'review')) throw notWaiting(n);
    const waiting = v.copiesWaiting ?? 0;
    if (waiting >= MAX_COPIES_WAITING) {
      throw new AgreementError(409, 'COPIES_WAITING', `${waiting} signed copies of version ${n} already wait, and the last of them is the one that will be looked at. You can send another one when a decision is made on it.`);
    }
    return { ...cur, versions: [...cur.versions.slice(0, -1), { ...v, copiesWaiting: waiting + 1 }] };
  });
}

/** A signed copy came back: check it, and leave it for the operator to confirm. */
export async function signedCopyOp(deps: Deps, caller: CallerContext, id: string, body: { storage_key?: unknown; kind?: unknown; party?: unknown }): Promise<Record<string, unknown>> {
  const account = watchAccount(deps.storage, caller.ownerGhii);
  const a = await readAgreement(deps.storage, deps.config.nodeId, id);
  if (!a) throw new AgreementError(404, 'NOT_FOUND', 'No such agreement, or it is not one of yours.');
  const who = await agreementAccess(deps, caller.auth, a, 'write');
  const key = typeof body.storage_key === 'string' ? body.storage_key.trim() : '';
  const kind = body.kind === 'scan' ? 'scan' : body.kind === 'pdf' ? 'pdf' : null;
  if (!key || !kind) throw new AgreementError(400, 'INVALID_INPUT', 'storage_key (a file in your storage) and kind (pdf or scan) are needed. Upload the file first with aimeat_storage_upload.');
  if (a.endedAt) throw ended();
  const v = newest(a);
  // A party of an earlier version signs nothing on a version made with somebody else, and the refusal names
  // the newest version this caller sees: a draft is not told to the other party.
  if ((v.status !== 'sent' && v.status !== 'review') || newest(who.sees(a)).n !== v.n) throw notWaiting(newest(who.sees(a)).n);
  const cpSide: Party = a.ourRole === 'processor' ? 'controller' : 'processor';
  const party: Party = who.role === 'counterparty' ? cpSide : body.party === 'processor' || body.party === 'controller' ? body.party : cpSide;
  let file;
  try { file = await readOwnFile({ storage: deps.storage, config: deps.config }, caller, key); }
  catch (err) { throw new AgreementError((err as { status?: number }).status ?? 400, (err as { code?: string }).code ?? 'NOT_FOUND', (err as Error).message); }
  if (who.role === 'counterparty') await takeCopyPlace(deps, id, v.n);
  // Where the file is: a workspace file's label is the workspace's, not its owner's.
  const from = { owner: caller.principal, key, workspaceRef: (await deps.storage.getStorageFileMeta(caller.principal, key))?.workspaceRef ?? null };
  const result = kind === 'pdf'
    ? await checkSignedPdf(deps, a, v, file.data, party)
    : await checkScan(deps, caller, a, v, { data: file.data, mimeType: file.mimeType, ...from }, party, account);
  // The review, the kept copy and the history name the uploader: nothing of it for an account that is gone.
  await account.mustBeThere();
  // The checked bytes are the evidence: their hash, and a copy the node keeps beside the version's PDF.
  // The uploader's own file can be replaced or deleted later (secaudit2026oct26).
  const sha256 = createHash('sha256').update(file.data).digest('hex');
  const copyKey = await keepCheckedCopy(deps, a, v, party, { data: file.data, mimeType: file.mimeType, sha256, ...from });
  const review: AgreementReview = {
    kind, storageKey: key, storageOwner: caller.principal, sha256, ...(copyKey ? { copyKey } : {}),
    uploadedBy: caller.principal, uploadedAt: new Date().toISOString(), party, ...result,
  };
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, cur => {
    const n = newest(cur);
    if (n.n !== v.n || (n.status !== 'sent' && n.status !== 'review')) return UNCHANGED;
    // A copy that waited for the operator is replaced; the history says which one, so the operator sees it.
    const replaces = n.status === 'review' && n.review
      ? ` It replaces the copy for the ${n.review.party} uploaded at ${n.review.uploadedAt}, which waited for a decision.` : '';
    return {
      ...cur, versions: [...cur.versions.slice(0, -1), { ...n, status: 'review', review }],
      history: withHistory(cur, historyEntry(who.ownerGhii, 'copy-received', `A ${kind === 'pdf' ? 'signed PDF' : 'scanned copy'} for the ${party}; check: ${review.verdict}.${replaces}`)),
    };
  });
  if (!w?.changed) throw new AgreementError(409, 'NOT_WAITING', 'The version changed meanwhile.');
  const told = await tellAgreement(deps, w.agreement, 'copy-received');
  return { id, version: v.n, review: who.full ? review : reviewFor(review, who.ownerGhii), status: 'review', told };
}

const copyChanged = (): AgreementError => new AgreementError(409, 'COPY_CHANGED',
  'Another signed copy came in after you looked, and it replaced the one you saw. Open the agreement again and decide on the copy that waits now.');

/** The operator accepts or rejects the copy that came back. */
export async function confirmOp(deps: Deps, caller: CallerContext, id: string, body: { accept?: unknown; reason?: unknown; uploaded_at?: unknown }): Promise<Record<string, unknown>> {
  const who = await operatorAccess(deps, caller.auth, 'write');
  const a = await readAgreement(deps.storage, deps.config.nodeId, id);
  if (!a) throw new AgreementError(404, 'NOT_FOUND', 'No such agreement.');
  if (a.endedAt) throw ended();
  const v = newest(a);
  if (v.status !== 'review' || !v.review) throw new AgreementError(409, 'NOTHING_TO_CONFIRM', 'No signed copy waits for a decision on this agreement.');
  const accept = body.accept === true;
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : '';
  if (!accept && !reason) throw new AgreementError(400, 'INVALID_INPUT', 'A rejection says why (reason), so the counterparty knows what to fix.');
  // The copy the operator looked at, by its upload time (the screen and the MCP tool send it): a copy
  // that came in after the operator looked is not the one decided on (secaudit2026oct26).
  const seen = typeof body.uploaded_at === 'string' && body.uploaded_at ? body.uploaded_at : v.review.uploadedAt;
  if (seen !== v.review.uploadedAt) throw copyChanged();
  if (accept && !await checkedCopyHolds(deps, v.review)) {
    throw new AgreementError(409, 'COPY_MISSING', 'The copy the node kept of this signed copy is gone or changed, so it cannot be recorded as evidence. Ask the counterparty to send the copy again.');
  }
  const now = new Date().toISOString();
  const w = await updateAgreement(deps.storage, deps.config.nodeId, id, cur => {
    const n = newest(cur);
    if (n.status !== 'review' || !n.review) return UNCHANGED;
    if (n.review.uploadedAt !== seen) throw copyChanged();
    const review: AgreementReview = { ...n.review, decidedBy: who.by, decidedAt: now, decision: accept ? 'accepted' : 'rejected', ...(reason ? { reason } : {}) };
    if (!accept) {
      return { ...cur, versions: [...cur.versions.slice(0, -1), { ...n, status: 'sent', review, copiesWaiting: 0 }], history: withHistory(cur, historyEntry(who.ownerGhii, 'copy-rejected', reason)) };
    }
    // The signer is the party's named signer, not whoever uploaded the copy: an operator uploading a
    // customer's scan has not signed for the customer.
    const side = n.review.party === 'controller' ? n.annexes.I.controller : n.annexes.I.processor;
    const sig: AgreementSignature = {
      party: n.review.party, method: n.review.kind === 'pdf' ? 'external-pdf' : 'scan',
      level: acceptedCopyLevel(n.review),
      signer: (side.signerName || side.name).slice(0, 300), at: now,
      evidence: {
        uploadedBy: n.review.uploadedBy, storageOwner: n.review.storageOwner, storageKey: n.review.storageKey, verdict: n.review.verdict,
        ...(n.review.sha256 ? { sha256: n.review.sha256 } : {}), ...(n.review.copyKey ? { copyKey: n.review.copyKey } : {}),
        confirmedBy: who.by, ...(n.review.checkedBy ? { checkedBy: n.review.checkedBy } : {}),
      },
    };
    const next: AgreementVersion = { ...n, status: 'sent', review, copiesWaiting: 0, signatures: [...n.signatures.filter(s => s.party !== sig.party), sig] };
    const noted = { ...cur, history: withHistory(cur, historyEntry(who.ownerGhii, 'copy-accepted', `${sig.party} signature recorded (${sig.method}, ${sig.level === 'test' ? noLegalEffect([sig]) : sig.level}).`)) };
    return completeIfSigned(noted, next, now, { testSignaturesInForce: testSignaturesInForce(deps.config) });
  });
  if (!w?.changed) throw new AgreementError(409, 'NOTHING_TO_CONFIRM', 'The copy was decided meanwhile.');
  const saved = w.agreement;
  if (!accept) await tellAgreement(deps, saved, 'copy-rejected', { reason });
  else if (newest(saved).status === 'signed') await tellInForce(deps, saved);
  return { id, status: newest(saved).status, version: newest(saved).n, accepted: accept };
}
