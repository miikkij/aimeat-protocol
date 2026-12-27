/**
 * @file test/unit/usage-watch-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Erasing an account reaches the usage watch, through eraseOwner (services/owner/erasure.ts),
 *   the whole of DELETE /v1/owners/:name below HTTP. An erased name is free for a new person, so a step
 *   on the name ends with the account, and the steps, the findings and the counts in memory stop naming
 *   the person. The rule, the time and the counts stay: the node keeps them as its security record.
 *   What is about somebody else is not touched.
 * @version-history
 *   v1.0.1 — 2026-12-25 — The watch receives setAgentStopped (services/usage-watch/watch.ts).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-7f5bf55523).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { accountHold } from '../../src/services/usage-watch-record/steps-enforce.js';
import { takeStep, type TakeInput } from '../../src/services/usage-watch/steps.js';
import { readSteps, stopStepsSync, writeSteps } from '../../src/services/usage-watch-record/steps-store.js';
import { flushFindings, getFinding, listFindings, queueFinding, resetFindingsStoreForTest } from '../../src/services/usage-watch/findings-store.js';
import { configureUsageWatch, ingestWatchEvent, resetUsageWatchForTest } from '../../src/services/usage-watch/watch.js';
import type { WatchEvent, WatchFinding, WatchRule } from '../../src/services/usage-watch-record/types.js';

const NODE = 'uwe-node';
const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
let storage: Storage;
let config: AimeatConfig;

const person = async (name: string) => {
  const at = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
    ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at } as never);
};
const taken = async (i: Partial<TakeInput> & Pick<TakeInput, 'kind' | 'target'>) => {
  const r = await takeStep({ reason: 'test', hours: 0, by: `oper@${NODE}`, via: 'operator', hold: true, ...i });
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
  return r.step;
};
const finding = (id: string, name: string): WatchFinding => {
  const at = new Date().toISOString();
  const actor = `helper#${name}@${NODE}`;
  return {
    id: `uwf-${day}-${id}`, rule: 'uw-exploit-paths', kind: 1, title: 't', class: 'attack', severity: 'high', rule_class: 'attack', rule_severity: 'high',
    mode: 'live', group: { who: actor }, actor, actor_kind: 'agent', owner: `${name}@${NODE}`, source: '203.0.113.0/24', reason: 'r',
    params: { count: 9, window_s: 600, threshold: 8 }, count: 9, first_at: at, last_at: at,
    evidence: [{ at, stream: 'refusal', act: `GET /v1/owners/${name}/exports`, target: `/v1/owners/${name}/exports`, status: 403, code: 'FORBIDDEN', outcome: 'refused', actor, source: '203.0.113.0/24', ref: '' }],
    related: { actors: [], sources: ['203.0.113.0/24'], basis: '' }, tags: {}, status: 'open',
  };
};
const own: WatchRule = {
  id: 'own-by-owner', title: 'T', kind: 1, class: 'suspicious', severity: 'low', reason: '{count} in {window}', tags: {},
  detection: { selection: { stream: 'refusal', code: 'UWE_TEST' } }, correlation: { type: 'event_count', group_by: ['owner'], timespan: 3600, gte: 3 },
};
const act = (name: string): WatchEvent => ({
  stream: 'refusal', at: Date.now(), entry: 'http', actor: `${name}@${NODE}`, actor_kind: 'human', owner: `${name}@${NODE}`, act: 'GET /x', target: '',
  outcome: 'refused', status: 403, code: 'UWE_TEST', source: '203.0.113.0/24', ua: '', credential: '', credential_digest: '', known: '', ref: '', n: 0,
});
const ofOwnRule = async (owner: string) => (await listFindings(storage, NODE, 14, { rule: 'own-by-owner', person: owner })).total;
/** Whether the name stands in a value as a whole word. */
const names = (v: unknown, name: string) => new RegExp(`\\b${name}\\b`).test(JSON.stringify(v));

beforeAll(() => setThisNodeId(NODE));
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', usageWatchMode: 'live', usageWatchParts: '', usageWatchRetentionDays: 14, usageWatchModelAssist: false, usageWatchCustomRules: [own] };
  await person('alice');
  await person('bob');
  configureUsageWatch(config, storage, setAgentStopped);
  stopStepsSync();
});
afterEach(async () => { await writeSteps(storage, NODE, () => []); await resetUsageWatchForTest(); resetFindingsStoreForTest(); });

describe('erasing an account', () => {
  it('ends the steps on it, so a new person with the same name is not limited', async () => {
    const mine = await taken({ kind: 'suspend', target: { account: `alice@${NODE}` } });
    const proposed = await taken({ kind: 'block_action', target: { account: `alice@${NODE}`, act: 'aimeat_mail_send' }, hold: false });
    const { id: bobsId } = await taken({ kind: 'suspend', target: { account: `bob@${NODE}` } });
    const bobs = (await readSteps(storage, NODE)).find(x => x.id === bobsId)!;
    expect(accountHold(`alice@${NODE}`)?.id).toBe(mine.id);
    const { deletionLog, nameReservedFor } = await eraseOwner(storage, NODE, 'alice', config);
    expect(nameReservedFor ?? []).toEqual([]);
    expect(deletionLog.some(l => l.startsWith('usage_watch:'))).toBe(true);
    await person('alice');
    expect(accountHold(`alice@${NODE}`)).toBeNull();
    const steps = await readSteps(storage, NODE);
    for (const s of [mine, proposed]) {
      const kept = steps.find(x => x.id === s.id);
      expect(kept).toMatchObject({ kind: s.kind, status: 'expired', created_at: s.created_at });
      expect(names(kept, 'alice')).toBe(false);
    }
    expect(steps.find(x => x.id === bobs.id)).toEqual(bobs);
    expect(accountHold(`bob@${NODE}`)?.id).toBe(bobs.id);
  });

  it('takes the person out of the findings, the ones not written yet too, and leaves the rest', async () => {
    queueFinding(finding('aaaaaaaaaa', 'alice'));
    queueFinding(finding('bbbbbbbbbb', 'bob'));
    await flushFindings();
    queueFinding(finding('cccccccccc', 'alice'));
    await eraseOwner(storage, NODE, 'alice', config);
    for (const id of ['aaaaaaaaaa', 'cccccccccc']) {
      const f = await getFinding(storage, NODE, `uwf-${day}-${id}`);
      expect(f).toMatchObject({ rule: 'uw-exploit-paths', count: 9, severity: 'high', source: '' });
      expect(names(f, 'alice')).toBe(false);
    }
    const bobs = await getFinding(storage, NODE, `uwf-${day}-bbbbbbbbbb`);
    expect(bobs).toMatchObject({ owner: `bob@${NODE}`, actor: `helper#bob@${NODE}`, source: '203.0.113.0/24' });
    expect(bobs?.evidence[0].act).toBe('GET /v1/owners/bob/exports');
  });

  it('a finding written after the account is gone does not bring the name back', async () => {
    await eraseOwner(storage, NODE, 'alice', config);
    queueFinding(finding('dddddddddd', 'alice'));
    await flushFindings();
    const f = await getFinding(storage, NODE, `uwf-${day}-dddddddddd`);
    expect(f?.count).toBe(9);
    expect(names(f, 'alice')).toBe(false);
  });

  it('starts the counts of the name from nothing, and keeps the counts of others', async () => {
    for (const name of ['alice', 'bob']) for (let i = 0; i < 2; i++) ingestWatchEvent(act(name));
    await eraseOwner(storage, NODE, 'alice', config);
    await person('alice');
    ingestWatchEvent(act('alice'));
    ingestWatchEvent(act('bob'));
    await flushFindings();
    expect(await ofOwnRule(`alice@${NODE}`)).toBe(0);
    expect(await ofOwnRule(`bob@${NODE}`)).toBe(1);
  });
});
