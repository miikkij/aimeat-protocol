/**
 * @file src/services/workflow/internal/team-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the members of a workspace read of a workspace workflow's run. The engine's
 *   working record of the run stays with the member who published the workflow. Each time that
 *   record is saved, two things happen here: the step and run changes since the last save become
 *   event lines on the run (who started, what produced, what waits for whom), and the run's row in
 *   the workspace's row space `workflow-run` is replaced (row id = run id). The row is the
 *   workspace's own copy: it stays when the publisher's working record is folded or the publisher
 *   leaves, and the members' AIs read it with the workspace row tools. A check (signals-only) is no
 *   run and writes no row.
 * @structure journalRun · runRowOf · mirrorRunRow
 * @usage import { journalRun, mirrorRunRow } from './team-run.js';
 * @version-history
 *   v1.3.2 -- 2026-12-23 -- A step skipped while it waited for its doer is not told as `doer-ready` (change prover, portion 39 round 2).
 *   v1.3.1 -- 2026-12-09 -- A run row's cost is the run's own spend, its sub-workflows' left to their own rows (L5).
 *   v1.3.0 -- 2026-12-05 -- mirrorRunRow writes through the engine's own path into the run row space (RowCaller.runMirror), so a run held by a named owner who is no manager has its row too.
 *   v1.2.0 -- 2026-12-05 -- runRowOf: a step put to a group carries `group` (its id).
 *   v1.1.0 -- 2026-12-05 -- The run carries the mark of what its event lines have said (run.journaled), so a save compares against it and reads no stored copy; every line comes from journalRun in the order of the steps.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowRunJournalMark, StepState } from '../../../models/workflow-schemas.js';
import { appendRows } from '../../workspace-rows/row-service.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { pushRunEvent } from './team-doer.js';
import { ownSpentUsd as spentUsd } from '../../workflow-record/spent.js';

/** The row space of a workspace's workflow runs (team-store.ts declares it with the record space). */
const RUNS_SPACE = 'workflow-run';

const FAILED = new Set<StepState>(['input-red', 'output-red', 'timed-out', 'agent-offline']);
const ENDED = new Set<WorkflowRun['status']>(['done', 'partial', 'red', 'cancelled', 'stopped', 'refused']);

const whoDid = (rs: WorkflowRunStep): string | undefined => {
  const by = rs.human?.answer?.by;
  if (by) return by.includes('#') ? `${by.slice(0, by.indexOf('#'))}#${localAccountName(by.slice(by.indexOf('#') + 1))}` : localAccountName(by);
  return rs.doer ? (rs.doer.agent ? `${rs.doer.agent}#${rs.doer.owner}` : rs.doer.owner) : undefined;
};

/**
 * Add the event lines for what changed between the stored run and the run about to be saved, in the
 * order of the steps: a step that produced comes before the question the next step put. Every line
 * of a run comes from here, except a write the workspace refused, which the answer's own code adds
 * with the workspace's reason.
 */
export function journalRun(prev: WorkflowRunJournalMark | undefined, run: WorkflowRun): void {
  if (!run.defSnapshot.scope || run.mode === 'signals-only') return;
  if (!prev && !run.events?.length) pushRunEvent(run, { at: run.startedAt, what: 'run-started', ...(run.startedBy ? { who: run.startedBy } : {}), note: `version ${run.defSnapshot.scope.version}` });
  for (const step of run.defSnapshot.steps) {
    const now = run.steps[step.id];
    const before = prev?.steps[step.id];
    const was = before?.state ?? 'pending';
    if (!now) continue;
    const who = whoDid(now);
    const line = (what: string, note?: string, by = who): void => pushRunEvent(run, { what, step: step.id, ...(by ? { who: by } : {}), ...(note ? { note } : {}) });
    // A question that moved on to more people keeps its state, so it is read from its own mark.
    if (now.human?.escalatedAt && !before?.human?.escalatedAt) line('escalated', undefined, (now.human.to ?? []).join(', '));
    // A step that waits for its doer says so once per reason, and says when its doer may do it.
    if (now.state === 'waiting-doer' && (was !== 'waiting-doer' || before?.waitingDoer?.reason !== now.waitingDoer?.reason)) {
      line('waiting-doer', now.waitingDoer?.reason, now.waitingDoer?.owner);
      continue;
    }
    if (now.state === was) continue;
    // A step skipped while it waited (the run was cancelled or stopped) never got its doer.
    if (was === 'waiting-doer' && now.state !== 'skipped') line('doer-ready', undefined, now.doer?.owner);
    if (now.state === 'waiting-human') line('asked', undefined, (now.human?.to ?? []).join(', '));
    else if (now.state === 'dispatched') line('step-started');
    else if (now.state === 'green') line(now.human?.answer ? 'answered' : 'produced', now.human?.answer?.pick);
    else if (now.state === 'not-taken') line('not-taken');
    else if (now.state === 'skipped') line('skipped');
    else if (FAILED.has(now.state)) line('failed', now.state);
  }
  if (ENDED.has(run.status) && (!prev || prev.status !== run.status)) pushRunEvent(run, { what: 'run-ended', note: run.status });
  // The mark of what these lines now say travels in the run itself, so the next save compares
  // against it and reads no stored copy first.
  run.journaled = {
    status: run.status,
    steps: Object.fromEntries(Object.entries(run.steps).map(([id, s]) => [id, {
      state: s.state,
      ...(s.human?.escalatedAt ? { human: { escalatedAt: s.human.escalatedAt } } : {}),
      ...(s.waitingDoer?.reason ? { waitingDoer: { reason: s.waitingDoer.reason } } : {}),
    }])),
  };
}

const loc = (v: unknown): string => (typeof v === 'string' ? v
  : v && typeof v === 'object' ? String(Object.values(v as Record<string, unknown>).find(x => typeof x === 'string' && x) ?? '') : '');

/** The run as its workspace row says it: what a member needs to see where it is, without the engine's own fields. */
export function runRowOf(run: WorkflowRun): Record<string, unknown> {
  const scope = run.defSnapshot.scope!;
  const steps = run.defSnapshot.steps.map(s => {
    const rs = run.steps[s.id];
    return {
      id: s.id, title: loc(s.description) || s.id, state: rs?.state ?? 'pending',
      ...(rs?.doer ? { doer: rs.doer } : s.by ? { doer: s.by } : {}),
      // The group a question is put to, by its id, for the page to name.
      ...(s.by?.group ? { group: s.by.group } : {}),
      ...(rs?.state === 'waiting-human' && rs.human?.to ? { waiting_for: rs.human.to } : {}),
      ...(rs?.waitingDoer ? { waiting_doer: rs.waitingDoer.reason } : {}),
      ...(rs?.waitingComputer ? { waiting_computer: true } : {}),
      ...(rs?.human?.answer ? { answer: rs.human.answer.pick, answered_by: rs.human.answer.by } : {}),
      ...(rs?.endedAt ? { ended_at: rs.endedAt } : {}),
    };
  });
  return {
    run_id: run.runId, workflow: scope.id, title: loc(run.defSnapshot.title) || scope.id, version: scope.version,
    status: run.status, started_at: run.startedAt, ...(run.endedAt ? { ended_at: run.endedAt } : {}),
    ...(run.startedBy ? { started_by: run.startedBy } : {}), ...(run.reason ? { reason: run.reason } : {}),
    produced: steps.filter(s => s.state === 'green').length, total: steps.length,
    cost_usd: Math.round(spentUsd(run) * 10_000) / 10_000,
    steps, events: (run.events ?? []).slice(-40),
  };
}

/**
 * Replace the run's row in its workspace. Written as the member who holds the run, who published
 * the workflow and is a manager of the workspace; when that member may no longer write there the
 * row keeps its last state, which is logged and does not stop the run.
 */
export async function mirrorRunRow(deps: { storage: Storage; config: AimeatConfig }, holderGhii: string, run: WorkflowRun): Promise<void> {
  const scope = run.defSnapshot.scope;
  if (!scope || run.mode === 'signals-only') return;
  const owner = localAccountName(holderGhii);
  try {
    // The engine's own path into the run row space (row-service.ts gate): the holder may be the
    // workflow's named owner, who is no manager of the workspace and could not write the row in person.
    await appendRows(deps, { principal: owner, identity: holderGhii, owner, roles: ['owner'], runMirror: true }, {
      organismId: scope.organism, wsId: scope.ws, space: RUNS_SPACE,
      rows: [{ rowId: run.runId, occurredAt: run.startedAt, body: runRowOf(run) }],
    });
  } catch (err) {
    logger.warn(`workspace workflow "${scope.id}": the row of run ${run.runId} was not written`, { error: err instanceof Error ? err.message : String(err) });
  }
}
