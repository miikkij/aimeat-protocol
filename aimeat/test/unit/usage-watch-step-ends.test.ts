/**
 * @file test/unit/usage-watch-step-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch's stop step beside the agent events of the SIEM export, a full record of
 *   steps no person is told of, and an incident in the bin about somebody else.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-step-ends.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId, validateOwnerName } from '../../src/utils/gaii.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { watchAgentLifecycle } from '../../src/services/agent/lifecycle-events.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { deleteSecurityIncident, listSecurityIncidents, securityOwner } from '../../src/services/security-incident.js';
import { decideStep, sweepSteps, takeStep } from '../../src/services/usage-watch/steps.js';
import { readSteps, stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';
import { flushFindings, queueFinding, resetFindingsStoreForTest } from '../../src/services/usage-watch/findings-store.js';
import { watchRenamer } from '../../src/services/usage-watch/person-names.js';
import { confirmFinding } from '../../src/services/usage-watch/investigate.js';
import { configureUsageWatch, resetUsageWatchForTest } from '../../src/services/usage-watch/watch.js';
import type { WatchFinding, WatchStep } from '../../src/services/usage-watch-record/types.js';

const events: Array<{ event?: string; agent?: string }> = [];
vi.mock('../../src/services/siem/siem-export.js', async (orig) => ({
  ...await orig<object>(),
  siemEmit: (kind: string, fields: { event?: string; agent?: string }) => { if (kind === 'agent') events.push(fields); return null; },
}));

const NODE = 'uwp-node';
const OP = `oper@${NODE}`;
const HOUR = 3_600_000;
const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
let storage: Storage;
let config: AimeatConfig;

const person = async (name: string, roles = ['owner']) => {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at } as never);
};
const agent = async (name: string, owner: string) => {
  const at = new Date().toISOString();
  const gaii = `${name}#${owner}@${NODE}`;
  await storage.createAgent({ name, owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at } as never);
  return gaii;
};

beforeAll(() => setThisNodeId(NODE));
beforeEach(async () => {
  bindStopState(NO_STOPS);
  provideNodeService('tunnel', { setStopped: () => {}, stoppedOf: () => undefined, isConnected: () => false, closeForGaii: () => {}, closeForOwner: () => {}, notifyScopesChanged: () => {} } as never);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchRetentionDays: 14, usageWatchModelAssist: false };
  await person('oper', ['owner', 'operator']);
  await person('alice');
  configureUsageWatch(config, storage, setAgentStopped);
  stopStepsSync();
});
afterEach(async () => { vi.restoreAllMocks(); await writeSteps(storage, NODE, () => []); await resetUsageWatchForTest(); resetFindingsStoreForTest(); });

const finding = (id: string, over: Partial<WatchFinding> = {}): WatchFinding => {
  const at = new Date().toISOString();
  return {
    id: `uwf-${day}-${id}`, rule: 'uw-exploit-paths', kind: 1, title: 't', class: 'attack', severity: 'high', rule_class: 'attack', rule_severity: 'high',
    mode: 'live', group: {}, actor: '', actor_kind: 'anon', owner: '', source: '203.0.113.0/24', reason: 'r',
    params: { count: 9, window_s: 600, threshold: 8 }, count: 9, first_at: at, last_at: at, evidence: [],
    related: { actors: [], sources: ['203.0.113.0/24'], basis: '' }, tags: {}, status: 'open', ...over,
  };
};
const T = 600_000;

describe('the agent events of the SIEM export', () => {
  // docs/it-adoption/10-logging-monitoring.md: an agent stopped or started, "whatever code path wrote it".
  it('say that an agent works again when the stop step on it ends', async () => {
    watchAgentLifecycle(storage);
    const gaii = await agent('helper', 'alice');
    events.length = 0;
    await setAgentStopped({ storage, config }, 'alice', `alice@${NODE}`, 'helper', true);
    await setAgentStopped({ storage, config }, 'alice', `alice@${NODE}`, 'helper', false);
    expect(events.map(e => e.event)).toEqual(['stopped', 'started']);
    events.length = 0;
    const s = await takeStep({ kind: 'stop_agent', target: { actor: gaii }, reason: 'r', hours: 24, by: OP, via: 'operator', hold: true });
    if (!s.ok) throw new Error(s.message);
    expect(await decideStep(s.step.id, 'lift', OP)).toMatchObject({ ok: true });
    expect((await storage.getAgent(gaii))?.stoppedAt ?? null).toBeNull();
    expect(events.map(e => e.event)).toEqual(['stopped', 'started']);
  }, T);
});

describe('a record full of steps that ended', () => {
  // steps-store.ts: only an ended step "whose person still waits for a held-back notice" stays; a blocked network has no person.
  it('takes a new step when the ended ones blocked a network and their notice was held back', async () => {
    const r = await takeStep({ kind: 'block_source', target: { source: '198.51.100.0/24' }, reason: 'r', hours: 24, defer_hours: 1, by: OP, via: 'operator', hold: true });
    if (!r.ok) throw new Error(r.message);
    await decideStep(r.step.id, 'lift', OP);
    const [one] = await readSteps(storage, NODE);
    const old: WatchStep = { ...one, created_at: ago(48 * HOUR), activated_at: ago(48 * HOUR), ended_at: ago(24 * HOUR), notify_after: ago(47 * HOUR) };
    await writeSteps(storage, NODE, () => [old]);
    await sweepSteps(await readSteps(storage, NODE));
    const [swept] = await readSteps(storage, NODE);
    expect(swept.notified_at, 'nobody is told, so nothing is ever marked').toBeUndefined();
    await writeSteps(storage, NODE, () => Array.from({ length: 1000 }, (_, i) => ({ ...swept, id: `uws-c${i}` })));
    const next = await takeStep({ kind: 'suspend', target: { account: `alice@${NODE}` }, reason: 'r', hours: 24, by: OP, via: 'operator', hold: true });
    expect(next).toMatchObject({ ok: true });
  }, T);
});

describe('the path of a request, when an account has the name of a word in it', () => {
  it.each([
    ['GET /v1/owners/login/exports', 'GET /v1/owners/erased:x/exports'],
    ['POST /v1/ghii/login', 'POST /v1/ghii/login'],
    ['GET /v1/organisms/o-1/members/login?x=1', 'GET /v1/organisms/o-1/members/erased:x?x=1'],
    ['GET /v1/no-such-route/login', 'GET /v1/no-such-route/erased:x'],
  ])('%s', (act, after) => {
    const line = { at: ago(0), stream: 'refusal' as const, act, target: '', status: 401, code: 'UNAUTHORIZED', outcome: 'refused', actor: '', source: '', ref: '' };
    expect(watchRenamer({ name: 'login', ghii: `login@${NODE}` }, 'erased:x').line(line).act).toBe(after);
  });
});

describe('an incident about somebody else, when an account named as a word of a route is erased', () => {
  const bin = async () => (await storage.listAllDeletedMemory({ prefix: 'security.incident', ownerPrefix: securityOwner(NODE), limit: 50, offset: 0 })).items;
  it.each(['bob', 'login'])('stays in the bin, and its evidence stays as it was (%s)', async (name) => {
    expect(validateOwnerName(name)).toBeNull();
    const line = { at: ago(0), stream: 'refusal' as const, act: 'POST /v1/ghii/login', target: '/v1/ghii/login', status: 401, code: 'UNAUTHORIZED', outcome: 'refused', actor: '', source: '203.0.113.0/24', ref: '' };
    for (const id of ['aaaaaaaaaa', 'bbbbbbbbbb']) queueFinding(finding(id, { evidence: [line] }));
    await flushFindings();
    for (const id of ['aaaaaaaaaa', 'bbbbbbbbbb']) expect(await confirmFinding(config, storage, { principal: OP }, `uwf-${day}-${id}`)).toMatchObject({ ok: true });
    const watch = (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'usage_watch');
    expect(watch).toHaveLength(2);
    expect(await deleteSecurityIncident(storage, config, watch[0].id)).toMatchObject({ ok: true });
    expect(await bin()).toHaveLength(1);
    await person(name);
    await eraseOwner(storage, NODE, name, config);
    const left = (await listSecurityIncidents(storage, config)).items.filter(i => i.type === 'usage_watch') as unknown as Array<{ report?: { finding?: WatchFinding } }>;
    expect.soft(left[0].report?.finding?.evidence[0].act).toBe('POST /v1/ghii/login');
    expect.soft(await bin()).toHaveLength(1);
  }, T);
});
