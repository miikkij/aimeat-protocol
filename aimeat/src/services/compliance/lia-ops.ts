/**
 * @file src/services/compliance/lia-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operations on a balancing test that are not a plain read or write of its
 *   document, written once for the REST routes (routes/compliance-docs.ts) and the MCP tools
 *   aimeat_compliance_register_read and _write (mcp/compliance.ts). A test belongs to an app, or with
 *   scope "node" to one of the node's own registers (the operator's; docs-access.ts admits only the
 *   operator, in person or through something acting for them that holds the exact word):
 *
 *   - liaDraftOp: whether the app needs a test, and the draft of each one it needs, filled from the
 *     app's own records (lia-draft.ts), with the question set in the reader's language. Stored nowhere.
 *   - liaApproveOp: a test is approved by the account holder in person or by an agent or an app with
 *     compliance:write, and the record says which. A test whose owner keeps the approval for
 *     themselves (`ownerApproves`) files the owner's question instead (the approval standard,
 *     approval-standard.ts): the owner allows it in person and the one who asked hears the answer.
 *     The setting compliance.balancing_test off refuses every approval.
 *   - liaDocumentOp: the test as Markdown, a PDF or an Excel workbook (lia-render.ts).
 * @structure liaDraftOp() · liaApproveOp() · liaDocumentOp() · LIA_APPROVAL_KIND · liaLang()
 * @usage const out = await liaDraftOp(deps, caller, { scope: 'app', app: 'crm.html' }, 'fi');
 * @version-history
 *   v1.4.0 — 2026-12-25 — The owner's agent with compliance:write switches `ownerApproves` on; switching it
 *     off and the approval of such a test stay the owner's (security review, item E2.6; Jouni, 2026-12-25,
 *     in place of the ruling of 2026-11-14 for the switch on).
 *   v1.3.0 — 2026-12-24 — Security review portion 52: an approval takes the digest of the text that was
 *     read (F-21a5d03c9a) and its answer names the facts that changed since the save (F-09aca2a0cb).
 *   v1.2.0 — 2026-12-17 — Scope "node": the draft, the approval and the file of a test of one of the
 *     node's own registers. The operator, or their agent or app with compliance:write, approves at
 *     once and the record names which; a node test has no `ownerApproves`.
 *   v1.1.0 — 2026-11-14 — The draft answers the server's `mode` (off answers no draft). An agent or an
 *     app with compliance:write approves a test at once unless its owner keeps the approval
 *     (`ownerApproves`, set by the owner in person); Jouni, 2026-11-14.
 *   v1.0.0 — 2026-11-13 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { LIA_LABELS, LIA_SECTIONS, type LiaLang } from '../../data/compliance-lia.js';
import { NOT_LEGAL_ADVICE } from '../../data/compliance-questionnaire.js';
import type { CallerContext } from '../caller-context.js';
import type { OperatorCaller } from '../operator/principal.js';
import { COMPLIANCE_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { recordAgentAct } from '../agent-record/act-feed.js';
import { ownerActRefusal } from '../permission/acts-for-owner.js';
import { fileAsk, publishRequestedBody, requesterOf } from '../publish-requests/ask.js';
import { complianceDocAccess } from './docs-access.js';
import { patchDocItem, type ComplianceScope } from '../compliance-record/docs.js';
import { ComplianceDocError, scopeFrom, type ScopeInput } from './docs-ops.js';
import { DOC_SCHEMAS } from '../compliance-record/docs-schemas.js';
import type { ComplianceLia } from '../compliance-record/lia-schemas.js';
import { liaDraftItem, nodeLiaDraftItem } from './internal/lia-draft.js';
import { appLiaReading, isNodeReading, nodeLiaReading } from './lia-need.js';
import { renderLiaPdf, renderLiaXlsx, liaMarkdown, type LiaRenderContext } from './lia-render.js';
import {
  LIA_CHANGED, approveLiaAs, liaDigest, liaIncomplete, liaOff, liasForRead, liaUnfinished, preparedOf, trialForRead, SPECIAL_REFUSAL, type LiaRefusal, type LiaScope,
} from './lia-write.js';

type Deps = { storage: Storage; config: AimeatConfig };
type AppScope = Extract<ComplianceScope, { kind: 'app' }>;

export const LIA_APPROVAL_KIND = 'lia-approval' as const;

export const liaLang = (v: unknown): LiaLang => (v === 'fi' || v === 'es' ? v : 'en');

/**
 * Where the test is kept. scope "node" is the node's own registers; anything else is an app, as before
 * the node had tests (an app named without scope is still an app).
 */
function liaScope(input: ScopeInput, caller: OperatorCaller): LiaScope {
  if (typeof input.scope === 'string' && input.scope.trim() === 'node') return { kind: 'node' };
  const scope = scopeFrom({ ...input, scope: 'app' }, caller);
  if (scope.kind !== 'app') throw new ComplianceDocError(400, 'INVALID_INPUT', 'A balancing test belongs to an app: send app, the filename.');
  return scope;
}

async function allowed(deps: Deps, caller: OperatorCaller, scope: LiaScope, mode: 'read' | 'write') {
  const a = await complianceDocAccess(deps.storage, caller, scope, mode);
  if (!a.ok) throw new ComplianceDocError(a.status, a.code, a.message);
  return a;
}

const raise = (r: LiaRefusal): never => { throw new ComplianceDocError(r.status, r.code, r.message); };

/** Why a register that rests on legitimate interests needs no test now, in one sentence. */
const NO_NEED: Record<string, string> = {
  'only-its-user': 'Only the person who uses the app sees this data, so no balancing test is asked.',
  trial: 'The app is marked as a trial, so no balancing test is asked until the trial ends.',
  'trial-expired': 'The trial of this app has ended and its owner has not said whether it goes into use. No balancing test is asked until they do.',
  'reach-unknown': 'The data map does not say who can see this data in words the server reads, so it cannot tell whether a balancing test is needed. Fix the data map first.',
};

/** The question set in the reader's language; a node test asks its safeguards of the processing, not of an app. */
const questionsFor = (lang: LiaLang, node = false) => LIA_SECTIONS.map(s => ({
  id: s.id, title: s.title[lang], reasoning: node && s.id === 'safeguards' ? LIA_LABELS[lang].node.safeguardsAsks : s.asks[lang],
  questions: s.questions.map(q => ({ id: q.id, text: q.text[lang], ...(q.fact ? { answered_from: q.fact } : {}) })),
}));

/** The words of a special category register, which gets no test. */
const NOT_ALLOWED_WHAT = 'This register holds special category data. Legitimate interests alone are not enough for it (GDPR art. 9): choose the ground in the register (specialBasis and the legal basis that goes with it) and write the impact assessment (part "dpias"). No balancing test is drafted.';

/**
 * Whether the node's own registers need a balancing test, and the draft of each one: every personal
 * register of the node that names legitimate interests needs one (lia-need.ts nodeLiaNeedOf).
 */
async function nodeLiaDraftOp(deps: Deps, lang: LiaLang): Promise<Record<string, unknown>> {
  const scope = { kind: 'node' } as const;
  const reading = await nodeLiaReading(deps);
  const stored = liasForRead(reading);
  const items: Array<Record<string, unknown>> = [];
  const notAllowed: Array<Record<string, unknown>> = [];
  for (const n of reading.needs) {
    if (n.need === 'not-allowed') { notAllowed.push({ register: n.register, domains: n.domains, what_to_do: NOT_ALLOWED_WHAT }); continue; }
    const have = stored.find(l => l.registerId === n.register.id);
    if (have) { items.push({ ...have, register_title: n.register.title, stored: true, unfinished: liaUnfinished(have) }); continue; }
    const reg = reading.registers.find(r => r.id === n.register.id)!;
    const draft = nodeLiaDraftItem(deps.config, reg, lang);
    items.push({ ...draft, register_title: n.register.title, stored: false, unfinished: liaUnfinished(draft) });
  }
  return {
    scope, mode: deps.config.balancingTest, needed: reading.needs.some(n => n.need === 'required'), items,
    ...(notAllowed.length ? { not_allowed: notAllowed } : {}),
    questions: questionsFor(lang, true),
    how: reading.needs.length === 0
      ? 'No register of the node names legitimate interests as its legal basis, so no balancing test is asked. The basis is set in the node\'s register (part "registers", scope "node").'
      : 'Each item is a draft of a test of one of the node\'s own registers: `facts` is what the server reads from that register and its own settings. Ask the operator the open questions, one section at a time, and write their reasoning into `notes` (by section id or question id). '
        + 'Leave a question out when the operator has not answered it. Save with aimeat_compliance_register_write { part: "lias", scope: "node", value: { items: [...] } }. The outcome is the operator\'s conclusion: ask them for it. '
        + 'aimeat_compliance_register_write { part: "lias", scope: "node", item_id, set: { "status": "approved" } } approves the test when the operator says so.',
    note: NOT_LEGAL_ADVICE,
  };
}

/** Whether the app, or the node with scope "node", needs a balancing test, and the draft of each one. */
export async function liaDraftOp(deps: Deps, caller: OperatorCaller, input: ScopeInput, lang: LiaLang = 'en'): Promise<Record<string, unknown>> {
  const scope = liaScope(input, caller);
  await allowed(deps, caller, scope, 'read');
  const mode = deps.config.balancingTest;
  if (mode === 'off') {
    return {
      scope, mode, needed: false, items: [],
      how: 'The operator of this server has switched the balancing test off (the setting compliance.balancing_test). No test is drafted or written here; tests stored before are read with part "lias".',
    };
  }
  if (scope.kind === 'node') return nodeLiaDraftOp(deps, lang);
  const reading = await appLiaReading(deps, scope);
  const stored = liasForRead(reading);
  const items: Array<Record<string, unknown>> = [];
  const notNeeded: Array<Record<string, unknown>> = [];
  const notAllowed: Array<Record<string, unknown>> = [];
  for (const n of reading.needs) {
    const have = stored.find(l => l.registerId === n.register.id);
    if (n.need === 'not-allowed') {
      notAllowed.push({ register: n.register, domains: n.domains, what_to_do: NOT_ALLOWED_WHAT });
      continue;
    }
    if (have) { items.push({ ...have, register_title: n.register.title, stored: true, unfinished: liaUnfinished(have) }); continue; }
    if (n.need === 'none') { notNeeded.push({ register: n.register, reason: n.reason, why: NO_NEED[n.reason] ?? '' }); continue; }
    const reg = reading.registers.find(r => r.id === n.register.id)!;
    const draft = liaDraftItem(deps.config, reading, reg, lang);
    items.push({ ...draft, register_title: n.register.title, stored: false, unfinished: liaUnfinished(draft) });
  }
  const needed = reading.needs.some(n => n.need === 'required');
  return {
    // `mode` required: a missing test is a gap. optional: the test is there to use, and nothing asks for it.
    scope, mode, needed, items,
    ...(notNeeded.length ? { not_needed: notNeeded } : {}),
    ...(notAllowed.length ? { not_allowed: notAllowed } : {}),
    trial: trialForRead(reading.trial),
    reach: reading.reach.reach,
    questions: questionsFor(lang),
    how: reading.needs.length === 0
      ? 'No register of this app names legitimate interests as its legal basis, so no balancing test is asked. The basis is set in the register (part "registers").'
      : 'Each item is a draft: `facts` is what the server reads from the app, and the answers it has are the ones it can see. Ask the person the open questions, one section at a time, and write their reasoning into `notes` (by section id or question id). '
        + 'Leave a question out when the person has not answered it. Save with aimeat_compliance_register_write { part: "lias", app, value: { items: [...] } }. The outcome is the person\'s conclusion: ask them for it. '
        + 'aimeat_compliance_register_write { part: "lias", app, item_id, set: { "status": "approved" } } approves the test when the person says so; for a test whose owner approves it themselves (`ownerApproves`) it asks them instead.',
    note: NOT_LEGAL_ADVICE,
  };
}

/**
 * The two changes in place a balancing test has. `set` { status: "approved", review_months? } approves
 * it: the account holder in person, or an agent or an app with compliance:write (which the route and
 * the tool already demand), approves at once and the record says which. When the owner asked to
 * approve this test themselves (`ownerApproves`), an agent or an app files the owner's question
 * instead, and nothing changes until they allow it in person. `set` { ownerApproves: true | false }
 * is that choice, and only the account holder in person makes it (Jouni, 2026-11-14: an agent may do
 * what its person may do; the person may keep one decision for themselves).
 *
 * An approval may name the text that was read, `digest` from the read or the draft: a test that says
 * something else now is refused (409 LIA_CHANGED). Without it the test is approved as it stands.
 */
export async function liaApproveOp(
  deps: Deps, caller: CallerContext, input: ScopeInput, itemId: unknown, set: unknown, opts: { dryRun?: boolean; app?: string } = {},
): Promise<Record<string, unknown>> {
  const id = typeof itemId === 'string' && itemId.trim() ? itemId.trim() : '';
  if (!id) throw new ComplianceDocError(400, 'INVALID_INPUT', 'item_id names the balancing test.');
  const s = (set && typeof set === 'object' && !Array.isArray(set) ? set : {}) as Record<string, unknown>;
  const keys = Object.keys(s);
  const choice = keys.length === 1 && typeof s.ownerApproves === 'boolean';
  const approve = s.status === 'approved' && keys.every(k => k === 'status' || k === 'review_months' || (k === 'digest' && typeof s.digest === 'string'));
  const digest = typeof s.digest === 'string' ? s.digest : undefined;
  if (!choice && !approve) {
    throw new ComplianceDocError(400, 'INVALID_INPUT', 'One entry of a balancing test is not changed in place. To change answers, notes or the outcome, send the whole test as value. To approve it, send set { "status": "approved" }, with "review_months" when the review is not in 12 months. So that only the owner approves the test, the owner or their agent with compliance:write sends set { "ownerApproves": true }; only the owner, signed in themselves, sends false.');
  }
  const off = liaOff(deps.config);
  if (off) return raise(off);
  const scope = liaScope(input, caller.auth);
  await allowed(deps, caller.auth, scope, 'write');
  const reviewMonths = typeof s.review_months === 'number' && Number.isFinite(s.review_months) ? s.review_months : undefined;
  if (scope.kind === 'node') return nodeApproveOp(deps, caller, id, choice, { reviewMonths, digest }, !!opts.dryRun);
  const reading = await appLiaReading(deps, scope);
  const lia = reading.lias.find(l => l.id === id);
  if (!lia) throw new ComplianceDocError(404, 'NOT_FOUND', `No balancing test ${id} for this app. Save it first (part "lias", value).`);
  if (choice) return ownerChoiceOp(deps, caller, scope, lia, s.ownerApproves === true, !!opts.dryRun);
  if (digest && liaDigest(lia) !== digest) return raise(LIA_CHANGED);
  const open = liaUnfinished(lia);
  if (opts.dryRun) {
    return { kind: 'lias', scope, item: lia, stored: false, complete: !open.unanswered.length && !open.outcome && !open.summary, unfinished: open, note: 'Nothing was written.' };
  }
  if (caller.inPerson || !lia.ownerApproves) {
    const kind = approverKind(caller);
    const done = await approveLiaAs(deps, scope, id, { approvedBy: kind === 'person' ? caller.ownerGhii : caller.principal, kind, reviewMonths, digest });
    if (!done.ok) return raise(done);
    return { kind: 'lias', scope, stored: true, item: done.item, ...factsNote(done.factsChanged) };
  }
  // The owner approves this test themselves. The person is asked only about a test they can approve:
  // complete, and of a register the rule still asks a test of.
  const need = reading.needs.find(n => n.register.id === lia.registerId);
  if (!need) throw new ComplianceDocError(409, 'LIA_NOT_APPLICABLE', 'The register of this test no longer names legitimate interests as its legal basis.');
  if (need.need === 'not-allowed') return raise(SPECIAL_REFUSAL(need.register.title));
  const incomplete = liaIncomplete(lia);
  if (incomplete) return raise(incomplete);
  const ref = `${scope.ownerName}/${scope.app}`;
  const filed = await fileAsk(deps, caller.owner, requesterOf(deps, caller, opts.app), {
    kind: LIA_APPROVAL_KIND,
    target: { app_owner: scope.ownerName, app: scope.app, lia: id, digest: liaDigest(lia), ...(reviewMonths ? { review_months: reviewMonths } : {}) },
    title: `the balancing test of the app ${scope.app}`,
    name: scope.app,
    change: { field: 'status', from: 'draft', to: 'approved' },
    approval: {
      approver: 'owner',
      asks: `approve the balancing test of your app ${scope.app}`,
      why: `The test says whether legitimate interests fit the processing of personal data in ${scope.app}. Its conclusion is yours as the one who answers for the data: the answers may be drafted by an AI, and a person approves them. `
        + `Read the test first on the app's page (${(deps.config.baseUrl || '').replace(/\/$/, '')}/v1/appcat?app=${ref}).`,
      // A conclusion about the person's own processing: only they allow it, never an agent or an app.
      in_person: true,
      labels: { allow: 'Approve the test', deny: 'Do not approve', key: 'approval_lia' },
      change: { link: `/v1/appcat?app=${ref}`, key: 'approval_change.lia' },
      i18n: { key: 'approval_lia', vars: { app: scope.app, outcome: lia.outcome?.result === 'suitable' ? 'suitable' : 'not-suitable' } },
    },
  });
  if (!filed.ok) throw new ComplianceDocError(filed.status, filed.code, filed.message);
  return { kind: 'lias', scope, stored: false, item: lia, approval_request: publishRequestedBody(deps, filed) };
}

/** What an approval's answer adds when the node read other facts than the last save holds. */
const factsNote = (changed: string[]): Record<string, unknown> => (changed.length ? {
  facts_changed: changed,
  facts_note: 'The server read these facts again at the approval, and they differ from the ones of the last save. The approved test holds the present ones: tell the person what changed, and write the test again if the conclusion no longer fits.',
} : {});

/**
 * Who approves, as the record names it: the account holder's own credential is the person, signed in
 * or not; an app grant and an ecosystem app are an app; an agent is an agent.
 */
const approverKind = (caller: CallerContext): 'person' | 'agent' | 'app' => (caller.kind === 'agent' ? 'agent'
  : caller.kind === 'app' || caller.kind === 'ecosystem' ? 'app' : 'person');

/**
 * The approval of a test of the node's own register. The access check before it (docs-access.ts, the
 * node scope) admitted only the operator, in person or through something acting for them that holds
 * compliance:write, so the approval is stored at once and the record names which. The node has no
 * owner to keep the approval for themselves, so `ownerApproves` is refused here.
 */
async function nodeApproveOp(
  deps: Deps, caller: CallerContext, id: string, choice: boolean, by: { reviewMonths?: number; digest?: string }, dryRun: boolean,
): Promise<Record<string, unknown>> {
  const scope = { kind: 'node' } as const;
  if (choice) {
    throw new ComplianceDocError(400, 'INVALID_INPUT', 'A balancing test of the node\'s own register has no "ownerApproves": the operator approves it, in person or through their agent with compliance:write. Send set { "status": "approved" }.');
  }
  const reading = await nodeLiaReading(deps);
  const lia = reading.lias.find(l => l.id === id);
  if (!lia) throw new ComplianceDocError(404, 'NOT_FOUND', `No balancing test ${id} of the node. Save it first (part "lias", scope "node", value).`);
  if (by.digest && liaDigest(lia) !== by.digest) return raise(LIA_CHANGED);
  if (dryRun) {
    const open = liaUnfinished(lia);
    return { kind: 'lias', scope, item: lia, stored: false, complete: !open.unanswered.length && !open.outcome && !open.summary, unfinished: open, note: 'Nothing was written.' };
  }
  const kind = approverKind(caller);
  const done = await approveLiaAs(deps, scope, id, { approvedBy: kind === 'person' ? caller.ownerGhii : caller.principal, kind, ...by });
  if (!done.ok) return raise(done);
  return { kind: 'lias', scope, stored: true, item: done.item, ...factsNote(done.factsChanged) };
}

/**
 * The choice that only the owner approves one test. The owner makes it either way. Their agent with
 * compliance:write may switch it on, which gives the agent less; switching it off, which would let an
 * agent approve again, stays the owner's own act, signed in (Jouni, 2026-12-25).
 */
async function ownerChoiceOp(
  deps: Deps, caller: CallerContext, scope: AppScope, lia: ComplianceLia, on: boolean, dryRun: boolean,
): Promise<Record<string, unknown>> {
  if (!on && !caller.inPerson) {
    throw new ComplianceDocError(403, 'NOT_ALLOWED', 'Only the owner lets agents approve this test again: they do it signed in themselves, on the app\'s page. An agent with compliance:write may switch the choice on, not off.');
  }
  const refused = await ownerActRefusal(deps, caller, [COMPLIANCE_WRITE_SCOPE], { what: 'Keeping the approval of a balancing test for the owner', code: 'NOT_ALLOWED' });
  if (refused) throw new ComplianceDocError(refused.status, refused.code, refused.message);
  const next: ComplianceLia = { ...lia };
  if (on) next.ownerApproves = true;
  else delete next.ownerApproves;
  if (dryRun) return { kind: 'lias', scope, item: next, stored: false, note: 'Nothing was written.' };
  const saved = await patchDocItem(deps.storage, deps.config.nodeId, 'lias', scope, lia.id, (item) => {
    // The choice makes its maker the last writer of the entry, not the one who prepared its text.
    const changed: Record<string, unknown> = { ...item, ...preparedOf(item as unknown as ComplianceLia) };
    if (on) changed.ownerApproves = true;
    else delete changed.ownerApproves;
    return changed;
  }, d => DOC_SCHEMAS.lias.parse(d), caller.inPerson ? caller.ownerGhii : caller.principal);
  if (!saved) throw new ComplianceDocError(404, 'NOT_FOUND', `No balancing test ${lia.id} for this app.`);
  if (!lia.ownerApproves) {
    await recordAgentAct(deps, caller, { act: 'lia_owner_choice', what: scope.app, link: `/v1/appcat?app=${scope.ownerName}/${scope.app}`, subject: lia.id });
  }
  return { kind: 'lias', scope, stored: true, item: saved };
}

const FORMATS = {
  pdf: { type: 'application/pdf', ext: 'pdf' },
  xlsx: { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' },
  md: { type: 'text/markdown; charset=utf-8', ext: 'md' },
} as const;

/** One test as a file. `format` is pdf (default), xlsx or md; `lang` overrides the test's own language. */
export async function liaDocumentOp(
  deps: Deps, caller: OperatorCaller, input: ScopeInput, itemId: string, format: unknown, lang?: unknown,
): Promise<{ contentType: string; filename: string; body: Buffer }> {
  const scope = liaScope(input, caller);
  await allowed(deps, caller, scope, 'read');
  const fmt = format === undefined || format === '' ? 'pdf' : format;
  if (fmt !== 'pdf' && fmt !== 'xlsx' && fmt !== 'md') throw new ComplianceDocError(400, 'INVALID_INPUT', 'format is pdf, xlsx or md.');
  const reading = scope.kind === 'node' ? await nodeLiaReading(deps) : await appLiaReading(deps, scope);
  const lia = liasForRead(reading).find(l => l.id === itemId);
  if (!lia) throw new ComplianceDocError(404, 'NOT_FOUND', `No balancing test ${itemId} ${scope.kind === 'node' ? 'of the node' : 'for this app'}.`);
  // The node's test names the server: its operator's name beside the node id, when the operator set one.
  const operatorName = deps.config.operator?.name?.trim();
  let label: string;
  if (isNodeReading(reading) || scope.kind === 'node') label = operatorName ? `${operatorName} (${deps.config.nodeId})` : deps.config.nodeId;
  else label = reading.app?.manifest?.name ? `${reading.app.manifest.name} (${scope.app})` : scope.app;
  const ctx: LiaRenderContext = {
    app: label,
    ...(scope.kind === 'node' ? { node: true } : {}),
    registerTitle: reading.registers.find(r => r.id === lia.registerId)?.title ?? lia.registerId,
    standing: lia.standing.state,
    ...(lia.standing.registerChanged ? { registerChanged: true } : {}),
    ...(lang === 'en' || lang === 'fi' || lang === 'es' ? { lang } : {}),
  };
  const body = fmt === 'pdf' ? await renderLiaPdf(lia, ctx) : fmt === 'xlsx' ? await renderLiaXlsx(lia, ctx) : Buffer.from(liaMarkdown(lia, ctx), 'utf8');
  return { contentType: FORMATS[fmt].type, filename: `${lia.id}.${FORMATS[fmt].ext}`, body };
}
