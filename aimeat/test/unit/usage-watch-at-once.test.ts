/**
 * @file test/unit/usage-watch-at-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The usage watch when two things happen at once or a record is full: a confirmed finding's
 *   incident and the counted evidence after an erasure, an owner's stop while a step on the same agent
 *   ends, and a new step in a record full of ended ones.
 * @usage cd aimeat && pnpm exec vitest run test/unit/usage-watch-at-once.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { decideStep, takeStep } from '../../src/services/usage-watch/steps.js';
import { readSteps, stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';
import { flushFindings, getFinding, listFindings, queueFinding, resetFindingsStoreForTest } from '../../src/services/usage-watch/findings-store.js';
import { confirmFinding } from '../../src/services/usage-watch/investigate.js';
import { configureUsageWatch, ingestWatchEvent, resetUsageWatchForTest } from '../../src/services/usage-watch/watch.js';
import type { WatchEvent, WatchFinding, WatchRule, WatchStep } from '../../src/services/usage-watch-record/types.js';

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
const finding = (id: string, over: Partial<WatchFinding> = {}): WatchFinding => {
  const at = new Date().toISOString();
  return {
    id: `uwf-${day}-${id}`, rule: 'uw-exploit-paths', kind: 1, title: 't', class: 'attack', severity: 'high', rule_class: 'attack', rule_severity: 'high',
    mode: 'live', group: {}, actor: '', actor_kind: 'anon', owner: '', source: '203.0.113.0/24', reason: 'r',
    params: { count: 9, window_s: 600, threshold: 8 }, count: 9, first_at: at, last_at: at, evidence: [],
    related: { actors: [], sources: ['203.0.113.0/24'], basis: '' }, tags: {}, status: 'open', ...over,
  };
};
const own: WatchRule = {
  id: 'own-by-source', title: 'T', kind: 1, class: 'suspicious', severity: 'low', reason: '{count} in {window}', tags: {},
  detection: { selection: { stream: 'refusal', code: 'UWP_TEST' } }, correlation: { type: 'event_count', group_by: ['source'], timespan: 3600, gte: 3 },
};
const probe = (path: string): WatchEvent => ({
  stream: 'refusal', at: Date.now(), entry: 'http', actor: '', actor_kind: 'anon', owner: '', act: `GET ${path}`, target: path,
  outcome: 'refused', status: 401, code: 'UWP_TEST', source: '203.0.113.0/24', ua: '', credential: '', credential_digest: '', known: '', ref: '', n: 0,
});
const names = (v: unknown, name: string) => new RegExp(`\\b${name}\\b`).test(JSON.stringify(v));

beforeAll(() => setThisNodeId(NODE));
beforeEach(async () => {
  bindStopState(NO_STOPS);
  provideNodeService('tunnel', { setStopped: () => {}, stoppedOf: () => undefined, isConnected: () => false, closeForGaii: () => {}, closeForOwner: () => {}, notifyScopesChanged: () => {} } as never);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchRetentionDays: 14, usageWatchModelAssist: false, usageWatchCustomRules: [own] };
  await person('oper', ['owner', 'operator']);
  await person('alice');
  await person('bob');
  configureUsageWatch(config, storage, setAgentStopped);
  stopStepsSync();
});
afterEach(async () => { await writeSteps(storage, NODE, () => []); await resetUsageWatchForTest(); resetFindingsStoreForTest(); });

describe('A: the incident a confirmed finding opened', () => {
  it('loses the name of the erased person where the finding loses it', async () => {
    const actor = `helper#alice@${NODE}`;
    const line = { at: ago(0), stream: 'refusal' as const, act: 'GET /v1/owners/alice/exports', target: '/v1/owners/alice/exports', status: 403, code: 'FORBIDDEN', outcome: 'refused', actor, source: '203.0.113.0/24', ref: '' };
    const f = finding('aaaaaaaaaa', { actor, actor_kind: 'agent', owner: `alice@${NODE}`, group: { who: actor }, evidence: [line, { ...line, actor: '', act: 'POST /v1/ghii/login', target: 'account:alice' }] });
    queueFinding(f);
    await flushFindings();
    expect(await confirmFinding(config, storage, { principal: OP }, f.id)).toMatchObject({ ok: true });
    await eraseOwner(storage, NODE, 'alice', config);
    expect(names(await getFinding(storage, NODE, f.id), 'alice')).toBe(false);
    const { items } = await listSecurityIncidents(storage, config);
    const kept = items.filter(i => i.type === 'usage_watch');
    expect(kept).toHaveLength(1);
    const ev = (kept[0] as unknown as { report?: { finding?: WatchFinding } }).report?.finding;
    expect(JSON.stringify(kept[0]).match(/[^"]*\balice\b[^"]*/g) ?? []).toEqual([]);
    expect(ev?.evidence).toHaveLength(2);
  });

  it('and the network of the person, as the finding does', async () => {
    const actor = `helper#alice@${NODE}`;
    const f = finding('bbbbbbbbbb', { actor, actor_kind: 'agent', owner: `alice@${NODE}` });
    queueFinding(f);
    await flushFindings();
    await confirmFinding(config, storage, { principal: OP }, f.id);
    await eraseOwner(storage, NODE, 'alice', config);
    expect((await getFinding(storage, NODE, f.id))?.source).toBe('');
    const { items } = await listSecurityIncidents(storage, config);
    expect(JSON.stringify(items.filter(i => i.type === 'usage_watch'))).not.toContain('203.0.113.0/24');
  });
});

describe('B: the evidence a counter holds', () => {
  it('names the erased person in no finding that opens after the erasure', async () => {
    ingestWatchEvent(probe('/v1/owners/alice/exports'));
    ingestWatchEvent(probe('/v1/owners/alice/keys'));
    await eraseOwner(storage, NODE, 'alice', config);
    ingestWatchEvent(probe('/v1/admin/x'));
    await flushFindings();
    const { items } = await listFindings(storage, NODE, 14, { rule: 'own-by-source' });
    expect(items).toHaveLength(1);
    expect(items[0].evidence.map(e => e.act).filter(a => /alice/.test(a))).toEqual([]);
  });
});

describe('C: the owner stops an agent while the step on it ends', () => {
  it('and it stays stopped, whichever came first', async () => {
    const lost: number[] = [];
    for (let ticks = 0; ticks < 60; ticks++) {
      const gaii = await agent(`bot${ticks}`, 'alice');
      const s = await takeStep({ kind: 'stop_agent', target: { actor: gaii }, reason: 'r', hours: 24, by: OP, via: 'operator', hold: true });
      if (!s.ok) throw new Error(s.message);
      const lift = decideStep(s.step.id, 'lift', OP);
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      const mine = await setAgentStopped({ storage, config }, 'alice', `alice@${NODE}`, `bot${ticks}`, true);
      expect(mine).toMatchObject({ ok: true });
      expect(await lift).toMatchObject({ ok: true });
      if (!(await storage.getAgent(gaii))?.stoppedAt) lost.push(ticks);
    }
    expect(lost).toEqual([]);
  });
});

describe('D: a record full of steps that ended', () => {
  // steps-store.ts: marks make room first, then proposals, then steps that ended, and never a step that holds.
  const ended = (i: number): WatchStep => ({ id: `uws-b${i}`, kind: 'block_source', status: 'expired', target: { source: `10.${i >> 8}.${i & 255}.0/24` }, reason: 'r', by: 'watch', via: 'policy',
    created_at: ago(48 * HOUR), activated_at: ago(48 * HOUR), activated_by: 'watch', hours: 24, ended_at: ago(24 * HOUR), ended_by: 'watch' });
  it.each([['suspend', { account: `alice@${NODE}` }], ['block_source', { source: '203.0.113.0/24' }], ['mark', { source: '203.0.113.0/24' }]] as const)('makes room for a new %s of the operator', async (kind, target) => {
    await writeSteps(storage, NODE, () => Array.from({ length: 1000 }, (_, i) => ended(i)));
    const r = await takeStep({ kind, target, reason: 'r', hours: 24, by: OP, via: 'operator', hold: true });
    expect(r).toMatchObject({ ok: true });
    expect(await readSteps(storage, NODE)).toHaveLength(1000);
  });
});
