/**
 * @file src/services/decide/run-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of a decision run, `decide.runs.<id>` in the owner's namespace: its shape, how
 *   large it may be, how often it is written, and how it ages. runs.ts does the work.
 *
 *   HOW LARGE. A run whose items carry their content is stored with it, so the run is held to
 *   `decide.max_run_kb` and to the account's memory quota, as a memory write is. A run by `keys` or
 *   `prefix` stores only the names and reads each record when its turn comes. The whole record is written
 *   at every save, so a large one is saved about SAVES_OF_LARGE times and not after every ten items
 *   (security review portion 42, F-99776c9d15).
 *
 *   HOW MANY. The newest RUNS_KEPT of each caller that starts runs. The limit counted the runs of the
 *   whole account, so fifty small runs of one agent removed the runs of every other caller
 *   (F-c43cd08b6e). Who started a run is in the record's tags, so the limit reads no run to know it; a
 *   run stored before the tag is read once.
 *
 *   HOW IT AGES (the nightly prune, prune-job.ts). A day after a run ended, the content its decided items
 *   carried goes, and the names to scrub when no item is open: a decision keeps only a hash of what it
 *   judged, and the run kept the whole of it for good (F-5a0049dbd4). An open item of a stopped run keeps
 *   its content, because a resume needs it. A run older than `decide.retention_days` is deleted, as the
 *   decisions it made are.
 *
 *   A REMOVED AGENT'S RUNS stay the owner's, with the agent named, and carry `principal_removed`: the next
 *   agent of the name has the same identity and may not read, resume or stop them (viewer.ts).
 * @structure RunState · RunItem · RunResult · DecideRun · RUN_PREFIX · decideRunKey · assertRunFits ·
 *   saveEvery · saveRun · pruneRuns · ageRuns · forgetRunsOf
 * @usage await assertRunFits(storage, config, owner, run); await saveRun(storage, owner, run);
 * @version-history
 *   2026-12-27 — The refusal names the account's own quota (consumer accounts phase 6).
 *   v1.0.0 — 2026-12-23 — Moved from runs.ts, with the size, the limit per caller, the ageing and the
 *     removal of an agent (security review portion 42).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import type { warningsNote } from '../classification/reader.js';
import { emitChange } from '../event-bus.js';
import { updatePrivateRecord } from '../record/private-record.js';
import { checkMemoryQuota } from '../quota/quota.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { DecideError } from '../decide-record/errors.js';
import type { JevQuestion } from './limits.js';

export const RUN_PREFIX = 'decide.runs.';
/** How many runs each caller keeps. */
const RUNS_KEPT = 50;
/** A record up to this size is saved after every SAVE_EVERY items. */
const SMALL_RUN_BYTES = 256 * 1024;
const SAVE_EVERY = 10;
/** About how many times the record of a larger run is saved while it works. */
const SAVES_OF_LARGE = 20;
/** How long after its end a run keeps the content its decided items carried. */
const CONTENT_KEPT_MS = 24 * 3_600_000;
/** The tag of a finished run whose content is gone. */
const EMPTIED = 'content-removed';

export type RunState = 'running' | 'done' | 'stopped' | 'interrupted';

export interface RunItem { subject: string; state?: unknown }
export interface RunResult {
  decision_id?: string;
  /** One value per question: the choice, the score, or the yes-probability. The record has the rest. */
  values?: Record<string, number | string>;
  cached?: boolean;
  /** When the run named a decision rule: what its bands made of this item, and whether a gate stopped it. */
  outcome?: 'act' | 'ask' | 'stop';
  proceed?: boolean;
  error?: { code: string; message: string };
}
export interface DecideRun {
  id: string;
  state: RunState;
  /** The owner's decision rule every item is run through, or null when the run carries its own questions. */
  rule?: string | null;
  /** The decision provider every item is asked on, when the run named one. */
  provider?: string | null;
  questions: Record<string, JevQuestion>;
  /** Items the caller sent carry their state; key items are read when their turn comes. */
  items: RunItem[];
  source: 'items' | 'keys' | 'prefix';
  fields: string[] | null;
  gates: string | null;
  thresholds: Record<string, unknown> | null;
  names: string[];
  results: Record<string, RunResult>;
  counts: { total: number; done: number; failed: number; pending: number };
  cost_usd: number;
  principal: string;
  /** The agent that started the run was removed: an agent of the same name is not the one that did. */
  principal_removed?: true;
  app_id: string | null;
  created_at: string;
  updated_at: string;
  /** Why the node stopped the run by itself. Absent when the run ended or a caller stopped it. */
  stop_reason?: string;
  /** The warning-classified records the run sent to the decision model. Absent when there were none. */
  classification_warnings?: NonNullable<ReturnType<typeof warningsNote>['classification_warnings']>;
}

// Named for this module: the workflow store exports a `runKey` too, and a scanner that resolves
// builders by name read this one as the workflows prefix.
export const decideRunKey = (id: string): string => `${RUN_PREFIX}${id}`;

const bytesOf = (run: DecideRun): number => Buffer.byteLength(JSON.stringify(run), 'utf8');
const startedByTag = (principal: string): string => `by:${principal}`;

/** Refuse a run too large to store, before anything is written: the node's limit, then the account's memory quota. */
export async function assertRunFits(storage: Storage, config: AimeatConfig, owner: string, run: DecideRun): Promise<void> {
  const bytes = bytesOf(run);
  const maxKb = config.decideMaxRunKb;
  if (maxKb > 0 && bytes > maxKb * 1024) {
    throw new DecideError('RUN_TOO_LARGE', 413,
      `This run holds ${Math.ceil(bytes / 1024)} kB of items and questions, and one run holds at most ${maxKb} kB (the operator setting decide.max_run_kb). `
      + 'Split it, or keep each item as a memory record and start the run with keys or prefix, which stores only the names.');
  }
  if (!(config.memoryQuotaMb > 0)) return;
  const quota = await checkMemoryQuota(config, storage, owner, bytes);
  if (!quota.allowed) {
    throw new DecideError('QUOTA_EXCEEDED', 413,
      `This run needs ${Math.ceil(bytes / 1024)} kB, and the memory of this account is full (${(await limitsFor({ storage, config }, owner)).memoryQuotaMb} MB). `
      + 'Remove records you no longer need, or ask the operator for more room.');
  }
}

/** After how many finished items the record is written again. */
export function saveEvery(run: DecideRun, open: number): number {
  return bytesOf(run) <= SMALL_RUN_BYTES ? SAVE_EVERY : Math.max(SAVE_EVERY, Math.ceil(open / SAVES_OF_LARGE));
}

export async function saveRun(storage: Storage, owner: string, run: DecideRun): Promise<void> {
  run.updated_at = new Date().toISOString();
  const done = Object.values(run.results).filter(r => r.decision_id).length;
  const failed = Object.values(run.results).filter(r => r.error).length;
  run.counts = { total: run.items.length, done, failed, pending: run.items.length - done - failed };
  await updatePrivateRecord(storage, owner, decideRunKey(run.id), stored => {
    // The agent may have been removed since the run was read: that mark is another writer's, and stays.
    if (stored?.principal_removed) run.principal_removed = true;
    return { ...run };
  }, ['decide', 'run', startedByTag(run.principal)]);
  emitChange('ai-decisions', owner);
}

/** Who started a stored run: its tag, or the run itself for one stored before the tag. */
async function starterOf(storage: Storage, owner: string, row: { key: string; tags?: string[] }): Promise<string | null> {
  const tag = row.tags?.find(t => t.startsWith('by:'));
  if (tag) return tag.slice(3);
  const run = (await storage.getMemory(owner, row.key))?.value as DecideRun | undefined;
  return typeof run?.principal === 'string' ? run.principal : null;
}

/** Keep the newest RUNS_KEPT runs that `principal` started; an older one is deleted. One that works now is never touched. */
export async function pruneRuns(storage: Storage, owner: string, principal: string, isActive: (id: string) => boolean): Promise<void> {
  const rows = await storage.listMemoryMeta(owner, { prefix: RUN_PREFIX });
  if (rows.length <= RUNS_KEPT) return;
  const mine: typeof rows = [];
  for (const row of rows) if (await starterOf(storage, owner, row) === principal) mine.push(row);
  // By the start: the nightly prune writes an old run too, which does not make it a new one.
  const old = mine.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(RUNS_KEPT);
  for (const r of old) {
    if (!isActive(r.key.slice(RUN_PREFIX.length))) await storage.deleteMemory(owner, r.key);
  }
}

const isRun = (v: unknown): v is DecideRun => !!v && typeof v === 'object' && Array.isArray((v as DecideRun).items) && typeof (v as DecideRun).id === 'string';

/** The run without the content of its decided items, and without the names when no item is open. Null when nothing changes. */
function withoutContent(run: DecideRun): DecideRun | null {
  const decided = (i: RunItem): boolean => run.state === 'done' || !!run.results[i.subject]?.decision_id;
  const open = run.items.some(i => !decided(i));
  if (!run.items.some(i => 'state' in i && decided(i)) && (open || !run.names?.length)) return null;
  return { ...run, items: run.items.map(i => (decided(i) ? { subject: i.subject } : i)), names: open ? run.names : [] };
}

/** The nightly prune of every account's runs: delete those older than `days`, and take the content off those that ended. */
export async function ageRuns(storage: Storage, days: number, now = Date.now()): Promise<{ deleted: number; emptied: number }> {
  const oldest = new Date(now - days * 86_400_000).toISOString();
  const ended = new Date(now - CONTENT_KEPT_MS).toISOString();
  let deleted = 0;
  let emptied = 0;
  const PAGE = 500;
  for (let offset = 0; ;) {
    // The rows without their values: a run may be megabytes, and is read alone when its turn comes.
    const { items } = await storage.listAllMemoryMeta({ prefix: RUN_PREFIX, archived: 'include', limit: PAGE, offset });
    let gone = 0;
    for (const row of items) {
      // A run that works writes its record, so one not written for a day does not work any more.
      if (row.updatedAt >= ended) continue;
      if (row.updatedAt < oldest) {
        if (await storage.deleteMemory(row.ownerGaii, row.key)) gone++;
        continue;
      }
      if (row.tags.includes(EMPTIED)) continue;
      let changed = false;
      await updateRecord<unknown>(storage, row.ownerGaii, row.key, v => v, cur => {
        changed = false;
        if (!isRun(cur) || cur.updated_at >= ended) return UNCHANGED;
        const next = withoutContent(cur);
        changed = !!next;
        return next ?? UNCHANGED;
      }, {
        // A finished run has nothing more to take, so the next night does not read it again. A resume of
        // a stopped one writes the tags anew (saveRun).
        tag: 'decide', tags: stored => [...(stored?.tags ?? ['decide', 'run']), ...((stored?.value as DecideRun | undefined)?.state === 'done' ? [EMPTIED] : [])],
      }).catch((err: unknown) => {
        changed = false;
        logger.warn('[decide] the content of an ended run was not removed; the next night tries again', { owner: row.ownerGaii, key: row.key, error: String(err) });
      });
      if (changed) emptied++;
    }
    deleted += gone;
    if (items.length < PAGE) return { deleted, emptied };
    offset += items.length - gone;
  }
}

/** Mark the runs a removed agent started (services/agent/internal/forget-owner-records.ts). `before`: those started since stay as they are. */
export async function forgetRunsOf(storage: Storage, owner: string, principal: string, before?: string): Promise<void> {
  for (const row of await storage.listMemoryMeta(owner, { prefix: RUN_PREFIX, archived: 'include' })) {
    if (await starterOf(storage, owner, row) !== principal) continue;
    await updateRecord<unknown>(storage, owner, row.key, v => v, cur => (
      isRun(cur) && !cur.principal_removed && (before === undefined || cur.created_at <= before) ? { ...cur, principal_removed: true } : UNCHANGED
    ), { tag: 'decide', tags: stored => stored?.tags ?? ['decide', 'run'] });
  }
}
