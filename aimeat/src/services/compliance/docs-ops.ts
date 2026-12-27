/**
 * @file src/services/compliance/docs-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operations on the compliance documents of plan doc-mvlftkh9zmc9, written once for
 *   both doors: the REST routes (routes/compliance-docs.ts) and the MCP tools
 *   aimeat_compliance_register_read and _write (mcp/compliance.ts). A door names the caller and the
 *   scope; the access check, the validation, the domain floors and the answer's shape are here.
 *
 *   - readDocOp: one document of a scope, with what the node knows beside it (processors merged with
 *     the configuration, framework verdicts, the domain floors of each register).
 *   - writeDocOp: replace one, validated; `dryRun` answers what would be stored and stores nothing. A
 *     registers write raises the containers its domains ask for (compliance-domain-floor.ts).
 *   - patchItemOp: change the fields of one entry (a status, a review date) and leave the rest as
 *     stored; the page's status actions and an AI use it alike.
 *   - draftOp: the node's draft of a scope's registers (compliance-derived.ts), stored nowhere.
 *   - gapsOp: the gaps of one scope (compliance-scope-gaps.ts).
 *   - catalogOp: the data domains, the frameworks with their questions, and the label packs.
 * @structure ComplianceDocError · ScopeInput · scopeFrom() · readDocOp() · writeDocOp() · patchItemOp() · draftOp() · gapsOp() · catalogOp()
 * @usage
 *   const out = await writeDocOp(deps, caller, 'registers', { scope: 'organism', organism_id }, body, { dryRun });
 * @version-history
 *   2026-12-25 — The list of processors answers the state an agreement of the node has now
 *     (processor-agreement.ts; security review, item 52.4).
 *   2026-12-24 — Security review portion 52: a read answers `record_version` and a whole write takes it
 *     (409 VERSION_CONFLICT; F-48c9ec2d49), who sent an answer the node cannot confirm is stored beside
 *     its source (F-816947c890), and a change of one entry passes the checks a whole write passes
 *     (validateDoc; F-4795d1f6b7). A register's containers in another organism keep who confirmed them
 *     (domain-floor.ts confirmContainers; F-212261fd73), and a read judges them by that, for every reader.
 *   2026-12-23 — catalogOp gives each domain and framework its Finnish and Spanish text (`translations`).
 *   2026-12-17 — The node's own balancing tests (`lias` at scope node): read with where each stands,
 *     written through lia-write.ts as an app's are, so a caller's status or facts are never stored.
 *   2026-12-10 — A PATCH's "now" in a date field one level down is the node's clock too, so a DPIA's
 *     fria section can be marked done or notified in place.
 *   2026-11-20 — The app scope's refusal names the app without `.html`, which is now enough.
 *   2026-11-19 — An organism's register draft carries `org-kyc` when the organism declared itself an
 *     anti-money-laundering obliged entity (organismRegisterDraft reads its `aml` document).
 *   2026-11-19 — A write of the document `aml` asks services/aml-record/gate.ts first: AIMEAT_AML_MODE none
 *     refuses an organism's new obliged-entity declaration with 403 AML_NOT_OFFERED.
 *   2026-11-13 — An app's balancing tests and trial mark and an organism's privacy contact go through
 *     lia-write.ts before they are stored; a read of the tests says where each stands; an app's
 *     register write answers with `balancing_test` when its legal basis asks for a test.
 *   2026-11-05 — Moved unchanged from src/services/compliance-docs-ops.ts to src/services/compliance/docs-ops.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-10-27 — The register floors take the caller as the keeper whose organisms a register may move
 *     (secaudit2026oct26, compliance-docs:register-containers-not-bound-to-scope).
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1–C7.1).
 *   v1.1.0 — 2026-10-24 — patchItemOp() (C7.7).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { COMPLIANCE_DOMAINS, DOMAIN_REQUIRES } from '../../data/compliance-domains.js';
import { COMPLIANCE_FRAMEWORKS } from '../../data/compliance-frameworks.js';
import { FRAMEWORK_WORDS } from '../../data/compliance-frameworks-words.js';
import { NOT_LEGAL_ADVICE } from '../../data/compliance-questionnaire.js';
import { readNodePolicy } from '../classification/policy.js';
import { packStatus } from '../classification/packs.js';
import { actsForSomeone, type OperatorCaller } from '../operator/principal.js';
import { markDocAnswers } from './internal/doc-answers.js';
import { DocVersionConflict, keepAuto, type AnswerSender } from '../compliance-record/doc-stamps.js';
import { complianceDocAccess } from './docs-access.js';
import {
  patchDocItem, readDoc, readDocVersioned, replaceDoc, scopeAllows, settleDoc, SCOPES_OF, type ComplianceScope,
} from '../compliance-record/docs.js';
import { applyDomainFloors, confirmContainers } from './domain-floor.js';
import {
  appRegisterDraft, derivedProcessors, frameworkVerdicts, nodeRegistersDraft, organismRegisterDraft, processorsView, transfersOf,
} from './derived.js';
import { withAgreementState } from './internal/processor-agreement.js';
import { scopeGaps, nodeOnlyGaps } from './scope-gaps.js';
import { DOC_SCHEMAS, isComplianceDocKind, isSingleDocKind, COMPLIANCE_DOC_KINDS, type ComplianceDocKind, type ComplianceDocs, type ComplianceRegister } from '../compliance-record/docs-schemas.js';
import { appLiaReading, nodeLiaReading } from './lia-need.js';
import { amlDocRefusal } from '../aml-record/gate.js';
import { balancingTestStep, liasForRead, prepareContactWrite, prepareLiasWrite, prepareTrialWrite, trialForRead } from './lia-write.js';

export class ComplianceDocError extends Error {
  /** `details`: for VERSION_CONFLICT, the version and the document as they are now. */
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) { super(message); this.name = 'ComplianceDocError'; }
}

/** What a caller names as a scope: the node (default), an organism, or an app (its own, or the operator names its owner). */
export interface ScopeInput {
  scope?: unknown;
  organism_id?: unknown;
  app?: unknown;
  app_owner?: unknown;
}

type Deps = { storage: Storage; config: AimeatConfig };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The scope a caller named. An app without app_owner is the caller's own. */
export function scopeFrom(input: ScopeInput, caller: OperatorCaller): ComplianceScope {
  const kind = str(input.scope) ?? (str(input.organism_id) ? 'organism' : str(input.app) ? 'app' : 'node');
  if (kind === 'node') return { kind: 'node' };
  if (kind === 'organism') {
    const id = str(input.organism_id);
    if (!id) throw new ComplianceDocError(400, 'INVALID_INPUT', 'organism_id names the organism.');
    return { kind: 'organism', organismId: id };
  }
  if (kind === 'app') {
    const app = str(input.app);
    if (!app) throw new ComplianceDocError(400, 'INVALID_INPUT', 'app names the app, e.g. crm (its file name crm.html works too).');
    const ownerName = str(input.app_owner) ?? localAccountName(caller.owner ?? caller.sub);
    if (!ownerName) throw new ComplianceDocError(400, 'INVALID_INPUT', 'app_owner names the app\'s owner.');
    return { kind: 'app', ownerName, app };
  }
  throw new ComplianceDocError(400, 'INVALID_INPUT', 'scope is node, organism or app.');
}

async function allowed(deps: Deps, caller: OperatorCaller, kind: ComplianceDocKind | null, scope: ComplianceScope, mode: 'read' | 'write') {
  if (kind && !scopeAllows(kind, scope)) {
    throw new ComplianceDocError(400, 'INVALID_INPUT', `${kind} are kept at scope ${SCOPES_OF[kind].join(' or ')}, not ${scope.kind}.`);
  }
  const a = await complianceDocAccess(deps.storage, caller, scope, mode);
  if (!a.ok) throw new ComplianceDocError(a.status, a.code, a.message);
  return a;
}

function kindOf(v: unknown): ComplianceDocKind {
  if (!isComplianceDocKind(v)) throw new ComplianceDocError(400, 'INVALID_INPUT', `kind is one of ${COMPLIANCE_DOC_KINDS.join(', ')}.`);
  return v;
}

/** One document, with what the node knows beside it. */
/** The account behind the caller: whose organisms a register's containers may move (compliance-domain-floor.ts). */
const keeperOf = (caller: OperatorCaller): string | undefined => localAccountName(caller.owner ?? caller.sub) ?? undefined;

/** Who sends the answers of a write (doc-stamps.ts markSenders). An app acts under its person's name, so it says that it is an app. */
const senderOf = (caller: OperatorCaller, touched?: ReadonlySet<string>): AnswerSender => {
  const forSomeone = actsForSomeone(caller);
  return { by: forSomeone && !/[#:]/.test(caller.sub) ? `an app acting for ${caller.sub}` : caller.sub, forSomeone, ...(touched ? { touched } : {}) };
};

/** The version a write names in `record_version`, and the document without it. Undefined when it names none. */
export function takeRecordVersion(body: unknown): { version: number | undefined; rest: unknown } {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('record_version' in body)) return { version: undefined, rest: body };
  const { record_version: version, ...rest } = body as Record<string, unknown>;
  if (version === undefined || version === null) return { version: undefined, rest };
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new ComplianceDocError(400, 'INVALID_INPUT', 'record_version is the number the read answered with; leave it out to replace whatever is stored.');
  }
  return { version, rest };
}

/**
 * The refusal of a write on an old version, with what is stored now, so the caller can send its change
 * again. The document goes only to a caller that may read it: an agent may hold compliance:write alone.
 */
async function staleWrite(deps: Deps, caller: OperatorCaller, kind: ComplianceDocKind, scope: ComplianceScope, version: number, document: unknown): Promise<ComplianceDocError> {
  const reads = (await complianceDocAccess(deps.storage, caller, scope, 'read')).ok;
  return new ComplianceDocError(409, 'VERSION_CONFLICT',
    `The ${kind} document changed after it was read, so nothing was stored. It is now at record_version ${version}: read it again, put your change into it and send it with that number.`,
    { record_version: version, ...(reads ? { document } : {}) });
}

export async function readDocOp(deps: Deps, caller: OperatorCaller, rawKind: unknown, input: ScopeInput): Promise<Record<string, unknown>> {
  const kind = kindOf(rawKind);
  const scope = scopeFrom(input, caller);
  await allowed(deps, caller, kind, scope, 'read');
  const { doc, version } = await readDocVersioned(deps.storage, deps.config.nodeId, kind, scope);
  // The version a whole write names, so it replaces only what its writer read.
  const head = { kind, scope, record_version: version };
  if (kind === 'processors') {
    const items = await withAgreementState(deps.storage, deps.config.nodeId, processorsView(derivedProcessors(deps.config), (doc as ComplianceDocs['processors']).items));
    return { ...head, items, transfers: transfersOf(items) };
  }
  if (kind === 'frameworks') {
    const fw = doc as ComplianceDocs['frameworks'];
    return { ...head, ...fw, verdicts: frameworkVerdicts(fw, scope.kind === 'organism' ? 'organism' : 'node'), note: NOT_LEGAL_ADVICE };
  }
  if (kind === 'registers') {
    const regs = (doc as ComplianceDocs['registers']).items;
    return { ...head, items: regs, floors: await applyDomainFloors(deps, scope, regs, { dryRun: true }) };
  }
  // An app's balancing tests, each with where it stands against the app as it is now; its trial mark with its state.
  if (kind === 'lias' && scope.kind === 'app') {
    const q = `app=${encodeURIComponent(scope.app)}&app_owner=${encodeURIComponent(scope.ownerName)}`;
    return {
      ...head,
      items: liasForRead(await appLiaReading(deps, scope)).map(l => ({
        ...l, documents: { pdf: `/v1/compliance/lia/${l.id}/document?${q}`, xlsx: `/v1/compliance/lia/${l.id}/document?${q}&format=xlsx` },
      })),
    };
  }
  // The node's own balancing tests, each with where it stands against its register as it is now.
  if (kind === 'lias' && scope.kind === 'node') {
    return {
      ...head,
      items: liasForRead(await nodeLiaReading(deps)).map(l => ({
        ...l, documents: { pdf: `/v1/compliance/lia/${l.id}/document?scope=node`, xlsx: `/v1/compliance/lia/${l.id}/document?scope=node&format=xlsx` },
      })),
    };
  }
  if (kind === 'trial') return { ...head, ...trialForRead(doc as ComplianceDocs['trial']) };
  return { ...head, ...(doc as object) };
}

/**
 * Every check a document passes before it is stored, whole or with one entry changed, and in a
 * preview: the kind's schema, and for `aml` whether the operator lets an organism declare itself an
 * obliged entity (AIMEAT_AML_MODE, services/aml-record/gate.ts). `what` opens the refusal.
 */
async function validateDoc<K extends ComplianceDocKind>(deps: Deps, kind: K, scope: ComplianceScope, doc: unknown, what: string): Promise<ComplianceDocs[K]> {
  const parsed = DOC_SCHEMAS[kind].safeParse(doc);
  if (!parsed.success) {
    throw new ComplianceDocError(400, 'VALIDATION_ERROR', `${what} was not stored: `
      + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  if (kind === 'aml') {
    const refused = await amlDocRefusal(deps, scope, parsed.data as ComplianceDocs['aml']);
    if (refused) throw new ComplianceDocError(refused.status, refused.code, refused.message);
  }
  return parsed.data as ComplianceDocs[K];
}

/** What a write of a balancing test, a trial mark or a privacy contact stores (lia-write.ts); any other kind as parsed. */
async function prepared<K extends ComplianceDocKind>(
  deps: Deps, caller: OperatorCaller, kind: K, scope: ComplianceScope, body: unknown,
): Promise<ComplianceDocs[K]> {
  const special = kind === 'trial' && scope.kind === 'app' ? await prepareTrialWrite(deps, scope, body)
    : kind === 'contact' && scope.kind === 'organism' ? await prepareContactWrite(deps, scope, body) : null;
  if (special) {
    if (!special.ok) throw new ComplianceDocError(special.status, special.code, special.message);
    return special.doc as ComplianceDocs[K];
  }
  const doc = await validateDoc(deps, kind, scope, body, `That ${kind} document`);
  // A balancing test of an app or of the node's own register: a draft with the facts the node reads.
  if (kind === 'lias' && (scope.kind === 'app' || scope.kind === 'node')) {
    const lias = await prepareLiasWrite(deps, caller, scope, doc as ComplianceDocs['lias']);
    if (!lias.ok) throw new ComplianceDocError(lias.status, lias.code, lias.message);
    // Checked again: a test the write must keep (lia-write.ts) is part of the document that is stored.
    return validateDoc(deps, kind, scope, lias.doc, `That ${kind} document`);
  }
  return doc;
}

/** Replace one document. A registers write raises the containers its domains ask for. */
export async function writeDocOp(
  deps: Deps, caller: OperatorCaller, rawKind: unknown, input: ScopeInput, body: unknown, opts: { dryRun?: boolean } = {},
): Promise<Record<string, unknown>> {
  const kind = kindOf(rawKind);
  const scope = scopeFrom(input, caller);
  const a = await allowed(deps, caller, kind, scope, 'write');
  const { version: expectVersion, rest: sent } = takeRecordVersion(body);
  // The merged processor view carries `derived`; a caller sending it back stores only its own fields.
  const cleaned = kind === 'processors' && sent && typeof sent === 'object' && Array.isArray((sent as { items?: unknown }).items)
    ? { items: ((sent as { items: Array<Record<string, unknown>> }).items).map(({ derived: _d, ...rest }) => rest) }
    : sent;
  // Made from the document that is replaced: replaceDoc calls it again when another writer was first.
  const build = async (stored: ComplianceDocs[typeof kind]): Promise<ComplianceDocs[typeof kind]> => {
    const doc = await markDocAnswers(deps, kind, scope, stored, await prepared(deps, caller, kind, scope, cleaned), senderOf(caller));
    if (kind !== 'registers') return doc;
    const [was, is] = [stored, doc] as Array<ComplianceDocs['registers']>;
    return { items: await confirmContainers(deps.storage, scope, was!.items, is!.items, caller.sub) } as ComplianceDocs[typeof kind];
  };
  const keptNote = (kept: string[]): Record<string, unknown> => (kept.length ? {
    kept_entries: kept,
    kept_note: 'The server logged these requests itself and the document you sent does not have them, so they stay on the list. To remove one, read the document and send it with its record_version.',
  } : {});
  // The balancing tests a write by an agent or an app left out and that stay (lia-write.ts).
  const keptTests = (doc: ComplianceDocs[typeof kind]): Record<string, unknown> => {
    if (kind !== 'lias') return {};
    const named = new Set((((cleaned as { items?: unknown }).items ?? []) as Array<{ id?: unknown }>).map(i => i.id));
    const ids = (doc as ComplianceDocs['lias']).items.filter(i => !named.has(i.id)).map(i => i.id);
    return ids.length ? {
      kept_tests: ids,
      kept_note: 'The owner approves these balancing tests themselves, so only the owner removes them. They stay on the list.',
    } : {};
  };
  if (opts.dryRun) {
    const { doc: stored, version } = await readDocVersioned(deps.storage, deps.config.nodeId, kind, scope);
    if (expectVersion !== undefined && expectVersion !== version) throw await staleWrite(deps, caller, kind, scope, version, stored);
    const { doc, kept } = settleDoc(kind, stored, await build(stored), { keepOwn: expectVersion === undefined });
    const floors = kind === 'registers' ? await applyDomainFloors(deps, scope, (doc as ComplianceDocs['registers']).items, { dryRun: true, keeperName: keeperOf(caller) }) : undefined;
    return { kind, scope, record_version: version, would_store: doc, stored: false, ...keptNote(kept), ...keptTests(doc), ...(floors ? { floors } : {}), note: 'Nothing was written. Show this to the person, and send it again without dry_run to store it.' };
  }
  const { doc: saved, version, kept } = await replaceDoc(deps.storage, deps.config.nodeId, kind, scope, build, a.by, { expectVersion })
    .catch(async (err: unknown) => { throw err instanceof DocVersionConflict ? await staleWrite(deps, caller, kind, scope, err.version, err.doc) : err; });
  const head = { kind, scope, stored: true, record_version: version, ...keptNote(kept), ...keptTests(saved) };
  const floors = kind === 'registers' ? await applyDomainFloors(deps, scope, (saved as ComplianceDocs['registers']).items, { keeperName: keeperOf(caller) }) : undefined;
  // An app's register is where its legal basis is chosen, so this answer says when that choice asks
  // for a balancing test (lia-write.ts). A saved test answers with where it stands and how it is approved.
  const step = kind === 'registers' && scope.kind === 'app' ? await balancingTestStep(deps, scope.ownerName, scope.app) : null;
  if (kind === 'lias' && scope.kind === 'app') {
    return {
      ...head, items: liasForRead(await appLiaReading(deps, scope)),
      note: 'Each test is saved as a draft. Its owner approves it: send item_id with set { "status": "approved" }. An agent that sends it asks the owner, who allows it in person.',
    };
  }
  if (kind === 'lias' && scope.kind === 'node') {
    return {
      ...head, items: liasForRead(await nodeLiaReading(deps)),
      note: 'Each test is saved as a draft. The operator approves it: send item_id with set { "status": "approved" } and scope "node". The operator\'s agent with compliance:write approves it too, and the record names it as an agent.',
    };
  }
  if (kind === 'trial') return { ...head, ...trialForRead(saved as ComplianceDocs['trial']) };
  return { ...head, ...(saved as object), ...(floors ? { floors } : {}), ...(step ? { balancing_test: step } : {}) };
}

/** Fields a change of one entry never sets: the id names it, the stamp is the node's. */
const FIXED_FIELDS = new Set(['id', 'updatedAt', 'updatedBy']);

/**
 * Change the fields of one entry and leave the rest of the document as stored (C7.7): a status, a
 * review date, a notice date. `set` merges into the entry; a field set to null is removed; "now" in
 * a field ending in At is the node's clock. A request set to done or refused gets its closedAt. The
 * whole document is validated as a replace is, so a change can leave nothing invalid behind.
 */
export async function patchItemOp(
  deps: Deps, caller: OperatorCaller, rawKind: unknown, input: ScopeInput, itemId: unknown, set: unknown,
  opts: { dryRun?: boolean } = {},
): Promise<Record<string, unknown>> {
  const kind = kindOf(rawKind);
  if (isSingleDocKind(kind)) throw new ComplianceDocError(400, 'INVALID_INPUT', `${kind} has no entries to change one by one; replace it with value.`);
  // A balancing test is saved whole and approved by its owner (lia-ops.ts liaApproveOp); a field
  // set in place here would skip both.
  if (kind === 'lias') throw new ComplianceDocError(400, 'INVALID_INPUT', 'A balancing test is not changed entry by entry. Send the whole test as value; approve it with set { "status": "approved" }.');
  const id = str(itemId);
  if (!id) throw new ComplianceDocError(400, 'INVALID_INPUT', 'item_id names the entry to change.');
  if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) {
    throw new ComplianceDocError(400, 'INVALID_INPUT', 'set is an object of the fields to change, e.g. { "status": "done" }.');
  }
  const fixed = Object.keys(set).filter(k => FIXED_FIELDS.has(k));
  if (fixed.length) throw new ComplianceDocError(400, 'INVALID_INPUT', `set cannot change ${fixed.join(', ')}.`);
  const scope = scopeFrom(input, caller);
  const a = await allowed(deps, caller, kind, scope, 'write');
  const now = new Date().toISOString();
  // "now" in a date field is the node's clock, also one level down: a DPIA's fria section is set whole.
  const stampNow = (k: string, v: unknown, depth = 0): unknown => (v === 'now' && k.endsWith('At') ? now
    : depth === 0 && v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([kk, vv]) => [kk, stampNow(kk, vv, 1)])) : v);
  const sender = senderOf(caller, new Set(Object.keys(set)));
  const change = async (item: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const next: Record<string, unknown> = { ...item };
    for (const [k, v] of Object.entries(set as Record<string, unknown>)) {
      if (v === null) delete next[k];
      else next[k] = stampNow(k, v);
    }
    if (kind === 'requests' && (next.status === 'done' || next.status === 'refused') && !next.closedAt) next.closedAt = now;
    if (kind === 'requests' && next.status === 'open') delete next.closedAt;
    // Processors are stored without the merged view's `derived` flag, as writeDocOp stores them.
    delete next.derived;
    const one = (it: Record<string, unknown>) => ({ items: [it] }) as unknown as ComplianceDocs[typeof kind];
    const marked = (await markDocAnswers(deps, kind, scope, one(item), one(next), sender) as unknown as { items: Array<Record<string, unknown>> }).items[0]!;
    if (kind === 'registers') {
      const regs = await confirmContainers(deps.storage, scope, [item as unknown as ComplianceRegister], [marked as unknown as ComplianceRegister], caller.sub);
      return regs[0]! as unknown as Record<string, unknown>;
    }
    return kind === 'requests' ? keepAuto(item, marked) : marked;
  };
  const validate = (doc: { items: Array<Record<string, unknown>> }) => validateDoc(deps, kind, scope, doc, `That change to ${kind}`);
  if (opts.dryRun) {
    const stored = (await readDoc(deps.storage, deps.config.nodeId, kind, scope) as { items: Array<Record<string, unknown>> }).items;
    const cur = stored.find(it => it.id === id);
    if (!cur) throw new ComplianceDocError(404, 'NOT_FOUND', `No ${kind} entry ${id} in this scope.`);
    const next = { ...await change(cur), id };
    await validate({ items: stored.map(it => (it.id === id ? next : it)) });
    return { kind, scope, item: next, stored: false, note: 'Nothing was written. Show this to the person, and send it again without dry_run to store it.' };
  }
  const saved = await patchDocItem(deps.storage, deps.config.nodeId, kind, scope, id, change, validate, a.by);
  if (!saved) throw new ComplianceDocError(404, 'NOT_FOUND', `No ${kind} entry ${id} in this scope. A processor the node lists from its configuration is changed by writing it into the document first.`);
  const floors = kind === 'registers'
    ? await applyDomainFloors(deps, scope, (await readDoc(deps.storage, deps.config.nodeId, 'registers', scope)).items.filter(r => r.id === id), { keeperName: keeperOf(caller) })
    : undefined;
  return { kind, scope, stored: true, item: saved, ...(floors ? { floors } : {}) };
}

/** The node's draft of a scope's registers. Stored nowhere. */
export async function draftOp(deps: Deps, caller: OperatorCaller, input: ScopeInput): Promise<Record<string, unknown>> {
  const scope = scopeFrom(input, caller);
  await allowed(deps, caller, 'registers', scope, 'read');
  if (scope.kind === 'node') return { scope, items: nodeRegistersDraft(deps.config), stored: false };
  if (scope.kind === 'organism') return { scope, items: await organismRegisterDraft(deps.storage, scope.organismId, { nodeId: deps.config.nodeId }), stored: false };
  const d = await appRegisterDraft(deps.storage, `${scope.ownerName}@${deps.config.nodeId}`, scope.app);
  return {
    scope, items: d.register ? [d.register] : [], stored: false, has_data_map: d.hasMap,
    ...(d.unstated.length ? { personal_data_unstated: d.unstated } : {}),
    ...(!d.hasMap ? { note: 'This app has no data map, so nothing says what it keeps. Write its data map first (aimeat_datamap_set).' } : {}),
  };
}

/** The gaps of one scope. The node scope adds the processors, transfers and label packs. */
export async function gapsOp(deps: Deps, caller: OperatorCaller, input: ScopeInput): Promise<Record<string, unknown>> {
  const scope = scopeFrom(input, caller);
  await allowed(deps, caller, null, scope, 'read');
  const gaps = [...await scopeGaps(deps, scope), ...(scope.kind === 'node' ? await nodeOnlyGaps(deps) : [])];
  return { scope, gaps, total: gaps.length };
}

/** The reference data a person or their AI fills the documents from. Any signed-in caller reads it. */
export async function catalogOp(deps: Deps): Promise<Record<string, unknown>> {
  return {
    domains: COMPLIANCE_DOMAINS.map(d => ({ ...d, translations: { fi: { requires: DOMAIN_REQUIRES[d.id]?.fi }, es: { requires: DOMAIN_REQUIRES[d.id]?.es } } })),
    frameworks: COMPLIANCE_FRAMEWORKS.map(f => ({ id: f.id, name: f.name, laws: f.laws, jurisdictions: f.jurisdictions, scopes: f.scopes, questionnaire: f.questionnaire, obligations: f.obligations, translations: FRAMEWORK_WORDS[f.id] })),
    packs: packStatus(await readNodePolicy(deps.storage, deps.config.nodeId)),
    kinds: COMPLIANCE_DOC_KINDS.map(k => ({ kind: k, scopes: SCOPES_OF[k] })),
    note: NOT_LEGAL_ADVICE,
  };
}
