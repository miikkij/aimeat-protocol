/**
 * @file test/unit/outside-name-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A name that comes from outside is never a key of an object with a prototype
 *   (security review portion 45, F-ba20e5646c and the lead on services/config/apply.ts):
 *   - an agent reports its platform as free text, and the operator's two platform lists count by it;
 *   - a setting's path comes from the request, and the settings table is read with it.
 *   The use kept: an ordinary platform is counted as before, in the same answer shape, and the other
 *   changes of a batch are saved.
 * @structure the two platform lists on the real router · the settings table · one batch through changeNodeSettings
 * @usage pnpm exec vitest run test/unit/outside-name-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminAgentIntegrationRouter } from '../../src/routes/admin/agent-integration.js';
import { adminConfigRouter } from '../../src/routes/admin/config.js';
import { ALL_CONFIG_MAP, DOT_PATH_TO_ENV, ENV_TO_DOT_PATH, MUTABLE_CONFIG_MAP } from '../../src/services/config/schema.js';

const NAMES = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];

let node: AdminNode;

beforeAll(async () => {
  node = await startAdminNode('outside-name', (config, storage) => [
    adminAgentIntegrationRouter(config, storage), adminConfigRouter(config, storage),
  ]);
  for (const [i, platform] of [...NAMES, 'claude', 'claude'].entries()) {
    await node.addAgent(`a${i}`, 'alice', { platform });
  }
}, 60_000);
afterAll(async () => {
  // Takes back what the old code wrote, so a red run does not reach the next test file.
  for (const key of ['agents', 'outdated']) Reflect.deleteProperty(Object.prototype, key);
  await node?.stop();
});

describe('F-ba20e5646c: the operator reads the platform lists', () => {
  it('the bundle list counts a platform named __proto__ and writes nothing on Object.prototype', async () => {
    const r = await node.call('GET', '/v1/admin/skill-bundles', node.opToken);
    expect(r.status).toBe(200);
    const inherited: string[] = [];
    for (const key in {}) inherited.push(key);
    expect(inherited).toEqual([]);
    const bundles = JSON.parse(r.text).data.bundles as Record<string, { agents: number; outdated: number }>;
    for (const name of NAMES) {
      expect(Object.getOwnPropertyDescriptor(bundles, name)?.value, name).toEqual({ agents: 1, outdated: 0 });
    }
  });

  it('the platform list counts each of them once', async () => {
    const r = await node.call('GET', '/v1/admin/platforms', node.opToken);
    expect(r.status).toBe(200);
    const rows = r.body.data.platforms as Array<{ id: string; agent_count: number }>;
    for (const name of NAMES) expect(rows.find(p => p.id === name)?.agent_count, name).toBe(1);
  });

  it('usage: an ordinary platform is counted as before', async () => {
    const bundles = (await node.call('GET', '/v1/admin/skill-bundles', node.opToken)).body.data.bundles;
    expect(bundles.claude).toEqual({ agents: 2, outdated: 0 });
  });
});

describe('the settings table is read with a path from the request', () => {
  it('no table answers for a name it does not hold', () => {
    for (const table of [MUTABLE_CONFIG_MAP, ALL_CONFIG_MAP, DOT_PATH_TO_ENV, ENV_TO_DOT_PATH]) {
      for (const name of NAMES) expect((table as Record<string, unknown>)[name], name).toBeUndefined();
    }
  });

  it('a batch that names one is answered: the unknown path is an error, the other change is saved and recorded', async () => {
    const before = node.config.usageHotDays;
    const r = await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [
      { path: 'usage.hot_days', value: before + 1 }, { path: 'constructor', value: 1 },
    ] });
    expect(r.status).toBe(200);
    expect((r.body.data.errors as Array<{ path: string }>).map(e => e.path)).toEqual(['constructor']);
    expect(node.config.usageHotDays).toBe(before + 1);
    expect((await node.nodeActs('config.set')).length).toBe(1);
  });

  it('a request that names only such a path changes nothing, and so does its reset', async () => {
    const before = await node.storage.getAllConfigValues();
    const put = await node.call('PUT', '/v1/admin/config', node.opToken, { changes: [{ path: 'constructor', value: 1 }] });
    expect([put.status, put.body.error?.code]).toEqual([400, 'INVALID_INPUT']);
    const reset = await node.call('DELETE', '/v1/admin/config/constructor', node.opToken);
    expect([reset.status, reset.body.error?.code]).toEqual([404, 'NOT_FOUND']);
    expect(await node.storage.getAllConfigValues()).toEqual(before);
  });
});
