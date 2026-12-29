import { describe, it, expect, afterEach, vi } from 'vitest';
import { WorkflowEngine, isAgentReachable } from '../../src/services/workflow/engine.js';
import { setActiveConnectTunnelManager, type ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { trackComputerWait } from '../../src/services/workflow/internal/computer-wait.js';
import { decideBranches } from '../../src/services/workflow/internal/engine-fanout.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage, MemoryRecord, AgentRecord } from '../../src/storage/interface.js';
import type { WorkflowRun, WorkflowDef, WorkflowRunStep, ResolvedStepSignals, Signal } from '../../src/models/workflow-schemas.js';

vi.mock('../../src/services/notify.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/notify.js')>(), notify: vi.fn(async () => undefined),
}));
import { notify } from '../../src/services/notify.js';

// In-memory Storage covering the watchdog sweep path: getMemory/setMemory/listMemory(prefix) +
// getAgentTask → null + the owner-scope aggregation helpers (getAgentsByOwner / getEcosystemAppsByOwner
// → []). getAgent is gaii-aware: it returns the configured step agent for `bot@…` and null otherwise
// (so the inspector agent is absent → no inspector dispatch). Default step agent null = unreachable.
function memStorage(opts?: { stepAgent?: Partial<AgentRecord> | null }): Storage {
  const map = new Map<string, MemoryRecord>();
  const k = (owner: string, key: string) => `${owner}|${key}`;
  return {
    getMemory: async (owner: string, key: string) => map.get(k(owner, key)) ?? null,
    setMemory: async (rec: MemoryRecord) => { map.set(k(rec.ownerGaii, rec.key), rec); return rec; },
    // The conditional writes Storage requires (record-cas.ts updateRecord).
    createMemoryIfAbsent: async (rec: MemoryRecord) => {
      if (map.has(k(rec.ownerGaii, rec.key))) return null;
      map.set(k(rec.ownerGaii, rec.key), rec); return rec;
    },
    setMemoryIfVersion: async (rec: MemoryRecord, expected: number) => {
      if (map.get(k(rec.ownerGaii, rec.key))?.version !== expected) return null;
      map.set(k(rec.ownerGaii, rec.key), rec); return rec;
    },
    listMemory: async (owner: string, opts2?: { prefix?: string }) => {
      const prefix = opts2?.prefix ?? '';
      return [...map.values()].filter(r => r.ownerGaii === owner && r.key.startsWith(prefix));
    },
    // Batch owner-scope query (N+1 fix, commit 990d8268) — mirror listMemory across a list of identities.
    listMemoryForOwners: async (owners: string[], opts2?: { prefix?: string }) => {
      const prefix = opts2?.prefix ?? '';
      return [...map.values()].filter(r => owners.includes(r.ownerGaii) && r.key.startsWith(prefix));
    },
    getAgent: async (gaii: string) => (gaii.startsWith('bot#') ? (opts?.stepAgent ?? null) as AgentRecord | null : null),
    getAgentTask: async () => null,
    getAgentsByOwner: async () => [],
    getEcosystemAppsByOwner: async () => [],
  } as unknown as Storage;
}

/** A reachable agent (fresh lastSeen) for the "online but slow" case. */
const reachableAgent = (): Partial<AgentRecord> => ({ gaii: `bot#alice@${NODE}`, lastSeen: new Date().toISOString(), webhookEnabled: false, webhookFailCount: 0 });

/**
 * A spawn agent between jobs: its runtime exists only while a worker runs, so lastSeen dates the
 * last edition it wrote rather than whether a wake would reach it. Three days is ordinary here.
 */
const staleSpawnAgent = (): Partial<AgentRecord> => ({
  gaii: `bot#alice@${NODE}`, runMode: 'spawn', webhookEnabled: false, webhookFailCount: 0,
  lastSeen: new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString(),
});

/** The one thing reachability asks the tunnel manager: does this principal hold a live socket. */
const tunnelHolding = (...principals: string[]) =>
  ({ isConnected: (p: string) => principals.includes(p) }) as unknown as ConnectTunnelManager;

const NODE = 'test-node';
const OWNER = `alice@${NODE}`;
const WF = 'twf';

interface SeedOpts {
  successSignal: Signal;
  startedAtMsAgo: number;                  // how long ago the step was dispatched
  timeoutMin?: number;                     // default 1
  retry?: { max: number; backoff_min: number };
  keys?: Record<string, unknown>;          // memory keys to seed under OWNER (the crew's output)
  priorProgress?: { count: number; min: number; lastProgressAtMsAgo: number }; // simulate an earlier sample
  runId?: string;
}

/** Seed a single-step ('a') dispatched run + register it in the active-run index the sweep reads. */
function seed(storage: Storage, o: SeedOpts): { runId: string } {
  const runId = o.runId ?? 'run-1';
  const now = Date.now();
  const startedAt = new Date(now - o.startedAtMsAgo).toISOString();
  const def: WorkflowDef = {
    id: WF, title: WF, description: 'd', trigger: { kind: 'manual' }, vars: [],
    steps: [{ id: 'a', agent: 'bot', offer: 'o', description: 'x', timeout_min: o.timeoutMin ?? 1, retry: o.retry }],
    on_step_fail: 'inspect', createdBy: 'x', createdAt: 't', updatedAt: 't',
  };
  const resolved: ResolvedStepSignals[] = [{ stepId: 'a', agents: ['bot'], offerId: 'o', success_signal: o.successSignal, required_to_function: 'none' }];
  const stepA: WorkflowRunStep = { state: 'dispatched', attempt: 0, taskIds: ['t1'], reads: [], writes: [], startedAt };
  if (o.priorProgress) {
    stepA.progress = {
      count: o.priorProgress.count, min: o.priorProgress.min, increasing: false,
      lastProgressAt: new Date(now - o.priorProgress.lastProgressAtMsAgo).toISOString(),
    };
  }
  const run: WorkflowRun = {
    runId, workflowId: WF, defSnapshot: def, resolved, vars: {}, mode: 'full-live', keyPrefix: '',
    status: 'waiting-step', steps: { a: stepA }, startedAt,
  };
  const nowIso = new Date().toISOString();
  const put = (owner: string, key: string, value: unknown) =>
    void storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: nowIso, updatedAt: nowIso });
  put(OWNER, `workflows.run.${WF}.${runId}`, run);
  put(`system@${NODE}`, 'workflows.active', [{ ownerGhii: OWNER, workflowId: WF, runId }]);
  for (const [key, value] of Object.entries(o.keys ?? {})) put(OWNER, key, value);
  return { runId };
}

const engineFor = (storage: Storage, more: Partial<AimeatConfig> = {}) => new WorkflowEngine({ nodeId: NODE, ...more } as AimeatConfig, storage);
const readRun = async (storage: Storage, runId: string) =>
  (await storage.getMemory(OWNER, `workflows.run.${WF}.${runId}`))!.value as WorkflowRun;

const COUNT3: Signal = { kind: 'deterministic', key_glob: 'art.*', op: 'count_nonempty', min: 3 };

describe('watchdog: re-check before failing (recover a slow step)', () => {
  it('a step whose leaves are present at the deadline recovers to green (not timed-out)', async () => {
    const storage = memStorage();
    // Dispatched 10 min ago with a 1-min timeout (base deadline long past), but the key IS present now.
    seed(storage, { successSignal: { kind: 'deterministic', key: 'k', op: 'exists' }, startedAtMsAgo: 600_000, keys: { k: 'the deliverable' } });
    const engine = engineFor(storage);
    await engine.sweep();

    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('green'); // reality wins over the elapsed clock
    expect(run.status).toBe('done');
  });

  it('a step with NO progress past timeout_min still times out (0/3 stuck → inspect)', async () => {
    const storage = memStorage();
    seed(storage, { successSignal: COUNT3, startedAtMsAgo: 65_000 }); // no keys seeded → 0/3, never progressed
    const engine = engineFor(storage);
    await engine.sweep();

    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('timed-out');
    expect(run.status).toBe('partial');
    expect(run.steps.a.progress).toMatchObject({ count: 0, min: 3, increasing: false });
  });
});

describe('watchdog: slow vs stuck (sliding no-progress window)', () => {
  it('a step still filling keys past its base deadline keeps waiting (in-progress), not timed-out', async () => {
    const storage = memStorage();
    // Base deadline (startedAt + 1 min) is past, but the crew filled 2/3 → progress since dispatch (0).
    seed(storage, { successSignal: COUNT3, startedAtMsAgo: 65_000, keys: { 'art.a': 'x', 'art.b': 'y' } });
    const engine = engineFor(storage);
    await engine.sweep();

    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('dispatched');            // the deadline slid — still waiting
    expect(run.steps.a.progress).toMatchObject({ count: 2, min: 3, increasing: true });
    expect(run.status).toBe('waiting-step');
  });

  it('a step that stalled (flat count) past timeout_min since its last progress times out', async () => {
    const storage = memStorage();
    // 2/3 filled, but the last progress was 90s ago (> 1-min window) and no new keys this sweep → stuck.
    seed(storage, {
      successSignal: COUNT3, startedAtMsAgo: 300_000, keys: { 'art.a': 'x', 'art.b': 'y' },
      priorProgress: { count: 2, min: 3, lastProgressAtMsAgo: 90_000 },
    });
    const engine = engineFor(storage);
    await engine.sweep();

    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('timed-out');
    expect(run.steps.a.progress).toMatchObject({ count: 2, increasing: false });
  });

  it('a stalled step with retry budget re-dispatches (gap-fill) instead of timing out', async () => {
    const storage = memStorage();
    seed(storage, {
      successSignal: COUNT3, startedAtMsAgo: 300_000, keys: { 'art.a': 'x', 'art.b': 'y' },
      priorProgress: { count: 2, min: 3, lastProgressAtMsAgo: 90_000 },
      retry: { max: 2, backoff_min: 5 },
    });
    const engine = engineFor(storage);
    await engine.sweep();

    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('pending');   // back to pending for a gap-fill re-dispatch
    expect(run.steps.a.attempt).toBe(1);
    expect(run.steps.a.notBefore).toBeDefined();
  });
});

const NOTHING: Signal = { kind: 'deterministic', key: 'k', op: 'exists' }; // 'k' never seeded → count 0

describe('isAgentReachable', () => {
  const now = Date.parse('2026-07-06T12:00:00.000Z');
  const A = (o: Partial<AgentRecord>) => o as AgentRecord;
  it('a null agent (never registered / deleted) is unreachable', () => {
    expect(isAgentReachable(null, now)).toBe(false);
  });
  it('a healthy webhook is reachable regardless of lastSeen', () => {
    expect(isAgentReachable(A({ webhookEnabled: true, webhookUrl: 'https://x', webhookFailCount: 0, lastSeen: '2020-01-01T00:00:00.000Z' }), now)).toBe(true);
  });
  it('webhook_down (failCount ≥ 10) + stale lastSeen is unreachable', () => {
    expect(isAgentReachable(A({ webhookEnabled: true, webhookUrl: 'https://x', webhookFailCount: 10, lastSeen: '2020-01-01T00:00:00.000Z' }), now)).toBe(false);
  });
  it('no webhook + fresh lastSeen (a live polling daemon) is reachable', () => {
    expect(isAgentReachable(A({ webhookEnabled: false, webhookFailCount: 0, lastSeen: new Date(now - 60_000).toISOString() }), now)).toBe(true);
  });
  it('no webhook + stale lastSeen (> online window) is unreachable', () => {
    expect(isAgentReachable(A({ webhookEnabled: false, webhookFailCount: 0, lastSeen: new Date(now - 11 * 60_000).toISOString() }), now)).toBe(false);
  });
  it('a live connector socket is reachable however old lastSeen is (a spawn agent between jobs)', () => {
    expect(isAgentReachable(A({ webhookEnabled: false, webhookFailCount: 0, lastSeen: '2020-01-01T00:00:00.000Z' }), now, true)).toBe(true);
  });
  it('no socket + stale lastSeen stays unreachable (the spawn agent whose connector is down)', () => {
    expect(isAgentReachable(A({ webhookEnabled: false, webhookFailCount: 0, lastSeen: '2020-01-01T00:00:00.000Z' }), now, false)).toBe(false);
  });
});

describe('watchdog: agent-offline fast-fail', () => {
  it('a no-progress step whose agent is UNREACHABLE fails as agent-offline past the grace (not the 60-min timeout)', async () => {
    const storage = memStorage(); // default: bot agent → null → unreachable
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    await engineFor(storage).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('agent-offline');
    expect(run.status).toBe('partial');
  });

  it('the SAME no-progress step with a REACHABLE agent is NOT offline-failed (kept waiting within timeout)', async () => {
    const storage = memStorage({ stepAgent: reachableAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    await engineFor(storage).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('dispatched'); // agent online → no fast-fail, still within the 60-min wait
  });

  it('an unreachable agent WITHIN the grace window is not failed yet', async () => {
    const storage = memStorage(); // unreachable
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 2 * 60_000, timeoutMin: 60 }); // 2 min < 5-min grace
    await engineFor(storage).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('dispatched');
  });

  // The (L)AIMEAT Sanomat failure of 2026-09-05/06: the writers had just finished, features and
  // editorial had not started, and their lastSeen was days old because a spawn agent has no runtime
  // between jobs. The owner got a failure mail for an edition that came out complete.
  it('a spawn agent stale by days is NOT offline-failed while its connector holds a socket for it', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    setActiveConnectTunnelManager(tunnelHolding(`bot#alice@${NODE}`));
    await engineFor(storage).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('dispatched'); // parked and wakeable → keep waiting
    expect(run.status).toBe('waiting-step');
  });

  it('the socket is read per agent: one held for a SIBLING leaves this step offline-failed', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    setActiveConnectTunnelManager(tunnelHolding(`other#alice@${NODE}`));
    await engineFor(storage).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('agent-offline');
  });

  afterEach(() => setActiveConnectTunnelManager(null));
});

describe('watchdog: a step waits for its agent\'s computer (agents.wait_for_computer_hours)', () => {
  const WAIT = { agentsWaitForComputerHours: 72 } as Partial<AimeatConfig>;
  const HOUR = 60 * 60_000;
  afterEach(() => setActiveConnectTunnelManager(null));

  it('the step waits while the computer is off, past the grace and past its own time limit', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 5 * HOUR, timeoutMin: 60 });
    await engineFor(storage, WAIT).sweep();
    const run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('dispatched');
    expect(run.steps.a.waitingComputer?.since).toBeTruthy();
    expect(run.status).toBe('waiting-step');
  });

  it('the person is told once when the computer is switched off in the middle of the work', async () => {
    const told = () => vi.mocked(notify).mock.calls.filter(c => c[2].i18n?.key === 'workflow_waits_for_computer');
    vi.mocked(notify).mockClear();
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    // The computer was on when the step was dispatched, so nothing was said then.
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 20 * 60_000, timeoutMin: 60 });
    const engine = engineFor(storage, WAIT);
    await engine.sweep();
    expect(told()).toHaveLength(1);
    expect(told()[0][1]).toBe(OWNER);
    await engine.sweep();
    expect(told()).toHaveLength(1);
    // Back, and away again: a laptop that sleeps many times a day sends one notice for the step.
    setActiveConnectTunnelManager(tunnelHolding(`bot#alice@${NODE}`));
    await engine.sweep();
    setActiveConnectTunnelManager(null);
    await engine.sweep();
    expect((await readRun(storage, 'run-1')).steps.a.waitingComputer?.since).toBeTruthy();
    expect(told()).toHaveLength(1);
  });

  it('its time limit counts from the moment the computer came back', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 5 * HOUR, timeoutMin: 60 });
    const engine = engineFor(storage, WAIT);
    await engine.sweep();
    setActiveConnectTunnelManager(tunnelHolding(`bot#alice@${NODE}`));
    await engine.sweep();
    let run = await readRun(storage, 'run-1');
    expect(run.steps.a.waitingComputer).toBeUndefined();
    expect(run.steps.a.state).toBe('dispatched');
    // The agent then does nothing for longer than the limit: the step times out as any other.
    run.steps.a.computerBackAt = new Date(Date.now() - 61 * 60_000).toISOString();
    await engine.sweep();
    run = await readRun(storage, 'run-1');
    expect(run.steps.a.state).toBe('timed-out');
  });

  it('a step that had begun its output waits too when the computer is switched off', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, {
      successSignal: COUNT3, startedAtMsAgo: 5 * HOUR, timeoutMin: 60, keys: { 'art.a': 'x', 'art.b': 'y' },
      priorProgress: { count: 2, min: 3, lastProgressAtMsAgo: 4 * HOUR },
    });
    await engineFor(storage, WAIT).sweep();
    expect((await readRun(storage, 'run-1')).steps.a.state).toBe('dispatched');
  });

  it('the wait ends at the hours the setting gives', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 73 * HOUR, timeoutMin: 60 });
    await engineFor(storage, WAIT).sweep();
    expect((await readRun(storage, 'run-1')).steps.a.state).toBe('agent-offline');
  });

  it('an agent that is gone, or that the person stopped, is not waited for', async () => {
    for (const stepAgent of [null, { ...staleSpawnAgent(), stoppedAt: new Date().toISOString() }] as const) {
      const storage = memStorage({ stepAgent: stepAgent as Partial<AgentRecord> | null });
      seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
      await engineFor(storage, WAIT).sweep();
      expect((await readRun(storage, 'run-1')).steps.a.state).toBe('agent-offline');
    }
  });

  it('at 0, the default, the step fails at the grace as before', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    await engineFor(storage, { agentsWaitForComputerHours: 0 } as Partial<AimeatConfig>).sweep();
    expect((await readRun(storage, 'run-1')).steps.a.state).toBe('agent-offline');
  });

  it('the hours count over every attempt, so a retry does not start them over', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    const { runId } = seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60, retry: { max: 5, backoff_min: 1 } });
    const seeded = await readRun(storage, runId);
    // The second attempt, dispatched when the hours of the first wait were used.
    seeded.steps.a.attempt = 1;
    seeded.steps.a.computerWaitFrom = new Date(Date.now() - 73 * HOUR).toISOString();
    await engineFor(storage, WAIT).sweep();
    expect((await readRun(storage, runId)).steps.a.state).toBe('agent-offline');
  });

  it('a cancelled run ends the task that waits for the computer, and leaves the one an agent has in hand', async () => {
    for (const waits of [true, false]) {
      const storage = memStorage({ stepAgent: waits ? staleSpawnAgent() : reachableAgent() });
      const moves: Array<[string, unknown]> = [];
      Object.assign(storage, { updateAgentTaskIf: async (id: string, _w: unknown, u: { status: string }) => { moves.push([id, u.status]); return null; } });
      seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
      const engine = engineFor(storage, WAIT);
      await engine.sweep();
      expect(await engine.cancelRun(OWNER, WF, 'run-1')).toBe(true);
      expect(moves).toEqual(waits ? [['t1', 'failed']] : []);
    }
  });

  it('a step whose agent came back and ended its task, or whose output appeared, waits for no computer', async () => {
    for (const how of ['task', 'output'] as const) {
      const storage = memStorage({ stepAgent: staleSpawnAgent() });
      seed(storage, { successSignal: COUNT3, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
      const engine = engineFor(storage, WAIT);
      await engine.sweep();
      expect((await readRun(storage, 'run-1')).steps.a.waitingComputer?.since).toBeTruthy();
      if (how === 'task') {
        const task = { id: 't1', status: 'done', ownerGaii: OWNER, scope: [{ name: 'workflow-run', value: `${WF}/run-1`, description: 'a' }] };
        Object.assign(storage, { getAgentTask: async () => task });
        await engine.onTaskTerminal(task as never, 'done');
      } else {
        for (const k of ['art.a', 'art.b', 'art.c']) await storage.setMemory({ key: k, ownerGaii: OWNER, value: 'x', visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: 't', updatedAt: 't' });
        await engine.sweep();
      }
      const rs = (await readRun(storage, 'run-1')).steps.a;
      expect(rs.state).toBe(how === 'task' ? 'output-red' : 'green');
      expect(rs.waitingComputer).toBeUndefined();
      expect(rs.computerWaitFrom).toBeUndefined();
    }
  });

  it('a branch that goes on after its step is done times out, though the computer went away before', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    const { runId } = seed(storage, { successSignal: NOTHING, startedAtMsAgo: 5 * HOUR, timeoutMin: 60 });
    const run = await readRun(storage, runId);
    const step = { ...run.defSnapshot.steps[0], for_each: { list: ['x', 'y'], as: 'item', join: { mode: 'any', rest: 'continue' } } } as never;
    const rs = run.steps.a;
    rs.waitingComputer = { since: new Date().toISOString() };
    rs.branches = [{ index: 0, state: 'green' }, { index: 1, state: 'dispatched' }] as unknown as WorkflowRunStep['branches'];
    expect(decideBranches(step, rs, new Date().toISOString())).toBe('green');
    expect(rs.waitingComputer).toBeUndefined();
  });

  it('a workspace step does not wait for a member who has left or withdrew', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    Object.assign(storage, { getMembership: async () => null });
    const { runId } = seed(storage, { successSignal: NOTHING, startedAtMsAgo: 6 * 60_000, timeoutMin: 60 });
    const run = await readRun(storage, runId);
    run.defSnapshot.steps[0].by = { owner: 'carol' };
    run.defSnapshot.scope = { organism: 'org-1', ws: 'ws-1', id: WF, version: 1 } as never;
    const rs = run.steps.a;
    const wait = await trackComputerWait({ storage, config: { nodeId: NODE, ...WAIT } as AimeatConfig }, run, 'alice', run.defSnapshot.steps[0], rs, Date.now());
    expect(wait.waiting).toBe(false);
    expect(rs.waitingComputer).toBeUndefined();
  });

  it('a second absence gets the whole time again, counted from when the computer was back', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    seed(storage, { successSignal: NOTHING, startedAtMsAgo: 73 * HOUR, timeoutMin: 60 });
    const run = await readRun(storage, 'run-1');
    const rs = run.steps.a;
    const deps = { storage, config: { nodeId: NODE, ...WAIT } as AimeatConfig };
    const back = new Date(Date.now() - 2 * HOUR).toISOString();
    rs.computerBackAt = back;
    expect((await trackComputerWait(deps, run, 'alice', run.defSnapshot.steps[0], rs, Date.now())).waiting).toBe(true);
    expect(rs.computerWaitFrom).toBe(back);
    // Without a return in between the hours of the first absence are used.
    delete rs.computerBackAt; delete rs.computerWaitFrom; delete rs.waitingComputer;
    expect((await trackComputerWait(deps, run, 'alice', run.defSnapshot.steps[0], rs, Date.now())).waiting).toBe(false);
  });

  it('the branches of a parallel step wait too', async () => {
    const storage = memStorage({ stepAgent: staleSpawnAgent() });
    const { runId } = seed(storage, { successSignal: NOTHING, startedAtMsAgo: 5 * HOUR, timeoutMin: 60 });
    const seeded = await readRun(storage, runId);
    seeded.defSnapshot.steps[0].for_each = { list: ['x'], as: 'item' } as never;
    seeded.steps.a.branches = [{ index: 0, state: 'dispatched', startedAt: seeded.steps.a.startedAt, taskIds: ['t1'] }] as unknown as WorkflowRunStep['branches'];
    await engineFor(storage, WAIT).sweep();
    const run = await readRun(storage, runId);
    expect(run.steps.a.branches?.[0]?.state).toBe('dispatched');
    expect(run.steps.a.waitingComputer?.since).toBeTruthy();
  });
});
