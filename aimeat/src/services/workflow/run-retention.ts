/**
 * @file src/services/workflow/run-retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a workflow's runs are kept. A run record holds the whole run, and nothing
 *   removed one before this file: a workflow run every day added 365 records a year (memory keys
 *   against the default limit of 1000 keys an account, until runs got their own table on 2026-12-08). A workflow now keeps its newest runs
 *   whole, its failed runs for a while longer (they are what a person comes back to), and one
 *   SUMMARY LINE for each run that went: the day, the result, the duration, the cost and the step
 *   counts, in one record a workflow (`workflows.runsummary.<id>`). A check (signals-only) is not a
 *   run: the newest stay and the rest go without a line.
 *
 *   AUTOMATIC ONLY IN SMALL STEPS. When a run ends, at most `autoFoldMax` runs are folded. A
 *   workflow that already has more old runs than that (every workflow that ran before this file
 *   existed) is left as it is until its owner asks for the fold, having been shown the count: a
 *   first clean-up is a deletion, and a deletion of that size is the owner's to start. The owner is told
 *   once that the runs wait (the summary record's `waitingTold`), and again only after a fold, when they
 *   have piled up again. Checks are not part of that: they leave no line and hold nothing a person comes
 *   back to, so the ones past `keepChecks` always go.
 *
 *   THE SUMMARY IS WRITTEN BEFORE A RUN IS DELETED, and a line is never added twice, so a stop
 *   between the two steps leaves a run that is folded again next time, never one that is lost.
 * @structure RETENTION · planRetention · summariseRun · mergeSummaries · readRunSummary ·
 *   foldRuns(storage, ownerGhii, workflowId, { auto }) · deleteRunSummary
 * @usage  void foldRuns(storage, ownerGhii, run.workflowId, { auto: true });   // engine, when a run ends
 *         const r = await foldRuns(storage, ownerGhii, id, { auto: false });    // the owner's own request
 * @version-history
 *   v1.4.0 — 2026-12-23 — The automatic step drops the checks past the kept ones whatever else waits, and tells the
 *     owner once when more runs wait than it folds (tellRunsWaiting; security review portion 39, F-a5a3dc6dc3).
 *   v1.3.1 — 2026-12-09 — A summary line's cost is the run's own spend, its sub-workflows' left to their own lines (L5).
 *   v1.3.0 — 2026-12-08 — sweepExpiredLogs: the engine's start and its watchdog (at most hourly) remove every
 *     kept log whose time is up, whether or not its workflow runs again (security review of L2, F4).
 *   v1.2.0 — 2026-12-08 — A workflow with `log_retention_days` keeps a folded or dropped run's log until that many
 *     days after the run ended (logKeptUntil, run-store.ts keepLogOnly); a fold first removes the logs whose time
 *     is up (workflow pipelines plan, landing L2).
 *   v1.1.0 — 2026-12-08 — The runs are read and removed through run-store.ts: a run is a row of the run
 *     table (or a memory key not moved yet), and a run that goes takes its run log with it.
 *   v1.0.0 — 2026-12-05 — Initial (decision "Team workflows: six design choices", choice 5).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { notify } from '../notify.js';
import { openItemLink } from '../notifications/links.js';
import { loc } from './engine-util.js';
import { teamLink } from './team-doer.js';
import { noticeRecipient } from './team-groups.js';
import { ownSpentUsd as spentUsd } from './run-cost.js';
import { listStoredRuns, deleteRun, keepLogOnly, dropExpiredLogs, dropExpiredLogsEverywhere } from './run-store.js';
import { logger } from '../../utils/logger.js';

export interface RetentionPolicy {
  /** The newest runs kept whole, whatever their result. */
  keepRuns: number;
  /** A failed run past those is kept until it is this many days old. */
  keepFailedDays: number;
  /** The newest checks (signals-only) kept. */
  keepChecks: number;
  /** The most runs folded on its own when a run ends; more than this waits for the owner. */
  autoFoldMax: number;
  /** The most summary lines one workflow keeps; the oldest go past it. */
  summaryMax: number;
}

export const RETENTION: RetentionPolicy = { keepRuns: 50, keepFailedDays: 90, keepChecks: 10, autoFoldMax: 3, summaryMax: 2000 };

/** One folded run: what a person reads of it in a list. No step content and no observed values. */
export interface RunSummary {
  runId: string;
  startedAt: string;
  endedAt?: string;
  status: WorkflowRun['status'];
  mode: WorkflowRun['mode'];
  /** Milliseconds from start to end. */
  ms?: number;
  /** What the run spent on AI as the node recorded it, in US dollars; absent when nothing was recorded. */
  costUsd?: number;
  steps: number;
  green: number;
  notTaken?: number;
  defVersion?: number;
}

export interface RunSummaryRecord {
  v: 1; workflowId: string; runs: RunSummary[]; folded: number; updatedAt: string;
  /** When the owner was told that more old runs wait than the automatic step folds; a fold takes it away. */
  waitingTold?: string;
}

export const runSummaryKey = (id: string): string => `workflows.runsummary.${id}`;

const LIVE = new Set<WorkflowRun['status']>(['running', 'waiting-step']);
const FAILED = new Set<WorkflowRun['status']>(['partial', 'stopped', 'refused', 'red']);
const byNewest = (a: { startedAt?: string }, b: { startedAt?: string }): number => (b.startedAt ?? '').localeCompare(a.startedAt ?? '');

/**
 * Which of a workflow's stored runs stay, which become a summary line (`fold`) and which checks go
 * without one (`drop`). Pure: it reads the runs it is given and the clock it is given.
 */
export function planRetention(runs: WorkflowRun[], nowIso: string, policy: RetentionPolicy = RETENTION): { keep: WorkflowRun[]; fold: WorkflowRun[]; drop: WorkflowRun[] } {
  const keep: WorkflowRun[] = []; const fold: WorkflowRun[] = []; const drop: WorkflowRun[] = [];
  const failedSince = Date.parse(nowIso) - policy.keepFailedDays * 86_400_000;
  const real = runs.filter(r => r.mode !== 'signals-only').sort(byNewest);
  real.forEach((r, i) => {
    if (i < policy.keepRuns || LIVE.has(r.status)) { keep.push(r); return; }
    const at = Date.parse(r.endedAt ?? r.startedAt);
    if (FAILED.has(r.status) && Number.isFinite(at) && at >= failedSince) { keep.push(r); return; }
    fold.push(r);
  });
  runs.filter(r => r.mode === 'signals-only').sort(byNewest).forEach((r, i) => (i < policy.keepChecks || LIVE.has(r.status) ? keep : drop).push(r));
  return { keep, fold, drop };
}

export function summariseRun(run: WorkflowRun): RunSummary {
  const states = Object.values(run.steps ?? {}).map(s => s.state);
  const ms = run.endedAt ? Date.parse(run.endedAt) - Date.parse(run.startedAt) : NaN;
  const cost = spentUsd(run);
  const notTaken = states.filter(s => s === 'not-taken').length;
  return {
    runId: run.runId, startedAt: run.startedAt, ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    status: run.status, mode: run.mode,
    ...(Number.isFinite(ms) ? { ms } : {}),
    ...(cost > 0 ? { costUsd: Math.round(cost * 1e6) / 1e6 } : {}),
    steps: states.length, green: states.filter(s => s === 'green').length,
    ...(notTaken ? { notTaken } : {}),
    ...(typeof run.defVersion === 'number' ? { defVersion: run.defVersion } : {}),
  };
}

/** The stored lines with `add` merged in: newest first, one line a run, the oldest dropped past the limit. */
export function mergeSummaries(stored: RunSummary[], add: RunSummary[], policy: RetentionPolicy = RETENTION): RunSummary[] {
  const seen = new Set(stored.map(s => s.runId));
  const fresh = add.filter(s => !seen.has(s.runId) && seen.add(s.runId));
  return [...stored, ...fresh].sort(byNewest).slice(0, policy.summaryMax);
}

function parseRecord(workflowId: string): (v: unknown) => RunSummaryRecord {
  return (v) => {
    const r = v as Partial<RunSummaryRecord> | null | undefined;
    return { v: 1, workflowId, runs: Array.isArray(r?.runs) ? r.runs : [], folded: typeof r?.folded === 'number' ? r.folded : 0, updatedAt: r?.updatedAt ?? '', ...(typeof r?.waitingTold === 'string' ? { waitingTold: r.waitingTold } : {}) };
  };
}

export async function readRunSummary(storage: Storage, ownerGhii: string, workflowId: string): Promise<RunSummaryRecord> {
  const rec = await storage.getMemory(ownerGhii, runSummaryKey(workflowId));
  return parseRecord(workflowId)(rec?.value);
}

export async function deleteRunSummary(storage: Storage, ownerGhii: string, workflowId: string): Promise<void> {
  await storage.deleteMemory(ownerGhii, runSummaryKey(workflowId));
}

/** How often the watchdog's pass removes the logs whose time is up, at most. */
export const LOG_SWEEP_EVERY_MS = 60 * 60_000;
const lastLogSweep = new WeakMap<Storage, number>();

/**
 * The node's own pass over the logs kept past their runs (log_retention_days): every one whose time is up
 * goes, whether or not its workflow runs again. The engine calls it at start (`force`) and from its
 * watchdog, which runs it at most once an hour. Never throws; the number removed.
 */
export async function sweepExpiredLogs(storage: Storage, opts: { now?: string; force?: boolean } = {}): Promise<number> {
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  if (!opts.force && nowMs - (lastLogSweep.get(storage) ?? 0) < LOG_SWEEP_EVERY_MS) return 0;
  lastLogSweep.set(storage, nowMs);
  try {
    return await dropExpiredLogsEverywhere(storage, new Date(nowMs).toISOString());
  } catch (err) {
    logger.warn('workflow: the expired run logs were not removed', { error: String(err) });
    return 0;
  }
}

/** Until when a folded run's log is kept: its end plus its workflow's log_retention_days, or null when the log goes with the run. */
export function logKeptUntil(run: WorkflowRun): string | null {
  const days = run.defSnapshot?.log_retention_days;
  const end = Date.parse(run.endedAt ?? run.startedAt);
  if (typeof days !== 'number' || days < 1 || !Number.isFinite(end)) return null;
  return new Date(end + Math.min(days, 3650) * 86_400_000).toISOString();
}

export interface FoldResult {
  /** Runs that became a summary line and were deleted. */
  folded: number;
  /** Checks deleted without a line. */
  dropped: number;
  /** Runs that could be folded and were left, because this was the automatic fold and there were too many; in a count (`dryRun`), checks too. */
  waiting: number;
}

/** Tell the workflow's owner, once per pile, that more old runs wait than the automatic step folds. */
async function tellRunsWaiting(
  storage: Storage, config: AimeatConfig, ownerGhii: string, workflowId: string, waiting: WorkflowRun[], now: string, policy: RetentionPolicy,
): Promise<void> {
  // The mark first and on the record's version, so two runs that end together tell the owner once.
  let first = false;
  await updateRecord<RunSummaryRecord>(storage, ownerGhii, runSummaryKey(workflowId), parseRecord(workflowId), (cur) => {
    first = !cur.waitingTold;
    return first ? { ...cur, waitingTold: now, updatedAt: cur.updatedAt || now } : UNCHANGED;
  }, { tag: 'workflow-run-summary' });
  if (!first) return;
  const def = waiting[0]!.defSnapshot;
  const name = loc(def?.title) || workflowId;
  const n = String(waiting.length); const keeps = String(policy.keepRuns);
  await notify(storage, def?.scope ? await noticeRecipient({ storage, config }, def.scope, ownerGhii) : ownerGhii, {
    type: 'workflow_runs_waiting',
    title: `Workflow "${name}": ${n} old runs wait for you`,
    body: `A workflow keeps its ${keeps} newest runs. ${n} older ones are still kept whole. Open the workflow to turn them into summary lines.`,
    link: def?.scope ? teamLink(def.scope) : openItemLink('workflows', workflowId),
    i18n: { key: 'workflow_runs_waiting', vars: { name, n, keeps } },
  });
}

/**
 * Fold a workflow's old runs. `auto: true` is the engine's call when a run ends: it folds at most
 * `autoFoldMax`, or none when more wait, which it reports as `waiting` and tells the owner once
 * (`config`); the checks past the kept ones go either way. `auto: false` is the owner's request and folds
 * everything the policy lets go. `dryRun` counts and changes nothing.
 */
export async function foldRuns(
  storage: Storage, ownerGhii: string, workflowId: string,
  opts: { auto: boolean; dryRun?: boolean; now?: string; policy?: RetentionPolicy; config?: AimeatConfig },
): Promise<FoldResult> {
  const policy = opts.policy ?? RETENTION;
  const now = opts.now ?? new Date().toISOString();
  // A log kept past its run (log_retention_days) whose time is up goes now, with the row that named it.
  if (!opts.dryRun) await dropExpiredLogs(storage, ownerGhii, workflowId, now);
  const plan = planRetention(await listStoredRuns(storage, ownerGhii, workflowId, { checks: 'include' }), now, policy);
  const total = plan.fold.length + plan.drop.length;
  if (total === 0) return { folded: 0, dropped: 0, waiting: 0 };
  if (opts.dryRun) return { folded: 0, dropped: 0, waiting: total };
  const tooMany = opts.auto && plan.fold.length > policy.autoFoldMax;
  const fold = tooMany ? [] : plan.fold;
  if (tooMany && opts.config) {
    await tellRunsWaiting(storage, opts.config, ownerGhii, workflowId, plan.fold, now, policy)
      .catch((e: unknown) => logger.warn(`workflow ${workflowId}: the owner was not told that old runs wait: ${e instanceof Error ? e.message : String(e)}`));
  }

  if (fold.length) {
    const lines = fold.map(summariseRun);
    await updateRecord<RunSummaryRecord>(storage, ownerGhii, runSummaryKey(workflowId), parseRecord(workflowId), (cur) => {
      const runs = mergeSummaries(cur.runs, lines, policy);
      const added = lines.filter(l => !cur.runs.some(s => s.runId === l.runId)).length;
      return { v: 1, workflowId, runs, folded: cur.folded + added, updatedAt: now };
    }, { tag: 'workflow-run-summary' });
  }
  // A run goes with its run log (run-store.ts deleteRun: the row and its events, or a memory key not moved yet),
  // unless its workflow keeps the log longer (log_retention_days): then only the run goes, and the log stays
  // readable by run id until that many days after the run ended (run-store.ts keepLogOnly).
  for (const r of [...fold, ...plan.drop]) {
    const until = logKeptUntil(r);
    if (until && until > now && await keepLogOnly(storage, ownerGhii, r, until)) continue;
    await deleteRun(storage, ownerGhii, workflowId, r.runId);
  }
  return { folded: fold.length, dropped: plan.drop.length, waiting: tooMany ? plan.fold.length : 0 };
}
