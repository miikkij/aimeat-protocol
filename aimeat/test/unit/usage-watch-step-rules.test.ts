/**
 * @file test/unit/usage-watch-step-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a step of the usage watch promises, on real storage (services/usage-watch/steps.ts,
 *   steps-store.ts, services/agent/stop.ts, stop-all.ts): a step that holds is never dropped for space, a
 *   stop that did not stop is not active, a delayed notice is set only with the approval it belongs to and
 *   is sent also when the step ended first, a target is written in the form the checks compare, and the
 *   end of a stop step starts no agent its owner stopped or another step still holds.
 * @version-history
 *   v1.0.1 — 2026-12-25 — The steps receive setAgentStopped (services/usage-watch/steps.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { bindStopState, NO_STOPS, stopStateNow } from '../../src/services/agent-record/stop-rules.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { startReach, stopReach } from '../../src/services/agent/stop-all.js';
import { accountHold, configureEnforce, sourceBlock } from '../../src/services/usage-watch-record/steps-enforce.js';
import { configureSteps, decideStep, stepsForFinding, stepsOfPerson, sweepSteps, takeStep, type TakeInput } from '../../src/services/usage-watch/steps.js';
import { readSteps, stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';
import { flushFindings, getFinding, queueFinding, resetFindingsStoreForTest, startFindingsFlush, stopFindingsFlush } from '../../src/services/usage-watch/findings-store.js';
import type { WatchFinding, WatchStep } from '../../src/services/usage-watch-record/types.js';

const NODE = 'uws-node';
const OP = `oper@${NODE}`;
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
let storage: Storage;
let config: AimeatConfig;

async function person(name: string, roles = ['owner']) {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at } as never);
}
async function agent(name: string, owner: string): Promise<string> {
  const at = new Date().toISOString();
  const gaii = `${name}#${owner}@${NODE}`;
  await storage.createAgent({ name, owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at } as never);
  return gaii;
}
const take = (i: Partial<TakeInput> & Pick<TakeInput, 'kind' | 'target'>) => takeStep({ reason: 'test', hours: 24, by: OP, via: 'operator', hold: true, ...i });
async function taken(i: Partial<TakeInput> & Pick<TakeInput, 'kind' | 'target'>): Promise<WatchStep> {
  const r = await take(i);
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.step;
}
const stepNow = async (id: string) => (await readSteps(storage, NODE)).find(s => s.id === id);
/** Put steps in the record as they are, past the rules under test. */
const seed = (steps: WatchStep[]) => writeSteps(storage, NODE, () => steps);
const row = (id: string, over: Partial<WatchStep> = {}): WatchStep => ({
  id, kind: 'mark', status: 'active', target: { source: '198.51.100.0/24' }, reason: 'r', by: 'watch', via: 'policy',
  created_at: ago(HOUR), activated_at: ago(HOUR), activated_by: 'watch', hours: 0, ...over,
});
const stopped = async (gaii: string) => !!(await storage.getAgent(gaii))?.stoppedAt;
const typesOf = async (ghii: string): Promise<string[]> =>
  (await storage.listMemory(ghii, { prefix: NOTIF_PREFIX })).map(r => (r.value as { type: string }).type);

beforeAll(() => setThisNodeId(NODE));
beforeEach(async () => {
  bindStopState(NO_STOPS);
  provideNodeService('tunnel', { setStopped: () => {}, stoppedOf: () => undefined, isConnected: () => false, closeForGaii: () => {}, closeForOwner: () => {}, notifyScopesChanged: () => {} } as never);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchRetentionDays: 14 };
  await person('oper', ['owner', 'operator']);
  await person('alice');
  configureEnforce(config);
  configureSteps(config, storage, setAgentStopped);
  stopStepsSync();
});
afterEach(async () => { await stopFindingsFlush(); resetFindingsStoreForTest(); });

describe('the steps record has room for what holds', () => {
  it('a new mark pushes out the oldest mark, never a suspension that holds', async () => {
    const suspend = row('uws-hold', { kind: 'suspend', target: { account: `alice@${NODE}` }, created_at: ago(48 * HOUR) });
    await seed([suspend, ...Array.from({ length: 999 }, (_, i) => row(`uws-m${i}`, { created_at: ago(HOUR - i) }))]);
    const mark = await taken({ kind: 'mark', target: { source: '203.0.113.0/24' }, by: 'watch', via: 'policy', hours: 0 });
    expect(accountHold(`alice@${NODE}`)?.id).toBe('uws-hold');
    const after = await readSteps(storage, NODE);
    expect(after).toHaveLength(1000);
    expect(after.some(s => s.id === mark.id)).toBe(true);
    expect(after.some(s => s.id === 'uws-m0')).toBe(false);
  });

  it('a proposal goes before a step that ended, and both before one that holds', async () => {
    const ended = Array.from({ length: 500 }, (_, i) => row(`uws-e${i}`, { kind: 'slow', status: 'lifted', ended_at: ago(HOUR) }));
    const holds = Array.from({ length: 499 }, (_, i) => row(`uws-h${i}`, { kind: 'slow' }));
    await seed([row('uws-p', { kind: 'suspend', status: 'proposed', activated_at: undefined }), ...ended, ...holds]);
    const s = await taken({ kind: 'slow', target: { source: '203.0.113.0/24' } });
    const ids = new Set((await readSteps(storage, NODE)).map(x => x.id));
    expect({ size: ids.size, step: ids.has(s.id), proposal: ids.has('uws-p'), holds: holds.every(h => ids.has(h.id)), ended: ended.every(e => ids.has(e.id)) })
      .toEqual({ size: 1000, step: true, proposal: false, holds: true, ended: true });
  });

  it('a step with no room is refused and says so; nothing that holds goes', async () => {
    await seed(Array.from({ length: 1000 }, (_, i) => row(`uws-h${i}`, { kind: 'slow' })));
    const r = await take({ kind: 'suspend', target: { account: `alice@${NODE}` } });
    expect(r).toMatchObject({ ok: false, status: 409, code: 'STEPS_FULL' });
    expect((await readSteps(storage, NODE)).filter(s => s.id.startsWith('uws-h'))).toHaveLength(1000);
    expect(accountHold(`alice@${NODE}`)).toBeNull();
  });

  it('the watch\'s own steps leave room for the operator\'s', async () => {
    await seed(Array.from({ length: 800 }, (_, i) => row(`uws-h${i}`, { kind: 'block_source' })));
    expect(await take({ kind: 'block_source', target: { source: '203.0.113.0/24' }, by: 'watch', via: 'policy' })).toMatchObject({ ok: false, code: 'STEPS_FULL' });
    expect(await take({ kind: 'suspend', target: { account: `alice@${NODE}` } })).toMatchObject({ ok: true });
  });

  it('a mark and an undecided proposal end after the retention time; a step that holds does not', async () => {
    const old = { created_at: ago(15 * 24 * HOUR), activated_at: ago(15 * 24 * HOUR) };
    await seed([row('uws-old', old), row('uws-new'), row('uws-prop', { ...old, status: 'proposed', activated_at: undefined, kind: 'suspend' }), row('uws-hold', { ...old, kind: 'suspend' })]);
    await sweepSteps(await readSteps(storage, NODE));
    const status = Object.fromEntries((await readSteps(storage, NODE)).map(s => [s.id, s.status]));
    expect(status).toEqual({ 'uws-old': 'expired', 'uws-new': 'active', 'uws-prop': 'expired', 'uws-hold': 'active' });
  });
});

describe('a stop that did not stop is not active', () => {
  it('approving it answers the refusal, and the step waits again with the reason', async () => {
    const gaii = await agent('bot', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: gaii }, hold: false });
    await storage.deleteAgent(gaii);
    const r = await decideStep(s.id, 'approve', OP);
    expect(r).toMatchObject({ ok: false, status: 409, code: 'AGENT_NOT_FOUND' });
    expect(await stepNow(s.id)).toMatchObject({ status: 'proposed', problem: { code: 'AGENT_NOT_FOUND' } });
    expect(await typesOf(`alice@${NODE}`)).toEqual([]);
  });

  it('a stop the store refuses is told the same way, and works on the next press', async () => {
    const gaii = await agent('bot', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: gaii }, hold: false });
    const real = storage.updateAgent;
    storage.updateAgent = async () => null as never;
    try { expect(await decideStep(s.id, 'approve', OP)).toMatchObject({ ok: false, code: 'UPDATE_FAILED' }); } finally { storage.updateAgent = real; }
    expect(await stopped(gaii)).toBe(false);
    expect(await decideStep(s.id, 'approve', OP)).toMatchObject({ ok: true, step: { status: 'active' } });
    expect(await stopped(gaii)).toBe(true);
    expect((await stepNow(s.id))?.problem).toBeUndefined();
  });
});

describe('the notice to the person', () => {
  it('approving a step that already holds changes nothing, its notice time included', async () => {
    const s = await taken({ kind: 'suspend', target: { account: `alice@${NODE}` } });
    expect(await stepsOfPerson(storage, NODE, `alice@${NODE}`)).toHaveLength(1);
    expect(await decideStep(s.id, 'approve', OP, { defer_hours: 168 })).toMatchObject({ ok: false, status: 409 });
    expect((await stepNow(s.id))?.notify_after).toBeUndefined();
    expect(await stepsOfPerson(storage, NODE, `alice@${NODE}`)).toHaveLength(1);
  });

  it('a delay given with the approval holds the notice back', async () => {
    const s = await taken({ kind: 'suspend', target: { account: `alice@${NODE}` }, hold: false });
    expect(await decideStep(s.id, 'approve', OP, { defer_hours: 2 })).toMatchObject({ ok: true });
    expect((await stepNow(s.id))?.notify_after).toBeTruthy();
    expect(await typesOf(`alice@${NODE}`)).toEqual([]);
    expect(accountHold(`alice@${NODE}`)?.id).toBe(s.id);
  });

  it('a step that ended before its held-back notice was due is told once, when the time comes', async () => {
    const s = await taken({ kind: 'suspend', target: { account: `alice@${NODE}` }, defer_hours: 48 });
    await decideStep(s.id, 'lift', OP);
    await sweepSteps(await readSteps(storage, NODE));
    expect(await typesOf(`alice@${NODE}`)).toEqual([]);
    await writeSteps(storage, NODE, cur => cur.map(x => ({ ...x, notify_after: ago(HOUR) })));
    await sweepSteps(await readSteps(storage, NODE));
    await sweepSteps(await readSteps(storage, NODE));
    expect(await typesOf(`alice@${NODE}`)).toEqual(['usage_watch_step_past']);
  });
});

describe('the target of a step is written as the checks compare it', () => {
  it.each([
    ['198.51.100.7/24', '198.51.100.0/24', '198.51.100.200'],
    ['198.51.100.7/32', '198.51.100.7', '198.51.100.7'],
    ['2001:DB8:1:2:3::7/64', '2001:db8:1:2::/64', '2001:db8:1:2:9::1'],
    ['2001:DB8:0:0:0:0:0:7', '2001:db8::7', '2001:db8::7'],
  ])('a block on %s holds as %s', async (given, kept, caller) => {
    const s = await taken({ kind: 'block_source', target: { source: given } });
    expect(s.target.source).toBe(kept);
    expect(sourceBlock(caller)?.id).toBe(s.id);
  });

  it('an account given by its name alone is held', async () => {
    const s = await taken({ kind: 'suspend', target: { account: 'alice' } });
    expect(s.target.account).toBe(`alice@${NODE}`);
    expect(accountHold(`alice@${NODE}`)?.id).toBe(s.id);
  });

  it.each([
    ['block_source', { source: 'office' }], ['block_source', { source: '198.51.100.0/33' }], ['block_source', { source: '198.51.100/24' }],
    ['block_source', { source: '0.0.0.0/0' }], ['suspend', { account: 'nobody-here' }], ['stop_agent', { actor: `ghost#alice@${NODE}` }],
  ] as const)('a %s on %o is refused and nothing is written', async (kind, target) => {
    expect(await take({ kind, target })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await readSteps(storage, NODE)).toEqual([]);
  });
});

describe('whose stop an agent keeps when a step ends', () => {
  const owner = { owner: 'alice', principal: `alice@${NODE}`, inPerson: true, operator: false };
  const deps = () => ({ storage, config });

  it('the owner\'s own stop during a step stays after it', async () => {
    const gaii = await agent('bot', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: gaii } });
    expect(await setAgentStopped(deps(), 'alice', `alice@${NODE}`, 'bot', true)).toMatchObject({ ok: true });
    await decideStep(s.id, 'lift', OP);
    expect(await stopped(gaii)).toBe(true);
    expect(await setAgentStopped(deps(), 'alice', `alice@${NODE}`, 'bot', false)).toMatchObject({ ok: true, changed: true });
    expect(await stopped(gaii)).toBe(false);
  });

  it('the owner\'s stop-all during a step stays after it, and starting all starts that agent too', async () => {
    const one = await agent('one', 'alice'); const two = await agent('two', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: one } });
    expect(await stopReach(deps(), owner, { reach: 'own', mode: 'stop' })).toMatchObject({ ok: true, changed: true });
    expect([...stopStateNow().owners.alice.agents].sort()).toEqual([one, two]);
    await decideStep(s.id, 'lift', OP);
    expect([await stopped(one), await stopped(two)]).toEqual([true, true]);
    await startReach(deps(), owner, { reach: 'own' });
    expect([await stopped(one), await stopped(two)]).toEqual([false, false]);
  });

  it('the end of a stop-all leaves an agent that a step still holds to the step', async () => {
    const one = await agent('one', 'alice'); const two = await agent('two', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: one } });
    await stopReach(deps(), owner, { reach: 'own', mode: 'stop' });
    await startReach(deps(), owner, { reach: 'own' });
    expect([await stopped(one), await stopped(two)]).toEqual([true, false]);
    await decideStep(s.id, 'lift', OP);
    expect(await stopped(one)).toBe(false);
  });

  it('two steps on one agent: it starts when the last one ends, in either order', async () => {
    for (const firstToEnd of [0, 1]) {
      const gaii = await agent(`pair${firstToEnd}`, 'alice');
      const steps = [await taken({ kind: 'stop_agent', target: { actor: gaii }, by: 'watch', via: 'policy' }), await taken({ kind: 'stop_agent', target: { actor: gaii } })];
      await decideStep(steps[firstToEnd].id, 'lift', OP);
      expect(await stopped(gaii)).toBe(true);
      await decideStep(steps[1 - firstToEnd].id, 'lift', OP);
      expect(await stopped(gaii)).toBe(false);
    }
  });

  it('an ordinary stop step still starts the agent when it ends', async () => {
    const gaii = await agent('bot', 'alice');
    const s = await taken({ kind: 'stop_agent', target: { actor: gaii } });
    expect(await stopped(gaii)).toBe(true);
    await decideStep(s.id, 'lift', OP);
    expect(await stopped(gaii)).toBe(false);
  });
});

describe('a finding names only steps that exist', () => {
  it('a step that was refused is said on the finding and has no id there', async () => {
    startFindingsFlush(storage, NODE, () => 14);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const f: WatchFinding = {
      id: `uwf-${day}-aaaaaaaaaa`, rule: 'uw-exploit-paths', kind: 1, title: 't', class: 'attack', severity: 'high', rule_class: 'attack', rule_severity: 'high',
      mode: 'live', group: {}, actor: OP, actor_kind: 'owner', owner: OP, source: '203.0.113.0/24', reason: 'r', params: { count: 3, window_s: 60, threshold: 3 },
      count: 3, first_at: ago(0), last_at: ago(0), evidence: [], related: { actors: [], sources: [], basis: '' }, tags: {}, status: 'open',
    };
    f.steps = stepsForFinding(config, f);
    expect(f.steps?.map(s => s.kind)).toEqual(['mark', 'suspend']);
    queueFinding(f);
    await new Promise(r => setTimeout(r, 300));
    await flushFindings();
    const steps = (await getFinding(storage, NODE, f.id))?.steps ?? [];
    const known = new Set((await readSteps(storage, NODE)).map(s => s.id));
    expect(steps.filter(s => s.step).every(s => known.has(s.step as string))).toBe(true);
    // The account is an operator's, which no step on an account ever holds.
    expect(steps.find(s => s.kind === 'suspend')).toMatchObject({ refused: expect.stringMatching(/operator/) });
  });
});
