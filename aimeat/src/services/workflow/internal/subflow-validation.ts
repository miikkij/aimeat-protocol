/**
 * @file src/services/workflow/internal/subflow-validation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a save checks of a workflow's sub-workflow steps (models/workflow-subflow.ts; workflow
 *   pipelines plan 5.4, landing L5), before anything is written:
 *
 *   - THE CHILD EXISTS where the step says. A personal workflow calls the owner's own personal workflows; a
 *     workspace workflow calls a published workflow of its own workspace or of another workspace of the same
 *     organism. Another organism, or a workspace the organism does not hold a published workflow in, is refused.
 *   - THE VERSION IS BOUND. A step that names no version is bound to the version the stored definition had for
 *     it, else to the version published now; the save writes it into the definition and says which. A newer
 *     version of the child changes nothing until a save names it, and that save answers the contract diff and
 *     refuses CONTRACT_BROKEN when a step of the parent would lose a record it reads, or a variable no longer
 *     fits, unless the save says accept_contract_change.
 *   - THE SAVER MAY RUN IT, with the authority a manual run of the child asks: each of its steps' words
 *     (step-authority.ts), and for a workspace child the workspace's read and write rule (`mayRun`, which the
 *     workspace save supplies; team-store.ts).
 *   - ITS VARIABLES FIT: every variable the step hands is one the child declares, and every variable the child
 *     declares with no default is handed.
 *   - THE TREE ENDS: no workflow appears twice on a path (A runs B runs A), and no path is more than
 *     SUBFLOW_MAX_DEPTH sub-workflows deep. Walked over the bound versions.
 *   - THE COST: a child that spends AI in a loop or a fan-out, or a paid child the parent repeats, makes the
 *     parent a paid repetition, so the parent needs maxCostUsd (COST_CAP_REQUIRED). The answer says each
 *     child's price and the tree's most paid calls and agent tasks.
 *
 *   store.ts imports this module, so the definition check (validateWorkflow) is handed over in `deps`.
 * @structure SubflowDeps · ParentAt · SubflowRefusal · ChildTarget · findChild · childDefAt · hasSubflows ·
 *   stepRepeats · treeOf · SubflowSaveView · checkSubflowsAtSave
 * @usage const sub = await checkSubflowsAtSave({ storage, config, validate }, { at, id, input, resolved, prior, caller });
 * @version-history
 *   v1.4.0 -- 2026-12-23 -- The caller's read rule is asked before a sub-workflow is looked up at every level of the tree, not
 *     only for the steps of the workflow being saved. One in a workspace the caller does not read is a line of `tree.unread`
 *     that names the step (F-bebf4c3985, security review portion 40).
 *   v1.3.0 -- 2026-12-23 -- The note of a first call with no upper bound is given for a function step and for a role
 *     with a model that has none; both were judged by the holder's chat model. The rule is firstCallUnbounded in
 *     cost-estimate.ts, which the price of a workflow asks too (security review portion 39).
 *   v1.2.0 -- 2026-12-09 -- nameOf is exported: the integrity check's walk names a workflow on a path as this one does (L6).
 *   v1.1.0 -- 2026-12-09 -- Security review of L5: the tree's child runs and step dispatches are counted and refused past
 *     SUBFLOW_TREE_MAX (finding 1); a workspace child's rule is asked before the child is looked up (finding 4).
 *   v1.0.0 -- 2026-12-09 -- Initial (workflow pipelines plan, landing L5).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import type { ResolvedStepSignals, WorkflowDef, WorkflowDefInput, WorkflowStep } from '../../../models/workflow-schemas.js';
import { SUBFLOW_MAX_DEPTH, SUBFLOW_TREE_MAX, type WorkflowChildAction } from '../../../models/workflow-subflow.js';
import { readWorkflow, getDefVersion, DEF_VERSIONS_KEEP } from '../../workflow-record/def-versions.js';
import { readTeamEntry } from '../team-registry.js';
import type { TeamWhere } from '../team-rules.js';
import { missingStepScopes, stepScopeRefusal, type WorkflowCaller } from '../../workflow-authority/step-authority.js';
import { deriveContract, diffContracts, contractBreaks, type WorkflowContract, type ContractDiff, type ContractBreak } from './contract.js';
import { paidSteps, paidRepetitions, maxPaidCalls } from './cost-paid.js';
import { firstCallUnbounded, ownerChatModel, NO_PRICE_NOTE } from './cost-estimate.js';
import { plannedStepModels, workflowCostView } from './call-model.js';
import { pastRuns } from './cost-save.js';
import { capUsd } from '../run-cost.js';
import { loopBlocks, loopsAround, loopRoundLimit } from './loop-validation.js';

type Validate = (ownerName: string, def: WorkflowDefInput | WorkflowDef, where?: TeamWhere) => Promise<{ ok: boolean; errors: string[]; resolved?: ResolvedStepSignals[] }>;

export interface SubflowDeps { storage: Storage; config: AimeatConfig; validate: Validate }

/** Where a workflow is held: the member whose engine keyspace has it, and its workspace for a workspace workflow. */
export interface ParentAt { holderGhii: string; where?: TeamWhere }

export interface SubflowRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }

/** The most sub-workflow steps one tree may hold, all levels together, so a check of it stays bounded. */
const TREE_MAX_STEPS = 250;

const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): SubflowRefusal =>
  ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** The workflow a step runs, found where the step says, with the version published now. */
export interface ChildTarget {
  holderGhii: string;
  /** The id the engine knows it by: the owner's own id, or a workspace workflow's installed id. */
  workflowId: string;
  /** The id as the step names it. */
  workflow: string;
  organism?: string;
  ws?: string;
  current: WorkflowDef;
  version: number;
}

const childOf = (s: WorkflowStep): WorkflowChildAction | null => (s.action?.kind === 'workflow' ? s.action : null);

/** Whether a definition has a sub-workflow step. */
export const hasSubflows = (def: { steps: WorkflowStep[] }): boolean => def.steps.some(s => !!childOf(s));

/** The workflow a sub-workflow step names, relative to the workflow it is a step of. */
export async function findChild(deps: Pick<SubflowDeps, 'storage' | 'config'>, at: ParentAt, step: string, action: WorkflowChildAction): Promise<{ ok: true; target: ChildTarget } | SubflowRefusal> {
  const where = at.where;
  if (!where) {
    if (action.ws || action.organism) return refuse(400, 'SUBFLOW_INVALID', `step "${step}": a personal workflow runs your own personal workflows; ws and organism are for a workspace workflow`);
    const own = await readWorkflow(deps.storage, at.holderGhii, action.workflow);
    if (!own) return refuse(400, 'SUBFLOW_NOT_FOUND', `step "${step}": you have no workflow "${action.workflow}"`);
    if (own.def.scope) return refuse(400, 'SUBFLOW_INVALID', `step "${step}": "${action.workflow}" is the installed copy of a workspace workflow; a personal workflow runs your own personal workflows`);
    return { ok: true, target: { holderGhii: at.holderGhii, workflowId: action.workflow, workflow: action.workflow, current: own.def, version: own.version } };
  }
  if (action.organism && action.organism !== where.organism) {
    return refuse(400, 'SUBFLOW_OTHER_ORGANISM', `step "${step}": a sub-workflow is a workflow of the same organism; organism "${action.organism}" is another one`);
  }
  const ws = action.ws ?? where.ws;
  const entry = await readTeamEntry(deps.storage, deps.config.nodeId, where.organism, ws, action.workflow);
  const installed = entry ? await readWorkflow(deps.storage, entry.holderGhii, entry.installedId) : null;
  if (!entry || !installed?.def.scope) {
    return refuse(400, 'SUBFLOW_NOT_FOUND', `step "${step}": workspace "${ws}" of this organism has no published workflow "${action.workflow}". A draft runs nothing until a manager publishes it`);
  }
  return { ok: true, target: {
    holderGhii: entry.holderGhii, workflowId: entry.installedId, workflow: action.workflow, organism: where.organism, ws,
    current: installed.def, version: installed.def.scope.version,
  } };
}

/**
 * One version of the child's definition: a personal workflow's kept version (def-versions.ts), or the
 * workspace version a workspace workflow's installed copy had, read from that copy's kept versions. Null
 * when that version is not kept.
 */
export async function childDefAt(deps: Pick<SubflowDeps, 'storage'>, target: ChildTarget, version: number): Promise<WorkflowDef | null> {
  if (!target.ws) return getDefVersion(deps.storage, target.holderGhii, target.workflowId, version);
  if (target.current.scope?.version === version) return target.current;
  const kept = await deps.storage.listMemoryHistory(target.holderGhii, `workflows.def.${target.workflowId}`, { limit: DEF_VERSIONS_KEEP });
  const hit = kept.map(k => k.value as WorkflowDef).filter(d => d?.scope?.version === version)
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  return hit ?? null;
}

/** How a workflow is named on a path of the tree: the same workflow is the same name, whatever its version. */
export const nameOf = (at: ParentAt, id: string): string => (at.where ? `${at.where.organism}/${at.where.ws}/${id}` : `${at.holderGhii}/${id}`);
const shown = (name: string): string => name.split('/').pop() ?? name;

/** How many times one execution of the parent runs a step: the rounds of the loops around it, its branches, its attempts. */
export function stepRepeats(def: Pick<WorkflowDef, 'steps' | 'loops'>, step: WorkflowStep): number {
  const rounds = loopsAround(def, step.id, loopBlocks(def)).reduce((p, l) => p * loopRoundLimit(l), 1);
  return rounds * (step.for_each?.max ?? 1) * (1 + (step.retry?.max ?? 0));
}

/** What a tree of workflows may do in one run of its top: paid calls, agent tasks, and whether it pays inside a repetition. */
interface TreeInfo {
  paid: boolean; repeatedPaid: boolean; paidCalls: number; agentTasks: number;
  /** Child runs and step dispatches one run of this workflow may make, its sub-workflows' included (SUBFLOW_TREE_MAX). */
  size: number;
  /** A paid step's model has no price on this node: its first call goes alone and may pass the cap (call-bound.ts). */
  unpriced: boolean;
}

/** Whether the first call of a paid step of `def` has no upper bound: the rule the price of a workflow asks too (cost-estimate.ts). */
const hasUnpriced = async (deps: SubflowDeps, holderGhii: string, def: Pick<WorkflowDef, 'steps'>, paid: ReturnType<typeof paidSteps>, chatModel: string | undefined): Promise<boolean> =>
  firstCallUnbounded(def, paid, await plannedStepModels(deps, holderGhii, def), chatModel);

function ownInfo(def: Pick<WorkflowDef, 'steps' | 'loops'>, resolved: ResolvedStepSignals[]): Omit<TreeInfo, 'unpriced'> & { steps: ReturnType<typeof paidSteps> } {
  const paid = paidSteps(def, resolved);
  let agentTasks = 0;
  let size = 0;
  for (const s of def.steps) {
    if (s.action?.kind === 'workflow') continue;
    const agents = !s.action || s.action.kind === 'agent' ? (Array.isArray(s.agent) ? s.agent.length : 1) : 1;
    size += stepRepeats(def, s) * agents;
    if (s.action && s.action.kind !== 'agent') continue;
    agentTasks += stepRepeats(def, s) * agents;
  }
  return { paid: paid.length > 0, repeatedPaid: paidRepetitions(def, paid).length > 0, paidCalls: maxPaidCalls(paid), agentTasks, size, steps: paid };
}

/** What one walk of a tree carries along. */
interface TreeWalk {
  /** The sub-workflow steps the walk may still read. */
  steps: number;
  priced?: { chatModel?: string };
  /** Whether the caller reads a workspace, asked before a sub-workflow there is looked up. */
  reads: (where: TeamWhere) => Promise<boolean>;
  /** One line per step whose sub-workflow is in a workspace the caller does not read. */
  unread: Set<string>;
}

/**
 * The line of a step whose sub-workflow is in a workspace the caller does not read. It is the same whatever
 * that workspace holds, so it does not tell whether the sub-workflow exists (F-bebf4c3985).
 */
const unreadLine = (step: string, of?: string): string =>
  `step "${step}"${of ? ` of "${of}"` : ''} runs a workflow of a workspace you do not read: it is not checked here, and its cost and tasks are not counted`;

/**
 * Walk the tree under `def` over the bound versions: refuse a workflow that appears twice on a path and a path
 * deeper than SUBFLOW_MAX_DEPTH, and add up what the tree may do. `path` holds the names from the top down to `def`.
 */
async function treeOf(
  deps: SubflowDeps, at: ParentAt, def: Pick<WorkflowDef, 'steps' | 'loops'>, path: string[], budget: TreeWalk, errors: string[],
  resolved: ResolvedStepSignals[] = [],
): Promise<TreeInfo> {
  const { steps: paid, ...own } = ownInfo(def, resolved);
  // Asked only for the tree the save answers of (`budget.priced`), not for each child's own share.
  const info: TreeInfo = { ...own, unpriced: !!budget.priced && await hasUnpriced(deps, at.holderGhii, def, paid, budget.priced.chatModel) };
  for (const s of def.steps) {
    const a = childOf(s);
    if (!a) continue;
    if (--budget.steps < 0) { if (budget.steps === -1) errors.push(`the sub-workflows hold more than ${TREE_MAX_STEPS} sub-workflow steps together; a tree that large is not checked`); return info; }
    // Another organism is refused by findChild before it reads anything there.
    if (at.where && (!a.organism || a.organism === at.where.organism) && !(await budget.reads({ organism: at.where.organism, ws: a.ws ?? at.where.ws }))) {
      budget.unread.add(unreadLine(s.id, path.length > 1 ? shown(path[path.length - 1]!) : undefined));
      info.size += stepRepeats(def, s);
      continue;
    }
    const found = await findChild(deps, at, s.id, a);
    if (!found.ok) { if (path.length > 1) errors.push(`in "${shown(path[path.length - 1]!)}": ${found.message}`); continue; }
    const t = found.target;
    const childAt: ParentAt = { holderGhii: t.holderGhii, ...(t.ws ? { where: { organism: t.organism!, ws: t.ws } } : {}) };
    const name = nameOf(childAt, t.workflow);
    if (path.includes(name)) {
      const loop = [...path.slice(path.indexOf(name)), name].map(shown).join(' → ');
      errors.push(`step "${s.id}"${path.length > 1 ? ` of "${shown(path[path.length - 1]!)}"` : ''}: sub-workflows run each other in a cycle: ${loop}`);
      continue;
    }
    if (path.length > SUBFLOW_MAX_DEPTH) {
      errors.push(`step "${s.id}"${path.length > 1 ? ` of "${shown(path[path.length - 1]!)}"` : ''}: sub-workflows nest more than ${SUBFLOW_MAX_DEPTH} levels deep (${[...path, name].map(shown).join(' → ')})`);
      continue;
    }
    const child = await childDefAt(deps, t, a.version ?? t.version);
    if (!child) { errors.push(`step "${s.id}": version ${a.version ?? t.version} of "${t.workflow}" is not kept`); continue; }
    const sub = await treeOf(deps, childAt, child, [...path, name], budget, errors);
    const n = stepRepeats(def, s);
    info.paid ||= sub.paid;
    info.unpriced ||= sub.unpriced;
    info.repeatedPaid ||= sub.repeatedPaid || (sub.paid && n > 1);
    info.paidCalls += sub.paidCalls * n;
    info.agentTasks += sub.agentTasks * n;
    // Each run of the child is one child run, and makes what its own tree makes.
    info.size += n * (1 + sub.size);
  }
  return info;
}

/** What the save answers of one sub-workflow step. */
export interface SubflowSaveView {
  step: string;
  workflow: string;
  version: number;
  /** The version published now, when the step is bound to an older one. */
  latest_version: number;
  /** True when this save chose the version because the step named none. */
  bound_now: boolean;
  organism?: string;
  ws?: string;
  contract: WorkflowContract;
  /** Set when this save moved the step to another version: what changed, and what in this workflow it breaks. */
  contract_diff?: ContractDiff & { from_version: number; to_version: number; breaks: ContractBreak[] };
  cost: { paid: boolean; paid_in_repetition: boolean; max_paid_calls: number; max_agent_tasks: number; worst_case_usd: number | null; runs_per_run: number };
}

export interface SubflowTreeView {
  max_paid_calls: number; max_agent_tasks: number; worst_case_usd: number | null; paid: boolean; note?: string;
  /** The steps whose sub-workflow is in a workspace the caller does not read, one line each: nothing of it is in the numbers. */
  unread?: string[];
}

export interface SubflowSaveArgs {
  at: ParentAt;
  /** The workflow's id as its workspace or its owner names it. */
  id: string;
  /** The definition being saved; a step that names no version gets the bound one written into it. */
  input: WorkflowDefInput;
  resolved: ResolvedStepSignals[];
  /** The stored definition, whose bound versions hold for a step that names none. */
  prior?: WorkflowDef | null;
  /** The saving principal, asked each step word of the child. Absent: a save by the node itself, not asked. */
  caller?: WorkflowCaller;
  /** A workspace child: the workspace rule a manual run there asks of the saver (team-store.ts). */
  mayRun?: (where: TeamWhere) => Promise<SubflowRefusal | null>;
  /** Whether the caller reads a workspace, asked for every level of the tree before a sub-workflow there is looked up. Absent: `mayRun` answers. */
  mayRead?: (where: TeamWhere) => Promise<boolean>;
  /** The contract change breaks nothing the save refuses: accept_contract_change. */
  acceptBreaks?: boolean;
}

/** The child's contract at one version: its definition resolved as a save resolves it, else its own signals. */
async function contractOf(deps: SubflowDeps, t: ChildTarget, def: WorkflowDef): Promise<{ contract: WorkflowContract; resolved: ResolvedStepSignals[] }> {
  const v = await deps.validate(localAccountName(t.holderGhii), def, def.scope ?? undefined);
  const resolved = v.ok && v.resolved ? v.resolved : def.steps.map(s => ({ stepId: s.id, agents: [], offerId: '', success_signal: s.success_signal, required_to_function: s.required_to_function, when: s.when }));
  return { contract: deriveContract(def, resolved), resolved };
}

/**
 * The save's check of every sub-workflow step of `input` (see the file comment). On success the bound versions
 * are written into `input` and the answer says each child's contract and price and the tree's; on a refusal
 * nothing of `input` is changed that the caller would write.
 */
export async function checkSubflowsAtSave(deps: SubflowDeps, args: SubflowSaveArgs): Promise<{ ok: true; subflows: SubflowSaveView[]; tree: SubflowTreeView } | SubflowRefusal> {
  const { at, input } = args;
  const priorSteps = new Map((args.prior?.steps ?? []).map(s => [s.id, s]));
  const views: SubflowSaveView[] = [];
  const bound = new Map<string, number>();
  const contractChanges: SubflowSaveView[] = [];
  const unread = new Set<string>();
  const asked = new Map<string, Promise<boolean>>();
  const reads = (where: TeamWhere): Promise<boolean> => {
    const key = `${where.organism}/${where.ws}`;
    let answer = asked.get(key);
    if (!answer) {
      answer = args.mayRead ? args.mayRead(where) : args.mayRun ? args.mayRun(where).then(denied => !denied) : Promise.resolve(false);
      asked.set(key, answer);
    }
    return answer;
  };
  for (const s of input.steps as WorkflowStep[]) {
    const a = childOf(s);
    if (!a) continue;
    // A workspace child: the workspace's rule is asked before anything in it is looked up, so a saver who may not run
    // there gets the same refusal whatever the workspace holds (security review of L5, finding 4).
    if (at.where) {
      if (a.organism && a.organism !== at.where.organism) return refuse(400, 'SUBFLOW_OTHER_ORGANISM', `step "${s.id}": a sub-workflow is a workflow of the same organism; organism "${a.organism}" is another one`);
      const ws = a.ws ?? at.where.ws;
      if (!args.mayRun) return refuse(403, 'ACCESS_DENIED', `step "${s.id}": the workspace rule for running workflows of "${ws}" could not be asked`);
      const denied = await args.mayRun({ organism: at.where.organism, ws });
      if (denied) return refuse(denied.status, denied.code, `step "${s.id}" runs a workflow of workspace "${ws}", where you may not run workflows: ${denied.message}`, denied.details);
      // A preflight asks no right to run, so what it answers of the child is asked here.
      if (!(await reads({ organism: at.where.organism, ws }))) { unread.add(unreadLine(s.id)); continue; }
    }
    const found = await findChild(deps, at, s.id, a);
    if (!found.ok) return found;
    const t = found.target;
    // The version: as the step names it, else as the stored definition bound it to the same workflow, else today's.
    const before = priorSteps.get(s.id);
    const was = before ? childOf(before) : null;
    const sameChild = !!was && was.workflow === a.workflow && (was.ws ?? '') === (a.ws ?? '') && typeof was.version === 'number';
    const version = a.version ?? (sameChild ? was!.version! : t.version);
    const def = await childDefAt(deps, t, version);
    if (!def) return refuse(400, 'SUBFLOW_VERSION_NOT_FOUND', `step "${s.id}": version ${version} of "${a.workflow}" does not exist or is no longer kept; the version published now is ${t.version}`);
    bound.set(s.id, version);
    // The saver may run the child as a manual run of it asks: its steps' words, and its workspace's rule.
    if (args.caller) {
      const missing = missingStepScopes(def, args.caller, 'full');
      if (missing.length) {
        const r = stepScopeRefusal(missing);
        return refuse(403, 'SCOPE_DENIED', `step "${s.id}" runs "${a.workflow}": ${r.message}`, { needed: r.needed });
      }
    }
    // The variables: each handed one is declared by the child, each the child requires is handed.
    const declared = new Map((def.vars ?? []).map(v => [v.name, v]));
    const handed = Object.keys(a.vars ?? {});
    const unknown = handed.filter(v => !declared.has(v));
    const lacking = [...declared.values()].filter(v => v.default === undefined && !handed.includes(v.name)).map(v => v.name);
    if (unknown.length || lacking.length) {
      return refuse(400, 'SUBFLOW_VARS', `step "${s.id}": ${[
        unknown.length ? `"${a.workflow}" version ${version} does not take ${unknown.map(v => `"${v}"`).join(', ')}` : '',
        lacking.length ? `"${a.workflow}" version ${version} needs ${lacking.map(v => `"${v}"`).join(', ')} in the step's vars` : '',
      ].filter(Boolean).join('; ')}`);
    }
    const { contract, resolved } = await contractOf(deps, t, def);
    const view: SubflowSaveView = {
      step: s.id, workflow: a.workflow, version, latest_version: t.version, bound_now: a.version === undefined,
      ...(t.organism ? { organism: t.organism } : {}), ...(t.ws ? { ws: t.ws } : {}), contract,
      cost: { paid: false, paid_in_repetition: false, max_paid_calls: 0, max_agent_tasks: 0, worst_case_usd: null, runs_per_run: stepRepeats(input as WorkflowDef, s) },
    };
    // A move to another version of the same workflow: the diff, and what it breaks in this workflow.
    if (sameChild && was!.version !== version) {
      const old = await childDefAt(deps, t, was!.version!);
      const from = old ? (await contractOf(deps, t, old)).contract : { vars: [], reads: [], writes: [] };
      view.contract_diff = { from_version: was!.version!, to_version: version, ...diffContracts(from, contract),
        breaks: contractBreaks(input as WorkflowDef, args.resolved, s.id, a, from, contract) };
      if (view.contract_diff.breaks.length) contractChanges.push(view);
    }
    // The child's price: its own repetitions' worst case, from its past runs or its models' prices.
    const childInfo = ownInfo(def, resolved);
    const cv = childInfo.repeatedPaid ? await workflowCostView(deps, t.holderGhii, def, resolved, await pastRuns(deps.storage, t.holderGhii, t.workflowId)) : null;
    view.cost.worst_case_usd = cv?.worst_case_usd ?? null;
    views.push(view);
  }
  if (contractChanges.length && !args.acceptBreaks) {
    const lines = contractChanges.flatMap(v => v.contract_diff!.breaks.map(b => `step "${b.step}": ${b.reason === 'reads-key-no-longer-written'
      ? `reads "${b.key}", which "${v.workflow}" version ${v.version} no longer writes`
      : b.reason === 'var-no-longer-accepted' ? `hands "${b.var}", which "${v.workflow}" version ${v.version} no longer takes`
        : `does not hand "${b.var}", which "${v.workflow}" version ${v.version} requires`}`));
    return refuse(409, 'CONTRACT_BROKEN', `Moving to the new version breaks this workflow: ${lines.join('; ')}. Fix those steps, or save again with accept_contract_change: true.`,
      { subflows: contractChanges.map(v => ({ step: v.step, workflow: v.workflow, contract_diff: v.contract_diff })) });
  }
  // The tree over the bound versions: no cycle, no path too deep, and what it may do.
  const bindings = { ...input, steps: (input.steps as WorkflowStep[]).map(s => (bound.has(s.id) && childOf(s) ? { ...s, action: { ...childOf(s)!, version: bound.get(s.id)! } } : s)) };
  const errors: string[] = [];
  const top = nameOf(at, args.id);
  const chatModel = await ownerChatModel(deps.storage, deps.config, at.holderGhii);
  const tree = await treeOf(deps, at, bindings as WorkflowDef, [top], { steps: TREE_MAX_STEPS, priced: chatModel ? { chatModel } : {}, reads, unread }, errors, args.resolved);
  // One run of the whole tree is bounded, as one definition's fan-outs are (security review of L5, finding 1).
  if (tree.size > SUBFLOW_TREE_MAX) {
    errors.push(`one run of this workflow and its sub-workflows may make ${tree.size} child runs and step dispatches, more than ${SUBFLOW_TREE_MAX}; `
      + 'lower a for_each.max, a loop\'s rounds or a retry\'s max here or in a sub-workflow');
  }
  if (errors.length) return refuse(400, 'SUBFLOW_TREE', errors.join('; '), { errors, ...(tree.size > SUBFLOW_TREE_MAX ? { size: tree.size, max: SUBFLOW_TREE_MAX } : {}) });
  // Each child's share of the tree, for the answer.
  for (const v of views) {
    const s = bindings.steps.find(x => x.id === v.step)!;
    const found = await findChild(deps, at, v.step, childOf(s)!);
    if (!found.ok) continue;
    const child = await childDefAt(deps, found.target, v.version);
    if (!child) continue;
    const childAt: ParentAt = { holderGhii: found.target.holderGhii, ...(found.target.ws ? { where: { organism: found.target.organism!, ws: found.target.ws } } : {}) };
    const sub = await treeOf(deps, childAt, child, [top, nameOf(childAt, v.workflow)], { steps: TREE_MAX_STEPS, reads, unread }, []);
    v.cost = { ...v.cost, paid: sub.paid, paid_in_repetition: sub.repeatedPaid, max_paid_calls: sub.paidCalls, max_agent_tasks: sub.agentTasks };
  }
  // A child that pays inside a repetition, or a paid child this workflow repeats, makes this workflow a paid repetition.
  const paidChild = views.find(v => v.cost.paid_in_repetition || (v.cost.paid && v.cost.runs_per_run > 1));
  if (paidChild && capUsd(input) === null) {
    return refuse(400, 'COST_CAP_REQUIRED', `maxCostUsd is required: step "${paidChild.step}" runs "${paidChild.workflow}", which spends AI ${paidChild.cost.paid_in_repetition ? 'inside a loop or a fan-out' : 'and this workflow runs it more than once'}, `
      + `so a run of the whole tree could make up to ${tree.paidCalls} paid AI calls. Set maxCostUsd, the most one run of this workflow and its sub-workflows may spend on AI in US dollars.`,
      { tree: { max_paid_calls: tree.paidCalls, max_agent_tasks: tree.agentTasks } });
  }
  // Bound: the versions go into the definition the caller writes.
  for (const s of input.steps as WorkflowStep[]) { const a = childOf(s); if (a && bound.has(s.id)) a.version = bound.get(s.id)!; }
  const known = views.every(v => !v.cost.paid || v.cost.worst_case_usd !== null);
  const worst = known ? Math.round(views.reduce((n, v) => n + (v.cost.worst_case_usd ?? 0) * v.cost.runs_per_run, 0) * 1e6) / 1e6 : null;
  return { ok: true, subflows: views, tree: {
    max_paid_calls: tree.paidCalls, max_agent_tasks: tree.agentTasks, worst_case_usd: tree.paid ? worst : 0, paid: tree.paid,
    // A model with no price: its first call cannot be held at an upper bound, so it goes alone (call-bound.ts).
    ...(tree.paid && tree.unpriced ? { note: NO_PRICE_NOTE } : {}),
    ...(unread.size ? { unread: [...unread] } : {}),
  } };
}
