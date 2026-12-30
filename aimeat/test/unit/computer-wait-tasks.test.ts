/**
 * @file test/unit/computer-wait-tasks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tasks of a workflow step that waits for its agent's computer, on a real store and beside
 *   the real stall detector: the work starts when the computer comes back, however long it was away and
 *   however many tasks the step has, and a run that ends in the meantime leaves the computer no task to do.
 *   A task an agent has in hand is left alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-wait-tasks.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security reading of the customer's own agent computer).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { setActiveConnectTunnelManager, type ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AgentRecord, AgentTaskRecord, Storage } from '../../src/storage/interface.js';
import type { WorkflowDef, WorkflowRun, WorkflowRunStep, ResolvedStepSignals } from '../../src/models/workflow-schemas.js';
import { detectStalledTasks } from '../../src/services/task/stall-detector.js';
import { onDeliveryEvent, offDeliveryEvent, type DeliveryEvent } from '../../src/services/event-bus.js';
import { stopAtCostCap } from '../../src/services/workflow/run-cost.js';
import { stopForFullLog } from '../../src/services/workflow/internal/run-log.js';
import { closeStep } from '../../src/services/workflow/internal/join-rule.js';
import { persistRun, type PersistDeps } from '../../src/services/workflow/internal/engine-persist.js';

vi.mock('../../src/services/notify.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/notify.js')>(), notify: vi.fn(async () => undefined),
}));

const NODE = 'node-computer-wait';
const OWNER = `alice@${NODE}`;
const BOT = `bot#alice@${NODE}`;
const WF = 'twf';
const HOUR = 3_600_000;
const config = { ...loadConfig().config, nodeId: NODE, agentsWaitForComputerHours: 72 } as AimeatConfig;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const computerOn = (on: boolean) => setActiveConnectTunnelManager(on
  ? { isConnected: (p: string) => p === BOT, isOnline: (p: string) => p === BOT, daemonsForOwner: () => [] } as unknown as ConnectTunnelManager
  : null);

const delivered: DeliveryEvent[] = [];
const listen = (e: DeliveryEvent) => { delivered.push(e); };
afterEach(() => { setActiveConnectTunnelManager(null); offDeliveryEvent(listen); delivered.length = 0; });

/** A run whose one step was dispatched five hours ago to an agent whose computer is off, with `tasks` tasks. */
async function world(tasks = 1): Promise<{ storage: Storage; engine: WorkflowEngine; ids: string[] }> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const past = ago(5 * HOUR);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: OWNER, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
  await storage.createAgent({
    name: 'bot', owner: 'alice', gaii: BOT, publicKey: 'key', runMode: 'spawn', status: 'active', identityVersion: 2, trustScore: 0, morselBalance: 0,
    capabilities: [], defaultScopes: [], createdAt: ago(72 * HOUR), updatedAt: past, lastSeen: ago(72 * HOUR),
  } as unknown as AgentRecord);
  const ids = Array.from({ length: tasks }, (_, i) => `t${i + 1}`);
  for (const id of ids) {
    await storage.createAgentTask({
      id, agentGaii: BOT, ownerGaii: OWNER, title: id, description: '', scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] },
      todos: [], status: 'active', createdAt: past, updatedAt: past, lastEventAt: past,
    } as unknown as AgentTaskRecord);
  }
  const def: WorkflowDef = {
    id: WF, title: WF, description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', createdBy: 'x', createdAt: 't', updatedAt: 't',
    steps: [{ id: 'a', agent: 'bot', offer: 'o', description: 'x', timeout_min: 60 }],
  };
  const signal = { kind: 'deterministic', key_glob: 'nothing.*', op: 'count_nonempty', min: 1 } as const;
  const resolved: ResolvedStepSignals[] = [{ stepId: 'a', agents: ['bot'], offerId: 'o', success_signal: signal, required_to_function: 'none' }];
  const run: WorkflowRun = {
    runId: 'run-1', workflowId: WF, defSnapshot: def, resolved, vars: {}, mode: 'full-live', keyPrefix: '', status: 'waiting-step', startedAt: past,
    steps: { a: { state: 'dispatched', attempt: 0, taskIds: ids, reads: [], writes: [], startedAt: past } },
  };
  const put = (owner: string, key: string, value: unknown) =>
    storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: past, updatedAt: past } as never);
  await put(OWNER, `workflows.run.${WF}.run-1`, run);
  await put(`system@${NODE}`, 'workflows.active', [{ ownerGhii: OWNER, workflowId: WF, runId: 'run-1' }]);
  computerOn(false);
  onDeliveryEvent(listen);
  return { storage, engine: new WorkflowEngine(config, storage), ids };
}
const statusOf = async (storage: Storage, id: string) => (await storage.getAgentTask(id))?.status;
const readRun = async (storage: Storage) => (await storage.getMemory(OWNER, `workflows.run.${WF}.run-1`))!.value as WorkflowRun;

describe('the computer comes back after the step waited', () => {
  it('a task marked stalled during the wait is active again and is delivered to the agent', async () => {
    const { storage, engine } = await world();
    await engine.sweep();
    expect((await readRun(storage)).steps.a.waitingComputer?.since).toBeTruthy();
    expect(await detectStalledTasks(storage, config)).toBe(1);
    expect(await statusOf(storage, 't1')).toBe('stalled');
    computerOn(true);
    await engine.sweep();
    expect((await readRun(storage)).steps.a.waitingComputer).toBeUndefined();
    expect(await statusOf(storage, 't1')).toBe('active');
    expect(delivered.filter(e => e.kind === 'task_assigned').map(e => [e.target, (e.payload as { id: string }).id])).toEqual([[BOT, 't1']]);
    // It has its full time again: the next check of quiet tasks leaves it alone.
    expect(await detectStalledTasks(storage, config)).toBe(0);
  });

  it('every task of a step with more tasks than one page of the backlog is delivered', async () => {
    const { storage, engine, ids } = await world(45);
    await engine.sweep();
    computerOn(true);
    await engine.sweep();
    expect(delivered.map(e => (e.payload as { id: string }).id).sort()).toEqual([...ids].sort());
    expect(await statusOf(storage, 't45')).toBe('active');
  });

  it('a task the agent ended meanwhile stays ended and is not delivered', async () => {
    const { storage, engine } = await world(2);
    await engine.sweep();
    await storage.updateAgentTask('t1', { status: 'done' } as never);
    computerOn(true);
    await engine.sweep();
    expect(await statusOf(storage, 't1')).toBe('done');
    expect(delivered.map(e => (e.payload as { id: string }).id)).toEqual(['t2']);
  });

  it('a step that never waited delivers nothing again', async () => {
    const { engine } = await world();
    computerOn(true);
    await engine.sweep();
    expect(delivered).toEqual([]);
  });
});

describe('the run ends while the computer is away', () => {
  it('a cancel ends the task also when it was marked stalled', async () => {
    const { storage, engine } = await world();
    await engine.sweep();
    await detectStalledTasks(storage, config);
    expect(await engine.cancelRun(OWNER, WF, 'run-1')).toBe(true);
    expect(await statusOf(storage, 't1')).toBe('failed');
  });

  const deps = (storage: Storage): PersistDeps => ({
    storage, config, stepDeps: () => ({ storage, config }), triggerDeps: () => ({ storage, config }) as never,
    childHooks: { onChildEnded: async () => undefined, cancelRun: async () => false },
  });
  const now = new Date().toISOString();
  const ends: Array<[string, (run: WorkflowRun) => void]> = [
    ['the cost cap', run => stopAtCostCap(run, 'a', now, 1, 2)],
    ['a full log', run => stopForFullLog(run, now)],
    ['a join that lets the step go', run => closeStep(run.steps.a as WorkflowRunStep, now, 'join-cancelled')],
  ];
  for (const [name, end] of ends) {
    it(`${name} ends the task, and leaves the one an agent has in hand`, async () => {
      for (const waits of [true, false]) {
        const { storage, engine } = await world();
        if (waits) await engine.sweep();
        const run = await readRun(storage);
        end(run);
        expect(await persistRun(deps(storage), OWNER, run)).toBe(true);
        expect(await statusOf(storage, 't1')).toBe(waits ? 'failed' : 'active');
      }
    });
  }
});
