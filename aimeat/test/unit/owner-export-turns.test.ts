/**
 * @file test/unit/owner-export-turns.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One export job's time limit in the node's export queue (decision of 2026-12-14 on the
 *   M4 security review's fair queue), over a real SQLite storage and the real runner
 *   (services/owner-export/runner.ts) with fake builds that write numbered steps and call the runner's
 *   turn callback between them. A job past `exportTurnMinutes` while another job waits yields the slot,
 *   is `queued` at the end of the queue with its folder kept by the sweep, the other job runs, and the
 *   yielded job then continues from its next step (its build starts once, every step is written once)
 *   to `ready`, with one "ready" notification, no "failed" one, one data subject request log entry and
 *   one run counted in `attempts`. A job alone runs past the limit without yielding. A yielded job is
 *   cancelled and erased like a running one: its build stops and its folder is removed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-turns.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-14 — Initial (decision of 2026-12-14: a time limit per export job).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';

/** Every step a fake build wrote, as `<job id>:<step>`, and the builds started, by job id. */
const log: string[] = [];
const starts = new Map<string, number>();
/** Steps per job id (default 3), and a hook run once at a given step of a job. */
const steps = new Map<string, number>();
const hooks = new Map<string, () => Promise<void>>();
const STEP_MS = 25;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

class FakeStopped extends Error { constructor(readonly reason: string, message: string) { super(message); } }

async function fakeBuild(job: { id: string }, signal: AbortSignal, turn?: () => Promise<void>): Promise<void> {
  starts.set(job.id, (starts.get(job.id) ?? 0) + 1);
  const n = steps.get(job.id) ?? 3;
  for (let i = 0; i < n; i++) {
    if (signal.aborted) throw new FakeStopped('cancelled', 'The export was cancelled.');
    log.push(`${job.id}:${i}`);
    const hook = hooks.get(`${job.id}:${i}`);
    if (hook) { hooks.delete(`${job.id}:${i}`); await hook(); }
    await sleep(STEP_MS);
    await turn?.();
  }
}

vi.mock('../../src/services/export-files/export-stopped.js', () => ({ ExportStopped: FakeStopped }));
vi.mock('../../src/services/owner-export/build.js', () => ({
  buildExport: async (_deps: unknown, job: { id: string }, signal: AbortSignal, _p: unknown, turn?: () => Promise<void>) => {
    await fakeBuild(job, signal, turn);
    return { volumes: [{ n: 1, file: `${job.id}.zip`, bytes: 10, sha256: 'x', entries: 1 }], written: { account: 1 } };
  },
}));
vi.mock('../../src/services/approvals-export/build.js', () => ({
  buildApprovalsExport: async (_deps: unknown, job: { id: string }, signal: AbortSignal, _p: unknown, turn?: () => Promise<void>) => {
    await fakeBuild(job, signal, turn);
    return { volumes: [], result: { rows: 0, by_source: {}, cut: false, checksums_sha256: '', attestation: '', files: [] } };
  },
}));
/** The folders the sweep lists, and the folders removed. */
const folders: string[] = [];
const removed: string[] = [];
vi.mock('../../src/services/export-files/folders.js', () => ({
  ensureExportFolder: async () => '',
  removeExportFolder: async (_c: unknown, folder: string) => { removed.push(folder); },
  removeAccountFolder: async (_c: unknown, owner: string) => { removed.push(`${owner}/*`); },
  listJobFolders: async () => [...folders],
}));
const notes: Array<{ ghii: string; type: string }> = [];
vi.mock('../../src/services/notify.js', () => ({ notify: async (_s: unknown, ghii: string, n: { type: string }) => { notes.push({ ghii, type: n.type }); } }));
const requests: string[] = [];
vi.mock('../../src/services/compliance-record/docs.js', () => ({ appendRequest: async (_s: unknown, _n: unknown, _w: unknown, r: { subject: string }) => { requests.push(r.subject); } }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const { kickExports, cancelRunning, sweepExports, scheduleOwnerExports } = await import('../../src/services/owner-export/runner.js');
const { claimExportJob, changeExportJob, dequeue, enqueue, readExportJob, readQueue } = await import('../../src/services/export-files/job-store.js');
const { emitAccountErased } = await import('../../src/services/event-bus.js');
// Read off the module rather than destructured, which widens the unique symbol to `symbol`.
const UNCHANGED: typeof import('../../src/services/record-cas.js').UNCHANGED = (await import('../../src/services/record-cas.js')).UNCHANGED;
type ExportJob = import('../../src/services/export-files/job-store.js').ExportJob;
type Storage = import('../../src/storage/interface.js').Storage;

const SQLITE_PATH = `./test/.owner-export-turns-${process.pid}.db`;
const NODE = 'turns-node';
const RUN = randomUUID().slice(0, 8);
let storage: Storage;
let config: ReturnType<typeof loadConfig>['config'];

function job(owner: string, id: string): ExportJob {
  const at = new Date().toISOString();
  return {
    id, owner, ghii: `${owner}@${NODE}`, parts: [], state: 'queued', requested_by: `${owner}@${NODE}`, requested_at: at,
    estimate: {}, estimate_bytes: 0, folder: `${owner}/${id}`, attempts: 0,
  } as ExportJob;
}

async function queue(j: ExportJob): Promise<void> {
  expect(await claimExportJob(storage, j)).toBe(true);
  await enqueue(storage, NODE, { ghii: j.ghii, id: j.id, at: j.requested_at });
}

const stateOf = async (j: ExportJob) => (await readExportJob(storage, j.ghii))?.state;
const stepsOf = (j: ExportJob) => log.filter(l => l.startsWith(`${j.id}:`)).map(l => Number(l.split(':')[1]));
/** What the person's cancel does (services/owner-export/ops.ts cancelOwnerExport). */
async function cancel(j: ExportJob): Promise<void> {
  await changeExportJob(storage, j.ghii, j.id, x => (['queued', 'running', 'ready'].includes(x.state)
    ? { ...x, state: 'cancelled' as const, finished_at: new Date().toISOString(), progress: undefined, volumes: [] } : UNCHANGED));
  await dequeue(storage, NODE, j.id);
  cancelRunning(config, j.id);
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  // A turn of 150 ms, so a build of many 25 ms steps reaches it.
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example', exportTurnMinutes: 150 / 60_000 };
  scheduleOwnerExports({ storage, config });
});

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const f of [SQLITE_PATH, `${SQLITE_PATH}-wal`, `${SQLITE_PATH}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
});

describe('an export job\'s time limit while another job waits', () => {
  it('a job past its limit yields to a waiting job, goes to the back, and later finishes from where it stopped (red: no limit)', async () => {
    const alice = job(`alice${RUN}`, `exp-${RUN}-a1`);
    const bob = job(`bob${RUN}`, `exp-${RUN}-b1`);
    steps.set(alice.id, 24);
    steps.set(bob.id, 3);
    // The sweep finds a folder's job through the account's GHII.
    const now = new Date().toISOString();
    await storage.createGHII({
      username: alice.owner, nodeId: NODE, ghii: alice.ghii, displayName: 'Alice',
      verificationLevel: 0, ownerName: alice.owner, createdAt: now, updatedAt: now,
    } as never);
    let aliceWhileBob: ExportJob | null = null;
    let queueWhileBob: string[] = [];
    let sweptWhileBob = -1;
    hooks.set(`${bob.id}:0`, async () => {
      aliceWhileBob = await readExportJob(storage, alice.ghii);
      queueWhileBob = (await readQueue(storage, NODE)).map(e => e.id);
      // The hourly sweep keeps the folder of a job that yielded and waits.
      folders.splice(0, folders.length, alice.folder);
      sweptWhileBob = await sweepExports({ storage, config });
      folders.splice(0, folders.length);
    });
    await queue(alice);
    await queue(bob);
    kickExports({ storage, config });
    await vi.waitFor(async () => {
      expect(await stateOf(alice)).toBe('ready');
      expect(await stateOf(bob)).toBe('ready');
    }, { timeout: 15_000, interval: 50 });

    // Bob ran while Alice waited: his steps come before her last one.
    expect(log.indexOf(`${bob.id}:2`)).toBeLessThan(log.indexOf(`${alice.id}:23`));
    // The hook assigns it, which the compiler's narrowing does not follow.
    const seenWhileBob = aliceWhileBob as ExportJob | null;
    expect(seenWhileBob?.state).toBe('queued');
    expect(seenWhileBob?.turns).toBeGreaterThanOrEqual(1);
    expect(queueWhileBob).toEqual([bob.id, alice.id]);
    expect(sweptWhileBob).toBe(0);
    expect(removed).not.toContain(alice.folder);
    // Alice continued: one build, every step once, in order.
    expect(starts.get(alice.id)).toBe(1);
    expect(stepsOf(alice)).toEqual([...Array(24).keys()]);
    const done = await readExportJob(storage, alice.ghii);
    expect(done?.attempts).toBe(1);
    expect(done?.volumes?.length).toBe(1);
    // One "ready" per job, never a "failed"; one data subject request entry per job.
    expect(notes.filter(n => n.ghii === alice.ghii).map(n => n.type)).toEqual(['owner_export_ready']);
    expect(notes.filter(n => n.ghii === bob.ghii).map(n => n.type)).toEqual(['owner_export_ready']);
    expect(requests.filter(r => r === alice.owner)).toHaveLength(1);
    expect(await readQueue(storage, NODE)).toEqual([]);
  });

  it('a job alone in the queue runs past its limit without yielding (use kept)', async () => {
    const carol = job(`carol${RUN}`, `exp-${RUN}-c1`);
    steps.set(carol.id, 12);
    const seen: Array<string | undefined> = [];
    for (const i of [3, 6, 9]) hooks.set(`${carol.id}:${i}`, async () => { seen.push(await stateOf(carol)); });
    await queue(carol);
    kickExports({ storage, config });
    await vi.waitFor(async () => expect(await stateOf(carol)).toBe('ready'), { timeout: 15_000, interval: 50 });
    expect(seen).toEqual(['running', 'running', 'running']);
    expect(stepsOf(carol)).toEqual([...Array(12).keys()]);
    expect((await readExportJob(storage, carol.ghii))?.turns ?? 0).toBe(0);
  });

  it('a yielded job is cancelled: its build stops, its folder goes, the other job finishes (red: no yield)', async () => {
    const dave = job(`dave${RUN}`, `exp-${RUN}-d1`);
    const erin = job(`erin${RUN}`, `exp-${RUN}-e1`);
    steps.set(dave.id, 30);
    steps.set(erin.id, 4);
    let daveWhenCancelled: string | undefined;
    hooks.set(`${erin.id}:1`, async () => { daveWhenCancelled = await stateOf(dave); await cancel(dave); });
    await queue(dave);
    await queue(erin);
    kickExports({ storage, config });
    await vi.waitFor(async () => {
      expect(await stateOf(erin)).toBe('ready');
      expect(await stateOf(dave)).toBe('cancelled');
      expect(removed).toContain(dave.folder);
    }, { timeout: 15_000, interval: 50 });
    expect(daveWhenCancelled).toBe('queued');
    expect(stepsOf(dave).length).toBeLessThan(30);
    expect(notes.filter(n => n.ghii === dave.ghii)).toEqual([]);
    await vi.waitFor(async () => expect(await readQueue(storage, NODE)).toEqual([]), { timeout: 5000 });
  });

  it('a yielded job\'s account is erased: its build stops and its folder goes (red: no yield)', async () => {
    const frank = job(`frank${RUN}`, `exp-${RUN}-f1`);
    const gina = job(`gina${RUN}`, `exp-${RUN}-g1`);
    steps.set(frank.id, 30);
    steps.set(gina.id, 4);
    let frankWhenErased: string | undefined;
    hooks.set(`${gina.id}:1`, async () => { frankWhenErased = await stateOf(frank); emitAccountErased(NODE, frank.owner); await sleep(100); });
    await queue(frank);
    await queue(gina);
    kickExports({ storage, config });
    await vi.waitFor(async () => {
      expect(await stateOf(gina)).toBe('ready');
      expect(removed).toContain(`${frank.owner}/*`);
      expect(removed).toContain(frank.folder);
    }, { timeout: 15_000, interval: 50 });
    expect(frankWhenErased).toBe('queued');
    expect(stepsOf(frank).length).toBeLessThan(30);
    expect(notes.filter(n => n.ghii === frank.ghii)).toEqual([]);
    await vi.waitFor(async () => expect(await readQueue(storage, NODE)).toEqual([]), { timeout: 5000 });
  });
});
