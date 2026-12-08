/**
 * @file src/services/workflow/run-log.ts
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
 *   and the append goes on after it. A run's log stops at MAX_EVENTS_PER_RUN events.
 *
 *   A check (signals-only) is not a run and has no log.
 * @structure RunLogKind · DraftEvent · deriveRunEvents (pure) · logMarkOf · outputFingerprint ·
 *   appendRunLog(deps, holderGhii, run)
 * @usage await appendRunLog({ storage, config }, ownerGhii, run);   // engine.ts persist, before saveRun
 * @version-history
 *   v1.1.0 — 2026-12-08 — Every line names its holder (ownerGhii, in the table's key and the hash), the tail is
 *     read from the holder's own log, and nothing is logged for a run id another holder's row has
 *     (security review of L2, F1).
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, WorkflowRunEventRow } from '../../storage/interface.js';
import type { WorkflowRun, WorkflowRunLogMark, WorkflowRunStep, WorkflowStep } from '../../models/workflow-schemas.js';
import { canonicalJson } from '../../utils/memory-content.js';
import { buildGAII, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { buildEvalCtx } from './eval-context.js';
import { getOwnerScopeMemory } from '../owner/memory.js';
import { resolveTeamKey } from './team-data.js';
import { isAgentStep } from './engine-reachability.js';
import { doerOwnerOf } from './team-doer.js';
import { template } from './engine-util.js';
import { settleFailures } from './step-outcome.js';
import { sealEvent, sha256Hex } from './run-log-chain.js';
import { isKeyPattern } from './signal-eval.js';
import { runIdHeldByAnother } from './run-store.js';

export type RunLogKind =
  | 'run-started' | 'step-dispatched' | 'step-produced' | 'step-failed' | 'step-skipped' | 'step-not-taken'
  | 'step-waiting-doer' | 'question-asked' | 'question-escalated' | 'question-answered' | 'rerun' | 'run-ended' | 'run-cancelled';

/** The most characters one event's detail keeps; a larger detail is replaced by a note that it was cut. */
export const DETAIL_MAX = 2000;
/** The most events one run's log takes. */
export const MAX_EVENTS_PER_RUN = 20_000;

/** One event before it is numbered and hashed. `fingerprint` asks appendRunLog for the step's output hash. */
export interface DraftEvent {
  kind: RunLogKind; at: string; stepId: string | null; actor: string; onBehalfOf: string;
  model?: string | null; provider?: string | null; provenanceId?: string | null;
  detail?: Record<string, unknown>; fingerprint?: boolean;
}

const FAILED = new Set<WorkflowRunStep['state']>(['input-red', 'output-red', 'timed-out', 'agent-offline']);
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
    }])),
  };
}

/** Who the run acts for, as a whole identity: the principal that started it, or the holder. */
function principalOf(run: WorkflowRun, holderGhii: string): string {
  const p = run.principal;
  return p && (p.kind === 'owner' || p.kind === 'agent' || p.kind === 'ecosystem') ? p.id : holderGhii;
}

/** Who did a step's work, as a whole identity: the person or agent that answered, the step's agent, or the node. */
function stepActor(run: WorkflowRun, step: WorkflowStep, rs: WorkflowRunStep, nodeId: string, holderGhii: string): string {
  const by = rs.human?.answer?.by;
  if (by && by !== 'timeout-default') return by;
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
  const base = (kind: RunLogKind, stepId: string | null, actor: string, onBehalfOf = holderGhii): DraftEvent => ({ kind, at: now, stepId, actor, onBehalfOf });
  if (!prev) {
    const scope = run.defSnapshot?.scope;
    out.push({
      ...base('run-started', null, run.startedBy ? `${run.startedBy}@${nodeId}` : principal), at: run.startedAt ?? now,
      detail: {
        workflow: run.workflowId, mode: run.mode, ...(typeof run.defVersion === 'number' ? { defVersion: run.defVersion } : {}),
        ...(scope ? { organism: scope.organism, ws: scope.ws, workspace_workflow: scope.id, version: scope.version } : {}),
      },
    });
  }
  for (const r of (run.reruns ?? []).slice(prev?.reruns ?? 0)) {
    out.push({ ...base('rerun', r.stepId, r.by || principal), at: r.at, detail: { reset: r.reset.slice(0, 50) } });
  }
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
    if (rs.human?.escalatedAt && was?.escalated !== rs.human.escalatedAt) {
      out.push({ ...base('question-escalated', step.id, 'engine', behalf), at: rs.human.escalatedAt, detail: { to: (rs.human.to ?? []).slice(0, 50) } });
    }
    if (rs.state === 'waiting-human' && (stateChanged || was?.asked !== rs.human?.askedAt)) {
      out.push({ ...base('question-asked', step.id, 'engine', behalf), at: rs.human?.askedAt ?? now,
        detail: { ...(rs.human?.to ? { to: rs.human.to.slice(0, 50) } : {}), ...(rs.human?.role ? { role: rs.human.role } : {}), ...(rs.human?.group ? { group: rs.human.group } : {}) } });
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
        detail: { attempt, kind: step.action?.kind ?? 'agent', ...(agents.length ? { doers: agents.slice(0, 20) } : {}), ...(rs.taskIds?.length ? { task_ids: rs.taskIds.slice(0, 20) } : {}), ...(doer ? { member: doer } : {}) } });
    }
    if (!stateChanged) continue;
    const actor = stepActor(run, step, rs, nodeId, holderGhii);
    const cost = typeof rs.costUsd === 'number' && rs.costUsd > 0 ? { cost_usd: Math.round(rs.costUsd * 1e6) / 1e6 } : {};
    const end = rs.endedAt ?? now;
    if (rs.state === 'green') {
      const m = modelOf(step, rs);
      out.push({ ...base('step-produced', step.id, actor, behalf), at: end, model: m.model, provider: m.provider, provenanceId: rs.provenanceId ?? null,
        fingerprint: true, detail: { attempt, ...(m.source ? { model_source: m.source } : {}), ...cost } });
    } else if (FAILED.has(rs.state)) {
      const m = modelOf(step, rs);
      out.push({ ...base('step-failed', step.id, actor, behalf), at: end, model: m.model, provider: m.provider,
        detail: { state: rs.state, attempt, ...(rs.failure ? { failure: rs.failure } : {}), ...(m.source ? { model_source: m.source } : {}), ...cost } });
    } else if (rs.state === 'skipped') {
      out.push({ ...base('step-skipped', step.id, 'engine', behalf), at: end, detail: rs.failure ? { failure: rs.failure } : {} });
    } else if (rs.state === 'not-taken') {
      out.push({ ...base('step-not-taken', step.id, 'engine', behalf), at: end });
    }
  }
  if ((prev?.status ?? 'running') !== run.status) {
    if (run.status === 'cancelled') out.push({ ...base('run-cancelled', null, principal), at: run.endedAt ?? now, detail: { status: run.status } });
    else if (ENDED.has(run.status)) {
      out.push({ ...base('run-ended', null, 'engine'), at: run.endedAt ?? now,
        detail: { status: run.status, ...(run.reason ? { reason: run.reason.slice(0, 300) } : {}) } });
    }
  }
  return out;
}

/** The keys a step's output is: its deliverable key and the key its action writes its result or answer to, finished with the run's variables. */
function outputKeys(run: WorkflowRun, step: WorkflowStep): string[] {
  const a = step.action;
  const keys = [
    run.resolved?.find(r => r.stepId === step.id)?.deliverableKey,
    a && (a.kind === 'ai' || a.kind === 'extension') ? a.result_to_key : undefined,
    a?.kind === 'human-input' ? a.answer_to_key : undefined,
  ].filter((k): k is string => !!k).map(k => template(k, run.vars ?? {}));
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
    const drafts = deriveRunEvents(prev, run, holderGhii, deps.config.nodeId, now);
    let at = { seq: prev?.seq ?? 0, hash: prev?.hash ?? '' };
    for (const d of drafts) {
      if (at.seq >= MAX_EVENTS_PER_RUN) { logger.warn(`workflow ${run.workflowId} run ${run.runId}: the run log is full (${MAX_EVENTS_PER_RUN} events); later events are not written`); break; }
      try {
        const step = d.fingerprint ? run.defSnapshot.steps.find(s => s.id === d.stepId) : undefined;
        const fp = step ? await outputFingerprint(deps, holderGhii, run, step) : null;
        const draft: Omit<WorkflowRunEventRow, 'seq' | 'prevHash' | 'hash'> = {
          ownerGhii: holderGhii, runId: run.runId, at: d.at, kind: d.kind, stepId: d.stepId, round: 0, actor: d.actor, onBehalfOf: d.onBehalfOf,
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
