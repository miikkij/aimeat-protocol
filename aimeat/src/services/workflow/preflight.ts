/**
 * @file src/services/workflow/preflight.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person is told before a run starts (design canvas "AIMEAT Työnkulkujen sivu",
 *   the confirmation): which agents get a task, which steps are already satisfied in memory and
 *   will be skipped, how long the run may take, what the last real run took, and the variables the
 *   run would resolve to. The signals are evaluated against memory now, the way a check does, but
 *   nothing is persisted: a preflight is a question, not a run and not a check.
 *
 *   It reads and spends what a check reads and spends: every step's signals are evaluated against
 *   the whole owner scope, and with `llm.approved` the node's model judges each llm leaf. So the
 *   caller pays the same words the run door charges for that work (step-authority.ts, signals-only
 *   mode), and the model call goes out as that caller (ai-caller.ts), not as the workflow's saver.
 * @structure preflightWorkflow
 * @usage const p = await preflightWorkflow({ storage, config, engine }, ownerGhii, ownerName, id, vars, caller);
 * @version-history
 *   v1.8.0 — 2026-12-23 — A sub-workflow in a workspace the caller does not read is a line of `tree.unread`, and its version
 *     and price are left out, as the integrity findings leave it out (F-bebf4c3985, security review portion 40).
 *   v1.7.1 — 2026-12-23 — `cost` is of the model each step's call goes to (call-model.ts workflowCostView; portion 39).
 *   v1.7.0 — 2026-12-23 — Values that cannot complete a check's key answer the reason instead of an error; a judge call
 *     that does not fit the cost cap sends no notice, since no run stands behind a preflight (cost-guards.ts
 *     admitJudgeCall; security review portion 39, F-19cbc959ce, F-ba3f5a4bbc).
 *   v1.6.0 — 2026-12-09 — `integrity`: the integrity findings of the workflow and its sub-workflows (integrity-check.ts);
 *     `opts.mayRead` is the workspace read rule asked before a sub-workflow of another workspace is checked (landing L6).
 *   v1.5.0 — 2026-12-09 — `subflows` and `tree`: each sub-workflow step's bound version and price, and the whole tree's
 *     most paid calls, agent tasks and worst case (subflow-validation.ts; landing L5).
 *   v1.4.0 — 2026-12-08 — `cost`, the price of a paid loop or fan-out, and `tasks`, the most agent tasks repeated agent
 *     steps give (cost-estimate.ts; cost guards, landing L4b).
 *   v1.3.0 — 2026-12-08 — `maxBranches` (the largest fan-out), and per step `maxBranches` and `join`; a fan-out step's
 *     output is not read now, since its keys are per branch (workflow pipelines plan, landing L4).
 *   v1.2.0 — 2026-12-08 — `maxRounds`: the most times one step may run, over its loops (loop-validation.ts; L3).
 *   v1.1.1 — 2026-12-05 — The definition is validated under its own scope, so a workspace workflow is judged by the team rules.
 *   v1.1.0 — 2026-10-20 — The caller is asked for the words a signals-only run costs, and the
 *     preflight run's aiCaller is that caller. The route was gated on workflow:read alone and passed
 *     no caller, so a principal holding it read the owner's records and spent the owner's AI, once
 *     per call, with no run record and no per-run cost cap (secaudit 2026-10,
 *     wf-preflight-skips-step-authority).
 *   2026-10-15 — A missing workflow is answered with `notFound: true` (feature-list audit #87).
 *   v1.0.0 — 2026-08-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { WorkflowEngine } from './engine.js';
import type { WorkflowRun, WorkflowRunStep } from '../../models/workflow-schemas.js';
import { getWorkflow, validateWorkflow, validatorOf, listRuns } from './store.js';
import { buildEvalCtx } from './internal/eval-context.js';
import { evaluateSignal } from './signal-eval.js';
import { aiCallerForStart } from './internal/ai-caller.js';
import { missingStepScopes, stepScopeRefusal, type WorkflowCaller } from '../workflow-authority/step-authority.js';
import { maxRounds } from './internal/loop-validation.js';
import { tasksViewOf, type CostView, type TasksView } from './internal/cost-estimate.js';
import { workflowCostView } from './internal/call-model.js';
import { logger } from '../../utils/logger.js';
import { checkSubflowsAtSave, hasSubflows, type SubflowSaveView, type SubflowTreeView } from './internal/subflow-validation.js';
import { checkWorkflow } from './integrity-check.js';
import type { IntegrityFinding } from './internal/integrity.js';
import type { TeamWhere } from './team-rules.js';
import { startKeyErrors } from './internal/start-keys.js';

export interface PreflightStep {
  id: string;
  kind: string;
  agents: string[];
  offer: string;
  after: string[];
  timeoutMin: number;
  /** What memory says now: green = already produced, input-red = its input is missing, output-red = not produced. */
  now: 'green' | 'input-red' | 'output-red';
  /** True when skip_done is on and the step is green now, so a run would not dispatch it. */
  willSkip: boolean;
  /** A fan-out step: the most branches it may dispatch (for_each.max). */
  maxBranches?: number;
  /** A step that starts when some of its predecessors produced: its join. */
  join?: { mode: string; count?: number; rest?: string };
}

export interface Preflight {
  workflowId: string;
  vars: Record<string, string>;
  agents: string[];
  steps: PreflightStep[];
  willRun: string[];
  skipDone: boolean;
  /** The longest chain of step timeouts along the after-edges: the most a run may take before every step has timed out. */
  maxMinutes: number;
  lastRun: { startedAt: string; endedAt?: string; status: string; durationMs?: number } | null;
  /** The most times one step may run in a run, over the loops around it (the limits of nested loops multiplied); 1 without loops. */
  maxRounds: number;
  /** The most branches one fan-out step may dispatch at once (the largest for_each.max); 1 without fan-out. */
  maxBranches: number;
  /** A workflow with a paid loop or fan-out: its price, null where no estimate exists (cost-estimate.ts). */
  cost?: CostView;
  /** Agent steps in a loop or fan-out: the most tasks one run may give. */
  tasks?: TasksView;
  /** Sub-workflow steps: each child's bound version, the version published now and its price (subflow-validation.ts). */
  subflows?: Array<Omit<SubflowSaveView, 'contract' | 'contract_diff'>>;
  /** With subflows: what one run of the whole tree may do, its most paid calls, agent tasks and worst case. */
  tree?: SubflowTreeView;
  /** The integrity findings of the workflow and its sub-workflows (integrity-check.ts): loose ends, steps that never run, missing timeouts. */
  integrity?: IntegrityFinding[];
}

/**
 * `notFound` is set when the workflow does not exist, so the route answers 404 NOT_FOUND rather than
 * a stale-offer refusal. `denied` is set when the caller lacks a word the same work costs on the run
 * door (step-authority.ts), so the route answers 403 SCOPE_DENIED in its usual shape.
 */
export type PreflightResult =
  | { ok: true; preflight: Preflight }
  | { ok: false; errors: string[]; notFound?: true; denied?: { needed: string[]; message: string } };

const HUMAN_TIMEOUT_MIN = 1440;

export async function preflightWorkflow(
  deps: { storage: Storage; config: AimeatConfig; engine: WorkflowEngine },
  ownerGhii: string,
  ownerName: string,
  workflowId: string,
  varOverrides?: Record<string, string>,
  /** The principal asking. Absent only where no door was crossed; every door passes one. */
  caller?: WorkflowCaller,
  /** `mayRead`: whether the caller reads a workspace, asked before a sub-workflow there is checked (team-store.ts readsWorkspace); absent, none is read. */
  opts: { mayRead?: (where: TeamWhere) => Promise<boolean> } = {},
): Promise<PreflightResult> {
  const { storage, config, engine } = deps;
  const def = await getWorkflow(storage, ownerGhii, workflowId);
  if (!def) return { ok: false, errors: [`workflow "${workflowId}" not found`], notFound: true };
  // A preflight evaluates every signal and asks the model about every llm leaf, which is what a
  // signals-only run does and what the run door charges memory:read and ai:use for. Refused before
  // anything is read or any model is called. The owner in person passes, as they pass every door.
  if (caller) {
    const missing = missingStepScopes(def, caller, 'signals-only');
    if (missing.length > 0) {
      const refusal = stepScopeRefusal(missing);
      return { ok: false, errors: [refusal.message], denied: { needed: refusal.needed, message: refusal.message } };
    }
  }
  const v = await validateWorkflow(storage, config, ownerName, def, def.scope);
  if (!v.ok || !v.resolved) return { ok: false, errors: v.errors };

  // The same run object startRun builds, minus the persist: the eval context reads memory through it.
  const runId = randomUUID();
  const vars = engine.resolveVars(def, varOverrides, runId);
  // A run started with these values would be refused for the same reason (start-keys.ts).
  const unbuilt = startKeyErrors(def, v.resolved, vars);
  if (unbuilt.length > 0) return { ok: false, errors: unbuilt };
  const steps: Record<string, WorkflowRunStep> = {};
  for (const s of def.steps) steps[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [] };
  const run: WorkflowRun = {
    runId, workflowId, defSnapshot: def, resolved: v.resolved, vars,
    mode: 'signals-only', keyPrefix: '', status: 'running', steps, startedAt: new Date().toISOString(),
    // The judge of an llm leaf runs as the principal asking, as it does on a run (ai-caller.ts): the
    // owner's model list, policy and daily cap for that principal apply to this spend.
    aiCaller: await aiCallerForStart(storage, def, caller),
  };
  const ctx = buildEvalCtx(storage, config, ownerGhii, run);
  const resolved = new Map(v.resolved.map(r => [r.stepId, r]));

  const out: PreflightStep[] = [];
  for (const step of def.steps) {
    const r = resolved.get(step.id);
    const kind = step.action?.kind ?? 'agent';
    const timeoutMin = step.timeout_min ?? (kind === 'human-input' ? HUMAN_TIMEOUT_MIN : 60);
    let now: PreflightStep['now'] = 'output-red';
    const input = r?.required_to_function && r.required_to_function !== 'none'
      ? await evaluateSignal(r.required_to_function, ctx) : { ok: true };
    if (!input.ok) now = 'input-red';
    // A fan-out step's output is per branch; its branches exist only once a run reads its list.
    else if (step.for_each) now = 'output-red';
    else if (r?.success_signal) now = (await evaluateSignal(r.success_signal, ctx)).ok ? 'green' : 'output-red';
    const agents = r?.agents ?? (Array.isArray(step.agent) ? step.agent : step.agent ? [step.agent] : []);
    out.push({
      id: step.id, kind, agents, offer: step.offer ?? kind, after: step.after ?? [], timeoutMin, now,
      willSkip: !!def.skip_done && now === 'green',
      ...(step.for_each ? { maxBranches: step.for_each.max } : {}),
      ...(step.join && step.join.mode !== 'all' ? { join: step.join } : {}),
    });
  }

  // The longest timeout chain along the after-edges, in definition order (the graph is a DAG, and
  // save-time validation put every dependency before its dependents).
  const chain = new Map<string, number>();
  for (const s of out) {
    const before = Math.max(0, ...s.after.map(a => chain.get(a) ?? 0));
    chain.set(s.id, before + (s.willSkip ? 0 : s.timeoutMin));
  }
  const runs = await listRuns(storage, ownerGhii, workflowId);
  const last = runs[0] ?? null;
  // A paid loop or fan-out: its price; repeated agent steps: the most tasks a run gives (cost-estimate.ts).
  const cost = await workflowCostView({ storage, config }, ownerGhii, def, v.resolved, runs);
  const tasks = tasksViewOf(def);
  // Sub-workflow steps: each child's bound version and price, and what the whole tree may do (subflow-validation.ts).
  // Asked as a save asks it, on a copy, with no right asked: the preflight changes nothing and starts nothing.
  const sub = hasSubflows(def) ? await checkSubflowsAtSave({ storage, config, validate: validatorOf(storage, config) }, {
    at: { holderGhii: ownerGhii, ...(def.scope ? { where: { organism: def.scope.organism, ws: def.scope.ws } } : {}) },
    id: def.scope?.id ?? workflowId, input: structuredClone(def), resolved: v.resolved, prior: def, acceptBreaks: true, mayRun: async () => null,
    mayRead: opts.mayRead ?? (async () => false),
  }).catch((err: unknown) => {
    logger.warn(`workflow "${workflowId}": the preflight could not read its sub-workflows`, { error: String(err) });
    return null;
  }) : null;
  // The loose ends, the steps that never run and the missing timeouts, down through the sub-workflows (integrity-check.ts).
  const integrity = await checkWorkflow({ storage, config }, ownerGhii, ownerName, workflowId, { def, validated: v, mayRead: opts.mayRead ?? (async () => false) })
    .catch((err: unknown) => { logger.warn(`workflow "${workflowId}": the preflight's integrity check did not finish`, { error: String(err) }); return null; });
  return {
    ok: true,
    preflight: {
      workflowId, vars,
      agents: [...new Set(out.filter(s => !s.willSkip).flatMap(s => s.agents))],
      steps: out,
      willRun: out.filter(s => !s.willSkip).map(s => s.id),
      skipDone: !!def.skip_done,
      maxMinutes: Math.max(0, ...chain.values()),
      lastRun: last ? {
        startedAt: last.startedAt, endedAt: last.endedAt, status: last.status,
        durationMs: last.endedAt ? new Date(last.endedAt).getTime() - new Date(last.startedAt).getTime() : undefined,
      } : null,
      maxRounds: maxRounds(def),
      maxBranches: Math.max(1, ...def.steps.map(s => s.for_each?.max ?? 1)),
      ...(cost ? { cost } : {}), ...(tasks ? { tasks } : {}),
      ...(sub?.ok ? { subflows: sub.subflows.map(({ contract: _c, contract_diff: _d, ...rest }) => rest), tree: sub.tree } : {}),
      ...(integrity ? { integrity: integrity.findings } : {}),
    },
  };
}
