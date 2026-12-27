/**
 * @file test/unit/workflow-ended-run-index.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The index of live runs keeps live runs only. An entry whose run has ended, or no longer
 *   exists, refuses every later start of its workflow as already in flight, so the watchdog removes
 *   it. Lost updates of the index before 2026-11-04 left such entries on running nodes, where a
 *   schedule then started nothing for months.
 *   The usage case: a live run keeps its entry and still refuses a second start.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { readActiveRuns } from '../../src/services/workflow/lifecycle.js';
import { saveWorkflow } from '../../src/services/workflow/store.js';
import { saveRun, readRun } from '../../src/services/workflow-authority/run-store.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';

const NODE = 'ended-run-index-node';
const OWNER = `alice@${NODE}`;
const WF = 'daily';

let storage: Storage;
let config: AimeatConfig;
let engine: WorkflowEngine;

const start = () => engine.startRun(OWNER, 'alice', WF, { mode: 'full-live' });
const index = async () => (await readActiveRuns(storage, NODE)).map(e => e.runId);

/** Put an entry in the index as a lost update left it: the run's end never reached it. */
async function leaveEntry(runId: string): Promise<void> {
  const system = `system@${NODE}`;
  const now = new Date().toISOString();
  const rec = await storage.getMemory(system, 'workflows.active');
  await storage.setMemory({
    key: 'workflows.active', ownerGaii: system, value: [...((rec?.value as unknown[]) ?? []), { ownerGhii: OWNER, workflowId: WF, runId }],
    visibility: 'private', tags: ['workflow-index'], ttlHours: null, version: (rec?.version ?? 0) + 1, createdAt: now, updatedAt: now,
  });
}

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE };
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  engine = new WorkflowEngine(config, storage);
  // One question to the owner, so a started run stays live until somebody answers.
  const saved = await saveWorkflow(storage, config, OWNER, 'alice', WF, {
    title: 'Daily', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'ask', description: 'ask', action: { kind: 'human-input', question: { prompt: 'Go on?', header: 'Go', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: 'daily.answer' } }],
  }, OWNER);
  expect(saved).toMatchObject({ ok: true });
});
afterEach(async () => { engine.stop(); await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('the index of live runs', () => {
  it('usage: a live run keeps its entry over a sweep and refuses a second start', async () => {
    const first = await start() as { runId: string };
    expect(first.runId).toBeTruthy();
    await engine.sweep();
    expect(await index()).toEqual([first.runId]);
    expect(await start()).toEqual({ runId: first.runId, skipped: true });
  });

  it.each(['done', 'partial', 'cancelled'] as const)('an entry of a run that ended as %s is removed, and the workflow starts again', async (status) => {
    const first = await start() as { runId: string };
    const run = await readRun(storage, OWNER, WF, first.runId) as WorkflowRun;
    // The run is saved as ended and the index keeps its entry, as the lost update left it.
    await saveRun(storage, OWNER, { ...run, status, endedAt: new Date().toISOString() });
    expect(await start()).toEqual({ runId: first.runId, skipped: true });

    await engine.sweep();
    expect(await index()).toEqual([]);
    const next = await start() as { runId: string; skipped?: boolean };
    expect(next.skipped).toBe(false);
    expect(next.runId).not.toBe(first.runId);
    expect(await index()).toEqual([next.runId]);
    expect((await readRun(storage, OWNER, WF, first.runId))?.status).toBe(status);
  });

  it('an entry of a run that no longer exists is removed, and the entries beside it stay', async () => {
    await leaveEntry('gone-run');
    expect(await start()).toEqual({ runId: 'gone-run', skipped: true });
    await engine.sweep();
    expect(await index()).toEqual([]);
    const live = await start() as { runId: string };
    await leaveEntry('gone-too');
    await engine.sweep();
    expect(await index()).toEqual([live.runId]);
  });
});
