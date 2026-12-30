/**
 * @file test/unit/computer-away-leftovers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two ends of a computer that leave something behind: the tasks of the fan-out branches a join skips
 *   while the agent's computer is away, and an agent of `signed_in_before` whose key ended in a removal that
 *   answered RETRY. Beside the first, the use that stays: with the computer on, the tasks are left alone.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-away-leftovers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (change prover, and the failed join and the older agents beside its two cases).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { setActiveConnectTunnelManager, type ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AgentRecord, AgentTaskRecord, Storage } from '../../src/storage/interface.js';
import type { WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { decideBranches } from '../../src/services/workflow/internal/engine-fanout.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { syncConnectors, listConnectors } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';

vi.mock('../../src/services/notify.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/notify.js')>(), notify: vi.fn(async () => undefined),
}));

const NODE = 'node-prover-end';
const OWNER = `alice@${NODE}`;
const HOUR = 3_600_000;
const gaiiOf = (n: string) => `${n}#alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, agentsWaitForComputerHours: 72 } as AimeatConfig;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
afterEach(() => { setActiveConnectTunnelManager(null); });

async function account(): Promise<Storage> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const past = ago(100 * HOUR);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: OWNER, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: past, updatedAt: past } as never);
  return storage;
}
async function agent(storage: Storage, name: string, identityVersion = 2): Promise<void> {
  const past = ago(72 * HOUR);
  await storage.createAgent({
    name, owner: 'alice', gaii: gaiiOf(name), publicKey: `key-${name}`, runMode: 'spawn', status: 'active', identityVersion, enrolledAt: past, trustScore: 0,
    morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: past, updatedAt: past, lastSeen: past,
  } as unknown as AgentRecord);
}

describe('a fan-out join that lets the other branches go', () => {
  /** Three dispatched branches, a join that needs one and cancels the rest; the first branch's result arrives. */
  async function branchTasks(computerOn: boolean) {
    const storage = await account();
    await agent(storage, 'bot');
    const past = ago(5 * 60_000);
    const put = (owner: string, key: string, value: unknown) =>
      storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: past, updatedAt: past } as never);
    const ids = ['t0', 't1', 't2'];
    for (const id of ids) {
      await storage.createAgentTask({
        id, agentGaii: gaiiOf('bot'), ownerGaii: OWNER, title: id, description: '', scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] },
        todos: [], status: 'active', createdAt: past, updatedAt: past, lastEventAt: past,
      } as unknown as AgentTaskRecord);
    }
    const signal = { kind: 'deterministic', key_glob: 'out.{x}', op: 'count_nonempty', min: 1 };
    const run = {
      runId: 'run-1', workflowId: 'twf', vars: {}, mode: 'full-live', keyPrefix: '', status: 'waiting-step', startedAt: past,
      defSnapshot: {
        id: 'twf', title: 'twf', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', createdBy: 'x', createdAt: 't', updatedAt: 't',
        steps: [{ id: 'a', agent: 'bot', offer: 'o', description: 'x', timeout_min: 60, for_each: { from_key: 'list', as: 'x', max: 3, join: { mode: 'any', rest: 'cancel' } } }],
      },
      resolved: [{ stepId: 'a', agents: ['bot'], offerId: 'o', success_signal: signal, required_to_function: 'none' }],
      steps: {
        a: {
          state: 'dispatched', attempt: 0, taskIds: ids, reads: [], writes: [], startedAt: past,
          branches: ids.map((id, index) => ({ index, value: 'pqr'[index], state: 'dispatched', taskIds: [id], startedAt: past })),
        },
      },
    } as unknown as WorkflowRun;
    const step = async () => ((await storage.getMemory(OWNER, 'workflows.run.twf.run-1'))!.value as WorkflowRun).steps.a!;
    await put(OWNER, 'workflows.run.twf.run-1', run);
    await put(`system@${NODE}`, 'workflows.active', [{ ownerGhii: OWNER, workflowId: 'twf', runId: 'run-1' }]);
    setActiveConnectTunnelManager(computerOn
      ? { isConnected: () => true, isOnline: () => true, daemonsForOwner: () => [] } as unknown as ConnectTunnelManager : null);
    const engine = new WorkflowEngine(config, storage);
    await engine.sweep();
    expect(!!(await step()).waitingComputer).toBe(!computerOn);
    await put(OWNER, 'out.p', 'the result');
    await engine.sweep();
    const after = await step();
    return { step: after.state, branches: after.branches?.map(b => b.state), tasks: await Promise.all(ids.map(async id => (await storage.getAgentTask(id))?.status)) };
  }

  it('with the computer on, the tasks the agent has in hand are left alone', async () => {
    expect(await branchTasks(true)).toEqual({ step: 'green', branches: ['green', 'skipped', 'skipped'], tasks: ['active', 'active', 'active'] });
  });

  it('with the computer away, the tasks of the skipped branches end', async () => {
    const out = await branchTasks(false);
    expect(out).toMatchObject({ step: 'green', branches: ['green', 'skipped', 'skipped'] });
    expect(out.tasks.slice(1)).toEqual(['failed', 'failed']);
  });

  /** One branch failed and two are open, and the step needs every branch. */
  const failing = (rest: object): WorkflowRunStep => ({
    state: 'dispatched', attempt: 0, taskIds: ['t0', 't1', 't2'], reads: [], writes: [], startedAt: ago(HOUR),
    branches: [{ index: 0, value: 'p', state: 'failed', taskIds: ['t0'] }, { index: 1, value: 'q', state: 'dispatched', taskIds: ['t1'] }, { index: 2, value: 'r', state: 'dispatched', taskIds: ['t2'] }],
    ...rest,
  } as unknown as WorkflowRunStep);
  const needsAll = { id: 'a', agent: 'bot', for_each: { from_key: 'list', as: 'x', max: 3 } } as unknown as WorkflowStep;

  it('a join that can no longer hold names the tasks of the open branches when the computer is away, and none when it is on', () => {
    const away = failing({ waitingComputer: { since: ago(HOUR) } });
    expect(decideBranches(needsAll, away, ago(0))).toBe('red');
    expect(away.tasksToEnd).toEqual(['t1', 't2']);
    expect(away.waitingComputer).toBeUndefined();
    const on = failing({});
    expect(decideBranches(needsAll, on, ago(0))).toBe('red');
    expect(on.tasksToEnd).toBeUndefined();
  });

  it('a branch that goes on after the join keeps its task', () => {
    const rs = failing({ waitingComputer: { since: ago(HOUR) } });
    rs.branches![0]!.state = 'green';
    expect(decideBranches({ ...needsAll, for_each: { ...needsAll.for_each!, join: { mode: 'any' } } } as WorkflowStep, rs, ago(0))).toBe('green');
    expect(rs.branches!.map(b => b.state)).toEqual(['green', 'dispatched', 'dispatched']);
    expect(rs.tasksToEnd).toBeUndefined();
  });
});

describe('a key that changes while the computer is removed', () => {
  /** pc-1 had every agent; the `gone` ones work on pc-2 now. `racing` gets a new key at the removal's first write. */
  async function removal(stays: string[], gone: string[], racing: string, version = 2) {
    const storage = await account();
    const live: Record<string, string[]> = {};
    setActiveConnectTunnelManager({
      daemonsForOwner: () => Object.entries(live).filter(([, a]) => a.length).map(([installId, a]) => ({ installId, principals: a.map(gaiiOf), runModes: ['spawn'], name: installId, features: null })),
      isOnline: () => false, isConnected: () => false,
      closeForGaii: (g: string) => { for (const id of Object.keys(live)) live[id] = live[id]!.filter(n => gaiiOf(n) !== g); return 1; },
    } as unknown as ConnectTunnelManager);
    const ctx = { config, storage };
    const caller = { principal: OWNER, owner: 'alice', ownerGhii: OWNER, inPerson: true, kind: 'owner' } as unknown as CallerContext;
    for (const n of [...stays, ...gone]) await agent(storage, n, version);
    live['pc-1'] = [...stays, ...gone];
    await syncConnectors(ctx, 'alice');
    delete live['pc-1'];
    live['pc-2'] = [...gone];
    await syncConnectors(ctx, 'alice');
    expect((await listConnectors(ctx, 'alice')).find(c => c.id === 'pc-1')).toMatchObject({ agents: stays, signed_in_before: gone });
    // As in computer-removal-left-keys.test.ts: another agent of the computer gets a new key there meanwhile.
    let done = false;
    const held = new Proxy(storage, {
      get(target, prop) {
        const v = Reflect.get(target, prop) as unknown;
        if (typeof v !== 'function') return v;
        const fn = v as (...a: unknown[]) => Promise<unknown>;
        return async (...a: unknown[]) => {
          if (prop === 'updateAgent' && !done) { done = true; await storage.updateAgent(gaiiOf(racing), { publicKey: 'key-new-on-pc-1' }); }
          return fn.apply(target, a);
        };
      },
    });
    const remove = (s: Storage) => removeComputer({ config, storage: s }, caller, 'pc-1', { inPerson: true, connected: true });
    return { storage, first: await remove(held), again: () => remove(storage) };
  }

  it('the removal answers RETRY, and sent again it leaves an agent that worked there before waiting too, and names it', async () => {
    const { storage, first, again: sendAgain } = await removal(['second', 'stays'], ['both'], 'second');
    expect(first).toMatchObject({ ok: false, status: 503, code: 'RETRY' });
    // Its key would not lead back to this computer once it ended, so it has not ended yet.
    expect((await storage.getAgent(gaiiOf('both')))?.publicKey).toBe('key-both');
    const again = await sendAgain();
    const both = await storage.getAgent(gaiiOf('both'));
    expect({ waiting: again.ok && [...again.data.waiting_for_computer].sort(), key: both?.publicKey === '' ? 'none, it waits' : 'one nobody holds', enrolled: !!both?.enrolledAt })
      .toEqual({ waiting: ['both', 'second', 'stays'], key: 'none, it waits', enrolled: false });
  });

  it('older agents that worked there before all end and are all named, also the one whose key changed', async () => {
    const { storage, first } = await removal([], ['old-a', 'old-b'], 'old-b', 1);
    expect(first).toMatchObject({ ok: true, data: { keys_ended: ['old-a', 'old-b'], sign_in_again: ['old-a', 'old-b'] } });
    expect((await storage.getAgent(gaiiOf('old-b')))?.publicKey).not.toBe('key-new-on-pc-1');
  });
});
