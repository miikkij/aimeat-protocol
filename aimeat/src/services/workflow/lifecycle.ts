/**
 * @file lifecycle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Keeps a workflow's TRIGGERS in sync with its definition — shared by the REST route
 *   and the MCP tools so both author workflows identically. A `schedule` trigger gets a backing
 *   type:'workflow' ScheduledJobRecord (the scheduler fires it → engine.startRun); an `event`
 *   trigger is registered in a system-namespace index the engine consults on memory writes / offer
 *   orders; `manual` has neither. All reversible (disable/remove, never silently strand). See
 *   docs/plans/2026-06-13-agent-workflows-node-plan.md §1 (event triggers) + §9 (migration).
 * @structure
 *   - syncWorkflowTriggers(deps, scheduler, def, ownerGhii, createdBy) → warnings; called by after-save.ts
 *   - removeWorkflowTriggers(storage, scheduler, nodeId, workflowId, ownerGhii)
 *   - readEventTriggers(storage, nodeId) — the engine's roster of event-triggered workflows
 *   - readActiveRuns(storage, nodeId) · readWatchedRuns(storage, nodeId) — the runs in flight; those and the ended ones whose branches go on
 *   - isInFlight(run) · dropEndedRun(storage, nodeId, entry) — the entry of a run that is over or gone, out of the active-run index
 *   - forgetAskedInIndex(storage, nodeId, ownerGhii) — an erased account's name, out of the open runs others hold
 *   - EventTrigger type
 * @usage import { syncWorkflowTriggers, readEventTriggers } from './lifecycle.js';
 * @version-history
 *   v1.10.0 -- 2026-12-25 -- The active-run index also holds a run that ended while branches of it go on (`over`):
 *     readWatchedRuns answers every entry, and readActiveRuns the runs in flight, as before.
 *   v1.9.0 -- 2026-12-23 -- dropEndedRun: the watchdog removes the active-run entry of a run that is over or gone.
 *   v1.8.0 -- 2026-12-23 -- syncWorkflowTriggers keeps a paused timer paused while its time is the same, counts a new timer
 *     among the owner's schedules, and answers both as warnings (security review portion 40, C2). A timer
 *     found under the id used before 2026-10-13 is not a new one (change prover). The changes of one index
 *     wait for each other in this process, so many runs started together all get their entry.
 *   v1.7.0 -- 2026-12-23 -- pendingHumanInputs lists a workspace workflow's question to a member who reads the
 *     workspace only (security review portion 40, F-c0afb3d73c).
 *   v1.6.1 -- 2026-12-23 -- forgetAskedInIndex; the trigger indexes are changed on their version, as the
 *     active-run index is; pendingHumanInputs lists a workspace workflow's question to an active member only
 *     (security review portion 39, F-3af283db3b).
 *   v1.6.0 -- 2026-12-23 -- dropEndedRun removes an active-run entry whose run has ended or no longer exists. An
 *     entry an index update lost before v1.2.0 refused every later start of its workflow.
 *     WORKFLOW_INDEX_KEYS names the indexes an erasure of an account cleans (index-erasure.ts).
 *   v1.5.0 -- 2026-12-08 -- pendingHumanInputs names the question at a run's cost cap (`cost`) and gives it no deadline (L4b).
 *   v1.4.0 -- 2026-12-08 -- pendingHumanInputs names a loop's limit question (`loop`) and gives it no deadline (null),
 *     since it waits for its owner (workflow pipelines plan, L3).
 *   v1.3.0 -- 2026-12-05 -- Workspace workflows: an active-run entry names who its waiting questions are put to
 *     (`asks`), and pendingHumanInputs lists a member the questions put to them, with the workspace, the kind of
 *     work, the record the question is about and when it moves on.
 *   v1.2.0 -- 2026-11-04 -- reconcileActiveRun changes the active-run index on its version: two runs saved at once
 *     lost one entry before, in one process or two (codebase analysis 2026-11-03, item HA 2.6).
 *   v1.1.0 — 2026-10-13 — A workflow's triggers belong to its owner AND its id. The backing schedule
 *     was `wf-sched:<workflow id>` and the two event indexes were cleared by workflow id alone, so a
 *     second owner who saved or deleted a workflow with the same id took over, or removed, the first
 *     owner's schedule and event trigger. The schedule id now carries the owner (schedIdFor), a
 *     schedule under the old id is taken along only when it is this owner's, and an index entry is
 *     cleared only for its own owner. removeWorkflowTriggers takes the owner. An event trigger's
 *     `on` may be `workspace.rows`, and a deleted workflow's waiting events go with it.
 *   v1.0.0 — 2026-06-13 — Phase 8: extracted backing-schedule sync + added the event-trigger index.
 */
import { createHash } from 'node:crypto';
import type { Storage, ScheduledJobRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { Scheduler } from '../scheduler.js';
import type { WorkflowDef, WorkflowRun } from '../../models/workflow-schemas.js';
import { getRun } from './store.js';
import { readRun } from '../workflow-authority/run-store.js';
import { branchesGoOn } from './internal/join-rule.js';
import { dropWaitingEvents } from './internal/engine-coalesce.js';
import { memberReadsWorkspace } from './internal/team-groups.js';
import { inScheduleCountOrder, scheduleCountRefusal } from '../schedule-record/load-limits.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { localAccountName } from '../../utils/gaii.js';

const EVENT_INDEX_KEY = 'workflows.eventindex';
const ECO_EVENT_INDEX_KEY = 'workflows.ecoeventindex';
const ACTIVE_KEY = 'workflows.active';
/** The indexes this file keeps, whose entries name an owner: an erasure takes that owner's lines out (index-erasure.ts). */
export const WORKFLOW_INDEX_KEYS = [ACTIVE_KEY, EVENT_INDEX_KEY, ECO_EVENT_INDEX_KEY] as const;
/** The backing schedule's id before 2026-10-13: the workflow id alone, shared by every owner. */
const legacySchedIdFor = (workflowId: string): string => `wf-sched:${workflowId}`;
/**
 * The backing schedule's id: the workflow id and a short hash of its owner. The hash, not the
 * identity, because the id goes into a URL (/v1/schedules/:id) and names nobody there.
 */
export const schedIdFor = (workflowId: string, ownerGhii: string): string =>
  `wf-sched:${workflowId}:${createHash('sha256').update(ownerGhii).digest('hex').slice(0, 12)}`;
const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;
const titleStr = (def: WorkflowDef): string => (typeof def.title === 'string' ? def.title : (def.title.en_US ?? def.id));

export interface EventTrigger {
  ownerGhii: string;
  workflowId: string;
  on: 'memory.write' | 'offer.ordered' | 'workspace.rows';
  match: Record<string, string>;
}

/** Sibling of EventTrigger for the `ecosystem.event` kind — keyed by {app, on, version}. */
export interface EcosystemEventTrigger {
  ownerGhii: string;
  workflowId: string;
  app: string;
  on: string;
  version: number;            // pinned MAJOR; engine fail-safe skips on a major mismatch
  match?: Record<string, string>;
}

/**
 * `asks` is set on a workspace workflow's run only: the account names its waiting questions are put
 * to now. A member's list of waiting questions is then read from the index, with no pass over the
 * runs of every member.
 *
 * `over`: the run has ended, and branches of it go on (join-rule.ts branchesGoOn). It is no run in
 * flight: it holds back no new start and is not counted.
 */
export interface ActiveRun { ownerGhii: string; workflowId: string; runId: string; asks?: string[]; over?: true }

/** Who a workspace workflow's waiting questions are put to; undefined for a personal run. */
function asksOf(run: WorkflowRun): string[] | undefined {
  if (!run.defSnapshot.scope) return undefined;
  return [...new Set(Object.values(run.steps).filter(s => s.state === 'waiting-human').flatMap(s => s.human?.to ?? []))].sort();
}

// ── active-run index (system namespace; the cross-owner roster the watchdog + resume + event
// triggers read — memory is per-owner, so an in-flight roster lives here). ──────────────────────
/** The runs in flight. */
export async function readActiveRuns(storage: Storage, nodeId: string): Promise<ActiveRun[]> {
  return (await readWatchedRuns(storage, nodeId)).filter(e => !e.over);
}

/** Every run the watchdog has work on: those in flight, and those that ended while branches of them go on. */
export async function readWatchedRuns(storage: Storage, nodeId: string): Promise<ActiveRun[]> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), ACTIVE_KEY);
  const arr = rec?.value as ActiveRun[] | undefined;
  return Array.isArray(arr) ? arr : [];
}

/**
 * One change of a node-wide index at a time in this process. updateRecord keeps two processes apart and
 * gives up after a number of attempts, which many runs started together used up among themselves.
 */
const indexTurn = <T>(nodeId: string, key: string, work: () => Promise<T>): Promise<T> => serialByKey(`${nodeId} ${key}`, work);

/**
 * Add/remove a run from the active-run index based on its status (in flight, or ended with branches that go on ⇒ present). Changed on
 * the index's version, so two runs saved at once (in one process or two) keep each other's entries.
 */
export async function reconcileActiveRun(storage: Storage, nodeId: string, ownerGhii: string, run: WorkflowRun): Promise<void> {
  const over = branchesGoOn(run);
  const watched = isInFlight(run) || over;
  await indexTurn(nodeId, ACTIVE_KEY, () => updateRecord(storage, systemGhiiFor(nodeId), ACTIVE_KEY, v => (Array.isArray(v) ? v as ActiveRun[] : []), entries => {
    const cur = entries.find(e => e.runId === run.runId);
    const asks = asksOf(run);
    const entry: ActiveRun = { ownerGhii, workflowId: run.workflowId, runId: run.runId, ...(asks ? { asks } : {}), ...(over ? { over: true as const } : {}) };
    if (watched && !cur) return [...entries, entry];
    if (!watched && cur) return entries.filter(e => e.runId !== run.runId);
    if (watched && cur && (!!cur.over !== over || (asks && (cur.asks ?? []).join('\n') !== asks.join('\n')))) return entries.map(e => (e.runId === run.runId ? entry : e));
    return UNCHANGED;
  }, { tag: 'workflow-index' }));
}

/** A run that has not ended. */
export const isInFlight = (run: Pick<WorkflowRun, 'status'>): boolean => run.status === 'running' || run.status === 'waiting-step';

/**
 * Remove the index entry of a run that has ended with nothing going on, or is no longer there. A stop between the save of a run and the
 * change of the index leaves such an entry, and the watchdog read it in every round. The run is read again
 * before the removal and after it: one another process took up meanwhile is listed again. Answers whether the
 * entry is gone, so the caller can start an event that waited for the run.
 */
export async function dropEndedRun(storage: Storage, nodeId: string, e: Pick<ActiveRun, 'ownerGhii' | 'workflowId' | 'runId'>): Promise<boolean> {
  const watched = async (): Promise<WorkflowRun | null> => {
    const run = await readRun(storage, e.ownerGhii, e.workflowId, e.runId);
    return run && (isInFlight(run) || branchesGoOn(run)) ? run : null;
  };
  if (await watched()) return false;
  await editList<ActiveRun>(storage, nodeId, ACTIVE_KEY, entries => {
    const rest = entries.filter(x => !(x.runId === e.runId && x.workflowId === e.workflowId && x.ownerGhii === e.ownerGhii));
    return rest.length === entries.length ? UNCHANGED : rest;
  });
  const again = await watched();
  if (again) await reconcileActiveRun(storage, nodeId, e.ownerGhii, again);
  return !again;
}

// ── event-trigger index (system namespace; the engine's roster) ──────────────────
export async function readEventTriggers(storage: Storage, nodeId: string): Promise<EventTrigger[]> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), EVENT_INDEX_KEY);
  const arr = rec?.value as EventTrigger[] | undefined;
  return Array.isArray(arr) ? arr : [];
}

/**
 * Change one of the node's workflow lists on its version, so two saves at once keep each other's
 * entries. Answers false, and writes nothing, when `change` answers UNCHANGED.
 */
async function editList<T>(storage: Storage, nodeId: string, key: string, change: (entries: T[]) => T[] | typeof UNCHANGED): Promise<boolean> {
  let changed = false;
  await indexTurn(nodeId, key, () => updateRecord<T[]>(storage, systemGhiiFor(nodeId), key, v => (Array.isArray(v) ? v as T[] : []), entries => {
    const next = change(entries);
    changed = next !== UNCHANGED;
    return next;
  }, { tag: 'workflow-index' }));
  return changed;
}

/** Put this owner's entry for a workflow in place of the one the trigger index holds; null removes it. */
async function setTrigger<T extends { ownerGhii: string; workflowId: string }>(
  storage: Storage, nodeId: string, key: string, workflowId: string, ownerGhii: string, entry: T | null,
): Promise<void> {
  await editList<T>(storage, nodeId, key, entries => {
    const rest = entries.filter(e => !(e.workflowId === workflowId && e.ownerGhii === ownerGhii));
    if (entry) return [...rest, entry];
    return rest.length === entries.length ? UNCHANGED : rest;
  });
}

// ── ecosystem-event-trigger index (system namespace; the engine's GEAI-event roster) ──────────────
export async function readEcosystemEventTriggers(storage: Storage, nodeId: string): Promise<EcosystemEventTrigger[]> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), ECO_EVENT_INDEX_KEY);
  const arr = rec?.value as EcosystemEventTrigger[] | undefined;
  return Array.isArray(arr) ? arr : [];
}

/**
 * An open run another member holds no longer names an erased account among those its questions are put
 * to. The account's own lines in the indexes go with its runs (index-erasure.ts). True when it was named.
 * Not through editList: the caller is the erasure's transaction, and a change earlier in that chain may
 * itself wait for the transaction to end. The version check orders the two.
 */
export async function forgetAskedInIndex(storage: Storage, nodeId: string, ownerGhii: string): Promise<boolean> {
  const name = localAccountName(ownerGhii);
  let had = false;
  await updateRecord<ActiveRun[]>(storage, systemGhiiFor(nodeId), ACTIVE_KEY, v => (Array.isArray(v) ? v as ActiveRun[] : []), entries => {
    had = entries.some(e => e.asks?.includes(name));
    return had ? entries.map(e => (e.asks?.includes(name) ? { ...e, asks: e.asks.filter(a => a !== name) } : e)) : UNCHANGED;
  }, { tag: 'workflow-index' });
  return had;
}

// ── sync on save ─────────────────────────────────────────────────────────────────
/** What a save answers when the workflow's timer was paused before it and stays so. */
export const TIMER_PAUSED_WARNING = 'The timer of this workflow is paused, and it stays paused: this save did not change its time. '
  + 'Turn it on again on the Schedules page, or with aimeat_schedule_update and enabled true.';

/**
 * Put a saved definition's triggers in place. Answers what the save's answer says beside the definition
 * (`warnings`): a timer that stays paused, or one the owner's schedule limit left out.
 */
export async function syncWorkflowTriggers(
  deps: { storage: Storage; config: AimeatConfig }, scheduler: Scheduler, def: WorkflowDef, ownerGhii: string, createdBy: string,
): Promise<string[]> {
  const { storage, config } = deps;
  const nodeId = config.nodeId;
  const warnings: string[] = [];
  const legacy = await dropLegacySchedule(storage, scheduler, def.id, ownerGhii);
  const schedId = schedIdFor(def.id, ownerGhii);
  const existingSched = await storage.getScheduledJob(schedId);

  // 1. Backing cron schedule (schedule trigger only).
  if (def.trigger.kind === 'schedule') {
    const now = new Date().toISOString();
    // A timer the owner paused, or the node paused after failures, stays paused while its time is the same: the
    // person who paused it did not ask this save to start it. A new time is a new timer, and it runs.
    const before = existingSched ?? legacy;
    const paused = !!before && !before.enabled && before.cron === def.trigger.cron && (before.timezone ?? '') === (def.trigger.timezone ?? '');
    if (paused) warnings.push(TIMER_PAUSED_WARNING);
    const record: ScheduledJobRecord = {
      id: schedId, name: `workflow:${def.id}`, type: 'workflow',
      cron: def.trigger.cron, timezone: def.trigger.timezone, enabled: !paused,
      input: { workflowId: def.id }, ownerScope: ownerGhii,
      displayName: titleStr(def), createdBy,
      createdAt: before?.createdAt ?? now, updatedAt: now,
    };
    if (existingSched) await storage.updateScheduledJob(schedId, record);
    else {
      // Counted again where the timer is stored: two saves at once each pass the count the save asks.
      // A timer the workflow already has, under the older id dropped above, is not counted as a new one.
      const tooMany = await inScheduleCountOrder(storage, config, ownerGhii, async () => {
        const refusal = legacy ? null : await scheduleCountRefusal(storage, ownerGhii, config);
        if (!refusal) await storage.createScheduledJob(record);
        return refusal;
      });
      if (tooMany) warnings.push(`The workflow is saved and its timer is not set. ${tooMany.message}`);
    }
    await scheduler.reschedule(schedId);
  } else if (existingSched) {
    scheduler.removeJob(schedId);
    await storage.deleteScheduledJob(schedId);
  }

  // 2. Event-trigger index (event trigger only).
  await setTrigger<EventTrigger>(storage, nodeId, EVENT_INDEX_KEY, def.id, ownerGhii, def.trigger.kind === 'event'
    ? { ownerGhii, workflowId: def.id, on: def.trigger.on, match: def.trigger.match } : null);

  // 3. Ecosystem-event-trigger index (ecosystem.event trigger only).
  await setTrigger<EcosystemEventTrigger>(storage, nodeId, ECO_EVENT_INDEX_KEY, def.id, ownerGhii, def.trigger.kind === 'ecosystem.event'
    ? { ownerGhii, workflowId: def.id, app: def.trigger.app, on: def.trigger.on, version: def.trigger.version, match: def.trigger.match } : null);
  return warnings;
}

// ── teardown on delete ─────────────────────────────────────────────────────────
export async function removeWorkflowTriggers(storage: Storage, scheduler: Scheduler, nodeId: string, workflowId: string, ownerGhii: string): Promise<void> {
  await dropLegacySchedule(storage, scheduler, workflowId, ownerGhii);
  const schedId = schedIdFor(workflowId, ownerGhii);
  if (await storage.getScheduledJob(schedId)) {
    scheduler.removeJob(schedId);
    await storage.deleteScheduledJob(schedId);
  }
  await setTrigger(storage, nodeId, EVENT_INDEX_KEY, workflowId, ownerGhii, null);
  await setTrigger(storage, nodeId, ECO_EVENT_INDEX_KEY, workflowId, ownerGhii, null);
  await dropWaitingEvents(storage, nodeId, ownerGhii, workflowId);
}

/**
 * A schedule saved under the id every owner shared (before 2026-10-13) is removed when it is THIS
 * owner's; the caller then writes it again under the owner's own id, or not at all. One that
 * belongs to somebody else stays where it is and keeps running for them, until their own next save
 * moves it. Answers the schedule it removed.
 */
async function dropLegacySchedule(storage: Storage, scheduler: Scheduler, workflowId: string, ownerGhii: string): Promise<ScheduledJobRecord | null> {
  const legacyId = legacySchedIdFor(workflowId);
  const legacy = await storage.getScheduledJob(legacyId);
  if (!legacy || legacy.type !== 'workflow' || legacy.ownerScope !== ownerGhii) return null;
  scheduler.removeJob(legacyId);
  await storage.deleteScheduledJob(legacyId);
  return legacy;
}

/** One step waiting on a person, with everything either surface renders it from. */
export interface PendingHumanInput {
    workflowId: string;
    runId: string;
    stepId: string;
    workflowTitle: WorkflowDef['title'];
    mode: WorkflowRun['mode'];
    question: WorkflowRun['steps'][string]['human'] extends { question: infer Q } | undefined ? Q : unknown;
    askedAt: string;
    /** When the step's timeout policy applies; null for a loop's limit question, which waits for its owner. */
    deadline: string | null;
    /** A loop's limit question: the loop's id (engine-loops.ts). Answer accept, more (rounds in other) or stop. */
    loop?: string;
    /** The run waits at its cost cap (cost-guards.ts): the cap, what was spent; answer raise (USD in other) or stop. No deadline. */
    cost?: NonNullable<WorkflowRun['steps'][string]['human']>['cost'];
    /** What kind of work the question is for the person (the step's `work`). */
    work?: string;
    /** The record the question is about, with the run's variables filled in. */
    aboutKey?: string;
    /** A workspace workflow's question: its workspace, who it is put to, and how it moves on. */
    organism?: string;
    ws?: string;
    to?: string[];
    escalatedFrom?: string[];
    escalatesAt?: string;
    escalatesTo?: { owner?: string; role?: 'admin' | 'member' };
}

/** `{name}` in a key template, from the run's variables; an unknown name stays as written. */
const fill = (tmpl: string, vars: Record<string, string>): string => tmpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, name: string) => (Object.hasOwn(vars, name) ? vars[name]! : m));

/**
 * Every step across this owner's active runs that is waiting on a person.
 *
 * The walk existed twice — GET /v1/workflows/pending-inputs and aimeat_workflow_pending_inputs —
 * including the deadline arithmetic. A deadline computed two ways is a deadline: an agent told one
 * time and a dashboard showing another is worse than either being wrong on its own.
 *
 * Returns every field both surfaces need; each renders and names them its own way.
 */
export async function pendingHumanInputs(
    storage: Storage,
    nodeId: string,
    ownerGhii: string,
    humanTimeoutMinDefault: number,
    /** The node's configuration, which the workspace read rule asks. Without it no role grant counts as a read. */
    config: AimeatConfig = { nodeId } as AimeatConfig,
): Promise<PendingHumanInput[]> {
    // A personal run's questions are its owner's. A workspace workflow's run is held by the member
    // who published and its questions are put to the members the index entry names (`asks`), so the
    // holder is listed only when the holder is one of them.
    const me = localAccountName(ownerGhii);
    const active = (await readActiveRuns(storage, nodeId)).filter(a => (a.asks ? a.asks.includes(me) : a.ownerGhii === ownerGhii));
    const out: PendingHumanInput[] = [];
    for (const a of active) {
        const run = await getRun(storage, a.ownerGhii, a.workflowId, a.runId);
        if (!run) continue;
        const scope = run.defSnapshot.scope;
        // As an answer is judged (team-doer.ts mayAnswer): a question shows its workspace's records, so an account
        // that is no active member, or does not read the workspace, reads none.
        if (scope && !(await memberReadsWorkspace({ storage, config }, scope, me))) continue;
        for (const step of run.defSnapshot.steps) {
            const rs = run.steps[step.id];
            if (rs?.state !== 'waiting-human' || !rs.human) continue;
            if (scope && !(rs.human.to ?? []).includes(me)) continue;
            const action = step.action?.kind === 'human-input' ? step.action : undefined;
            const asked = new Date(rs.human.askedAt).getTime();
            out.push({
                workflowId: scope ? scope.id : a.workflowId,
                runId: a.runId,
                stepId: step.id,
                workflowTitle: run.defSnapshot.title,
                mode: run.mode,
                question: rs.human.question,
                askedAt: rs.human.askedAt,
                deadline: rs.human.loop || rs.human.cost ? null : new Date(asked + (step.timeout_min ?? humanTimeoutMinDefault) * 60_000).toISOString(),
                ...(rs.human.loop ? { loop: rs.human.loop } : {}),
                ...(rs.human.cost ? { cost: rs.human.cost } : {}),
                ...(action?.work ? { work: action.work } : {}),
                ...(action?.about_key ? { aboutKey: fill(action.about_key, run.vars) } : {}),
                ...(scope ? {
                    organism: scope.organism, ws: scope.ws, to: rs.human.to ?? [],
                    ...(rs.human.escalatedFrom ? { escalatedFrom: rs.human.escalatedFrom } : {}),
                    ...(action?.escalate && !rs.human.escalatedAt ? {
                        escalatesAt: new Date(asked + action.escalate.after_min * 60_000).toISOString(),
                        escalatesTo: action.escalate.to,
                    } : {}),
                } : {}),
            });
        }
    }
    return out;
}
