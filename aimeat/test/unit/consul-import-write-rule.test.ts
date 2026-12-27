/**
 * @file test/unit/consul-import-write-rule.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Consul import writes settings by the same rule as the Config page: the stated limits,
 *   the sign-in cross-checks, the operator trail and the usage watch. A value the rule refuses is named
 *   in the answer and the rest is imported. The export leaves a trail too, and `aimeat config import`
 *   asks the same rule before it stores a value.
 * @usage cd aimeat && pnpm exec vitest run test/unit/consul-import-write-rule.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-a1e47c1155, coherence C4).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { classifyValues } from '../../src/cli/config-import.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import type { ConsulConfigService } from '../../src/services/config/consul-config.js';
import { resetUsageBuffer } from '../../src/services/usage/usage-buffer.js';
import * as watch from '../../src/services/usage-watch/watch.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

/** One above the stated maximum of each setting whose range is a limit. */
const ABOVE: Record<string, string> = {
  'morsel_policy.daily_allowance_cap': '100001',
  'quota.min_trust_paid_actions': '101',
  'moderation.auto_hide_threshold': '101',
  'federation.max_relay_hops': '11',
};

let node: AdminNode;
let kv: Record<string, string> = {};
let written: Record<string, string> = {};
const provenance = new ConfigProvenance();
const consul: ConsulConfigService = {
  loadAll: async () => ({ ...kv }), startWatching: () => {}, stopWatching: () => {},
  set: async (key, value) => { written[key] = value; }, health: async () => true,
};

beforeAll(async () => {
  node = await startAdminNode('consul-rule', (config, storage) => [adminConfigRouter(config, storage, provenance, consul)]);
}, 60_000);
afterAll(async () => { await node.stop(); });
beforeEach(() => { kv = {}; written = {}; resetUsageBuffer(); });

const importAs = (token: string) => node.call('POST', '/v1/admin/consul/import', token);
const row = async (path: string): Promise<string | undefined> => (await node.storage.getAllConfigValues())[path];

describe('the Consul import', () => {
  it('leaves out a value above a stated limit, names it, and imports the rest', async () => {
    kv = { ...ABOVE, 'usage.hot_days': '45' };
    const relayHops = node.config.maxRelayHops;
    const r = await importAs(node.opToken);
    expect(r.status).toBe(200);
    expect(r.body.data.imported).toBe(1);
    expect((r.body.data.not_accepted as Array<{ path: string; reason: string }>).map(n => n.path).sort()).toEqual(Object.keys(ABOVE).sort());
    for (const path of Object.keys(ABOVE)) expect(await row(path), path).toBeUndefined();
    expect(node.config.maxRelayHops).toBe(relayHops);
    expect(await row('usage.hot_days')).toBe('45');
    expect(node.config.usageHotDays).toBe(45);
  });

  it('writes one line on the operator trail that names the settings, with the agent as the one that acted', async () => {
    kv = { 'usage.hot_days': '46', 'site.contact_email': 'desk@node.test' };
    expect((await importAs(node.agentToken)).status).toBe(200);
    const acts = await node.nodeActs('config.set');
    expect(acts).toHaveLength(1);
    expect(acts[0].actorGaii).toBe(node.agentGaii);
    expect(acts[0].meta!.source).toBe('consul');
    expect(acts[0].meta!.paths).toContain('usage.hot_days');
    expect(acts[0].meta!.changes).toContain('46');
  });

  it('tells the usage watch when it takes the refusal log away', async () => {
    const signal = vi.spyOn(watch, 'watchSignal');
    node.config.authLogPath = '/var/log/node-auth.log';
    kv = { 'security.auth_log_path': '' };
    await importAs(node.opToken);
    expect(signal.mock.calls.map(([s]) => (s as { target?: string }).target)).toContain('security.auth_log_path');
    signal.mockRestore();
  });

  it('holds back switching password sign-in off while no operator has another way in, and imports the rest', async () => {
    kv = { 'auth.password_sign_in': 'off', 'usage.hot_days': '47' };
    const before = node.config.passwordSignIn;
    const r = await importAs(node.opToken);
    expect(r.status).toBe(200);
    expect(node.config.passwordSignIn).toBe(before);
    expect(await row('auth.password_sign_in')).toBeUndefined();
    const held = r.body.data.held_back as Array<{ path: string; reason: string }>;
    expect(held.map(h => h.path)).toEqual(['auth.password_sign_in']);
    expect(held[0].reason).not.toContain('Nothing in this request was applied');
    expect(node.config.usageHotDays).toBe(47);
  });

  it('holds back a two-step requirement without the code app it needs, and imports the rest', async () => {
    kv = { 'auth.two_step_required': 'operators', 'totp.enabled': 'false', 'usage.hot_days': '48' };
    const r = await importAs(node.opToken);
    expect(r.status).toBe(200);
    expect((r.body.data.held_back as Array<{ path: string }>).map(h => h.path).sort()).toEqual(['auth.two_step_required', 'totp.enabled']);
    expect(node.config.twoStepRequired).toBe('off');
    expect(node.config.usageHotDays).toBe(48);
  });

  it('a setting read at the start is stored and named', async () => {
    kv = { 'usage.buffer_ms': '30000' };
    const r = await importAs(node.opToken);
    expect(r.body.data).toMatchObject({ imported: 1, total: 1, at_restart: ['usage.buffer_ms'] });
    expect(await row('usage.buffer_ms')).toBe('30000');
    expect(provenance.getSource('usage.buffer_ms')).toBe('database');
  });

  it('with nothing in Consul answers 200 and writes no line', async () => {
    const r = await importAs(node.opToken);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ imported: 0, total: 0 });
    expect(await node.nodeActs('config.set')).toHaveLength(0);
  });

  it('is refused to a person who is no operator, and changes nothing', async () => {
    kv = { 'usage.hot_days': '99' };
    expect((await importAs(node.aliceToken)).status).toBe(403);
    expect(node.config.usageHotDays).not.toBe(99);
  });
});

describe('the Consul export', () => {
  it('leaves a line with the count and whether the secrets went', async () => {
    const plain = await node.call('POST', '/v1/admin/consul/export', node.opToken);
    expect(plain.status).toBe(200);
    expect(Object.keys(written).length).toBe(plain.body.data.exported);
    await node.call('POST', '/v1/admin/consul/export', node.agentToken, { include_secrets: true });
    const acts = await node.nodeActs('config.consul-export');
    expect(acts.map(a => [a.actorGaii, a.meta!.secrets])).toEqual([[node.opGhii, 'no'], [node.agentGaii, 'yes']]);
    expect(acts[0].meta!.count).toBe(plain.body.data.exported);
  });
});

describe('the Consul import on a node that stores no settings (an in-memory database)', () => {
  it('still changes the running config, stores nothing, and leaves the line', async () => {
    const store = node.storage as unknown as { supportsConfigPersistence: () => boolean };
    store.supportsConfigPersistence = () => false;
    try {
      await node.storage.deleteConfigValue('usage.hot_days');
      kv = { 'usage.hot_days': '51', 'federation.max_relay_hops': '11' };
      const r = await importAs(node.opToken);
      expect(r.status).toBe(200);
      expect(r.body.data.imported).toBe(1);
      expect(node.config.usageHotDays).toBe(51);
      expect(await row('usage.hot_days')).toBeUndefined();
      expect(await node.nodeActs('config.set')).toHaveLength(1);
    } finally { delete (store as { supportsConfigPersistence?: unknown }).supportsConfigPersistence; }
  });
});

describe('aimeat config import', () => {
  it('leaves out a value above a stated limit and takes one at the limit', () => {
    expect(classifyValues(ABOVE, node.config)).toMatchObject({ mutable: [], unknown: Object.keys(ABOVE) });
    expect(classifyValues({ 'federation.max_relay_hops': '10', 'usage.hot_days': '45' }, node.config).mutable)
      .toEqual(['federation.max_relay_hops', 'usage.hot_days']);
  });
});
