/**
 * @file test/unit/config-switch-spellings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An on or off setting is read the way the operator wrote it: `True`, `1`, `yes` and `on`
 *   are on, `False`, `0`, `no` and `off` are off, an empty value is the default, and any other text is
 *   set aside with a log line and a Security page entry. `true` and `false` mean what they always did.
 *   Table-driven over every switch of the schema, so a new row is covered without a new case.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-switch-spellings.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45, F-ee597c8be2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { CONFIG_FIELDS, parseConfigValue, readConfigField } from '../../src/services/config/schema.js';
import { settleSettingIncidentsAtStart } from '../../src/services/config/setting-incidents.js';
import { listSecurityIncidents } from '../../src/services/security-incident.js';
import { applyConsulValues } from '../../src/services/config/consul-config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { validateEnv } from '../../src/utils/env-validator.js';

let saved: NodeJS.ProcessEnv;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  saved = { ...process.env };
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { warn.mockRestore(); restore(); });
function restore(): void {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
}

type Loaded = ReturnType<typeof loadConfig>;
/** loadConfig with one variable set (undefined: unset). The environment is put back after it. */
function load(variable: string, value: string | undefined): Loaded {
  if (value === undefined) delete process.env[variable]; else process.env[variable] = value;
  try { return loadConfig(); } finally { restore(); }
}
const switches = CONFIG_FIELDS.filter(f => f.type === 'boolean');

describe('the switches the review named', () => {
  it('a lock written True, 1, yes or on is on', () => {
    for (const word of ['True', 'TRUE', '1', 'yes', 'on', ' true ']) {
      expect(load('AIMEAT_SSO_CONNECTIONS_LOCKED', word).config.ssoConnectionsLocked, word).toBe(true);
    }
  });
  it('an automatic approval written False, 0, no or off is off', () => {
    for (const word of ['False', 'FALSE', '0', 'no', 'Off']) {
      expect(load('AIMEAT_SAME_OWNER_AUTO_APPROVE', word).config.sameOwnerAutoApprove, word).toBe(false);
    }
  });
});

describe('every switch of the schema', () => {
  it.each(switches.map(f => [f.envVar, f] as const))('%s: a clear spelling reads as true or false, an empty one as the default', (variable, field) => {
    const read = (value: string | undefined): unknown => readConfigField(load(variable, value).config, field);
    const on = read('true');
    const off = read('false');
    expect(read('1'), '1').toEqual(on);
    expect(read('Yes'), 'Yes').toEqual(on);
    expect(read('0'), '0').toEqual(off);
    expect(read('OFF'), 'OFF').toEqual(off);
    expect(read(''), 'empty').toEqual(read(undefined));
  });

  it.each(switches.map(f => [f.envVar, f] as const))('%s: any other text runs the default, says so and is returned', (variable, field) => {
    const fallback = readConfigField(load(variable, undefined).config, field);
    warn.mockClear();
    const loaded = load(variable, 'maybe');
    expect(readConfigField(loaded.config, field)).toEqual(fallback);
    expect(loaded.settingFallbacks).toMatchObject([{ variable, value: 'maybe', takes: 'takes true or false', dotPath: field.dotPath }]);
    expect((warn.mock.calls as unknown[][]).map(c => String(c[0])).filter(l => l.includes(`${variable}="maybe"`))).toHaveLength(1);
  });
});

describe('usage: what stays', () => {
  it('true and false are no problem on any switch, a removed form\'s value included', () => {
    for (const field of switches) for (const word of ['true', 'false']) {
      expect(load(field.envVar, word).settingFallbacks, `${field.envVar}=${word}`).toEqual([]);
    }
  });
  it('a stored or imported true and false read as before, and another text is no value', () => {
    const field = CONFIG_FIELDS.find(f => f.key === 'ssoConnectionsLocked')!;
    expect(['true', 'false', 'True', '1', '0', 'maybe', ''].map(raw => parseConfigValue(field, raw)))
      .toEqual([true, false, true, true, false, null, null]);
  });
  it('no switch takes a value that is neither on nor off from Consul', () => {
    const config = load('AIMEAT_SSO_CONNECTIONS_LOCKED', undefined).config as AimeatConfig;
    const paths = switches.filter(f => !f.immutable).map(f => f.dotPath);
    const r = applyConsulValues(config, Object.fromEntries(paths.map(p => [p, 'maybe'])), { running: true });
    expect(r.skipped.sort()).toEqual(paths.sort());
  });
});

describe('where the operator reads it', () => {
  it('the Security page lists the switch until a start with a clear value', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const bad = load('AIMEAT_SSO_CONNECTIONS_LOCKED', 'maybe');
    await settleSettingIncidentsAtStart(storage, bad.config, bad.settingFallbacks);
    const list = async () => (await listSecurityIncidents(storage, bad.config)).items.map(i => [i.setting?.variable, i.status]);
    expect(await list()).toEqual([['AIMEAT_SSO_CONNECTIONS_LOCKED', 'open']]);
    await settleSettingIncidentsAtStart(storage, bad.config, load('AIMEAT_SSO_CONNECTIONS_LOCKED', '1').settingFallbacks);
    expect(await list()).toEqual([['AIMEAT_SSO_CONNECTIONS_LOCKED', 'resolved']]);
  });
  it('aimeat validate says how a clear spelling is read, and names a text it cannot read', () => {
    process.env.AIMEAT_SSO_CONNECTIONS_LOCKED = '1';
    process.env.AIMEAT_SAME_OWNER_AUTO_APPROVE = 'maybe';
    const results = validateEnv();
    const lock = results.filter(r => r.variable === 'AIMEAT_SSO_CONNECTIONS_LOCKED');
    expect(lock.map(r => r.level)).toEqual(['warning']);
    expect(lock[0].message).toContain('"1" is read as "true"');
    expect(lock[0].message).not.toContain('case or spaces');
    expect(results.filter(r => r.variable === 'AIMEAT_SAME_OWNER_AUTO_APPROVE').map(r => r.level)).toEqual(['error']);
  });
});
