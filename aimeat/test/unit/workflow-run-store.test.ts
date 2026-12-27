/**
 * @file test/unit/workflow-run-store.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description services/workflow-authority/run-store.ts, the one module every run read and write goes through:
 *   a new run is a row of the run table and no memory key; a run that only has its memory key is read
 *   from it and written back to it (a run in flight during the upgrade still advances); the table wins
 *   when both have the run; a save over another writer's version reads again and wins, as the memory
 *   write always did; the list merges both places newest first with the checks left out, in or alone;
 *   the removals reach both places and a run's log; and a storage stand-in without the table keeps
 *   every run in memory as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-store.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-08 — The log line and its read name their holder (L2 review, F1); no assertion changed.
 *   v1.0.0 — 2026-12-08 — Initial (workflow pipelines plan, landing L1).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import {
  runKey, readRun, readStoredRun, saveRun, listStoredRuns, deleteRun, deleteRunsOf, ownerRunRecords, hasRunTable,
} from '../../src/services/workflow-authority/run-store.js';
import { getRun, listRuns } from '../../src/services/workflow/store.js';

const OWNER = 'alice@run-store-test';
const OTHER = 'bob@run-store-test';
const WF = 'nightly';

let storage: SqliteStorage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); });
afterEach(() => { storage.close(); });

function run(runId: string, over: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    runId, workflowId: WF, resolved: [], vars: {}, mode: 'full-live', status: 'done',
    startedAt: '2026-12-01T00:00:00.000Z', steps: { a: { state: 'green', attempt: 0, reads: [], writes: [] } },
    defSnapshot: { id: WF, title: WF, description: 'd', trigger: { kind: 'manual' }, vars: [], steps: [], on_step_fail: 'inspect', createdBy: OWNER, createdAt: 't', updatedAt: 't' },
    ...over,
  } as WorkflowRun;
}

/** A run as a node before the table kept it: the memory key the engine wrote. */
async function plant(s: Storage, owner: string, r: WorkflowRun, version = 4): Promise<void> {
  await s.setMemory({
    key: runKey(r.workflowId, r.runId), ownerGaii: owner, value: r, visibility: 'private', tags: ['workflow-run'],
    ttlHours: null, version, createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
  } as MemoryRecord);
}

describe('a new run', () => {
  it('is a row of the run table, and no memory key', async () => {
    expect(hasRunTable(storage)).toBe(true);
    expect(await saveRun(storage, OWNER, run('new-1', { status: 'running' }))).toBe(1);
    const row = await storage.getWorkflowRun(OWNER, 'new-1');
    expect(row).toMatchObject({ ownerGhii: OWNER, workflowId: WF, status: 'running', mode: 'full-live', version: 1 });
    expect(await storage.getMemory(OWNER, runKey(WF, 'new-1'))).toBeNull();
    expect((await readStoredRun(storage, OWNER, WF, 'new-1'))?.in).toBe('table');
    // Its next save replaces the row on its version.
    expect(await saveRun(storage, OWNER, run('new-1', { status: 'done' }))).toBe(2);
    expect((await storage.getWorkflowRun(OWNER, 'new-1'))).toMatchObject({ status: 'done', version: 2 });
  });

  it('copies the workspace of a workspace workflow\'s run into its columns', async () => {
    const r = run('team-1');
    r.defSnapshot = { ...r.defSnapshot, scope: { organism: 'org-9', ws: 'ws-9', id: WF, version: 2, publishedBy: OWNER } };
    await saveRun(storage, OWNER, r);
    expect(await storage.getWorkflowRun(OWNER, 'team-1')).toMatchObject({ organismId: 'org-9', ws: 'ws-9' });
  });
});

describe('a run the start step has not moved', () => {
  it('is read from its memory key, and written back there, so it still advances', async () => {
    await plant(storage, OWNER, run('held-1', { status: 'waiting-step' }));
    const held = await readStoredRun(storage, OWNER, WF, 'held-1');
    expect(held).toMatchObject({ in: 'memory', version: 4 });
    expect(held?.run.status).toBe('waiting-step');
    expect(await saveRun(storage, OWNER, { ...held!.run, status: 'done' })).toBe(5);
    const rec = await storage.getMemory(OWNER, runKey(WF, 'held-1'));
    expect(rec?.version).toBe(5);
    expect((rec?.value as WorkflowRun).status).toBe('done');
    expect(rec?.createdAt).toBe('2026-11-30T00:00:00.000Z');
    expect(await storage.getWorkflowRun(OWNER, 'held-1')).toBeNull();
  });

  it('reads the table when both places have the run (a move that stopped before the delete)', async () => {
    await plant(storage, OWNER, run('both-1', { status: 'waiting-step' }));
    await saveRun(storage, OWNER, run('fresh-copy'));   // a row so the table is not empty
    expect(await storage.putWorkflowRun({
      runId: 'both-1', ownerGhii: OWNER, workflowId: WF, defVersion: null, organismId: null, ws: null, parentRunId: null, parentStep: null,
      mode: 'full-live', status: 'done', startedAt: '2026-12-01T00:00:00.000Z', endedAt: null, version: 7,
      value: run('both-1', { status: 'done' }) as unknown as Record<string, unknown>, createdAt: 'c', updatedAt: 'u',
    }, 0)).toBe(true);
    expect((await readRun(storage, OWNER, WF, 'both-1'))?.status).toBe('done');
    expect((await getRun(storage, OWNER, WF, 'both-1'))?.status).toBe('done');
    expect((await listRuns(storage, OWNER, WF)).filter(r => r.runId === 'both-1').map(r => r.status)).toEqual(['done']);
  });

  it('is nobody else\'s: another holder reads nothing, from either place', async () => {
    await plant(storage, OWNER, run('mine-mem'));
    await saveRun(storage, OWNER, run('mine-row'));
    for (const id of ['mine-mem', 'mine-row']) {
      expect(await readRun(storage, OTHER, WF, id)).toBeUndefined();
      expect(await getRun(storage, OTHER, WF, id)).toBeNull();
    }
    expect(await listRuns(storage, OTHER, WF, { checks: 'include' })).toEqual([]);
    // A row of another workflow is not this workflow's run.
    expect(await readRun(storage, OWNER, 'another-flow', 'mine-row')).toBeUndefined();
  });
});

describe('a save over another writer', () => {
  it('reads the version again and wins, as the unconditional memory write did', async () => {
    await saveRun(storage, OWNER, run('race-1', { status: 'running' }));
    // Another process writes between this save's read and its write: its first conditional write loses.
    const put = storage.putWorkflowRun.bind(storage);
    let raced = false;
    storage.putWorkflowRun = async (row, expected) => {
      if (!raced && expected > 0) {
        raced = true;
        expect(await put({ ...row, status: 'waiting-step', version: expected + 1 }, expected)).toBe(true);
      }
      return put(row, expected);
    };
    expect(await saveRun(storage, OWNER, run('race-1', { status: 'cancelled' }))).toBe(3);
    expect(raced).toBe(true);
    expect(await storage.getWorkflowRun(OWNER, 'race-1')).toMatchObject({ status: 'cancelled', version: 3 });
  });

  it('gives up with an error after five lost writes, and writes nothing', async () => {
    await saveRun(storage, OWNER, run('race-2', { status: 'running' }));
    storage.putWorkflowRun = async () => false;
    await expect(saveRun(storage, OWNER, run('race-2', { status: 'done' }))).rejects.toThrow(/could not be saved/);
  });
});

describe('the list of one workflow', () => {
  it('merges the table and the unmoved keys newest first, the checks out by default, in or alone on request', async () => {
    await saveRun(storage, OWNER, run('t-old', { startedAt: '2026-12-01T00:00:00.000Z' }));
    await saveRun(storage, OWNER, run('t-new', { startedAt: '2026-12-05T00:00:00.000Z' }));
    await saveRun(storage, OWNER, run('t-check', { mode: 'signals-only', startedAt: '2026-12-06T00:00:00.000Z' }));
    await plant(storage, OWNER, run('m-mid', { startedAt: '2026-12-03T00:00:00.000Z' }));
    await plant(storage, OWNER, run('m-check', { mode: 'signals-only', startedAt: '2026-12-04T00:00:00.000Z' }));
    await saveRun(storage, OWNER, run('other-wf', { workflowId: 'other' }));
    const ids = (rs: WorkflowRun[]) => rs.map(r => r.runId);
    expect(ids(await listStoredRuns(storage, OWNER, WF))).toEqual(['t-new', 'm-mid', 't-old']);
    expect(ids(await listStoredRuns(storage, OWNER, WF, { checks: 'only' }))).toEqual(['t-check', 'm-check']);
    expect(ids(await listStoredRuns(storage, OWNER, WF, { checks: 'include' }))).toEqual(['t-check', 't-new', 'm-check', 'm-mid', 't-old']);
    // store.ts listRuns serves the same order.
    expect(ids(await listRuns(storage, OWNER, WF))).toEqual(['t-new', 'm-mid', 't-old']);
  });
});

describe('removal', () => {
  it('takes a run from both places and its log with it, and every run of one workflow', async () => {
    await saveRun(storage, OWNER, run('del-row'));
    await storage.appendWorkflowRunEvent({ ownerGhii: OWNER, runId: 'del-row', seq: 1, at: 'a', kind: 'k', stepId: null, round: null, actor: null, onBehalfOf: null, model: null, provider: null, provenanceId: null, outputHash: null, prevHash: null, hash: null, detail: null });
    await plant(storage, OWNER, run('del-mem'));
    await deleteRun(storage, OWNER, WF, 'del-row');
    await deleteRun(storage, OWNER, WF, 'del-mem');
    expect(await readRun(storage, OWNER, WF, 'del-row')).toBeUndefined();
    expect(await readRun(storage, OWNER, WF, 'del-mem')).toBeUndefined();
    expect(await storage.listWorkflowRunEvents(OWNER, 'del-row')).toEqual([]);

    await saveRun(storage, OWNER, run('all-1'));
    await plant(storage, OWNER, run('all-2'));
    await saveRun(storage, OWNER, run('keep-other', { workflowId: 'other' }));
    expect(await deleteRunsOf(storage, OWNER, WF)).toBe(2);
    expect(await listStoredRuns(storage, OWNER, WF, { checks: 'include' })).toEqual([]);
    expect(await readRun(storage, OWNER, 'other', 'keep-other')).toBeDefined();
  });
});

describe('the data export', () => {
  it('gives each table run as the memory record it was', async () => {
    await saveRun(storage, OWNER, run('exp-1'));
    await saveRun(storage, OTHER, run('exp-bob'));
    const recs: MemoryRecord[] = [];
    for await (const r of ownerRunRecords(storage, OWNER)) recs.push(r);
    expect(recs.map(r => [r.key, r.ownerGaii, r.version])).toEqual([[runKey(WF, 'exp-1'), OWNER, 1]]);
    expect((recs[0]!.value as WorkflowRun).runId).toBe('exp-1');
  });
});

describe('a storage stand-in without the run table', () => {
  it('keeps every run in memory, as before the table existed', async () => {
    const map = new Map<string, MemoryRecord>();
    const memOnly = {
      getMemory: async (o: string, k: string) => map.get(`${o}|${k}`) ?? null,
      setMemory: async (r: MemoryRecord) => { map.set(`${r.ownerGaii}|${r.key}`, r); return r; },
      deleteMemory: async (o: string, k: string) => map.delete(`${o}|${k}`),
      listMemory: async (o: string, opts?: { prefix?: string }) => [...map.values()].filter(r => r.ownerGaii === o && r.key.startsWith(opts?.prefix ?? '')),
    } as unknown as Storage;
    expect(hasRunTable(memOnly)).toBe(false);
    expect(await saveRun(memOnly, OWNER, run('mem-1'))).toBe(1);
    expect(await saveRun(memOnly, OWNER, run('mem-1', { status: 'red' }))).toBe(2);
    expect((map.get(`${OWNER}|${runKey(WF, 'mem-1')}`)?.value as WorkflowRun).status).toBe('red');
    expect((await listStoredRuns(memOnly, OWNER, WF)).map(r => r.runId)).toEqual(['mem-1']);
    await deleteRun(memOnly, OWNER, WF, 'mem-1');
    expect(map.size).toBe(0);
  });
});
