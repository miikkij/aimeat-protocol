/**
 * @file src/services/workflow/team-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace workflow's definition. Its source is a record in the workspace's record
 *   space `workflow` (namespace shared.workflows), written and published through the workspace's own
 *   draft and publish functions, so who may draft, the agent policy, the schema lock, the versions and
 *   the change events are the workspace's. A publish by a manager of the workspace installs the
 *   published version into the engine under that member (saveWorkflow with the node-set scope) and
 *   records who holds it (team-registry.ts); the engine then runs it like any workflow of that
 *   member, and each step is done by the member it names. Nothing here decides a right of its own:
 *   reading asks decideWorkspaceRead, drafting and publishing ask the workspace functions.
 * @structure teamStanding · mayWriteWorkspace · ensureTeamSpaces · readTeamRecord · saveTeamDraft ·
 *   readsWorkspace · publishTeamWorkflow · stepDoersOf · readTeamWorkflow · listTeamWorkflows · deleteTeamWorkflow
 * @usage import { saveTeamDraft, publishTeamWorkflow } from './team-store.js';
 * @version-history
 *   2026-12-30 — declaredNamespaces reads the manifest copies people and agents hold (place/manifest-copies.ts;
 *     security review portion 98).
 *   2026-12-26 — saveTeamDraft refuses a new signal over SIGNAL_LIMITS (utils/signal-limits.ts); `storedDefinition` keeps a stored one.
 *   2026-12-25 — A publish's warnings no longer read SaveResult.warnings, which is gone (store.ts).
 *   2026-12-24 -- A publish hands the consent request the step as it was installed until now (team-consent-details.ts).
 *   v1.5.1 -- 2026-12-23 -- A published version whose named owner no longer reads the workspace can be taken over as it is:
 *     the member who publishes it is its owner. It was refused, so the page's "take into use" did nothing.
 *   v1.5.0 -- 2026-12-23 -- The publish asks every check of the save first (C3), publishes only the draft that was checked
 *     and, when the caller names one, only the draft it read (F-7bcc39bd37), and writes the index entry over the one it
 *     read, so of two publishes at once one copy is left (F-4696a070b8). An installed copy whose holder no longer reads
 *     the workspace is shown `stopped` (F-37fd79ebfb). Security review portion 40.
 *   v1.4.0 -- 2026-12-09 -- The draft save asks the integrity check (integrity-graph.ts) before it writes and answers its
 *     findings as `integrity`; CHILD_INPUT_MISSING and CHILD_OUTPUT_MISSING refuse it unless accepted. readsWorkspace is
 *     the read rule the integrity graph asks before it shows a sub-workflow of another workspace (landing L6).
 *   v1.3.0 -- 2026-12-09 -- The draft save checks the sub-workflow steps (subflow-validation.ts: the child, its bound version,
 *     the contract, the tree) and answers `subflows` and `tree`; mayRunIn is the workspace rule a child's workspace asks of
 *     the saver, at the draft save and at the publish (landing L5).
 *   v1.2.0 -- 2026-12-08 -- The draft save and the publish ask the cost guards before anything is written (cost-save.ts:
 *     COST_CAP_REQUIRED, COST_CONFIRMATION_REQUIRED, with details.cost), and the draft save answers `cost` and `tasks` (L4b).
 *     The draft keeps the confirmed structure; the installed copy's confirmation holds for a save that sends none.
 *   v1.1.2 -- 2026-12-05 -- deleteTeamWorkflow removes the members' consents to its steps and outdates the requests that still wait (team-consent.ts dropWorkflowConsents).
 *   v1.1.1 -- 2026-12-05 -- findGroupNow takes { storage, config }: a group linked to a directory group reads its members there.
 *   v1.1.0 -- 2026-12-05 -- A workspace workflow names its owner: the installed copy's scope holds it (the
 *     publisher when the definition names none), the read and the list answer it, and the owner of the version
 *     installed now publishes as a manager does. stepDoersOf answers a group doer with its name and members now.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, OrganismRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { decideWorkspaceRead } from '../access-guard.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { manifestCopies, manifestSpaces } from '../place/manifest-copies.js';
import { workspaceCallerOf, type WorkspaceOpsCaller } from '../workspace/ops-caller.js';
import { writeWorkspaceDraftsOp, publishWorkspaceOp } from '../workspace/tool-ops.js';
import { deleteRecordsBatchOp } from '../workspace/records-delete-op.js';
import { addWorkspaceSpaces } from '../workspace/member-changes.js';
import { isRefusal } from '../workspace/operations/change-core.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import {
  WorkflowDefInputSchema, WORKFLOW_ID_RE,
  type WorkflowDef, type WorkflowDefInput, type WorkflowScope, type ResolvedStepSignals,
} from '../../models/workflow-schemas.js';
import { checkSubflowsAtSave, hasSubflows, type SubflowSaveView, type SubflowTreeView } from './internal/subflow-validation.js';
import { workflowSignalsRefusal } from '../../utils/signal-limits.js';
import {
  validateWorkflow, validatorOf, prepareWorkflowSave, writePreparedSave, getWorkflow, deleteWorkflow, listRuns, defKey, type PreparedSave, type SaveResult,
} from './store.js';
import { readWorkflow } from '../workflow-record/def-versions.js';
import type { WorkflowCaller } from '../workflow-authority/step-authority.js';
import { costGuardAtSave } from './internal/cost-save.js';
import type { CostView, TasksView } from './internal/cost-estimate.js';
import { integrityAtSave } from './internal/integrity-graph.js';
import type { IntegrityFinding } from './internal/integrity.js';
import { wsKeyRoot, doerNeedsConsent, consentKindOf, type TeamWhere } from './team-rules.js';
import { allowStepDirect, completeOldConsents, requestStepConsent, stepConsentOf, dropWorkflowConsents, type ConsentState } from './team-consent.js';
import { endRunsOfGoneHolder } from './erased-holder.js';
import { holderReads } from './team-holder.js';
import { draftBindingOfRecord } from '../place/draft-binding.js';
import { fresherRec } from '../place/record-helpers.js';
import { requesterOf } from '../publish-requests/ask.js';
import { groupAskees } from './internal/team-groups.js';
import { findGroupNow } from '../organism-groups/groups.js';
import {
  installedIdOf, readTeamEntry, listTeamEntries, claimTeamEntry, removeTeamEntry, noteTeamDraft, clearTeamDraft, TEAM_ID_MAX, type TeamEntry,
} from './team-registry.js';

/** The record space that holds a workspace's workflows, and the row space that holds its runs. */
export const TEAM_WF_SPACE = 'workflow';
export const TEAM_WF_NAMESPACE = 'shared.workflows';
export const TEAM_RUNS_SPACE = 'workflow-run';
export const TEAM_RUNS_NAMESPACE = 'shared.workflow-runs';
export const TEAM_DATA_SPACE = 'workflow-data';
export const TEAM_DATA_NAMESPACE = 'shared.workflow-data';
export const TEAM_WF_TYPE = 'aimeat.workflow/v1';

export interface TeamDeps { storage: Storage; config: AimeatConfig }
export interface TeamRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
export type TeamResult<T> = { ok: true; data: T } | TeamRefusal;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): TeamRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

const opsCaller = (who: CallerContext, config: AimeatConfig): WorkspaceOpsCaller =>
  workspaceCallerOf({ principal: who.principal, ownerName: who.owner, roles: [...who.roles], scopes: who.scopes }, config);

export interface TeamStanding { organism: OrganismRecord; member: boolean; manager: boolean; canRead: boolean }

/**
 * What the caller is in the workspace. A person or agent outside the organism gets the answer an
 * unknown workspace gets, so the route does not say which workspaces exist.
 */
export async function teamStanding(deps: TeamDeps, who: CallerContext, where: TeamWhere): Promise<{ ok: true; standing: TeamStanding } | TeamRefusal> {
  const organism = await deps.storage.getOrganism(where.organism);
  const none = refuse(404, 'NOT_FOUND', 'No such workspace, or you are not a member of its organism.');
  if (!organism) return none;
  const d = await decideWorkspaceRead(deps.storage, deps.config, organism, who.auth.sub, who.owner, who.principal, where.ws);
  if (!d.member) return none;
  if (!d.canRead) return refuse(403, 'ACCESS_DENIED', 'You are a member of the organism and you do not read this workspace. Ask its creator for access.');
  return { ok: true, standing: { organism, member: d.member, manager: d.manager, canRead: d.canRead } };
}

/** Whether the caller may write records in the workspace: the rule every workspace write asks. */
export async function mayWriteWorkspace(deps: TeamDeps, who: CallerContext, where: TeamWhere): Promise<TeamRefusal | null> {
  const refusal = await checkOrganismNamespaceAccess(deps,
    { principal: who.principal, owner: who.owner, roles: [...who.roles], scopes: who.scopes },
    `${wsKeyRoot(where)}${TEAM_WF_NAMESPACE}.probe.draft`, 'write');
  return refusal ? refuse(refusal.status, refusal.code, refusal.message, refusal.details) : null;
}

async function declaredNamespaces(storage: Storage, where: TeamWhere): Promise<Set<string>> {
  const spaces = (await manifestCopies(storage, `${wsKeyRoot(where)}meta.manifest`)).flatMap(r => manifestSpaces(r.value));
  return new Set(spaces.flatMap(ot => (typeof ot.namespace === 'string' ? [ot.namespace] : [])));
}

/**
 * The spaces a workspace needs before it holds a workflow. Members draft workflows, so the
 * record space is theirs to write; the run rows are written by the member who published, a manager
 * of the workspace, so a member cannot rewrite what a run did.
 */
export async function ensureTeamSpaces(deps: TeamDeps, who: CallerContext, where: TeamWhere): Promise<TeamRefusal | null> {
  const have = await declaredNamespaces(deps.storage, where);
  const spaces: Array<Record<string, unknown>> = [];
  if (!have.has(TEAM_WF_NAMESPACE)) spaces.push({ name: TEAM_WF_SPACE, namespace: TEAM_WF_NAMESPACE, mode: 'records', writeRole: 'member', versioned: true });
  if (!have.has(TEAM_RUNS_NAMESPACE)) spaces.push({ name: TEAM_RUNS_SPACE, namespace: TEAM_RUNS_NAMESPACE, backing: 'rows', writeRole: 'owner', cardinality: 'many', versioned: false });
  // A place for what the steps produce (an answer, a model's result), so a workflow can be set up
  // in a workspace that has declared no record space of its own for it. A workflow may as well
  // write to any other record space the workspace declares.
  if (!have.has(TEAM_DATA_NAMESPACE)) spaces.push({ name: TEAM_DATA_SPACE, namespace: TEAM_DATA_NAMESPACE, mode: 'records', writeRole: 'member', versioned: true });
  if (!spaces.length) return null;
  const out = await addWorkspaceSpaces(deps,
    { principal: who.principal, owner: who.owner, roles: [...who.roles], scopes: who.scopes },
    { orgId: where.organism, ws: where.ws, spaces });
  if (isRefusal(out)) return refuse(out.status, out.code, out.message, out.details);
  if (out.status === 'pending_approval') {
    return refuse(409, 'SPACES_PENDING', 'This workspace holds no workflows yet, and adding the spaces they need (workflow, workflow-run, workflow-data) waits for the workspace\'s manager to approve. Save the workflow again after that.');
  }
  return null;
}

/** The published copy and the draft of one workflow record, whichever member holds each: the copies a publish takes (fresherRec). */
export async function readTeamRecord(storage: Storage, where: TeamWhere, id: string): Promise<{ latest: MemoryRecord | null; draft: MemoryRecord | null }> {
  const base = `${wsKeyRoot(where)}${TEAM_WF_NAMESPACE}.${id}`;
  const { items } = await storage.listAllMemory({ prefix: `${base}.`, limit: 50, excludeVersionRows: true });
  let latest: MemoryRecord | null = null;
  let draft: MemoryRecord | null = null;
  for (const r of items) {
    if (r.key === `${base}.latest`) latest = fresherRec(latest, r);
    else if (r.key === `${base}.draft`) draft = fresherRec(draft, r);
  }
  return { latest, draft };
}

/** The definition a workflow record holds, or the reasons it is not one. */
function inputOf(value: unknown): { input: WorkflowDefInput } | { errors: string[] } {
  const parsed = WorkflowDefInputSchema.safeParse(value);
  return parsed.success ? { input: parsed.data } : { errors: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) };
}

const idRefusal = (id: string): TeamRefusal | null => (
  !WORKFLOW_ID_RE.test(id) || id.length > TEAM_ID_MAX
    ? refuse(400, 'INVALID_INPUT', `invalid workflow id "${id}": a lowercase slug of at most ${TEAM_ID_MAX} characters`) : null);

/**
 * Save a draft of a workspace workflow. Any member who may write in the workspace may draft, and a
 * draft changes nothing that runs: the published version stays installed until a manager publishes.
 */
export async function saveTeamDraft(
  deps: TeamDeps, who: CallerContext, where: TeamWhere, id: string, body: unknown,
  /** `storedDefinition`: a kept version or a fork, whose signals over SIGNAL_LIMITS stay. */
  opts: { storedDefinition?: boolean } = {},
): Promise<TeamResult<{ id: string; draft_version: number; installed_version: number | null; cost?: CostView; tasks?: TasksView; subflows?: SubflowSaveView[]; tree?: SubflowTreeView; integrity?: IntegrityFinding[] }>> {
  const badId = idRefusal(id); if (badId) return badId;
  const stood = await teamStanding(deps, who, where); if (!stood.ok) return stood;
  const got = inputOf(body);
  if ('errors' in got) return refuse(400, 'INVALID_INPUT', got.errors.join('; '), { errors: got.errors });
  const large = opts.storedDefinition ? null : await workflowSignalsRefusal(body, async () => {
    const rec = await readTeamRecord(deps.storage, where, id);
    return [rec.latest?.value, rec.draft?.value];
  });
  if (large) return refuse(400, 'INVALID_INPUT', large, { errors: [large] });
  const v = await validateWorkflow(deps.storage, deps.config, who.owner, got.input, where);
  if (!v.ok) return refuse(400, 'INVALID_INPUT', v.errors.join('; '), { errors: v.errors });
  // Sub-workflow steps: bound to a version (written into the draft), run by a saver who may run them (subflow-validation.ts).
  const sub = hasSubflows(got.input) ? await teamSubflowCheck(deps, who, where, id, got.input, v.resolved ?? []) : null;
  if (sub && !sub.ok) return refuse(sub.status, sub.code, sub.message, sub.details);
  // A paid loop or fan-out needs maxCostUsd, and past 20 runs of a paid step a confirmed price (cost-save.ts).
  const installed = await getWorkflow(deps.storage, who.ownerGhii, installedIdOf(where.organism, where.ws, id));
  const guard = await costGuardAtSave(deps, who.ownerGhii, installedIdOf(where.organism, where.ws, id), got.input, v.resolved, installed?.cost_confirmation);
  if (!guard.ok) return refuse(400, guard.code, guard.message, { errors: [guard.message], cost: guard.cost });
  // The loose ends (integrity-graph.ts): answered as `integrity`; a sub-workflow's missing input or output refuses unless accepted.
  const integ = await integrityAtSave({ ...deps, validate: validatorOf(deps.storage, deps.config) },
    { holderGhii: who.ownerGhii, where }, id, got.input, v.resolved ?? [], got.input.accept_contract_change === true, readsWorkspace(deps, who));
  if (integ.refusal) return refuse(integ.refusal.status, integ.refusal.code, integ.refusal.message, integ.refusal.details);
  const spaces = await ensureTeamSpaces(deps, who, where); if (spaces) return spaces;
  // The draft keeps the confirmation with the structure it holds for, so the publish needs no new one.
  const out = await writeWorkspaceDraftsOp(deps, opsCaller(who, deps.config), {
    organismId: where.organism, ws: where.ws, space: TEAM_WF_SPACE, id,
    value: { ...got.input, ...(guard.confirmed ? { cost_confirmation: guard.confirmed } : {}), id, type: TEAM_WF_TYPE }, pipeline: `workflow:${id}`,
  });
  if (!out.ok) return refuse(out.status, out.code, out.message, out.details);
  await noteTeamDraft(deps.storage, deps.config.nodeId, where.organism, where.ws, id, who.owner);
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, where.organism, where.ws, id);
  return { ok: true, data: {
    id, draft_version: Number(out.data.version ?? 0), installed_version: entry?.version ?? null,
    ...(guard.cost ? { cost: guard.cost } : {}), ...(guard.tasks ? { tasks: guard.tasks } : {}),
    ...(sub?.ok ? { subflows: sub.subflows, tree: sub.tree } : {}), ...(integ.findings.length ? { integrity: integ.findings } : {}),
  } };
}

/**
 * The workspace rule a sub-workflow of another (or the same) workspace asks of the saver: what a manual run of
 * it there asks, the workspace's read rule and its write rule (routes/workflows/team.ts `enter` 'write').
 */
export const mayRunIn = (deps: TeamDeps, who: CallerContext) => async (where: TeamWhere): Promise<TeamRefusal | null> => {
  const stood = await teamStanding(deps, who, where);
  if (!stood.ok) return stood;
  return mayWriteWorkspace(deps, who, where);
};

/** Whether the caller reads a workspace, as a read of its workflows asks: the integrity graph shows a child there only then. */
export const readsWorkspace = (deps: TeamDeps, who: CallerContext) => async (where: TeamWhere): Promise<boolean> =>
  (await teamStanding(deps, who, where)).ok;

/** A draft's sub-workflow steps, checked as a save checks them; the bound versions the draft holds count as the earlier ones. */
async function teamSubflowCheck(deps: TeamDeps, who: CallerContext, where: TeamWhere, id: string, input: WorkflowDefInput, resolved: ResolvedStepSignals[]) {
  const rec = await readTeamRecord(deps.storage, where, id);
  const prior = (rec.draft ?? rec.latest)?.value as WorkflowDef | undefined;
  return checkSubflowsAtSave({ ...deps, validate: validatorOf(deps.storage, deps.config) }, {
    at: { holderGhii: who.ownerGhii, where }, id, input, resolved, prior: prior?.steps ? prior : null,
    caller: { roles: [...who.roles], scopes: [...who.scopes], principal: who.principal }, mayRun: mayRunIn(deps, who), mayRead: readsWorkspace(deps, who),
    acceptBreaks: input.accept_contract_change === true,
  });
}

/**
 * The owner a workspace workflow's installed definition names: its scope's owner, or the member who
 * published it when it was installed before a workflow named one. Null when nothing is installed.
 */
export const ownerOfDef = (def: WorkflowDef | null): string | null =>
  (def?.scope ? def.scope.owner ?? localAccountName(def.scope.publishedBy) : null);

async function installedOwnerOf(deps: TeamDeps, where: TeamWhere, id: string): Promise<string | null> {
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, where.organism, where.ws, id);
  return entry ? ownerOfDef(await getWorkflow(deps.storage, entry.holderGhii, entry.installedId)) : null;
}

export interface TeamInstall {
  id: string; version: number; installedId: string; holderGhii: string; def: WorkflowDef; movedFrom?: string;
  /** Where each step's consent stands after this publish. */
  consents: Array<{ step: string; owner: string; state: ConsentState; request_id?: string }>;
  /** Installed, and something is not as the definition says it: a timer that stays paused (after-save.ts). */
  warnings?: string[];
}

/** The draft a publish is about, as the caller read it: a draft's `version` (0 when no draft waited) and its `at` (TeamWorkflowView). */
export interface ExpectedDraft { version?: number; at?: string }

/** Why this publish is not of the draft the caller read, or null. A caller that names none publishes what is there. */
function draftRefusal(rec: { latest: MemoryRecord | null; draft: MemoryRecord | null }, id: string, expect: ExpectedDraft): TeamRefusal | null {
  if (expect.version === undefined && expect.at === undefined) return null;
  const { draft, latest } = rec;
  if (expect.version === 0 && !draft) return null;
  if (draft && (expect.version ?? draft.version) === draft.version && (expect.at ?? draft.updatedAt) === draft.updatedAt) return null;
  const now = draft ? `The draft is now version ${draft.version}, saved by ${localAccountName(draft.ownerGaii)} at ${draft.updatedAt}.`
    : `No draft waits any more${latest ? `, and version ${latest.version} is published` : ''}.`;
  return refuse(409, 'DRAFT_CHANGED', `The draft of "${id}" changed after you read it, so nothing was published. ${now} Read the workflow again and publish that one.`,
    { draft: draft ? { version: draft.version, by: localAccountName(draft.ownerGaii), at: draft.updatedAt } : null, published_version: latest?.version ?? null });
}

/** A save's refusal as a publish answers it. */
function refusalOfSave(saved: SaveResult): TeamRefusal {
  if (saved.denied) return refuse(403, 'SCOPE_DENIED', saved.denied.message, { needed: saved.denied.needed });
  if (saved.refusal) return refuse(saved.refusal.status, saved.refusal.code, saved.refusal.message, saved.refusal.details);
  const errors = saved.errors ?? [];
  if (saved.costRefusal) return refuse(400, saved.costRefusal.code, errors[0] ?? 'The workflow\'s cost guard refused the publish.', { errors, cost: saved.costRefusal.cost });
  return refuse(400, 'INVALID_INPUT', errors.join('; '), { errors });
}

/** Two publishes at once: this one's version is published in the workspace, and the other one's is what runs. */
const installedByOther = (id: string, version: number, current: TeamEntry | null): TeamRefusal => refuse(409, 'VERSION_CONFLICT', current
  ? `Version ${version} of "${id}" was not installed: ${localAccountName(current.holderGhii)} published version ${current.version} at the same time, and that one runs. Read the workflow again.`
  : `Version ${version} of "${id}" was not installed: the workflow was deleted at the same time.`, { current_version: current?.version ?? null });

/**
 * Remove the copy of `version` or an older one from a member's keyspace, on the version of the record read: a
 * newer one that member has published meanwhile stays, with its triggers.
 */
async function dropInstalledCopy(deps: TeamDeps, holderGhii: string, installedId: string, version: number, beforeMove?: PublishHooks['beforeMove']): Promise<void> {
  try {
    const copy = await readWorkflow(deps.storage, holderGhii, installedId);
    if (copy && (copy.def.scope?.version ?? 0) > version) return;
    if (copy && !await deps.storage.deleteMemoryIfVersion(holderGhii, defKey(installedId), copy.version)) return;
    await beforeMove?.(installedId, holderGhii);
  } catch (err) {
    logger.warn(`workspace workflow copy "${installedId}" under ${localAccountName(holderGhii)} was not removed`, { error: String(err) });
  }
}

/** How often a publish starts over when another one writes the same record first. */
const INSTALL_ATTEMPTS = 10;

export interface PublishHooks {
  afterInstall: (def: WorkflowDef, holderGhii: string, version?: number) => Promise<string[] | void>;
  beforeMove?: (installedId: string, fromGhii: string) => Promise<void>;
}

/**
 * Publish a workspace workflow and install the published version into the engine under the caller.
 * A manager of the workspace does this (its creator, or an admin or creator of the organism),
 * because the installed version runs in that member's name. A draft is published first; a version
 * someone already published with the workspace tools is installed as it is. `hooks` is what follows
 * an install (after-save.ts teamHooks), which needs the scheduler the route holds.
 *
 * THE ORDER. Every check of the definition, then the publish of the draft that was checked, then the
 * copy under the caller, then the index entry, written over the one this publish read. The entry
 * decides which copy runs: of two publishes at once the newer version holds it, and the other one
 * removes its own copy and answers 409 (security review portion 40, F-4696a070b8 and F-7bcc39bd37).
 */
export async function publishTeamWorkflow(
  deps: TeamDeps, who: CallerContext, where: TeamWhere, id: string, caller: WorkflowCaller, hooks: PublishHooks, expect: ExpectedDraft = {},
): Promise<TeamResult<TeamInstall>> {
  const badId = idRefusal(id); if (badId) return badId;
  const stood = await teamStanding(deps, who, where); if (!stood.ok) return stood;
  const { storage, config } = deps;
  // A manager of the workspace publishes, and so does the member named the owner of the version
  // that is installed now.
  if (!stood.standing.manager && (await installedOwnerOf(deps, where, id)) !== who.owner) {
    return refuse(403, 'MANAGER_REQUIRED', 'A workspace workflow is published by a manager of its workspace (the workspace\'s creator, or an admin or the creator of the organism) or by the owner the installed version names. Your draft is saved and waits for one of them.');
  }
  let rec = await readTeamRecord(storage, where, id);
  if (!rec.latest && !rec.draft) return refuse(404, 'NOT_FOUND', `This workspace has no workflow "${id}".`);
  const changed = draftRefusal(rec, id, expect);
  if (changed) return changed;
  const installedId = installedIdOf(where.organism, where.ws, id);
  const own = await getWorkflow(storage, who.ownerGhii, installedId);
  if (own && !own.scope) {
    return refuse(409, 'ID_TAKEN', `You hold a personal workflow with the id "${installedId}", which this workspace workflow installs under. Rename or delete that one.`);
  }
  // Every check of the save, before the version is published, so a refused definition does not become the
  // workspace's published record.
  const candidate = inputOf((rec.draft ?? rec.latest)!.value);
  if ('errors' in candidate) return refuse(400, 'INVALID_INPUT', candidate.errors.join('; '), { errors: candidate.errors });
  // The published version is taken over as it is, and the owner it names no longer reads the workspace: the member who
  // publishes it is its owner from now on. A draft that names such an owner is refused below, for its writer to change.
  const named = candidate.input.owner;
  const goneOwner = !rec.draft && named && !await holderReads(deps, `${named}@${config.nodeId}`, where) ? named : undefined;
  if (goneOwner) delete candidate.input.owner;
  // The owner the version names, or the member who publishes it (validateWorkflow checks a named one).
  const scopeAt = (version: number): WorkflowScope => ({ organism: where.organism, ws: where.ws, id, version, publishedBy: who.ownerGhii, owner: candidate.input.owner ?? who.owner });
  const prepared = await prepareWorkflowSave(storage, config, who.ownerGhii, who.owner, installedId, candidate.input, caller,
    { scope: scopeAt(rec.latest?.version ?? 0), mayRun: mayRunIn(deps, who), mayRead: readsWorkspace(deps, who) });
  if (!prepared.ok) return refusalOfSave(prepared);
  let prior = await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id);

  let version = rec.latest?.version ?? 0;
  if (rec.draft) {
    const pub = await publishWorkspaceOp(deps, opsCaller(who, config), {
      organismId: where.organism, ws: where.ws, namespace: TEAM_WF_NAMESPACE, id, viaWorkflows: true, expectDraft: draftBindingOfRecord(rec.draft),
    });
    if (!pub.ok) return refuse(pub.status, pub.code, pub.message, pub.details);
    rec = await readTeamRecord(storage, where, id);
    // The published record's version this publish made. Not what the record says now, which can be a later publish's.
    if (!pub.data.skipped) version += 1;
    await clearTeamDraft(storage, config.nodeId, where.organism, where.ws, id);
  }
  if (!rec.latest) return refuse(409, 'NOT_PUBLISHED', `The workflow "${id}" has no published version.`);
  const scope = scopeAt(version);

  // The consents given before this version are held against the version they were given for.
  const priorDef = prior ? await getWorkflow(storage, prior.holderGhii, prior.installedId) : null;
  await completeOldConsents(deps, where, id, priorDef, candidate.input);
  // The copy under the caller, on the version of the record read: another publish of the same person, or one that
  // took the workflow over and removed this copy, may have written it meanwhile.
  let at: PreparedSave = prepared;
  let saved: SaveResult = { ok: false };
  for (let i = 0; i < INSTALL_ATTEMPTS; i++) {
    saved = await writePreparedSave(storage, who.ownerGhii, installedId, at, who.principal, caller, { scope, expectedVersion: at.existing?.version ?? 0 });
    if (!saved.conflict) break;
    at = { ...at, existing: await storage.getMemory(who.ownerGhii, defKey(installedId)) };
    if (((at.existing?.value as WorkflowDef | undefined)?.scope?.version ?? 0) > version) break;
  }
  if (!saved.ok || !saved.def) {
    return saved.conflict ? installedByOther(id, version, await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id)) : refusalOfSave(saved);
  }
  const entry = { holderGhii: who.ownerGhii, installedId, version, at: new Date().toISOString() };
  for (let i = 0; i < INSTALL_ATTEMPTS; i++) {
    const claimed = await claimTeamEntry(storage, config.nodeId, where.organism, where.ws, id, entry, prior);
    if (claimed.ok) break;
    const { current } = claimed;
    // The same version under the same member: this person pressed twice, and it is installed.
    if (current?.holderGhii === who.ownerGhii && current.version === version) break;
    if (!current || current.version >= version || i === INSTALL_ATTEMPTS - 1) {
      if (current?.holderGhii !== who.ownerGhii) await dropInstalledCopy(deps, who.ownerGhii, installedId, version, hooks.beforeMove);
      return installedByOther(id, version, current);
    }
    prior = current;
  }
  // A new holder: the earlier member's installed copy stops running. Its runs stay in that
  // member's keyspace until they are folded, and their rows stay in the workspace; the entry
  // keeps that member's name (team-registry.ts `earlier`).
  let movedFrom: string | undefined;
  if (prior && prior.holderGhii !== who.ownerGhii) {
    movedFrom = prior.holderGhii;
    await dropInstalledCopy(deps, prior.holderGhii, prior.installedId, version, hooks.beforeMove);
    await endRunsOfGoneHolder(deps, prior, scope);
  }
  // Each agent step and ai step is the named member's to allow. The member who publishes allows
  // their own steps by publishing; every other member is asked, once per version of the step.
  const consents: TeamInstall['consents'] = [];
  for (const step of saved.def.steps) {
    const owner = step.by?.owner;
    if (!owner || !doerNeedsConsent(step)) continue;
    if (owner === who.owner) {
      await allowStepDirect(deps, owner, saved.def, scope, step);
      consents.push({ step: step.id, owner, state: 'allowed' });
    } else {
      const asked = await requestStepConsent(deps, saved.def, step, requesterOf(deps, who), who.owner, priorDef);
      consents.push({ step: step.id, owner, state: asked.state, ...(asked.requestId ? { request_id: asked.requestId } : {}) });
    }
  }
  const warnings = [
    ...(goneOwner ? [`${goneOwner}, the owner this version names, no longer reads the workspace, so ${who.owner} is its owner now.`] : []),
    ...(await hooks.afterInstall(saved.def, who.ownerGhii, saved.version) ?? []),
  ];
  return { ok: true, data: { id, version, installedId, holderGhii: who.ownerGhii, def: saved.def, consents, ...(movedFrom ? { movedFrom } : {}), ...(warnings.length ? { warnings } : {}) } };
}

export interface StepDoerView {
  step: string;
  kind: 'agent' | 'ai' | 'question';
  owner?: string;
  role?: 'admin' | 'member';
  /** A question put to a group: its id, its name (null when the organism no longer has it), and the members it goes to now. */
  group?: string;
  group_name?: string | null;
  group_members?: string[];
  agent?: string;
  /** For an agent step and an ai step: where the named member's consent stands. A question needs none. */
  consent?: ConsentState;
  allowed_at?: string;
  expires?: string;
  member: boolean;
}

/** Who does each step of an installed workspace workflow, and where each consent stands. */
export async function stepDoersOf(deps: TeamDeps, def: WorkflowDef): Promise<StepDoerView[]> {
  const scope = def.scope;
  if (!scope) return [];
  const out: StepDoerView[] = [];
  for (const step of def.steps) {
    const kind = consentKindOf(step) ?? 'question';
    const owner = step.by?.owner;
    const group = step.by?.group;
    // A group's members now: those who are active members and read the workspace (team-groups.ts).
    const groupMembers = group ? await groupAskees(deps, scope, group) : [];
    const member = owner ? (await deps.storage.getMembership(scope.organism, owner))?.status === 'active' : group ? groupMembers.length > 0 : true;
    const view: StepDoerView = {
      step: step.id, kind, member,
      ...(owner ? { owner } : {}), ...(step.by?.role ? { role: step.by.role } : {}),
      ...(group ? { group, group_name: (await findGroupNow(deps, scope.organism, group))?.name ?? null, group_members: groupMembers } : {}),
      ...(kind === 'agent' && typeof step.agent === 'string' ? { agent: step.agent } : {}),
    };
    if (owner && kind !== 'question') {
      const { state, consent } = await stepConsentOf(deps.storage, deps.config.nodeId, def, step);
      view.consent = state;
      if (state === 'allowed' && consent?.allowedAt) view.allowed_at = consent.allowedAt;
      if (consent?.expires) view.expires = consent.expires;
    }
    out.push(view);
  }
  return out;
}

/** How a workspace workflow's definition reads to its members: under its workspace id. */
const shownDef = (def: WorkflowDef): WorkflowDef => (def.scope ? { ...def, id: def.scope.id } : def);

export interface TeamWorkflowView {
  id: string;
  /** The installed definition, which is what runs; null when nothing is published yet. */
  def: WorkflowDef | null;
  /** `stopped` when the member who holds it no longer reads the workspace: it starts no run until a manager publishes it again (team-holder.ts). */
  installed: { version: number; holder: string; at: string; stopped?: true } | null;
  /** The owner the installed version names (an account name); null when nothing is installed. */
  owner: string | null;
  /** A draft that differs from the installed version, with who wrote it. */
  draft: { def: WorkflowDefInput | null; errors?: string[]; version: number; by: string; at: string } | null;
  /** The workspace's published version, when it is newer than the installed one. */
  published_version: number | null;
}

/** Whether a holder still reads the workspace; a list asks once for each holder. */
type HolderReads = (holderGhii: string) => Promise<boolean>;
const holderReadsOnce = (deps: TeamDeps, where: TeamWhere): HolderReads => {
  const known = new Map<string, Promise<boolean>>();
  return (holderGhii) => {
    if (!known.has(holderGhii)) known.set(holderGhii, holderReads(deps, holderGhii, where));
    return known.get(holderGhii)!;
  };
};

async function viewOf(
  deps: TeamDeps, id: string, rec: { latest: MemoryRecord | null; draft: MemoryRecord | null }, entry: TeamEntry | null, reads: HolderReads,
): Promise<TeamWorkflowView> {
  const def = entry ? await getWorkflow(deps.storage, entry.holderGhii, entry.installedId) : null;
  let draft: TeamWorkflowView['draft'] = null;
  if (rec.draft) {
    const got = inputOf(rec.draft.value);
    draft = {
      def: 'input' in got ? got.input : null, ...('errors' in got ? { errors: got.errors } : {}),
      version: rec.draft.version, by: localAccountName(rec.draft.ownerGaii), at: rec.draft.updatedAt,
    };
  }
  return {
    id,
    def: def ? shownDef(def) : null,
    installed: entry && def ? {
      version: entry.version, holder: localAccountName(entry.holderGhii), at: entry.at, ...(await reads(entry.holderGhii) ? {} : { stopped: true as const }),
    } : null,
    owner: entry ? ownerOfDef(def) : null,
    draft,
    published_version: rec.latest && (!entry || rec.latest.version > entry.version) ? rec.latest.version : null,
  };
}

export async function readTeamWorkflow(deps: TeamDeps, where: TeamWhere, id: string): Promise<TeamWorkflowView | null> {
  const rec = await readTeamRecord(deps.storage, where, id);
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, where.organism, where.ws, id);
  if (!rec.latest && !rec.draft && !entry) return null;
  return viewOf(deps, id, rec, entry, holderReadsOnce(deps, where));
}

/** Every workflow of a workspace: the installed ones with their last run, and the drafts not yet published. */
export async function listTeamWorkflows(deps: TeamDeps, where: TeamWhere): Promise<Array<TeamWorkflowView & { lastRun: unknown }>> {
  const base = `${wsKeyRoot(where)}${TEAM_WF_NAMESPACE}.`;
  const { items } = await deps.storage.listAllMemory({ prefix: base, limit: 2000, excludeVersionRows: true });
  const recs = new Map<string, { latest: MemoryRecord | null; draft: MemoryRecord | null }>();
  for (const r of items) {
    const rest = r.key.slice(base.length);
    const dot = rest.lastIndexOf('.');
    if (dot <= 0) continue;
    const id = rest.slice(0, dot);
    const copy = rest.slice(dot + 1);
    if (copy !== 'latest' && copy !== 'draft') continue;
    const cur = recs.get(id) ?? { latest: null, draft: null };
    cur[copy] = fresherRec(cur[copy], r);
    recs.set(id, cur);
  }
  const entries = new Map((await listTeamEntries(deps.storage, deps.config.nodeId, where.organism, where.ws)).map(e => [e.id, e]));
  const ids = [...new Set([...recs.keys(), ...entries.keys()])].sort();
  const out: Array<TeamWorkflowView & { lastRun: unknown }> = [];
  const reads = holderReadsOnce(deps, where);
  for (const id of ids) {
    const entry = entries.get(id) ?? null;
    const view = await viewOf(deps, id, recs.get(id) ?? { latest: null, draft: null }, entry, reads);
    const runs = entry && view.def ? await listRuns(deps.storage, entry.holderGhii, entry.installedId, { asOwner: false }) : [];
    const last = runs[0];
    out.push({
      ...view,
      // The last run with what a list says of it: its state, each step's state and the names of
      // the steps as that run had them. The whole definition snapshot stays with the run's own read.
      lastRun: last ? {
        runId: last.runId, status: last.status, mode: last.mode, startedAt: last.startedAt, endedAt: last.endedAt ?? null, reason: last.reason ?? null,
        steps: last.steps, vars: last.vars,
        defSnapshot: { steps: last.defSnapshot.steps.map(s => ({ id: s.id, description: s.description, ...(s.by ? { by: s.by } : {}) })), scope: last.defSnapshot.scope },
      } : null,
    });
  }
  return out;
}

/**
 * Remove a workspace workflow: its installed copy (with its runs when asked), its place in the
 * index and its workspace record. A manager of the workspace does this.
 */
export async function deleteTeamWorkflow(
  deps: TeamDeps, who: CallerContext, where: TeamWhere, id: string,
  opts: { withRuns?: boolean; beforeRemove?: (installedId: string, holderGhii: string, name: string) => Promise<void> } = {},
): Promise<TeamResult<{ id: string; deleted: true }>> {
  const stood = await teamStanding(deps, who, where); if (!stood.ok) return stood;
  if (!stood.standing.manager) return refuse(403, 'MANAGER_REQUIRED', 'A workspace workflow is deleted by a manager of its workspace.');
  const { storage, config } = deps;
  const rec = await readTeamRecord(storage, where, id);
  const entry = await readTeamEntry(storage, config.nodeId, where.organism, where.ws, id);
  if (!rec.latest && !rec.draft && !entry) return refuse(404, 'NOT_FOUND', `This workspace has no workflow "${id}".`);
  if (entry) {
    await opts.beforeRemove?.(entry.installedId, entry.holderGhii, id);
    await deleteWorkflow(storage, entry.holderGhii, entry.installedId, { withRuns: opts.withRuns });
    await removeTeamEntry(storage, config.nodeId, where.organism, where.ws, id);
  }
  if (rec.latest || rec.draft) {
    const del = await deleteRecordsBatchOp(deps, opsCaller(who, config), { organismId: where.organism, ws: where.ws, namespace: TEAM_WF_NAMESPACE, ids: [id], viaWorkflows: true });
    if (!del.ok) return refuse(del.status, del.code, del.message, del.details);
  }
  await clearTeamDraft(storage, config.nodeId, where.organism, where.ws, id);
  // The members' consents to its steps, and the requests that still wait for one, go with it.
  await dropWorkflowConsents(deps, where.organism, where.ws, id);
  return { ok: true, data: { id, deleted: true } };
}
