/**
 * @file src/services/workflow/subflow-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two operations on sub-workflows the REST routes and the MCP tools both run (workflow pipelines
 *   plan 5.4, landing L5), written once:
 *
 *   - COMPARE (read-only): a sub-workflow step's bound version against another version of its child (the version
 *     published now by default): what the contract gains and loses, and which steps of the parent would break. The
 *     check a person runs before moving the step to the new version with a save that names it.
 *   - FORK: copy one version of a workflow into a new workflow of the caller: a personal workflow into the caller's
 *     own workflows, a workspace workflow into a draft of the same workspace. The copy is a workflow of its own
 *     from then on, and a parent can be bound to it.
 *
 *   Who may: compare reads the parent by its own rules (the route's `enter` 'read'), and a workspace child's
 *   definition only when the caller reads that workspace. Fork reads the source by its own rules, and writes the
 *   copy through the save the copy's kind takes (saveWorkflow, saveTeamDraft), with every check those make.
 * @structure SubflowOpsRefusal · compareSubflowStep · forkWorkflow
 * @usage const out = await compareSubflowStep(deps, who, { holderGhii, id, where }, stepId, version);
 * @version-history
 *   2026-12-26 — A fork keeps a signal stored before SIGNAL_LIMITS (utils/signal-limits.ts).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { localAccountName } from '../../utils/gaii.js';
import { WORKFLOW_ID_RE, type WorkflowDef } from '../../models/workflow-schemas.js';
import { validateWorkflow, saveWorkflow, type SaveResult } from './store.js';
import { readWorkflow, defInputOf } from '../workflow-record/def-versions.js';
import { findChild, childDefAt, type ChildTarget } from './internal/subflow-validation.js';
import { deriveContract, diffContracts, contractBreaks, type ContractBreak, type ContractDiff, type WorkflowContract } from './internal/contract.js';
import { teamStanding, readTeamRecord, saveTeamDraft } from './team-store.js';
import type { TeamWhere } from './team-rules.js';
import type { WorkflowCaller } from '../workflow-authority/step-authority.js';

type Deps = { storage: Storage; config: AimeatConfig };

export interface SubflowOpsRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): SubflowOpsRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** The workflow a request is about: where its definition is held, the id it is held under, its workspace. */
export interface WorkflowAt { holderGhii: string; id: string; where?: TeamWhere }

async function contractAt(deps: Deps, t: ChildTarget, def: WorkflowDef): Promise<WorkflowContract> {
  const v = await validateWorkflow(deps.storage, deps.config, localAccountName(t.holderGhii), def, def.scope);
  const resolved = v.ok && v.resolved ? v.resolved : def.steps.map(s => ({ stepId: s.id, agents: [], offerId: '', success_signal: s.success_signal, required_to_function: s.required_to_function, when: s.when }));
  return deriveContract(def, resolved);
}

export interface SubflowCompare {
  step: string; workflow: string; ws?: string;
  /** The version the step is bound to, the version compared with, and the version published now. */
  bound_version: number; version: number; latest_version: number;
  contract: WorkflowContract;
  contract_diff: ContractDiff & { from_version: number; to_version: number; breaks: ContractBreak[] };
}

/**
 * Compare a sub-workflow step's bound version with `version` of its child (the version published now when
 * absent). The caller already reads the parent; a workspace child is compared only for a caller who reads its
 * workspace.
 */
export async function compareSubflowStep(deps: Deps, who: CallerContext, at: WorkflowAt, stepId: string, version?: number): Promise<{ ok: true; data: SubflowCompare } | SubflowOpsRefusal> {
  const stored = await readWorkflow(deps.storage, at.holderGhii, at.id);
  if (!stored) return refuse(404, 'NOT_FOUND', `Workflow "${at.id}" not found`);
  const parent = stored.def;
  const step = parent.steps.find(s => s.id === stepId);
  if (!step) return refuse(404, 'STEP_NOT_FOUND', `Workflow "${at.id}" has no step "${stepId}"`);
  if (step.action?.kind !== 'workflow') return refuse(400, 'NOT_A_SUBFLOW_STEP', `Step "${stepId}" runs no sub-workflow`);
  const a = step.action;
  const where = parent.scope ? { organism: parent.scope.organism, ws: parent.scope.ws } : undefined;
  const found = await findChild(deps, { holderGhii: at.holderGhii, ...(where ? { where } : {}) }, stepId, a);
  if (!found.ok) return refuse(404, found.code, found.message);
  const t = found.target;
  if (t.ws) {
    const stood = await teamStanding(deps, who, { organism: t.organism!, ws: t.ws });
    if (!stood.ok) return refuse(stood.status, stood.code, `You do not read workspace "${t.ws}", which holds "${a.workflow}": ${stood.message}`);
  }
  const bound = a.version ?? t.version;
  const to = version ?? t.version;
  const [fromDef, toDef] = await Promise.all([childDefAt(deps, t, bound), childDefAt(deps, t, to)]);
  if (!toDef) return refuse(404, 'SUBFLOW_VERSION_NOT_FOUND', `Version ${to} of "${a.workflow}" does not exist or is no longer kept; the version published now is ${t.version}`);
  const from = fromDef ? await contractAt(deps, t, fromDef) : { vars: [], reads: [], writes: [] };
  const contract = await contractAt(deps, t, toDef);
  const pv = await validateWorkflow(deps.storage, deps.config, localAccountName(at.holderGhii), parent, parent.scope);
  const parentResolved = pv.ok && pv.resolved ? pv.resolved : [];
  return { ok: true, data: {
    step: stepId, workflow: a.workflow, ...(t.ws ? { ws: t.ws } : {}), bound_version: bound, version: to, latest_version: t.version, contract,
    contract_diff: { from_version: bound, to_version: to, ...diffContracts(from, contract), breaks: contractBreaks(parent, parentResolved, stepId, a, from, contract) },
  } };
}

export interface ForkResult { id: string; forked_from: { id: string; version: number; ws?: string }; version?: number; draft_version?: number; organism?: string; ws?: string; save?: SaveResult }

/**
 * Copy `version` (the current one when absent) of a workflow into a new workflow `newId` of the caller: a personal
 * one into the caller's own workflows, a workspace one into a draft of the same workspace, which a manager publishes.
 */
export async function forkWorkflow(
  deps: Deps, who: CallerContext, caller: WorkflowCaller, source: WorkflowAt & { name: string }, newId: string, version?: number,
): Promise<{ ok: true; data: ForkResult } | SubflowOpsRefusal> {
  if (!WORKFLOW_ID_RE.test(newId)) return refuse(400, 'INVALID_INPUT', `new_id "${newId}" is no workflow id: a lowercase slug`);
  const found = await findChild(deps, { holderGhii: source.holderGhii, ...(source.where ? { where: source.where } : {}) }, 'fork', { kind: 'workflow', workflow: source.name });
  if (!found.ok) return refuse(404, 'NOT_FOUND', `Workflow "${source.name}" not found`);
  const v = version ?? found.target.version;
  const def = await childDefAt(deps, found.target, v);
  if (!def) return refuse(404, 'NOT_FOUND', `Version ${v} of workflow "${source.name}" does not exist or is no longer kept`);
  const input = defInputOf(def);
  const from = { id: source.name, version: v, ...(source.where ? { ws: source.where.ws } : {}) };
  if (source.where) {
    const taken = await readTeamRecord(deps.storage, source.where, newId);
    if (taken.latest || taken.draft) return refuse(409, 'ID_TAKEN', `This workspace already has a workflow "${newId}"`);
    const draft = await saveTeamDraft(deps, who, source.where, newId, { ...input, ...(def.owner ? { owner: def.owner } : {}) }, { storedDefinition: true });
    if (!draft.ok) return refuse(draft.status, draft.code, draft.message, draft.details);
    return { ok: true, data: { id: newId, forked_from: from, draft_version: draft.data.draft_version, organism: source.where.organism, ws: source.where.ws } };
  }
  const saved = await saveWorkflow(deps.storage, deps.config, who.ownerGhii, who.owner, newId, input, who.principal, caller, { expectedVersion: 0, storedDefinition: true });
  if (saved.conflict) return refuse(409, 'ID_TAKEN', `You already have a workflow "${newId}"`);
  if (saved.denied) return refuse(403, 'SCOPE_DENIED', saved.denied.message, { needed: saved.denied.needed });
  if (saved.refusal) return refuse(saved.refusal.status, saved.refusal.code, saved.refusal.message, saved.refusal.details);
  if (saved.costRefusal) return refuse(400, saved.costRefusal.code, saved.errors?.[0] ?? '', { cost: saved.costRefusal.cost });
  if (!saved.ok) return refuse(400, 'WORKFLOW_INVALID', (saved.errors ?? []).join('; '), { errors: saved.errors ?? [] });
  return { ok: true, data: { id: newId, forked_from: from, version: saved.version, save: saved } };
}
