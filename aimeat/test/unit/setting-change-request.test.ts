/**
 * @file test/unit/setting-change-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One settings request (services/config/admin-view.ts changeNodeSettings, which PUT
 *   /v1/admin/config and aimeat_admin_config_set both call): the value a rule judges is the value that
 *   is stored, whether a list setting arrives as a list or as text, and a request has a bound on its
 *   number of changes and names the valid settings once in its answer. The usage cases: a person in
 *   their own session adds a program either way, an AI takes one off either way, and a request that
 *   changes every setting of the node at once is inside the bound.
 * @usage cd aimeat && pnpm exec vitest run test/unit/setting-change-request.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, F-f4388b578e and F-2eea4c88fd).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { MUTABLE_CONFIG_MAP } from '../../src/services/config/schema.js';
import { changeNodeSettings, MAX_CHANGES_PER_REQUEST } from '../../src/services/config/admin-view.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';

const NODE_ID = 'aimeat-local-001-dev';
const person = { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] };
const agent = { sub: `claude#alice@${NODE_ID}`, owner: 'alice', roles: ['agent'], scopes: ['operator:admin'] };
const LIST = 'agents.approved_client_list';

let dir: string;
let storage: SqliteStorage;
let config: AimeatConfig;
const stored = async (path: string): Promise<string | undefined> => (await storage.getAllConfigValues())[path];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-setting-request-'));
  storage = new SqliteStorage(join(dir, 'node.db'));
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
});
beforeEach(async () => {
  await storage.deleteConfigValue(LIST);
  config = { ...loadConfig().config, nodeId: NODE_ID, sealedConfigKeys: [], approvedClientList: ['claude'] } as AimeatConfig;
});
afterAll(() => { storage.close(); rmSync(dir, { recursive: true, force: true }); });

describe('a list setting that an AI may only make stricter', () => {
  const added: Array<[string, unknown]> = [
    ['a list', ['claude', 'other-program']],
    ['comma-separated text', 'claude,other-program'],
    ['the text of a JSON list', '["claude","other-program"]'],
  ];

  it.each(added)('refuses an AI an added program sent as %s, and stores nothing', async (_form, value) => {
    const r = await changeNodeSettings({ config, storage }, agent, [{ path: LIST, value }]);
    expect(r).toMatchObject({ ok: false, status: 403, code: 'PERSON_REQUIRED', details: { setting: LIST } });
    expect(config.approvedClientList).toEqual(['claude']);
    expect(await stored(LIST)).toBeUndefined();
  });

  it.each(added)('refuses it in the function every write calls, sent as %s', async (_form, value) => {
    const r = await applyConfigChanges({ config, storage, caller: agent }, [{ path: LIST, value }]);
    expect(r.refused?.code).toBe('PERSON_REQUIRED');
    expect(r.applied).toEqual([]);
    expect(await stored(LIST)).toBeUndefined();
  });

  it.each(added)('takes it from the operator in person, sent as %s', async (_form, value) => {
    const r = await changeNodeSettings({ config, storage }, person, [{ path: LIST, value }]);
    expect(r.ok).toBe(true);
    expect(config.approvedClientList).toEqual(['claude', 'other-program']);
    expect(await stored(LIST)).toBe('claude,other-program');
  });

  it.each([['a list', ['claude']], ['text', 'claude']])('lets an AI take a program off, sent as %s', async (_form, value) => {
    config.approvedClientList = ['claude', 'cursor'];
    const r = await changeNodeSettings({ config, storage }, agent, [{ path: LIST, value }]);
    expect(r.ok).toBe(true);
    expect(config.approvedClientList).toEqual(['claude']);
  });
});

describe('the size of one request', () => {
  it('names the valid settings once, however many paths are unknown', async () => {
    const r = await changeNodeSettings({ config, storage }, person,
      Array.from({ length: 200 }, (_, i) => ({ path: `no.such_setting_${i}`, value: 1 })));
    if (r.ok) throw new Error('unknown paths were applied');
    const errors = r.details!.errors as Array<{ path: string; reason: string }>;
    expect(errors).toHaveLength(200);
    expect(errors.filter(e => e.reason.includes('morsel_policy.welcome_bonus'))).toHaveLength(1);
    expect(errors[0].reason).toContain('Valid mutable paths: ');
    expect(errors[199].reason).toMatch(/^Unknown or immutable config path\./);
  });

  it('refuses a request past the bound, says the bound, and applies nothing', async () => {
    const before = config.welcomeBonus;
    const r = await changeNodeSettings({ config, storage }, person,
      Array.from({ length: MAX_CHANGES_PER_REQUEST + 1 }, () => ({ path: 'morsel_policy.welcome_bonus', value: before + 1 })));
    expect(r).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(r.ok === false && r.message).toContain(String(MAX_CHANGES_PER_REQUEST));
    expect(config.welcomeBonus).toBe(before);
    expect(await stored('morsel_policy.welcome_bonus')).toBeUndefined();
  });

  it('has room for every setting of the node in one request, twice over', () => {
    expect(MAX_CHANGES_PER_REQUEST).toBeGreaterThan(2 * Object.keys(MUTABLE_CONFIG_MAP).length);
  });
});
