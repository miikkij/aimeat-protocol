/**
 * @file test/unit/settings-out-of-range.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A value from Consul or from a stored row that lies outside its row's range is used as it
 *   is, and the Security overview lists it with its value, the range and where it came from. A value the
 *   environment gave, a value inside its range and a secret setting are not listed. Only a value outside
 *   a limit makes the overview's zone `watch`.
 * @usage cd aimeat && pnpm exec vitest run test/unit/settings-out-of-range.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 45.3; Jouni, 2026-12-24).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, applyConfigOverrides, type AimeatConfig } from '../../src/config.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { ALL_CONFIG_MAP, CONFIG_FIELDS } from '../../src/services/config/schema.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { isSecretField } from '../../src/services/config/sealing.js';
import { settingsOutOfRange } from '../../src/services/config/out-of-range.js';
import { applyConsulValues } from '../../src/services/config/consul-config.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { buildSecurityOverview } from '../../src/services/security/security-overview.js';

function node(): { config: AimeatConfig; provenance: ConfigProvenance } {
  const config = structuredClone(loadConfig({ checkSettings: false }).config);
  config.sealedConfigKeys = [];
  config.authLogPath = '';
  const provenance = new ConfigProvenance();
  provenance.initDefaults(Object.keys(ALL_CONFIG_MAP));
  bindConfigProvenance(config, provenance);
  return { config, provenance };
}

let storage: Storage;
let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-range-')); storage = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage; });
afterEach(async () => { await (storage as unknown as { close(): Promise<void> | void }).close(); rmSync(dir, { recursive: true, force: true }); });

describe('a setting in use outside its range', () => {
  it('from an older stored row: it is used, and the overview shows it and asks for attention', async () => {
    await storage.setConfigValue('moderation.auto_hide_threshold', '5000');
    const { config, provenance } = node();
    await applyConfigOverrides(config, storage, provenance);
    expect(config.autoHideThreshold).toBe(5000);
    const now = (await buildSecurityOverview(config, storage)).now;
    expect(now.settings_out_of_range).toEqual({
      zone: 'watch',
      items: [{ path: 'moderation.auto_hide_threshold', value: 5000, range: ALL_CONFIG_MAP['moderation.auto_hide_threshold'].range, range_kind: 'limit', source: 'database' }],
    });
    expect(now.status).toBe('watch');
  });

  it('from Consul: used and listed; a value over a recommended range is listed and asks for nothing', async () => {
    const { config } = node();
    applyConsulValues(config, { 'federation.max_relay_hops': '900' });
    expect(config.maxRelayHops).toBe(900);
    expect(settingsOutOfRange(config)).toMatchObject([{ path: 'federation.max_relay_hops', value: 900, range_kind: 'limit', source: 'consul' }]);

    const second = node();
    applyConsulValues(second.config, { 'rate_limits.global': '20000' });
    expect(second.config.rlGlobal).toBe(20000);
    const now = (await buildSecurityOverview(second.config, storage)).now;
    expect(now.settings_out_of_range).toEqual({ zone: 'healthy', items: [{ path: 'rate_limits.global', value: 20000, range: '1-10000', range_kind: 'recommended', source: 'consul' }] });
  });

  it('a value inside the range, and one the environment gave, are not listed', () => {
    const { config, provenance } = node();
    applyConsulValues(config, { 'federation.max_relay_hops': '2' });
    config.autoHideThreshold = 5000;
    provenance.markEnv(['moderation.auto_hide_threshold']);
    expect(settingsOutOfRange(config)).toEqual([]);
  });

  it('leaves the list when a value inside the range is saved', async () => {
    await storage.setConfigValue('moderation.auto_hide_threshold', '5000');
    const { config, provenance } = node();
    await applyConfigOverrides(config, storage, provenance);
    const r = await applyConfigChanges({ config, storage, provenance }, [{ path: 'moderation.auto_hide_threshold', value: 4 }]);
    expect(r.errors).toEqual([]);
    expect(settingsOutOfRange(config)).toEqual([]);
  });

  it('never lists a secret setting, whatever its row says', () => {
    const { config, provenance } = node();
    const secret = CONFIG_FIELDS.find(f => isSecretField(f))!;
    const before = { type: secret.type, range: secret.range };
    try {
      Object.assign(secret, { type: 'number', range: '1-2' });
      (config as unknown as Record<string, unknown>)[secret.key] = 987654;
      provenance.markDatabase([secret.dotPath]);
      expect(settingsOutOfRange(config)).toEqual([]);
    } finally { Object.assign(secret, before); }
  });
});
