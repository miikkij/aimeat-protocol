/**
 * @file test/unit/config-checks-in-turn.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two requests that change settings at the same time: every check of the second one judges the
 *   values the first one leaves, and a refusal made there keeps its own status and code.
 * @version-history
 *   v1.1.0 — 2026-12-24 — The operator's agent makes a setting looser too (security review, item 50.5a;
 *     Jouni, 2026-12-24): its change is saved after the one it waits for, and the later one stands.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { changeNodeSettings } from '../../src/services/config/admin-view.js';
import { credentialSettingRefusal } from '../../src/services/operator-services/config-write.js';
import { BUILTIN_RULES } from '../../src/services/usage-watch/internal/rules-builtin.js';
import { saveCustomRule } from '../../src/services/config/save-usage-watch-rule.js';
import { importConsulValues } from '../../src/services/config/consul-import.js';
import { applyConfigChanges, resetConfigValue } from '../../src/services/config/apply.js';
import { setClassificationSwitch } from '../../src/services/config/classification-switch.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { ThemeService } from '../../src/services/themes/service.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('config-checks-in-turn');

/** This file's own database: the settings are rows every file of a shared one would write. */
let ownUrl: string | undefined;
const pgUrl = async (): Promise<string> => ownUrl ??= (await ownNodeDb('cfg-checks-in-turn', { backend: 'postgres-kysely' })).dbUrl as string;

const NODE = 'turn-node';
const person = { sub: `alice@${NODE}`, owner: 'alice', roles: ['owner', 'operator'] } as never;
const ai = { sub: `desk-service#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['operator:admin'] } as never;
const tick = () => new Promise(r => setTimeout(r, 15));

let dir: string; let raw: Storage;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-turn-')); raw = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage; });
afterEach(async () => { await (raw as unknown as { close: () => Promise<void> }).close(); rmSync(dir, { recursive: true, force: true }); });

const node = (over: Partial<AimeatConfig> = {}): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, sealedConfigKeys: [], ...over });
/** The store, with one method replaced. */
const withMethod = (name: string, fn: (...a: never[]) => unknown): Storage => new Proxy(raw, { get: (t, k) => {
  if (k === name) return fn;
  const v = Reflect.get(t, k) as unknown;
  return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
} });
/** The first save answers only after open(). */
function slow() {
  let open: () => void = () => {};
  let gate: Promise<void> | null = new Promise<void>(r => { open = r; });
  const storage = withMethod('setConfigValue', async (p: string, v: string) => { const g = gate; gate = null; await g; await raw.setConfigValue(p, v); });
  return { storage, open: () => open() };
}

describe('two requests at the same time', () => {
  for (const together of [false, true]) {
    it(`TOTP off + two-step required (${together ? 'together' : 'control: one after the other'})`, async () => {
      const config = node({ totpEnabled: true, twoStepRequired: 'off' } as never);
      const { storage, open } = slow();
      const one = changeNodeSettings({ config, storage }, person, [{ path: 'totp.enabled', value: false }]);
      await tick(); if (!together) { open(); await one; }
      const two = changeNodeSettings({ config, storage }, person, [{ path: 'auth.two_step_required', value: 'everyone' }]);
      await tick(); open();
      const a = await one; const b = await two;
      expect({ first: a.ok, second: b.ok ? 'applied' : b.code, totp: config.totpEnabled, required: config.twoStepRequired })
        .toEqual({ first: true, second: 'TWO_STEP_NEEDS_TOTP', totp: false, required: 'off' });
    });

    it(`a service's own agent writes the operator services (${together ? 'together' : 'control'})`, async () => {
      const config = node({ operatorServices: [] } as never);
      const entry = { id: 'desk-helper', display_name: 'Desk Helper', description: 'Writes a summary of each desk question for you.', credential_agent: 'desk-service', scopes: ['memory:read'], enabled: true };
      const { storage, open } = slow();
      const one = changeNodeSettings({ config, storage }, person, [{ path: 'agents.operator_services', value: [entry] }]);
      await tick(); if (!together) { open(); await one; }
      const two = changeNodeSettings({ config, storage }, ai, [{ path: 'agents.operator_services', value: [{ ...entry, credential_agent: 'other-agent', scopes: ['memory:read', 'memory:write-as-owner'], write_prefixes: ['desk-helper.'] }] }]);
      await tick(); open();
      const a = await one; const b = await two;
      expect({ first: a.ok, second: b.ok ? 'applied' : b.code, agent: (config.operatorServices as unknown as Array<{ credential_agent: string }>)[0]?.credential_agent })
        .toEqual({ first: true, second: 'ACCESS_DENIED', agent: 'desk-service' });
    });

    it(`theme policy: offered and default (${together ? 'together' : 'control'})`, async () => {
      const config = node({ themesOffered: '', themesDefault: '' } as never);
      const { storage, open } = slow();
      const svc = new ThemeService(config, storage);
      const ids = (await svc.offered()).policy.offered;
      const one = svc.setPolicy({ offered: ids.slice(0, 2) }, person);
      await tick(); if (!together) { open(); await one; }
      const two = svc.setPolicy({ default: ids[1] }, person);
      await tick(); open();
      await one; await two;
      expect(config.themesOffered).toBe(ids.slice(0, 2).join(','));
    });

    it(`an operator's agent's looser value is saved after the one before it (${together ? 'together' : 'control'})`, async () => {
      const config = node({ classificationMode: 'owner' } as never);
      const { storage, open } = slow();
      const one = changeNodeSettings({ config, storage }, person, [{ path: 'classification.mode', value: 'all' }]);
      await tick(); if (!together) { open(); await one; }
      const two = changeNodeSettings({ config, storage }, ai, [{ path: 'classification.mode', value: 'owner' }]);
      await tick(); open();
      await one; const b = await two;
      expect(b.ok ? b.applied : `${b.status} ${b.code}`).toEqual([{ path: 'classification.mode', old_value: 'all', new_value: 'owner' }]);
      expect([config.classificationMode, (await raw.getAllConfigValues())['classification.mode']]).toEqual(['owner', 'owner']);
    });
  }
  it('two rules of the usage watch saved together are both kept', async () => {
    const config = node({ usageWatchCustomRules: [] } as never);
    const { storage, open } = slow();
    const rule = (id: string) => ({ ...BUILTIN_RULES[0], id });
    const one = saveCustomRule({ config, storage }, person, rule('first-rule'));
    await tick();
    const two = saveCustomRule({ config, storage }, person, rule('second-rule'));
    await tick(); open();
    expect([await one, await two]).toEqual([{ ok: true }, { ok: true }]);
    expect((config.usageWatchCustomRules as Array<{ id: string }>).map(r => r.id)).toEqual(['first-rule', 'second-rule']);
  });
  it('a service\'s own agent resets the operator services while the entry that names it is saved', async () => {
    const config = node({ operatorServices: [] } as never);
    const { storage, open } = slow();
    const entry = { id: 'desk-helper', display_name: 'Desk Helper', description: 'Writes a summary of each desk question for you.', credential_agent: 'desk-service', scopes: ['memory:read'], enabled: true };
    const one = changeNodeSettings({ config, storage }, person, [{ path: 'agents.operator_services', value: [entry] }]);
    await tick();
    const path = 'agents.operator_services';
    const two = resetConfigValue({ config, storage, check: () => credentialSettingRefusal(config, ai, { path }) }, path);
    await tick(); open();
    expect((await one).ok).toBe(true);
    expect(await two).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
    expect(path in await raw.getAllConfigValues()).toBe(true);
  });
  it('the switch route answer', async () => {
    const config = node({ classificationMode: 'off' } as never);
    const { storage, open } = slow();
    await raw.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner', 'operator'], createdAt: new Date().toISOString() } as never);
    const one = applyConfigChanges({ config, storage }, [{ path: 'classification.mode', value: 'all' }]);
    await tick();
    const two = setClassificationSwitch({ config, storage }, ai, 'owner');
    await tick(); open();
    await one;
    expect(await two).toEqual({ applied: true, mode: 'owner', from: 'all' });
    expect((await raw.getAllConfigValues())['classification.mode']).toBe('owner');
  });
});

const entry = { id: 'desk-helper', display_name: 'Desk Helper', description: 'Writes a summary of each desk question for you.', credential_agent: 'desk-service', scopes: ['memory:read'], enabled: true };

describe('Consul import beside a save', () => {
  const others = { 'usage.hot_days': '45', 'usage_watch.retention_days': '14' };
  for (const together of [false, true]) {
    it(`loosening (${together ? 'together' : 'control'})`, async () => {
      const config = node({ classificationMode: 'owner' } as never); const { storage, open } = slow();
      const one = changeNodeSettings({ config, storage }, person, [{ path: 'classification.mode', value: 'all' }]);
      await tick(); if (!together) { open(); await one; }
      const two = importConsulValues({ config, storage }, ai, { 'classification.mode': 'owner', ...others });
      await tick(); open(); await one; const r = await two;
      expect({ imported: r.imported, held: r.held_back, mode: config.classificationMode }).toEqual({ imported: 3, held: undefined, mode: 'owner' });
    });
    it(`operator services (${together ? 'together' : 'control'})`, async () => {
      const config = node({ operatorServices: [] } as never); const { storage, open } = slow();
      const one = changeNodeSettings({ config, storage }, person, [{ path: 'agents.operator_services', value: [entry] }]);
      await tick(); if (!together) { open(); await one; }
      const two = importConsulValues({ config, storage }, ai, { 'agents.operator_services': JSON.stringify([{ ...entry, credential_agent: 'other-agent' }]), ...others });
      await tick(); open(); await one; const r = await two;
      expect({ imported: r.imported, held: r.held_back?.map(h => `${h.path}: ${h.reason}`) }).toEqual({ imported: 2, held: [expect.stringContaining('agents.operator_services')] });
    });
  }
});

describe('saved in part', () => {
  for (const fails of [false, true]) it(`TOTP on and two-step required in one request, the first row ${fails ? 'fails' : 'is saved'}`, async () => {
    const config = node({ totpEnabled: false, twoStepRequired: 'off' } as never);
    const storage = withMethod('setConfigValue', async (p: string, v: string) => { if (fails && p === 'totp.enabled') throw new Error('down'); await raw.setConfigValue(p, v); });
    await changeNodeSettings({ config, storage }, person, [{ path: 'totp.enabled', value: true }, { path: 'auth.two_step_required', value: 'everyone' }]);
    expect(config.twoStepRequired !== 'off' && config.totpEnabled === false).toBe(false);
  });
  it('a request that names a setting twice ends at its last values', async () => {
    const T = 'totp.enabled', R = 'auth.two_step_required';
    const end = async (totp: boolean, required: string, changes: Array<[string, unknown]>) => {
      const config = node({ totpEnabled: totp, twoStepRequired: required } as never);
      await changeNodeSettings({ config, storage: raw }, person, changes.map(([path, value]) => ({ path, value })));
      return [config.totpEnabled, config.twoStepRequired];
    };
    expect(await end(false, 'off', [[R, 'everyone'], [T, true], [T, true]])).toEqual([true, 'everyone']);
    expect(await end(false, 'off', [[R, 'everyone'], [T, true], [T, null]])).toEqual([true, 'everyone']);
    expect(await end(false, 'off', [[R, 'everyone'], [T, false], [T, true]])).toEqual([true, 'everyone']);
    expect(await end(true, 'everyone', [[T, false], [T, false], [R, 'off']])).toEqual([false, 'off']);
  });
  it('TOTP on after two-step required in one request is saved, and two-step off before TOTP off too', async () => {
    const config = node({ totpEnabled: false, twoStepRequired: 'off' } as never);
    const on = await changeNodeSettings({ config, storage: raw }, person, [{ path: 'auth.two_step_required', value: 'everyone' }, { path: 'totp.enabled', value: true }]);
    expect([on.ok, on.ok && on.errors, config.totpEnabled, config.twoStepRequired]).toEqual([true, undefined, true, 'everyone']);
    const off = await changeNodeSettings({ config, storage: raw }, person, [{ path: 'totp.enabled', value: false }, { path: 'auth.two_step_required', value: 'off' }]);
    expect([off.ok, off.ok && off.errors, config.totpEnabled, config.twoStepRequired]).toEqual([true, undefined, false, 'off']);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('PostgreSQL, no slowed store', () => {
  it('the second request arrives while the first is being saved', async () => {
    const pg = await createStorage({ provider: 'postgres-kysely', dbUrl: await pgUrl() });
    const keys = ['totp.enabled', 'auth.two_step_required'];
    try {
      const config = node({ totpEnabled: true, twoStepRequired: 'off' } as never);
      const one = changeNodeSettings({ config, storage: pg }, person, [{ path: 'totp.enabled', value: false }]);
      await new Promise(r => setImmediate(r));
      const two = changeNodeSettings({ config, storage: pg }, person, [{ path: 'auth.two_step_required', value: 'everyone' }]);
      const [a, b] = await Promise.all([one, two]);
      expect({ first: a.ok, second: b.ok ? 'applied' : b.code, totp: config.totpEnabled, required: config.twoStepRequired })
        .toEqual({ first: true, second: 'TWO_STEP_NEEDS_TOTP', totp: false, required: 'off' });
    } finally { for (const k of keys) await pg.deleteConfigValue(k); await (pg as unknown as { close?: () => Promise<void> }).close?.(); }
  });
});
