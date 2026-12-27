/**
 * @file test/unit/erasure-workflow-index-lines.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An erased person leaves no line in the workflow indexes of system@<node>: the live runs,
 *   the waiting events and the event triggers. An event that waited for the first alice's run started
 *   a run in the account of the next alice, with the first one's memory key in it (change-prover run,
 *   2026-12-23). Another owner's lines stay, and their waiting event still starts.
 *   Red before services/workflow/index-erasure.ts existed.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { readActiveRuns, readEventTriggers, syncWorkflowTriggers } from '../../src/services/workflow/lifecycle.js';
import { readWaitingEvents } from '../../src/services/workflow/internal/engine-coalesce.js';
import { getWorkflow, saveWorkflow } from '../../src/services/workflow/store.js';
import { listStoredRuns, readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { workflowEvent } from '../../src/services/workflow/internal/workflow-event.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import type { Storage } from '../../src/storage/interface.js';
import type { WorkflowDef, WorkflowRun } from '../../src/models/workflow-schemas.js';

const NODE = 'index-lines-node';
const WF = 'inbox-handler';
const ghiiOf = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let engine: WorkflowEngine;

async function register(name: string): Promise<void> {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: ghiiOf(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
}
/** A workflow that starts on a write to the inbox and waits for its owner, so its run stays live. */
async function save(name: string): Promise<void> {
  const saved = await saveWorkflow(storage, config, ghiiOf(name), name, WF, {
    title: 'Inbox', description: 'd', trigger: { kind: 'event', on: 'memory.write', match: { key: 'inbox.*' }, coalesce: true }, vars: [], on_step_fail: 'inspect',
    steps: [{ id: 'ask', description: 'ask', action: { kind: 'human-input', question: { prompt: 'Go on?', header: 'Go', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: 'inbox-answer' } }],
  }, ghiiOf(name));
  expect(saved).toMatchObject({ ok: true });
  // What the route and the MCP tool do after a save. An event trigger has no schedule, so the scheduler is not called.
  const def = await getWorkflow(storage, ghiiOf(name), WF) as WorkflowDef;
  await syncWorkflowTriggers({ storage, config }, {} as Scheduler, def, ghiiOf(name), ghiiOf(name));
}
/** A live run, and an event that waits for it to end. */
async function runWithWaiting(name: string, key: string): Promise<string> {
  const run = await engine.startRun(ghiiOf(name), name, WF, { mode: 'full-live' }) as { runId: string };
  await engine.startRun(ghiiOf(name), name, WF, { mode: 'full-live', event: workflowEvent('memory.write', { key }) });
  return run.runId;
}
const ownersIn = (entries: Array<{ ownerGhii: string }>): string[] => entries.map(e => e.ownerGhii);
const eventKeys = async (name: string) => (await listStoredRuns(storage, ghiiOf(name), WF)).map(r => r.vars.event_key).filter(Boolean);

beforeEach(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  config = { ...loadConfig().config, nodeId: NODE };
  engine = new WorkflowEngine(config, storage);
  for (const name of ['alice', 'bob']) { await register(name); await save(name); }
});
afterEach(async () => { engine.stop(); await (storage as unknown as { close?: () => void | Promise<void> }).close?.(); });

describe('the workflow indexes after an erasure', () => {
  it('the next holder of the name gets no run from the erased person\'s waiting event', async () => {
    await runWithWaiting('alice', 'inbox.of-the-first-alice');
    await eraseOwner(storage, NODE, 'alice', config);
    await register('alice'); await save('alice');
    await engine.sweep();
    // The start of what waits is not awaited by the sweep; the event is taken before it runs.
    await new Promise(r => setTimeout(r, 300));
    expect(await eventKeys('alice')).toEqual([]);
  });

  it('no index names the erased person, and every line of another owner stays', async () => {
    await runWithWaiting('alice', 'inbox.a');
    const bobs = await runWithWaiting('bob', 'inbox.b');
    const { deletionLog } = await eraseOwner(storage, NODE, 'alice', config);
    expect(ownersIn(await readActiveRuns(storage, NODE))).toEqual([ghiiOf('bob')]);
    expect(ownersIn(await readWaitingEvents(storage, NODE))).toEqual([ghiiOf('bob')]);
    expect(ownersIn(await readEventTriggers(storage, NODE))).toEqual([ghiiOf('bob')]);
    expect(JSON.stringify(deletionLog)).toContain('workflow_index_lines:3');

    // usage: the other owner's waiting event still starts their next run.
    const run = await readRun(storage, ghiiOf('bob'), WF, bobs) as WorkflowRun;
    await saveRun(storage, ghiiOf('bob'), { ...run, status: 'done', endedAt: new Date().toISOString() });
    await engine.sweep();
    await expect.poll(() => eventKeys('bob')).toEqual(['inbox.b']);
  });
});
