/**
 * @file test/unit/config-rows-told.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What this process and the node's other processes are told of the stored setting rows: a first
 *   reload applies only what changed since the start, and a request of which only a part was saved still sends
 *   the event the others read the rows on.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { adminMaintenanceRouter } from '../../src/routes/admin/maintenance.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { applyConfigOverrides } from '../../src/config/overrides.js';
import { ConfigProvenance, bindConfigProvenance } from '../../src/services/config/provenance.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { createStoredConfigReload } from '../../src/services/config/reload.js';
import { sealPlaintextConfigSecrets } from '../../src/services/config/at-rest-rows.js';
import { settleRefreshCookieWindowAtStart } from '../../src/services/owner/session.js';
import { ThemeService } from '../../src/services/themes/service.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'turn-node';
const person = { sub: `alice@${NODE}`, owner: 'alice', roles: ['owner', 'operator'] } as never;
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
describe('the start', () => {
  it('a first start, then the first reload with no row changed', async () => {
    const config = node({ refreshCookieLegacyUntil: '' } as never);
    const provenance = new ConfigProvenance(); bindConfigProvenance(config, provenance);
    await applyConfigOverrides(config, raw, provenance);
    await settleRefreshCookieWindowAtStart(config, raw);
    expect(await createStoredConfigReload(config, raw).reload()).toEqual([]);
  });

  for (const plain of [false, true]) {
    it(`a secret saved elsewhere during the start (${plain ? 'plain text' : 'control: encrypted'})`, async () => {
      const key = 'a'.repeat(64);
      const config = node({ encryptionKey: key, turnSecret: '' } as never);
      const there = node({ encryptionKey: plain ? '' : key } as never);
      await raw.setConfigValue('realtime.turn_secret', 'old-secret');
      await applyConfigOverrides(config, raw, new ConfigProvenance());
      expect((config as never as Record<string, string>).turnSecret).toBe('old-secret');
      const r = await applyConfigChanges({ config: there, storage: raw, caller: person }, [{ path: 'realtime.turn_secret', value: 'new-secret' }]);
      expect(r.applied).toHaveLength(1);
      await sealPlaintextConfigSecrets(raw, config as never);
      await createStoredConfigReload(config, raw).reload();
      expect((config as never as Record<string, string>).turnSecret).toBe('new-secret');
    });
  }
});

describe('the event after a save', () => {
  const heard = async (fn: () => Promise<unknown>): Promise<number> => {
    let n = 0; const on = (e: ChangeEvent) => { if (e.domain === 'config') n++; };
    onChangeEvent(on);
    try { await fn().catch(() => {}); await tick(); } finally { offChangeEvent(on); }
    return n;
  };
  for (const fails of [false, true]) {
    it(`theme policy, the last row ${fails ? 'fails' : 'is saved (control)'}`, async () => {
      const config = node({ themesPersonalChoice: true } as never);
      const storage = withMethod('setConfigValue', async (p: string, v: string) => { if (fails && p === 'themes.default') throw new Error('down'); await raw.setConfigValue(p, v); });
      const n = await heard(() => new ThemeService(config, storage).setPolicy({ personalChoice: false }, person));
      expect(config.themesPersonalChoice).toBe(false);
      expect(n).toBeGreaterThan(0);
    });
  }
});

let admin: AdminNode;
beforeAll(async () => { admin = await startAdminNode('hook-event', (config, storage) => [adminMaintenanceRouter(config, storage)]); }, 60_000);
afterAll(async () => { await admin.stop(); });

const HOOK = 'pre_board_post';
async function put(fails: boolean): Promise<{ status: number; events: number; stored: boolean; running: number }> {
  admin.config.extensionHooks[HOOK] = ['gate#bob@x'];
  await admin.storage.setConfigValue(`hooks.${HOOK}`, '["gate#bob@x"]');
  const real = admin.storage.setConfigValue;
  if (fails) (admin.storage as unknown as Record<string, unknown>).setConfigValue = async () => { throw new Error('down'); };
  let events = 0; const on = (e: ChangeEvent) => { if (e.domain === 'config') events++; };
  onChangeEvent(on);
  try {
    const r = await admin.call('PUT', `/v1/admin/hooks/${HOOK}`, admin.opToken, { actions: [], when_missing: 'refuse' });
    await new Promise(f => setTimeout(f, 30));
    return { status: r.status, events, stored: `hooks.${HOOK}` in await admin.storage.getAllConfigValues(), running: admin.config.extensionHooks[HOOK].length };
  } finally { offChangeEvent(on); if (fails) (admin.storage as unknown as Record<string, unknown>).setConfigValue = real; }
}

describe('PUT /v1/admin/hooks: the binding is cleared', () => {
  it('control: and the choice is saved', async () => { expect(await put(false)).toEqual({ status: 200, events: 1, stored: false, running: 0 }); });
  it('and the choice cannot be saved: the other processes are told of the cleared binding', async () => {
    const r = await put(true);
    expect({ stored: r.stored, running: r.running }).toEqual({ stored: false, running: 0 });
    expect(r.events).toBe(1);
  });
});
