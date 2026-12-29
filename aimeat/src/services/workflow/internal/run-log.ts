/**
 * @file src/services/workflow/internal/run-log.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow run's log (ajokirja): one event per thing that happened in the run, for
 *   every run, personal and workspace, in the run log table (storage/types/workflow-runs.ts), each
 *   chained to the one before by hash (run-log-chain.ts). The export route reads it
 *   (GET /v1/workflows/:id/runs/:runId/log, run-log-export.ts).
 *
 *   FROM THE STATE, AT SAVE. The engine saves a run through one function (engine.ts persist), and
 *   that calls appendRunLog before the save. The run carries the mark of what its log has said
 *   (`run.logged`), as team-run.ts journalRun's mark does for a workspace run's event lines, so the
 *   events are what changed between that mark and the run about to be saved: a step that started, a
 *   step that produced (with the fingerprint of its output at that moment), failed (with why), was
 *   skipped or not taken, a question asked and answered, a rerun, and the run's end. Every kind is
 *   read from the run record: the step record carries why it failed (`failure`), which model answered
 *   (`model`) and the provenance record (`provenanceId`), so no code path has to remember to log.
 *
 *   WHAT AN EVENT SAYS. Who acted with their whole identity (a person's GHII, an agent's GAII, an app's
 *   GEAI, or `engine` for what the node did itself) and in whose name (`onBehalfOf`), the model and
 *   provider (an ai step's from the node's own call; an agent step's as the agent reported it, with
 *   detail.model_source 'reported', or 'not-reported'), the provenance record, the output fingerprint,
 *   and a small `detail`. No secret, no key, no prompt text: a failure message is already cleaned
 *   (step-outcome.ts), and `detail` is cut at DETAIL_MAX characters. The first event carries the
 *   definition's version, not the definition.
 *
 *   NEVER BREAKS A RUN. Anything that fails here is a warning in the node log; the run is saved as if
 *   the log did not exist. An event whose append fails is not written, and the next one takes its
 *   number, so the chain has no gap. A number another writer took first is read back from the log
 *   and the append goes on after it. A run's log stops at MAX_EVENTS_PER_RUN events: the last is
 *   `log-full`, and the run stops with it (stopForFullLog).
 *
 *   A check (signals-only) is not a run and has no log.
 * @structure RunLogKind · DraftEvent · deriveRunEvents (pure) · logMarkOf · outputFingerprint ·
 *   appendRunLog(deps, holderGhii, run)
 * @usage await appendRunLog({ storage, config }, ownerGhii, run);   // engine.ts persist, before saveRun
 * @version-history
 *   v1.7.0 — 2026-12-24 — The produced and failed events of a step say how many inputs were left out because they are held (`left_out`).
 *   v1.6.1 — 2026-12-23 — The states that failed, the live run states and the closing of open steps are join-rule.ts's
 *     (security review portion 39, coherence C1). The key an action writes is fresh-keys.ts stepOutputKey's (remark 5).
 *   v1.6.0 — 2026-12-09 — A sub-workflow step's child runs are logged (run-log-children.ts): child-started with the child
 *     run's id, workflow, version and workspace, and child-ended with its status; the first event names the bound
 *     versions of the run's sub-workflows (`subflows`) and a child run's parent (`parent_run`, `parent_step`) (L5).
 *   v1.5.0 — 2026-12-08 — Cost guards (landing L4b): cost-warning and cost-cap-raised are read from run.costGuard (in
 *     the mark as `cost`), cost-cap-reached from a step put on hold at the cap (`human.cost`), no-progress from a
 *     loop asking after a round with no progress; a step's produced or failed event carries `reported_cost_usd`,
 *     what its agents reported, and the answer to the cost question does not make its answerer the step's actor.
 *     A run stopped at its cap by default logs cost-cap-reached before its end, and a loop ended for no progress
 *     logs no-progress before loop-ended.
 *   v1.4.0 — 2026-12-08 — A fan-out step's branches are logged one by one (run-log-branches.ts): dispatched, produced
 *     with the fingerprint of the branch's own output, failed or skipped, each with detail.branch; the step's own
 *     produced event counts its branches. A skipped step's event says why when it is no failure (`reason`) (L4).
 *   v1.3.0 — 2026-12-08 — A full log stops its run: the last of MAX_EVENTS_PER_RUN slots holds a `log-full`
 *     event and the run ends `stopped` with the reason (stopForFullLog), where it had gone on unlogged
 *     (security review of L3, finding 4).
 *   v1.2.0 — 2026-12-08 — Loops (workflow pipelines plan, landing L3): each event carries its round (the innermost
 *     loop's round for a step, 0 outside loops), the kinds loop-round-started, loop-limit-reached and loop-ended
 *     are read from the run's loop state (`run.loops`, in the mark as `loops`), and a last step back from a
 *     loop's limit question is not logged as produced a second time.
 *   v1.1.0 — 2026-12-08 — Every line names its holder (ownerGhii, in the table's key and the hash), the tail is
 *     read from the holder's own log, and nothing is logged for a run id another holder's row has
 *     (security review of L2, F1).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, WorkflowRunEventRow } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunLogMark, WorkflowRunStep, WorkflowStep } from '../../../models/workflow-schemas.js';
import { canonicalJson } from '../../../utils/memory-content.js';
import { buildGAII, localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { buildEvalCtx } from './eval-context.js';
import { getOwnerScopeMemory } from '../../owner-scope/memory.js';
import { resolveTeamKey } from './team-data.js';
import { isAgentStep } from './engine-reachability.js';
import { doerOwnerOf } from './team-doer.js';
import { template } from '../../workflow-authority/engine-util.js';
import { stepOutputKey } from '../../workflow-authority/fresh-keys.js';
import { settleFailures } from './step-outcome.js';
import { closeOpenSteps, FAILED_STEP_STATES, LIVE_RUN_STATES } from './join-rule.js';
import { sealEvent, sha256Hex, MAX_EVENTS_PER_RUN } from './run-log-chain.js';
import { isKeyPattern } from '../signal-eval.js';
import { runIdHeldByAnother } from '../../workflow-authority/run-store.js';
import { loopBlocks, stepRound } from './loop-validation.js';
import { branchMark, branchEvents } from './run-log-branches.js';
import { childMark, childEvents } from './run-log-children.js';

/** A run's sub-workflow steps with the workflow and the version each is bound to, for the run's first event. */
const subflowsOf = (run: WorkflowRun): Array<Record<string, unknown>> => (run.defSnapshot?.steps ?? []).flatMap(s => (s.action?.kind === 'workflow'
  ? [{ step: s.id, workflow: s.action.workflow, version: s.action.version ?? null, ...(s.action.ws ? { ws: s.action.ws } : {}) }] : []));
import { branchRunView } from '../../../models/workflow-fanout.js';

export type RunLogKind =
  | 'run-started' | 'step-dispatched' | 'step-produced' | 'step-failed' | 'step-skipped' | 'step-not-taken'
  | 'step-waiting-doer' | 'step-waiting-computer' | 'question-asked' | 'question-escalated' | 'question-answered' | 'rerun' | 'run-ended' | 'run-cancelled'
  | 'loop-round-started' | 'loop-ended' | 'loop-limit-reached' | 'log-full'
  | 'cost-warning' | 'cost-cap-reached' | 'cost-cap-raised' | 'no-progress'
  | 'child-started' | 'child-ended';

/** The most characters one event's detail keeps; a larger detail is replaced by a note that it was cut. */
export const DETAIL_MAX = 2000;
/** The most events one run's log takes (run-log-chain.ts); the last slot is kept for `log-full`. */
export { MAX_EVENTS_PER_RUN };

/**
 * A run whose log is full stops, rather than go on with nothing written of what it does: its open steps
 * are skipped, and it ends `stopped` with the reason. Nothing it already dispatched is called back.
 */
export function stopForFullLog(run: WorkflowRun, now: string): void {
  if (!LIVE_RUN_STATES.has(run.status)) return;
  closeOpenSteps(run, now);
  run.status = 'stopped'; run.endedAt = now;
  run.reason = `The run's log is full (${MAX_EVENTS_PER_RUN} events), so the run stopped: a run does not go on with what it does unrecorded.`;
}

/** One event before it is numbered and hashed. `fingerprint` asks appendRunLog for the step's output hash. */
export interface DraftEvent {
  kind: RunLogKind; at: string; stepId: string | null; actor: string; onBehalfOf: string;
  model?: string | null; provider?: string | null; provenanceId?: string | null;
  detail?: Record<string, unknown>; fingerprint?: boolean;
  /** The round: the innermost loop's round for a step's event, the loop's own for a loop event, 0 outside loops. */
  round?: number;
  /** A fan-out step's branch: its fingerprint reads the branch's own keys (run-log-branches.ts). */
  branch?: number;
}

const ENDED = new Set<WorkflowRun['status']>(['done', 'partial', 'red', 'stopped', 'refused']);

/** The mark of a run's log after these events: what each step and the run look like now. */
export function logMarkOf(run: WorkflowRun, seq: number, hash: string): WorkflowRunLogMark {
  return {
    seq, hash, status: run.status, reruns: run.reruns?.length ?? 0,
    steps: Object.fromEntries(Object.entries(run.steps ?? {}).map(([id, s]) => [id, {
      state: s.state, attempt: s.attempt ?? 0,
      ...(s.taskIds?.length ? { tasks: s.taskIds.join(',') } : {}),
      ...(s.human?.askedAt ? { asked: s.human.askedAt } : {}),
      ...(s.human?.answeredAt ? { answered: s.human.answeredAt } : {}),
      ...(s.human?.escalatedAt ? { escalated: s.human.escalatedAt } : {}),
      ...(s.waitingDoer?.reason ? { waiting: s.waitingDoer.reason } : {}),
      ...(s.waitingComputer ? { away: s.waitingComputer.since } : {}),
      ...(branchMark(s) ? { branches: branchMark(s) } : {}),
      ...(childMark(s) ? { children: childMark(s) } : {}),
    }])),
    ...(run.loops ? { loops: Object.fromEntries(Object.entries(run.loops).map(([id, l]) => [id, { round: l.round, status: l.status }])) } : {}),
    ...(run.costGuard ? { cost: { warned: !!run.costGuard.warnedAt, raises: run.costGuard.raises?.length ?? 0 } } : {}),
  };
}

/** The run's cost guard events between the mark and now: the 80 % notice and each raise of the cap (cost-guards.ts). */
function costEvents(prev: WorkflowRunLogMark | undefined, run: WorkflowRun, holderGhii: string): DraftEvent[] {
  const g = run.costGuard;
  if (!g) return [];
  const out: DraftEvent[] = [];
  const base = { stepId: null, onBehalfOf: holderGhii };
  if (g.warnedAt && !prev?.cost?.warned) out.push({ ...base, kind: 'cost-warning', at: g.warnedAt, actor: 'engine', detail: { share: 0.8, raised_usd: g.raisedUsd ?? 0 } });
  for (const r of (g.raises ?? []).slice(prev?.cost?.raises ?? 0)) out.push({ ...base, kind: 'cost-cap-raised', at: r.at, actor: r.by, detail: { added_usd: r.usd, raised_usd: g.raisedUsd ?? r.usd } });
  return out;
}

/** A loop's events between the mark and now: a round that started, the limit question, the end and why. */
function loopEvents(prev: WorkflowRunLogMark | undefined, run: WorkflowRun, now: string, holderGhii: string): DraftEvent[] {
  const out: DraftEvent[] = [];
  for (const [id, st] of Object.entries(run.loops ?? {})) {
    const was = prev?.loops?.[id];
    const ev = (kind: RunLogKind, detail: Record<string, unknown>): DraftEvent => ({ kind, at: now, stepId: null, actor: 'engine', onBehalfOf: holderGhii, round: st.round, detail: { loop: id, ...detail } });
    if (!was || st.round !== was.round || (was.status === 'ended' && st.status !== 'ended')) out.push(ev('loop-round-started', { round: st.round }));
    if (st.status === was?.status) continue;
    if (st.status === 'asking') out.push(ev(st.asking === 'no-progress' ? 'no-progress' : 'loop-limit-reached', { round: st.round, asked: run.steps[run.defSnapshot.loops?.find(l => l.id === id)?.last ?? '']?.human?.to ?? 'owner' }));
    else if (st.status === 'ended') {
      // The default at no progress (engine-loops.ts): the loop ends, and the log says why first.
      if (st.endReason === 'no-progress') out.push(ev('no-progress', { round: st.round, ended: true }));
      out.push(ev('loop-ended', { round: st.round, reason: st.endReason ?? null }));
    }
  }
  return out;
}

/** Who the run acts for, as a whole identity: the principal that started it, or the holder. */
function principalOf(run: WorkflowRun, holderGhii: string): string {
  const p = run.principal;
  return p && (p.kind === 'owner' || p.kind === 'agent' || p.kind === 'ecosystem') ? p.id : holderGhii;
}

/** Who did a step's work, as a whole identity: the person or agent that answered, the step's agent, or the node. */
function stepActor(run: WorkflowRun, step: WorkflowStep, rs: WorkflowRunStep, nodeId: string, holderGhii: string): string {
  const by = rs.human?.answer?.by;
  // A loop's limit question was answered on this step, but the step's work was not that person's.
  if (by && by !== 'timeout-default' && !rs.human?.loop && !rs.human?.cost) return by;
  if (isAgentStep(step)) {
    const agent = Array.isArray(step.agent) ? step.agent[0] : step.agent;
    if (agent) return buildGAII(agent, doerOwnerOf(run, step) ?? rs.doer?.owner ?? localAccountName(holderGhii), nodeId);
  }
  return 'engine';
}

/** The model fields of a step's produced or failed event. */
function modelOf(step: WorkflowStep, rs: WorkflowRunStep): Pick<DraftEvent, 'model' | 'provider'> & { source?: string } {
  if (rs.model) return { model: rs.model.model ?? null, provider: rs.model.provider ?? null, source: rs.model.source === 'reported' ? 'reported' : 'call' };
  return isAgentStep(step) ? { model: null, provider: null, source: 'not-reported' } : {};
}

/**
 * The events between a run's log mark and the run as it is now, in order: the start, the reruns, each
 * step in the order of the definition, and the end. Pure: it reads only what it is given.
 */
export function deriveRunEvents(prev: WorkflowRunLogMark | undefined, run: WorkflowRun, holderGhii: string, nodeId: string, now: string): DraftEvent[] {
  const out: DraftEvent[] = [];
  const principal = principalOf(run, holderGhii);
  const blocks = run.loops ? loopBlocks(run.defSnapshot) : new Map<string, string[]>();
  const base = (kind: RunLogKind, stepId: string | null, actor: string, onBehalfOf = holderGhii): DraftEvent => ({
    kind, at: now, stepId, actor, onBehalfOf, ...(stepId && run.loops ? { round: stepRound(run, stepId, blocks) } : {}),
  });
  if (!prev) {
    const scope = run.defSnapshot?.scope;
    out.push({
      ...base('run-started', null, run.startedBy ? `${run.startedBy}@${nodeId}` : principal), at: run.startedAt ?? now,
      detail: {
        workflow: run.workflowId, mode: run.mode, ...(typeof run.defVersion === 'number' ? { defVersion: run.defVersion } : {}),
        ...(scope ? { organism: scope.organism, ws: scope.ws, workspace_workflow: scope.id, version: scope.version } : {}),
        // The versions of the sub-workflows this run is bound to, and the run that started this one.
        ...(subflowsOf(run).length ? { subflows: subflowsOf(run) } : {}),
        ...(run.parent ? { parent_run: run.parent.runId, parent_step: run.parent.stepId } : {}),
      },
    });
  }
  for (const r of (run.reruns ?? []).slice(prev?.reruns ?? 0)) {
    out.push({ ...base('rerun', r.stepId, r.by || principal), at: r.at, detail: { reset: r.reset.slice(0, 50) } });
  }
  out.push(...loopEvents(prev, run, now, holderGhii));
  out.push(...costEvents(prev, run, holderGhii));
  for (const step of run.defSnapshot?.steps ?? []) {
    const rs = run.steps?.[step.id];
    if (!rs) continue;
    const was = prev?.steps[step.id];
    const doer = doerOwnerOf(run, step) ?? rs.doer?.owner;
    const behalf = doer ? `${doer}@${nodeId}` : holderGhii;
    const stateChanged = (was?.state ?? 'pending') !== rs.state;
    const attempt = rs.attempt ?? 0;
    // An attempt that failed and was given another: the failure, with the attempt it was.
    if (attempt > (was?.attempt ?? 0) && rs.failure) {
      const m = modelOf(step, rs);
      out.push({ ...base('step-failed', step.id, stepActor(run, step, rs, nodeId, holderGhii), behalf), at: rs.failure.at,
        model: m.model, provider: m.provider,
        detail: { failure: rs.failure, retry: true, attempt: rs.failure.attempt ?? attempt - 1, ...(m.source ? { model_source: m.source } : {}) } });
    }
    if (rs.state === 'waiting-doer' && (stateChanged || was?.waiting !== rs.waitingDoer?.reason)) {
      out.push({ ...base('step-waiting-doer', step.id, 'engine', behalf), detail: { reason: rs.waitingDoer?.reason } });
    }
    // The first wait of an attempt only: each later one would record when a person's computer was on and off.
    if (rs.waitingComputer && !rs.computerBackAt && was?.away === undefined) {
      out.push({ ...base('step-waiting-computer', step.id, 'engine', behalf), at: rs.waitingComputer.since ?? now });
    }
    if (rs.human?.escalatedAt && was?.escalated !== rs.human.escalatedAt) {
      out.push({ ...base('question-escalated', step.id, 'engine', behalf), at: rs.human.escalatedAt, detail: { to: (rs.human.to ?? []).slice(0, 50) } });
    }
    if (rs.state === 'waiting-human' && rs.human?.cost && (stateChanged || was?.asked !== rs.human.askedAt)) {
      const c = rs.human.cost;
      out.push({ ...base('cost-cap-reached', step.id, 'engine', behalf), at: rs.human.askedAt,
        detail: { cap_usd: c.capUsd, spent_usd: Math.round(c.spentUsd * 1e6) / 1e6, ...(c.neededUsd ? { needed_usd: c.neededUsd } : {}), asked: rs.human.to?.slice(0, 50) ?? 'owner' } });
    }
    if (rs.state === 'waiting-human' && (stateChanged || was?.asked !== rs.human?.askedAt)) {
      out.push({ ...base('question-asked', step.id, 'engine', behalf), at: rs.human?.askedAt ?? now,
        detail: { ...(rs.human?.to ? { to: rs.human.to.slice(0, 50) } : {}), ...(rs.human?.role ? { role: rs.human.role } : {}), ...(rs.human?.group ? { group: rs.human.group } : {}), ...(rs.human?.loop ? { loop: rs.human.loop } : {}) } });
    }
    if (rs.human?.answeredAt && was?.answered !== rs.human.answeredAt) {
      const answer = rs.human.answer as (NonNullable<NonNullable<WorkflowRunStep['human']>['answer']> & { byIsHuman?: boolean }) | undefined;
      const by = answer?.by && answer.by !== 'timeout-default' ? answer.by : 'engine';
      out.push({ ...base('question-answered', step.id, by, behalf), at: rs.human.answeredAt,
        detail: { pick: answer?.pick ?? null, by_human: answer?.byIsHuman === true, ...(answer?.by === 'timeout-default' ? { by_timeout: true } : {}) } });
    }
    const tasks = (rs.taskIds ?? []).join(',');
    if (rs.state === 'dispatched' && (stateChanged || attempt !== (was?.attempt ?? 0) || (was?.tasks ?? '') !== tasks)) {
      const agents = isAgentStep(step) ? (Array.isArray(step.agent) ? step.agent : step.agent ? [step.agent] : [])
        .map(a => buildGAII(a, doer ?? localAccountName(holderGhii), nodeId)) : [];
      out.push({ ...base('step-dispatched', step.id, 'engine', behalf), at: rs.startedAt ?? now,
        detail: { attempt, kind: step.action?.kind ?? 'agent', ...(agents.length ? { doers: agents.slice(0, 20) } : {}), ...(rs.taskIds?.length ? { task_ids: rs.taskIds.slice(0, 20) } : {}), ...(doer ? { member: doer } : {}), ...(rs.branches?.length ? { branches: rs.branches.length } : {}) } });
    }
    // A fan-out step's branches: each one dispatched, produced, failed or skipped, between the step's own events.
    for (const e of branchEvents(was?.branches, was?.attempt ?? 0, rs, now)) {
      out.push({ ...base(e.kind, step.id, e.kind === 'step-dispatched' || e.kind === 'step-skipped' ? 'engine' : stepActor(run, step, rs, nodeId, holderGhii), behalf),
        at: e.at, detail: e.detail, branch: e.branch, ...(e.fingerprint ? { fingerprint: true } : {}) });
    }
    // A sub-workflow step's child runs: each started and ended, named by its run id; its own log is its own (run-log-children.ts).
    for (const e of childEvents(was?.children, rs, now)) out.push({ ...base(e.kind, step.id, 'engine', behalf), at: e.at, detail: e.detail, ...(e.branch !== undefined ? { branch: e.branch } : {}) });
    if (!stateChanged) continue;
    const actor = stepActor(run, step, rs, nodeId, holderGhii);
    const cost = {
      ...(typeof rs.costUsd === 'number' && rs.costUsd > 0 ? { cost_usd: Math.round(rs.costUsd * 1e6) / 1e6 } : {}),
      // What the step's agents reported their work cost: as reported, not measured by the node (agent-step-report.ts).
      ...(typeof rs.reportedCostUsd === 'number' && rs.reportedCostUsd > 0 ? { reported_cost_usd: Math.round(rs.reportedCostUsd * 1e6) / 1e6 } : {}),
    };
    // How many inputs the model did not get, because they are held for their content risk marks (ai-inputs/inputs.ts).
    // The run names them, served as the reader may see them; a key can hold a list's item, and the log keeps no key.
    const leftOut = rs.heldInputs?.length ? { left_out: rs.heldInputs.length } : {};
    const end = rs.endedAt ?? now;
    // A last step back from a loop's limit question produced once, before the question: no second event.
    if (rs.state === 'green' && !(was?.state === 'waiting-human' && rs.human?.loop)) {
      const m = modelOf(step, rs);
      // A fan-out step's output is its branches' (each branch's event has its fingerprint); the step's own counts them.
      const fan = rs.branches?.length ? { branches: rs.branches.length, produced: rs.branches.filter(b => b.state === 'green').length } : null;
      out.push({ ...base('step-produced', step.id, actor, behalf), at: end, model: m.model, provider: m.provider, provenanceId: rs.provenanceId ?? null,
        fingerprint: !fan, detail: { attempt, ...(m.source ? { model_source: m.source } : {}), ...cost, ...leftOut, ...(fan ?? {}) } });
    } else if (FAILED_STEP_STATES.has(rs.state)) {
      const m = modelOf(step, rs);
      out.push({ ...base('step-failed', step.id, actor, behalf), at: end, model: m.model, provider: m.provider,
        detail: { state: rs.state, attempt, ...(rs.failure ? { failure: rs.failure } : {}), ...(m.source ? { model_source: m.source } : {}), ...cost, ...leftOut } });
    } else if (rs.state === 'skipped') {
      out.push({ ...base('step-skipped', step.id, 'engine', behalf), at: end, detail: { ...(rs.failure ? { failure: rs.failure } : {}), ...(rs.skipReason ? { reason: rs.skipReason } : {}) } });
    } else if (rs.state === 'not-taken') {
      out.push({ ...base('step-not-taken', step.id, 'engine', behalf), at: end });
    }
  }
  if ((prev?.status ?? 'running') !== run.status) {
    if (run.status === 'cancelled') out.push({ ...base('run-cancelled', null, principal), at: run.endedAt ?? now, detail: { status: run.status } });
    else if (ENDED.has(run.status)) {
      // A paid loop or fan-out stopped at its cap by default (cost-guards.ts stopAtCap): the log says so before the end.
      if (run.status === 'stopped' && run.costCap && run.reason?.startsWith('cost-cap-reached')) {
        out.push({ ...base('cost-cap-reached', run.costCap.stoppedBefore, 'engine'), at: run.endedAt ?? now,
          detail: { cap_usd: run.costCap.capUsd, spent_usd: Math.round(run.costCap.spentUsd * 1e6) / 1e6, ...(run.costCap.neededUsd ? { needed_usd: run.costCap.neededUsd } : {}), stopped: true } });
      }
      out.push({ ...base('run-ended', null, 'engine'), at: run.endedAt ?? now,
        detail: { status: run.status, ...(run.reason ? { reason: run.reason.slice(0, 300) } : {}) } });
    }
  }
  return out;
}

/** The keys a step's output is: its deliverable key and the key its action writes its result or answer to, finished with the run's variables. */
function outputKeys(run: WorkflowRun, step: WorkflowStep): string[] {
  const keys = [run.resolved?.find(r => r.stepId === step.id)?.deliverableKey, stepOutputKey(step)].filter((k): k is string => !!k).map(k => template(k, run.vars ?? {}));
  return [...new Set(keys)].sort();
}

/**
 * The fingerprint of a step's output now: sha256 of the canonical JSON of each output key's value, read
 * the way the step's own signals read it (eval-context.ts: the owner scope, or the workspace); several
 * keys hash as the sorted `key:hash` lines. And the provenance record of the first key's record.
 */
export async function outputFingerprint(
  deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, run: WorkflowRun, step: WorkflowStep,
): Promise<{ hash: string | null; provenanceId: string | null }> {
  const keys = outputKeys(run, step);
  if (!keys.length) return { hash: null, provenanceId: null };
  const ctx = buildEvalCtx(deps.storage, deps.config, holderGhii, run);
  const lines: string[] = [];
  for (const key of keys) {
    const value = isKeyPattern(key)
      ? (await ctx.listGlob(key)).map(r => [r.key, r.value]).sort((x, y) => String(x[0]).localeCompare(String(y[0])))
      : (await ctx.read(key))?.value ?? null;
    lines.push(`${key}:${sha256Hex(canonicalJson(value))}`);
  }
  const hash = lines.length === 1 ? lines[0]!.slice(lines[0]!.lastIndexOf(':') + 1) : sha256Hex(lines.join('\n'));
  const first = keys.find(k => !isKeyPattern(k));
  let provenanceId: string | null = null;
  if (first) {
    const rec = run.defSnapshot.scope ? await resolveTeamKey(deps.storage, first)
      : await getOwnerScopeMemory(deps.storage, deps.config.nodeId, localAccountName(holderGhii), (run.keyPrefix ?? '') + first);
    provenanceId = rec?.aiProvenanceId ?? null;
  }
  return { hash, provenanceId };
}

/** A detail as the log keeps it: within DETAIL_MAX characters, or a note that it was cut. */
function cappedDetail(detail: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!detail) return null;
  return canonicalJson(detail).length <= DETAIL_MAX ? detail : { truncated: true };
}

/** Where this holder's log of a run ends: the last seq and hash stored after `fromSeq`, read in pages. */
async function storedTail(storage: Storage, holderGhii: string, runId: string, fromSeq: number): Promise<{ seq: number; hash: string } | null> {
  let tail: { seq: number; hash: string } | null = null;
  for (let offset = fromSeq; ; offset += 500) {
    const page = await storage.listWorkflowRunEvents(holderGhii, runId, { offset, limit: 500 });
    const last = page[page.length - 1];
    if (last) tail = { seq: last.seq, hash: last.hash ?? '' };
    if (page.length < 500) return tail;
  }
}

/**
 * Append what changed in `run` since its log mark to the run's log, and move the mark. Called by the
 * engine before every save of a run. Never throws: a failure is a warning, and the run is saved.
 */
export async function appendRunLog(deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, run: WorkflowRun): Promise<void> {
  const now = new Date().toISOString();
  try {
    settleFailures(run, now);
    if (run.mode === 'signals-only' || typeof (deps.storage as Partial<Storage>).appendWorkflowRunEvent !== 'function') return;
    // A run id another holder's row has is that holder's run: nothing is logged for it here (run-store.ts).
    if (await runIdHeldByAnother(deps.storage, holderGhii, run.runId)) {
      logger.warn(`workflow ${run.workflowId} run ${run.runId}: another holder has a run with this id; no run log is written for this record`);
      return;
    }
    const prev = run.logged;
    let at = { seq: prev?.seq ?? 0, hash: prev?.hash ?? '' };
    // A log already full: the run stays stopped, whatever a pass of the engine set it to.
    if (at.seq >= MAX_EVENTS_PER_RUN) { stopForFullLog(run, now); run.logged = logMarkOf(run, at.seq, at.hash); return; }
    const drafts = deriveRunEvents(prev, run, holderGhii, deps.config.nodeId, now);
    for (let i = 0; i < drafts.length; i++) {
      let d = drafts[i]!;
      if (at.seq >= MAX_EVENTS_PER_RUN - 1) {
        // The last slot is the log's own end: the run stops here and the log says why, rather than the
        // run going on with nothing written of it.
        logger.warn(`workflow ${run.workflowId} run ${run.runId}: the run log is full (${MAX_EVENTS_PER_RUN} events); the run stops`);
        stopForFullLog(run, now);
        d = { kind: 'log-full', at: now, stepId: null, actor: 'engine', onBehalfOf: holderGhii, detail: { max: MAX_EVENTS_PER_RUN, unwritten: drafts.length - i, status: run.status } };
        i = drafts.length;
      }
      try {
        const step = d.fingerprint ? run.defSnapshot.steps.find(s => s.id === d.stepId) : undefined;
        const fp = step ? await outputFingerprint(deps, holderGhii, d.branch !== undefined ? branchRunView(run, step, d.branch) : run, step) : null;
        const draft: Omit<WorkflowRunEventRow, 'seq' | 'prevHash' | 'hash'> = {
          ownerGhii: holderGhii, runId: run.runId, at: d.at, kind: d.kind, stepId: d.stepId, round: d.round ?? 0, actor: d.actor, onBehalfOf: d.onBehalfOf,
          model: d.model ?? null, provider: d.provider ?? null, provenanceId: d.provenanceId ?? fp?.provenanceId ?? null,
          outputHash: fp?.hash ?? null, detail: cappedDetail(d.detail),
        };
        let row = sealEvent(draft, at);
        if (!(await deps.storage.appendWorkflowRunEvent(row))) {
          // Another writer of this holder's log took this number: go on after the log as it is stored.
          const tail = await storedTail(deps.storage, holderGhii, run.runId, at.seq);
          if (!tail) continue;
          row = sealEvent(draft, tail);
          if (!(await deps.storage.appendWorkflowRunEvent(row))) continue;
        }
        at = { seq: row.seq, hash: row.hash ?? '' };
      } catch (err) {
        logger.warn(`workflow ${run.workflowId} run ${run.runId}: a run log event was not written`, { kind: d.kind, error: String(err) });
      }
    }
    run.logged = logMarkOf(run, at.seq, at.hash);
  } catch (err) {
    logger.warn(`workflow ${run.workflowId} run ${run.runId}: the run log was not written`, { error: String(err) });
  }
}
