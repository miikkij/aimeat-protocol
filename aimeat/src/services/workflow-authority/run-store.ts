/**
 * @file src/services/workflow-authority/run-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one module every read and write of a workflow run goes through. A run lives in the
 *   WorkflowRun table (storage/types/workflow-runs.ts) since 2026-12-08; before that it was the memory
 *   key `workflows.run.<workflowId>.<runId>` in its holder's memory, which filled the holder's key
 *   ceiling (1000 keys per principal by default) with bookkeeping the person never wrote.
 *
 *   WHERE A RUN IS. The table first. A run the table does not have is read from its memory key, so a
 *   run in flight during an upgrade, before the start step (run-table-move.ts) moved it, still advances.
 *   A run is WRITTEN WHERE IT IS: a table row is replaced on its version, a run that only has its
 *   memory key is written back to that key as before, and a new run is a new row. Nothing here moves a
 *   run from memory to the table: the move compares the copy it wrote with the key before it deletes
 *   the key, and a write that moved runs on its own would do that without the comparison.
 *
 *   A STORAGE WITHOUT THE TABLE. A stand-in Storage that implements memory only (several unit tests
 *   build one) keeps every run in memory, exactly as before the table existed.
 *
 *   TWO PROCESSES. The engine saves a run under its own per-run lock, and that lock holds within one
 *   process only, while two node processes may share one database (engine-resume.ts othersAlive). So
 *   every write here is conditional on the version it read, the memory key's as much as the row's: when
 *   another process wrote in between, saveRun reads again. Another save is then written over (last
 *   writer wins, as the memory write always did), and a key the other process's start step moved and
 *   binned is not brought back: the next try finds its row and writes there.
 * @structure RUN_KEY_PREFIX · runKeyPrefix · runKey · StoredRun · hasRunTable · runRow · isLogOnly · readStoredRun ·
 *   readRun · wasRead · runIsGone · createRunOnce · saveRun · listStoredRuns · ownerRunRecords · runsWithLogs · deleteRun · RunHead · readRunHead · keepLogOnly ·
 *   LOG_ONLY · dropExpiredLogsEverywhere · dropExpiredLogs · runIdHeldByAnother · deleteRunsOf
 *
 *   A RUN KEY IN MEMORY. The `workflows.` prefix is reserved, and yet the account holder in person (and an
 *   agent with memory:write-reserved) may write a key under it in their own memory. So a memory record is
 *   taken for a run only when its value names the run id and workflow its key names, and no other
 *   holder's row in the run table has that run id (memoryRunIsOwn). Without the last test, a record
 *   written under another person's run id made the engine save, cancel and log a "run" that shared the
 *   other run's id: its log, its lock and its workspace row (security review of L2, F1).
 *
 *   A ROW KEPT FOR ITS LOG. A workflow with `log_retention_days` keeps a run's log past the run itself:
 *   retention replaces the run's row with a small record that names the run and until when its log is
 *   kept (keepLogOnly). No reader of runs sees that row (readStoredRun, listStoredRuns); the log export
 *   reads it (readRunHead), and the next fold after its time removes it with its log (dropExpiredLogs).
 *   An erasure of the person removes it with every other row of theirs.
 *
 *   A RUN THAT WAS READ. The engine reads a run, works on it (a step's success check can be a model
 *   call) and saves it. A run deleted in between, by the erasure of its holder or a delete of the run,
 *   was written again as a new row, and a person who registered the erased name then listed the erased
 *   person's run as theirs. So every run object a read here returns, and every one a save here wrote
 *   (a run the engine started is saved before its first pass), is marked (wasRead), and saveRun writes
 *   a new row or key only for a run that is not marked: a marked run that is gone stays gone, and
 *   saveRun answers null. runIsGone asks the same before the engine dispatches a step
 *   (dispatch-authority.ts waits), writes a run's log or tells its finish. A copy of a marked run (a
 *   spread) is a new run, as a test fixture builds one.
 * @usage
 *   const run = await readRun(storage, ownerGhii, workflowId, runId);
 *   await saveRun(storage, ownerGhii, run);
 * @version-history
 *   v1.8.0 — 2026-12-23 — runsWithLogs: the runs and the rows kept for their log, for the approvals export (coherence review
 *     of portion 39, C6).
 *   v1.7.0 — 2026-12-23 — RunHead.logged, and a row kept for its log keeps where the log ended (security review
 *     portion 39, F-dc62a5f7e2).
 *   v1.6.0 — 2026-12-21 — A run that was read or saved, and deleted since, is not written again (wasRead,
 *     runIsGone, saveRun answers null): an erasure during a step's success check no longer brings the run back.
 *   v1.5.0 — 2026-12-20 — createRunOnce: a run written only when no run has its id, for the refused start whose
 *     id names the definition version (two triggers at once on PostgreSQL wrote two refused runs).
 *   v1.4.1 — 2026-12-09 — saveRun keeps the tree's spend record the row holds (WorkflowRun.treeLedger), which only
 *     tree-ledger.ts writes, with compare-and-set (security review of L5, finding 2).
 *   v1.4.0 — 2026-12-09 — A child run's row fills parent_run_id and parent_step from WorkflowRun.parent (landing L5).
 *   v1.3.0 — 2026-12-08 — A memory record stands for a run only when its value names its key's run id and
 *     workflow and no other holder's row has that run id (memoryRunIsOwn): readStoredRun, readRunHead and
 *     listStoredRuns (security review of L2, F1). A row kept for its log has status LOG_ONLY and `endedAt` the
 *     time it goes, which dropExpiredLogsEverywhere asks for every holder at once (F4).
 *   v1.2.0 — 2026-12-08 — A row kept for its log alone (keepLogOnly, readRunHead, dropExpiredLogs): workflow
 *     pipelines plan, landing L2, `log_retention_days`.
 *   v1.1.0 — 2026-12-08 — Security review of L1, finding 2: a memory-held run is written on its version
 *     (setMemoryIfVersion), so a save racing another process's start step no longer revives the binned key.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1): every run read and write of
 *     engine.ts, engine-resume.ts, store.ts, run-retention.ts and trigger-authority.ts moved here.
 */
import type { Storage, MemoryRecord, WorkflowRunRow } from '../../storage/interface.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';

/** The memory key prefix every run had before the table, and a run not yet moved still has. */
export const RUN_KEY_PREFIX = 'workflows.run.';
export const runKeyPrefix = (id: string): string => `${RUN_KEY_PREFIX}${id}.`;
export const runKey = (id: string, runId: string): string => `${RUN_KEY_PREFIX}${id}.${runId}`;

/** How many times saveRun reads again after another writer was first. */
const SAVE_TRIES = 5;
/** Rows per page of a list. */
const PAGE = 500;

/** One stored run with what the store keeps beside it. */
export interface StoredRun {
  run: WorkflowRun;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Where it is: a table row, or a memory key the start step did not move yet. */
  in: 'table' | 'memory';
}

/** Whether this storage has the run table. A stand-in that implements memory only does not. */
export function hasRunTable(storage: Storage): boolean {
  return typeof (storage as Partial<Storage>).getWorkflowRun === 'function';
}

/**
 * The row of a run: the run record whole, and the columns the lists read copied out of it. A child run of a
 * sub-workflow step names its parent run and step in the parent columns (WorkflowRun.parent).
 */
export function runRow(ownerGhii: string, run: WorkflowRun, version: number, createdAt: string, updatedAt: string): WorkflowRunRow {
  const scope = run.defSnapshot?.scope;
  return {
    runId: run.runId, ownerGhii, workflowId: run.workflowId,
    defVersion: typeof run.defVersion === 'number' ? run.defVersion : null,
    organismId: scope?.organism ?? null, ws: scope?.ws ?? null,
    parentRunId: run.parent?.runId ?? null, parentStep: run.parent?.stepId ?? null,
    mode: run.mode, status: run.status, startedAt: run.startedAt ?? '', endedAt: run.endedAt ?? null,
    version, value: run as unknown as Record<string, unknown>, createdAt, updatedAt,
  };
}

/**
 * Every run object a read here returned (see A RUN THAT WAS READ above). A WeakSet, so it holds no
 * object past its last use; a copy of the object (a spread, a JSON round trip) is not in it.
 */
const readFromStore = new WeakSet<object>();

/** The run of a stored row or record, marked as read from the store. */
function marked(run: WorkflowRun): WorkflowRun {
  if (run && typeof run === 'object') readFromStore.add(run);
  return run;
}

const fromRow = (row: WorkflowRunRow): StoredRun => ({
  run: marked(row.value as unknown as WorkflowRun), version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, in: 'table',
});

const fromMemory = (rec: MemoryRecord): StoredRun => ({
  run: marked(rec.value as WorkflowRun), version: rec.version, createdAt: rec.createdAt, updatedAt: rec.updatedAt, in: 'memory',
});

/** Whether this object came out of a read here, so a save of it is a save of a run that was stored. */
export function wasRead(run: WorkflowRun): boolean {
  return readFromStore.has(run);
}

/**
 * A run that was read here and that neither the table nor the holder's memory has any more: it was
 * deleted after the read (an erasure, a delete of the run or its workflow). Nothing may write it again.
 */
export async function runIsGone(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<boolean> {
  return wasRead(run) && !(await readStoredRun(storage, ownerGhii, run.workflowId, run.runId));
}

/**
 * A row retention left behind for the run's log alone (keepLogOnly): no run any more, only what the log's
 * export names of it, and until when. Every reader of runs passes it by.
 */
export const isLogOnly = (value: unknown): boolean =>
  !!value && typeof value === 'object' && typeof (value as { logOnly?: { until?: unknown } }).logOnly?.until === 'string';

/**
 * Whether a memory record may stand for the run its key names (see A RUN KEY IN MEMORY above): its value
 * names the same run id and workflow as its key, and no other holder's row in the run table has that
 * run id. False otherwise.
 */
async function memoryRunIsOwn(storage: Storage, ownerGhii: string, workflowId: string, runId: string, value: unknown): Promise<boolean> {
  const v = value as Partial<WorkflowRun> | null | undefined;
  if (!v || typeof v !== 'object' || v.runId !== runId || v.workflowId !== workflowId) return false;
  if (!hasRunTable(storage)) return true;
  const holder = await storage.getWorkflowRunHolder(runId);
  return holder === null || holder === ownerGhii;
}

/** True when another holder's row in the run table has this run id: nothing of this holder's may act as that run. */
export async function runIdHeldByAnother(storage: Storage, ownerGhii: string, runId: string): Promise<boolean> {
  if (!hasRunTable(storage)) return false;
  const holder = await storage.getWorkflowRunHolder(runId);
  return holder !== null && holder !== ownerGhii;
}

/** This holder's memory record of one run, when it may stand for that run (memoryRunIsOwn); null otherwise. */
async function ownMemoryRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<MemoryRecord | null> {
  const rec = await storage.getMemory(ownerGhii, runKey(workflowId, runId));
  return rec && await memoryRunIsOwn(storage, ownerGhii, workflowId, runId, rec.value) ? rec : null;
}

/** One run of this holder with its version, from the table or else its memory key. Null when neither has it. */
export async function readStoredRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<StoredRun | null> {
  if (hasRunTable(storage)) {
    const row = await storage.getWorkflowRun(ownerGhii, runId, workflowId);
    if (row && isLogOnly(row.value)) return null;
    if (row) return fromRow(row);
  }
  const rec = await ownMemoryRun(storage, ownerGhii, workflowId, runId);
  return rec ? fromMemory(rec) : null;
}

/** One run of this holder, or undefined. */
export async function readRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<WorkflowRun | undefined> {
  return (await readStoredRun(storage, ownerGhii, workflowId, runId))?.run;
}

/** The memory record a run that only has its memory key is written as, the record the engine always wrote. */
function memoryRecordOf(ownerGhii: string, run: WorkflowRun, prior: MemoryRecord | null, now: string): MemoryRecord {
  return {
    key: runKey(run.workflowId, run.runId), ownerGaii: ownerGhii, value: run,
    visibility: 'private', tags: ['workflow-run'], ttlHours: null,
    version: prior ? prior.version + 1 : 1, createdAt: prior?.createdAt ?? now, updatedAt: now,
  };
}

/**
 * Write a run whose id names one fact (the refused start of one definition version, cost-guards.ts) only
 * when no run has that id yet. True when this call wrote it, false when another writer was first: two
 * processes asking at once write it once. Such an id was never a memory key (runs moved to the table before
 * it existed), so only the place this storage writes new runs is asked.
 */
export async function createRunOnce(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<boolean> {
  const now = new Date().toISOString();
  const wrote = !hasRunTable(storage)
    ? (await storage.createMemoryIfAbsent(memoryRecordOf(ownerGhii, run, null, now))) !== null
    : await storage.putWorkflowRun(runRow(ownerGhii, run, 1, now, now), 0);
  if (wrote) marked(run);
  return wrote;
}

/**
 * Save a run where it is (see WHERE A RUN IS): its row on the version read, its memory key when it has
 * only that, a new row when it has neither and the run is new. Every write is conditional on the version
 * read, and a lost write reads again (TWO PROCESSES, above), so the next try finds what the other writer
 * left: a newer version to write over, as the memory write always did, or the row a start step moved the
 * key into. Returns the version written, or null when the run was read here and has been deleted since
 * (A RUN THAT WAS READ, above): then nothing is written.
 */
export async function saveRun(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<number | null> {
  const now = new Date().toISOString();
  if (!hasRunTable(storage)) {
    const prior = await storage.getMemory(ownerGhii, runKey(run.workflowId, run.runId));
    if (!prior && wasRead(run)) return null;
    const rec = memoryRecordOf(ownerGhii, run, prior, now);
    await storage.setMemory(rec);
    marked(run);
    return rec.version;
  }
  for (let i = 0; i < SAVE_TRIES; i++) {
    const row = await storage.getWorkflowRun(ownerGhii, run.runId);
    if (row) {
      // A tree's spend record on its root is written only by tree-ledger.ts: the save keeps the one the row holds.
      const ledger = (row.value as unknown as WorkflowRun).treeLedger;
      if (ledger) run.treeLedger = ledger; else delete run.treeLedger;
      if (await storage.putWorkflowRun(runRow(ownerGhii, run, row.version + 1, row.createdAt, now), row.version)) { marked(run); return row.version + 1; }
      continue;
    }
    const prior = await storage.getMemory(ownerGhii, runKey(run.workflowId, run.runId));
    if (prior) {
      // On the version read: a key another process's start step moved and binned meanwhile fails this
      // test on both providers (a binned row is not live), and the next try finds its row.
      const rec = memoryRecordOf(ownerGhii, run, prior, now);
      if (await storage.setMemoryIfVersion(rec, prior.version)) { marked(run); return rec.version; }
      continue;
    }
    // Neither a row nor a key: a run read or saved here was deleted since, and stays deleted.
    if (wasRead(run)) return null;
    if (await storage.putWorkflowRun(runRow(ownerGhii, run, 1, now, now), 0)) { marked(run); return 1; }
  }
  throw new Error(`workflow ${run.workflowId} run ${run.runId}: the run could not be saved, another writer changed it ${SAVE_TRIES} times`);
}

/** Every table row of one holder's workflow, a page at a time. */
async function tableRuns(storage: Storage, ownerGhii: string, workflowId: string | undefined, checks: 'exclude' | 'include' | 'only'): Promise<WorkflowRunRow[]> {
  const out: WorkflowRunRow[] = [];
  for (;;) {
    const page = await storage.listWorkflowRuns({ ownerGhii, ...(workflowId !== undefined ? { workflowId } : {}), checks, limit: PAGE, offset: out.length });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

const isCheck = (run: Pick<WorkflowRun, 'mode'>): boolean => run.mode === 'signals-only';
const byNewest = (a: WorkflowRun, b: WorkflowRun): number => (b.startedAt ?? '').localeCompare(a.startedAt ?? '');

/**
 * The runs of one workflow as stored, newest first: the table's rows, and the memory keys of runs the
 * table does not have. `checks` as listRuns takes it (store.ts): left out by default.
 */
export async function listStoredRuns(
  storage: Storage, ownerGhii: string, workflowId: string, opts: { checks?: 'exclude' | 'include' | 'only' } = {},
): Promise<WorkflowRun[]> {
  const checks = opts.checks ?? 'exclude';
  const stored = hasRunTable(storage) ? await tableRuns(storage, ownerGhii, workflowId, checks) : [];
  const inTable = new Set(stored.map(r => r.runId));
  // A row kept for its log alone is no run (keepLogOnly).
  const rows = stored.filter(r => !isLogOnly(r.value));
  const held: WorkflowRun[] = [];
  for (const rec of await storage.listMemory(ownerGhii, { prefix: runKeyPrefix(workflowId) })) {
    const r = rec.value as WorkflowRun;
    if (!r || inTable.has(r.runId) || !(checks === 'include' || (checks === 'only') === isCheck(r))) continue;
    // Only a record that may stand for the run its key names (memoryRunIsOwn).
    if (rec.key === runKey(workflowId, r.runId) && await memoryRunIsOwn(storage, ownerGhii, workflowId, r.runId, r)) held.push(r);
  }
  const runs = rows.map(r => r.value as unknown as WorkflowRun);
  return held.length ? [...runs, ...held].sort(byNewest) : runs;
}

/**
 * Every run one holder has in the table, as the memory record it was before the table (its key, the
 * run as its value, its version and times), a page at a time: the person's data export lists runs
 * where it always did (services/owner-export/account-sections.ts).
 */
export async function* ownerRunRecords(storage: Storage, ownerGhii: string): AsyncGenerator<MemoryRecord> {
  if (!hasRunTable(storage)) return;
  for (let offset = 0; ; offset += PAGE) {
    const page = await storage.listWorkflowRuns({ ownerGhii, checks: 'include', limit: PAGE, offset });
    for (const r of page) {
      yield {
        key: runKey(r.workflowId, r.runId), ownerGaii: ownerGhii, value: r.value, visibility: 'private',
        tags: ['workflow-run'], ttlHours: null, version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt,
      };
    }
    if (page.length < PAGE) return;
  }
}

/** A run as the readers of its log need it: the run itself, or null for a row kept for its log alone. */
export interface RunWithLog {
  workflowId: string; runId: string; startedAt: string; endedAt: string | null;
  run: WorkflowRun | null;
}

/**
 * Every run whose log can be read, a page at a time: the whole runs, and the rows kept for their log alone
 * whose time is not up. One workflow's, or with no workflow every one of the holder's, also those of a
 * definition that was deleted while its runs were kept. Checks are left out: a check asks nobody.
 */
export async function* runsWithLogs(storage: Storage, ownerGhii: string, workflowId?: string, nowIso = new Date().toISOString()): AsyncGenerator<RunWithLog> {
  const seen = new Set<string>();
  if (hasRunTable(storage)) {
    for (let offset = 0; ; offset += PAGE) {
      const page = await storage.listWorkflowRuns({ ownerGhii, ...(workflowId !== undefined ? { workflowId } : {}), limit: PAGE, offset });
      for (const r of page) {
        // A run that starts between two pages moves the last rows of one page to the next.
        if (seen.has(r.runId)) continue;
        seen.add(r.runId);
        const kept = isLogOnly(r.value) ? r.value as { endedAt?: string | null; logOnly: { until: string } } : null;
        if (kept && kept.logOnly.until <= nowIso) continue;
        yield {
          workflowId: r.workflowId, runId: r.runId, startedAt: r.startedAt, endedAt: kept ? kept.endedAt ?? null : r.endedAt,
          run: kept ? null : marked(r.value as unknown as WorkflowRun),
        };
      }
      if (page.length < PAGE) break;
    }
  }
  for (const rec of await storage.listMemory(ownerGhii, { prefix: workflowId !== undefined ? runKeyPrefix(workflowId) : RUN_KEY_PREFIX })) {
    const r = rec.value as WorkflowRun | null;
    if (!r?.runId || isCheck(r) || seen.has(r.runId) || rec.key !== runKey(r.workflowId, r.runId)) continue;
    if (!await memoryRunIsOwn(storage, ownerGhii, r.workflowId, r.runId, r)) continue;
    yield { workflowId: r.workflowId, runId: r.runId, startedAt: r.startedAt, endedAt: r.endedAt ?? null, run: marked(r) };
  }
}

/** Remove one run: its row with its log, and its memory key if it still has one. */
export async function deleteRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<void> {
  if (hasRunTable(storage)) {
    const row = await storage.getWorkflowRun(ownerGhii, runId, workflowId);
    if (row) await storage.deleteWorkflowRun(ownerGhii, runId);
  }
  await storage.deleteMemory(ownerGhii, runKey(workflowId, runId));
}

/** What a run's log export names of its run (run-log-export.ts), whether the run is whole or kept for its log alone. */
export interface RunHead {
  runId: string; workflowId: string; defVersion: number | null; status: string; mode: string;
  startedAt: string; endedAt: string | null;
  /** Set when retention folded the run and only its log is kept, until this time. */
  logOnlyUntil?: string;
  /** Where the run's log ended when the run was last saved (WorkflowRun.logged): the log's end is checked against it. */
  logged?: { seq: number; hash: string };
}

/** The log mark of a stored run or of a row kept for its log, as the head carries it. */
function markOf(value: unknown): Pick<RunHead, 'logged'> {
  const l = (value as { logged?: { seq?: unknown; hash?: unknown } } | null | undefined)?.logged;
  return typeof l?.seq === 'number' && typeof l.hash === 'string' ? { logged: { seq: l.seq, hash: l.hash } } : {};
}

/** The head of one run of this holder: its row (whole, or kept for its log alone), else its memory key. */
export async function readRunHead(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<RunHead | null> {
  if (hasRunTable(storage)) {
    const row = await storage.getWorkflowRun(ownerGhii, runId, workflowId);
    if (row) {
      // A row kept for its log names the run's own status and end in its value (keepLogOnly).
      const kept = isLogOnly(row.value) ? row.value as { status?: string; endedAt?: string | null; logOnly: { until: string } } : undefined;
      return {
        runId: row.runId, workflowId: row.workflowId, defVersion: row.defVersion, status: kept?.status ?? row.status, mode: row.mode,
        startedAt: row.startedAt, endedAt: kept ? kept.endedAt ?? null : row.endedAt, ...(kept ? { logOnlyUntil: kept.logOnly.until } : {}),
        ...markOf(row.value),
      };
    }
  }
  const rec = await ownMemoryRun(storage, ownerGhii, workflowId, runId);
  const run = rec?.value as WorkflowRun | undefined;
  return run ? {
    runId: run.runId, workflowId: run.workflowId, defVersion: typeof run.defVersion === 'number' ? run.defVersion : null,
    status: run.status, mode: run.mode, startedAt: run.startedAt, endedAt: run.endedAt ?? null, ...markOf(run),
  } : null;
}

/**
 * Replace a run's row with what its log needs (WorkflowDef.log_retention_days): the run goes, its log
 * stays readable by run id through the export route until `until`. On the row's version; false when the
 * run has no row (a run still in memory goes whole) or another writer was first.
 */
export async function keepLogOnly(storage: Storage, ownerGhii: string, run: WorkflowRun, until: string): Promise<boolean> {
  if (!hasRunTable(storage)) return false;
  const row = await storage.getWorkflowRun(ownerGhii, run.runId, run.workflowId);
  if (!row || isLogOnly(row.value)) return !!row;
  const value = { runId: row.runId, workflowId: row.workflowId, status: row.status, mode: row.mode, startedAt: row.startedAt, endedAt: row.endedAt, ...markOf(row.value), logOnly: { until } };
  // The columns say what the node's sweep asks (sweepExpiredLogs): status LOG_ONLY, and `endedAt` the time it goes.
  return storage.putWorkflowRun({ ...row, status: LOG_ONLY, endedAt: until, value, version: row.version + 1, updatedAt: new Date().toISOString() }, row.version);
}

/** The status column of a row kept for its log alone; its `endedAt` column is when the log goes. */
export const LOG_ONLY = 'log-only';

/**
 * Remove, across every holder, the rows kept for their log alone whose time is up, with their logs: the
 * node's own retention, so a log goes when its time is up whether or not its workflow runs again. At most
 * `limit` a pass. The number removed.
 */
export async function dropExpiredLogsEverywhere(storage: Storage, nowIso: string, limit = 500): Promise<number> {
  if (!hasRunTable(storage)) return 0;
  let n = 0;
  for (const row of await storage.listWorkflowRunsByStatus(LOG_ONLY, { endedBefore: nowIso, limit })) {
    if (isLogOnly(row.value) && await storage.deleteWorkflowRun(row.ownerGhii, row.runId)) n++;
  }
  return n;
}

/** Remove the rows kept for their log alone whose time is up, with their logs. The number removed. */
export async function dropExpiredLogs(storage: Storage, ownerGhii: string, workflowId: string, nowIso: string): Promise<number> {
  if (!hasRunTable(storage)) return 0;
  let n = 0;
  for (const row of await tableRuns(storage, ownerGhii, workflowId, 'include')) {
    const until = isLogOnly(row.value) ? (row.value as { logOnly: { until: string } }).logOnly.until : null;
    if (until && until <= nowIso && await storage.deleteWorkflowRun(ownerGhii, row.runId)) n++;
  }
  return n;
}

/** Remove every run of one workflow of this holder, wherever each is. The number of runs removed. */
export async function deleteRunsOf(storage: Storage, ownerGhii: string, workflowId: string): Promise<number> {
  let n = 0;
  if (hasRunTable(storage)) {
    for (const row of await tableRuns(storage, ownerGhii, workflowId, 'include')) {
      if (await storage.deleteWorkflowRun(ownerGhii, row.runId)) n++;
    }
  }
  for (const r of await storage.listMemory(ownerGhii, { prefix: runKeyPrefix(workflowId) })) {
    if (await storage.deleteMemory(ownerGhii, r.key)) n++;
  }
  return n;
}
