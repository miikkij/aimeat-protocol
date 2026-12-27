/**
 * @file test/unit/rate-limit-follow-global.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The eight limits whose description says "default: global" follow rate_limits.global while
 *   the node runs, on every path a setting arrives by: a save, the stored rows at start, a save made by
 *   another process of the node, Consul at start and on the watch. One that somebody set (environment,
 *   file, Consul, a stored value) or that the host sealed keeps its own value, and a reset of one
 *   returns it to following. The limits with a number of their own never move with the global one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/rate-limit-follow-global.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 50.2; Jouni, 2026-12-24).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, applyConfigOverrides, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { ALL_CONFIG_MAP } from '../../src/services/config/schema.js';
import { RATE_LIMIT_CONFIG_FIELDS } from '../../src/services/config/internal/schema-rate-limits.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { FOLLOWS_GLOBAL, RATE_LIMIT_KEYS, syncRateLimitTiers } from '../../src/services/config/rate-limit-sync.js';
import { applyConfigChanges, resetConfigValue } from '../../src/services/config/apply.js';
import { createStoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { applyConsulValues } from '../../src/services/config/consul-config.js';
import { applyWatchedConsulValues } from '../../src/services/config/consul-watch.js';

/** A node with every limit unset (300), and its registry of where each setting came from. */
function node(): { config: AimeatConfig; provenance: ConfigProvenance } {
  const config = structuredClone(loadConfig({ checkSettings: false }).config);
  const fields = config as unknown as Record<string, unknown>;
  for (const { key, tier } of RATE_LIMIT_KEYS) {
    fields[key] = 300;
    (config.rateLimits as unknown as Record<string, { max: number }>)[tier].max = 300;
  }
  config.sealedConfigKeys = [];
  const provenance = new ConfigProvenance();
  provenance.initDefaults(Object.keys(ALL_CONFIG_MAP));
  bindConfigProvenance(config, provenance);
  return { config, provenance };
}
const followers = (config: AimeatConfig): number[] => FOLLOWS_GLOBAL.map(f => (config as unknown as Record<string, number>)[f.key]);
const all = (n: number): number[] => FOLLOWS_GLOBAL.map(() => n);

let storage: Storage;
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-follow-')); storage = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage; });
afterEach(async () => { await (storage as unknown as { close(): Promise<void> | void }).close(); rmSync(dir, { recursive: true, force: true }); });

describe('the limits that say "default: global"', () => {
  it('are exactly the rows whose description says so', () => {
    expect(FOLLOWS_GLOBAL.map(f => f.dotPath).sort())
      .toEqual(RATE_LIMIT_CONFIG_FIELDS.filter(f => f.description.includes('default: global')).map(f => f.dotPath).sort());
    for (const f of FOLLOWS_GLOBAL) expect(ALL_CONFIG_MAP[f.dotPath].key).toBe(f.key);
  });

  it('follow a saved global limit at once, the running limiter tier included; the other limits stay', async () => {
    const { config, provenance } = node();
    const r = await applyConfigChanges({ config, storage, provenance }, [{ path: 'rate_limits.global', value: 40 }]);
    expect(r.errors).toEqual([]);
    expect(followers(config)).toEqual(all(40));
    expect(config.rateLimits.owners.max).toBe(40);
    expect(config.rateLimits.authChallenge.max).toBe(40);
    expect([config.rlAuth, config.rlMemory, config.rlBoards]).toEqual([300, 300, 300]);
  });

  it('one set in the environment, in Consul or with a saved value keeps its own', async () => {
    const { config, provenance } = node();
    config.rlOwners = 7; provenance.markEnv(['rate_limits.owners']);
    config.rlGhii = 8; provenance.markConsul(['rate_limits.ghii']);
    await applyConfigChanges({ config, storage, provenance },
      [{ path: 'rate_limits.global', value: 40 }, { path: 'rate_limits.flags', value: 9 }]);
    expect([config.rlOwners, config.rlGhii, config.rlFlags, config.rlAppeals]).toEqual([7, 8, 9, 40]);
    await applyConfigChanges({ config, storage, provenance }, [{ path: 'rate_limits.global', value: 50 }]);
    expect([config.rlOwners, config.rlGhii, config.rlFlags, config.rlAppeals]).toEqual([7, 8, 9, 50]);
  });

  it('a stored global limit is followed at the next start too, and a stored limit of its own stands', async () => {
    await storage.setConfigValue('rate_limits.global', '60');
    await storage.setConfigValue('rate_limits.catalogue', '11');
    const { config, provenance } = node();
    await applyConfigOverrides(config, storage, provenance);
    expect([config.rlCatalogue, config.rlFederation, config.rateLimits.federation.max]).toEqual([11, 60, 60]);
  });

  it('another process of the node follows the saved global limit, and a limit reset there', async () => {
    const { config, provenance } = node();
    const reload = createStoredConfigReload(config, storage);
    await reload.prime();
    await storage.setConfigValue('rate_limits.global', '70');
    await storage.setConfigValue('rate_limits.owners', '5');
    await reload.reload();
    expect([config.rlOwners, config.rlGhii]).toEqual([5, 70]);
    await storage.deleteConfigValue('rate_limits.owners');
    await reload.reload();
    expect([config.rlOwners, config.rateLimits.owners.max, provenance.getSource('rate_limits.owners')]).toEqual([70, 70, 'default']);
  });

  it('Consul at start and on the watch: the global limit is followed, a limit Consul gives is kept', async () => {
    const { config, provenance } = node();
    applyConsulValues(config, { 'rate_limits.global': '80', 'rate_limits.owners': '6' });
    expect([config.rlOwners, config.rlGhii]).toEqual([6, 80]);
    await applyWatchedConsulValues({ config, storage, provenance }, { 'rate_limits.global': '90', 'rate_limits.owners': '6' });
    expect([config.rlOwners, config.rlGhii]).toEqual([6, 90]);
  });

  it('a reset returns the limit to following at once; one the environment or Consul gives does not follow', async () => {
    const { config, provenance } = node();
    provenance.markConsul(['rate_limits.ghii']);
    const deps = { config, storage, provenance };
    await applyConfigChanges(deps, [{ path: 'rate_limits.owners', value: 5 }, { path: 'rate_limits.ghii', value: 5 }, { path: 'rate_limits.global', value: 40 }]);
    for (const path of ['rate_limits.owners', 'rate_limits.ghii']) {
      expect(await resetConfigValue({ config, storage }, path)).toEqual({ ok: true });
      provenance.revertToBelow(path, false);
      syncRateLimitTiers(config);
    }
    expect([config.rlOwners, config.rateLimits.owners.max, provenance.awaitsRestart('rate_limits.owners')]).toEqual([40, 40, false]);
    expect([config.rlGhii, provenance.getSource('rate_limits.ghii'), provenance.awaitsRestart('rate_limits.ghii')]).toEqual([5, 'consul', true]);
    await applyConfigChanges(deps, [{ path: 'rate_limits.global', value: 45 }]);
    expect([config.rlOwners, config.rlGhii]).toEqual([45, 5]);
  });

  it('a limit the host sealed holds what the start decided', async () => {
    const { config, provenance } = node();
    config.sealedConfigKeys = ['rate_limits.owners'];
    await applyConfigChanges({ config, storage, provenance }, [{ path: 'rate_limits.global', value: 40 }]);
    expect([config.rlOwners, config.rlGhii]).toEqual([300, 40]);
  });

  it('an empty variable in the environment is a limit nobody set', () => {
    const before = process.env.AIMEAT_RL_OWNERS;
    process.env.AIMEAT_RL_OWNERS = '';
    try {
      expect(loadConfig().envKeys).not.toContain('rate_limits.owners');
      process.env.AIMEAT_RL_OWNERS = '12';
      expect(loadConfig().envKeys).toContain('rate_limits.owners');
    } finally { if (before === undefined) delete process.env.AIMEAT_RL_OWNERS; else process.env.AIMEAT_RL_OWNERS = before; }
  });
});
