/**
 * @file test/unit/owner-export-fair-queue.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's export queue is taken round-robin by account (decision 6 of the M4 security
 *   review, 2026-12-13; finding F-5f013a7a7a), over a real SQLite storage and the real runner
 *   (services/owner-export/runner.ts) with a fake build that holds the first job open: an account with
 *   two jobs waiting gets one turn, then the account that asked after it, then its second job. A single
 *   account's export runs to `ready` as before, and a waiting job's place counts the same order.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-fair-queue.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-13 — Initial (decision 6 of the M4 security review).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';

/** The order the fake builds ran in, and the gate that holds the first one open. */
const ran: string[] = [];
let openGate: () => void = () => {};
const gate = new Promise<void>(r => { openGate = r; });

vi.mock('../../src/services/owner-export/build.js', () => ({
  ExportStopped: class ExportStopped extends Error { constructor(readonly reason: string, message: string) { super(message); } },
  buildExport: async (_deps: unknown, job: { id: string }) => {
    ran.push(job.id);
    if (ran.length === 1) await gate;
    return { volumes: [], written: {} };
  },
}));
vi.mock('../../src/services/approvals-export/build.js', () => ({
  buildApprovalsExport: async (_deps: unknown, job: { id: string }) => {
    ran.push(job.id);
    if (ran.length === 1) await gate;
    return { volumes: [], result: { rows: 0, by_source: {}, cut: false, checksums_sha256: '', attestation: '', files: [] } };
  },
}));
vi.mock('../../src/services/owner-export/folders.js', () => ({
  ensureExportFolder: async () => '', removeExportFolder: async () => {}, removeAccountFolder: async () => {}, listJobFolders: async () => [],
}));
vi.mock('../../src/services/notify.js', () => ({ notify: async () => {} }));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const { kickExports } = await import('../../src/services/owner-export/runner.js');
const { claimExportJob, enqueue, readExportJob, readQueue, slotOfJobId, nextInTurn, placeInTurn } = await import('../../src/services/owner-export/job-store.js');
type ExportJob = import('../../src/services/owner-export/job-store.js').ExportJob;
type Storage = import('../../src/storage/interface.js').Storage;

const SQLITE_PATH = `./test/.owner-export-fair-queue-${process.pid}.db`;
const NODE = 'fair-node';
const RUN = randomUUID().slice(0, 8);
const ALICE = `alice${RUN}`;
const BOB = `bob${RUN}`;
const CAROL = `carol${RUN}`;
let storage: Storage;
let config: ReturnType<typeof loadConfig>['config'];

function job(owner: string, id: string, kind?: 'approvals'): ExportJob {
  const at = new Date().toISOString();
  return {
    id, owner, ghii: `${owner}@${NODE}`, parts: [], state: 'queued', requested_by: `${owner}@${NODE}`, requested_at: at,
    estimate: {}, estimate_bytes: 0, folder: `${owner}/${id}`, attempts: 0,
    ...(kind ? { kind, approvals: { reach: 'own', maxRows: 10, lang: 'en' } } : {}),
  } as ExportJob;
}

async function queue(j: ExportJob): Promise<void> {
  expect(await claimExportJob(storage, j)).toBe(true);
  await enqueue(storage, NODE, { ghii: j.ghii, id: j.id, at: j.requested_at });
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example' };
});

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const f of [SQLITE_PATH, `${SQLITE_PATH}-wal`, `${SQLITE_PATH}-shm`]) if (existsSync(f)) rmSync(f, { force: true });
});

describe('the export queue is round-robin by account', () => {
  it('an account\'s second job waits behind another account that asked after its first (red on first come first served)', async () => {
    const aliceExport = job(ALICE, `exp-${RUN}-0a`);
    const aliceApprovals = job(ALICE, `apx-${RUN}-0b`, 'approvals');
    const bobExport = job(BOB, `exp-${RUN}-0c`);
    await queue(aliceExport);
    await queue(aliceApprovals);
    await queue(bobExport);
    // While Alice's first job runs (the fake build holds it open), Bob's place is second, not third.
    expect(placeInTurn(await readQueue(storage, NODE), bobExport.id)).toBe(2);
    expect(placeInTurn(await readQueue(storage, NODE), aliceApprovals.id)).toBe(3);

    kickExports({ storage, config });
    await vi.waitFor(() => expect(ran).toEqual([aliceExport.id]), { timeout: 5000 });
    openGate();
    await vi.waitFor(async () => expect(await readQueue(storage, NODE)).toEqual([]), { timeout: 10_000 });
    expect(ran).toEqual([aliceExport.id, bobExport.id, aliceApprovals.id]);
    for (const j of [aliceExport, aliceApprovals, bobExport]) {
      expect((await readExportJob(storage, j.ghii, slotOfJobId(j.id)))?.state, j.id).toBe('ready');
    }
  });

  it('a single account\'s export runs to ready as before (use kept)', async () => {
    const carol = job(CAROL, `exp-${RUN}-1a`);
    await queue(carol);
    expect(placeInTurn(await readQueue(storage, NODE), carol.id)).toBe(1);
    kickExports({ storage, config });
    await vi.waitFor(async () => expect((await readExportJob(storage, carol.ghii))?.state).toBe('ready'), { timeout: 10_000 });
    expect(ran[ran.length - 1]).toBe(carol.id);
  });

  it('nextInTurn takes the account served longest ago, and within an account the first asked', () => {
    const q = [{ ghii: 'a', id: 'a1', at: '' }, { ghii: 'a', id: 'a2', at: '' }, { ghii: 'b', id: 'b1', at: '' }, { ghii: 'c', id: 'c1', at: '' }];
    expect(nextInTurn(q, new Map())?.id).toBe('a1');
    expect(nextInTurn(q, new Map([['a', 0]]))?.id).toBe('b1');
    expect(nextInTurn(q, new Map([['a', 0], ['b', 1]]))?.id).toBe('c1');
    expect(nextInTurn(q, new Map([['a', 0], ['b', 1], ['c', 2]]))?.id).toBe('a1');
    expect(nextInTurn([], new Map())).toBeUndefined();
    expect(placeInTurn(q, 'a2')).toBe(4);
    expect(placeInTurn(q, 'missing')).toBe(0);
  });
});
