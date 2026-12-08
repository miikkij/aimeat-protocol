/**
 * @file src/services/workflow/run-store.ts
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
 * @structure RUN_KEY_PREFIX · runKeyPrefix · runKey · StoredRun · hasRunTable · runRow · readStoredRun ·
 *   readRun · saveRun · listStoredRuns · ownerRunRecords · deleteRun · deleteRunsOf
 * @usage
 *   const run = await readRun(storage, ownerGhii, workflowId, runId);
 *   await saveRun(storage, ownerGhii, run);
 * @version-history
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
 * The row of a run: the run record whole, and the columns the lists read copied out of it. No run is
 * started by another run's step yet, so the parent columns are empty.
 */
export function runRow(ownerGhii: string, run: WorkflowRun, version: number, createdAt: string, updatedAt: string): WorkflowRunRow {
  const scope = run.defSnapshot?.scope;
  return {
    runId: run.runId, ownerGhii, workflowId: run.workflowId,
    defVersion: typeof run.defVersion === 'number' ? run.defVersion : null,
    organismId: scope?.organism ?? null, ws: scope?.ws ?? null,
    parentRunId: null, parentStep: null,
    mode: run.mode, status: run.status, startedAt: run.startedAt ?? '', endedAt: run.endedAt ?? null,
    version, value: run as unknown as Record<string, unknown>, createdAt, updatedAt,
  };
}

const fromRow = (row: WorkflowRunRow): StoredRun => ({
  run: row.value as unknown as WorkflowRun, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt, in: 'table',
});

const fromMemory = (rec: MemoryRecord): StoredRun => ({
  run: rec.value as WorkflowRun, version: rec.version, createdAt: rec.createdAt, updatedAt: rec.updatedAt, in: 'memory',
});

/** One run of this holder with its version, from the table or else its memory key. Null when neither has it. */
export async function readStoredRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<StoredRun | null> {
  if (hasRunTable(storage)) {
    const row = await storage.getWorkflowRun(ownerGhii, runId, workflowId);
    if (row) return fromRow(row);
  }
  const rec = await storage.getMemory(ownerGhii, runKey(workflowId, runId));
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
 * Save a run where it is (see WHERE A RUN IS): its row on the version read, its memory key when it has
 * only that, a new row when it has neither. Every write is conditional on the version read, and a lost
 * write reads again (TWO PROCESSES, above), so the next try finds what the other writer left: a newer
 * version to write over, as the memory write always did, or the row a start step moved the key into.
 * Returns the version written.
 */
export async function saveRun(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<number> {
  const now = new Date().toISOString();
  if (!hasRunTable(storage)) {
    const rec = memoryRecordOf(ownerGhii, run, await storage.getMemory(ownerGhii, runKey(run.workflowId, run.runId)), now);
    await storage.setMemory(rec);
    return rec.version;
  }
  for (let i = 0; i < SAVE_TRIES; i++) {
    const row = await storage.getWorkflowRun(ownerGhii, run.runId);
    if (row) {
      if (await storage.putWorkflowRun(runRow(ownerGhii, run, row.version + 1, row.createdAt, now), row.version)) return row.version + 1;
      continue;
    }
    const prior = await storage.getMemory(ownerGhii, runKey(run.workflowId, run.runId));
    if (prior) {
      // On the version read: a key another process's start step moved and binned meanwhile fails this
      // test on both providers (a binned row is not live), and the next try finds its row.
      const rec = memoryRecordOf(ownerGhii, run, prior, now);
      if (await storage.setMemoryIfVersion(rec, prior.version)) return rec.version;
      continue;
    }
    if (await storage.putWorkflowRun(runRow(ownerGhii, run, 1, now, now), 0)) return 1;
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
  const rows = hasRunTable(storage) ? await tableRuns(storage, ownerGhii, workflowId, checks) : [];
  const inTable = new Set(rows.map(r => r.runId));
  const held = (await storage.listMemory(ownerGhii, { prefix: runKeyPrefix(workflowId) }))
    .map(r => r.value as WorkflowRun)
    .filter(r => r && !inTable.has(r.runId) && (checks === 'include' || (checks === 'only') === isCheck(r)));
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

/** Remove one run: its row with its log, and its memory key if it still has one. */
export async function deleteRun(storage: Storage, ownerGhii: string, workflowId: string, runId: string): Promise<void> {
  if (hasRunTable(storage)) {
    const row = await storage.getWorkflowRun(ownerGhii, runId, workflowId);
    if (row) await storage.deleteWorkflowRun(ownerGhii, runId);
  }
  await storage.deleteMemory(ownerGhii, runKey(workflowId, runId));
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
