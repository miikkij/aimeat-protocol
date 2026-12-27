/**
 * @file test/unit/hook-binding-unreadable.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored hook binding the start cannot read, through the real start step on a real SQLite
 *   file. A blocking hook refuses until the operator binds or clears it, the Hooks page leads on it, and
 *   the node starts; a hook that is only told is left out. The bindings are taken from the one read of
 *   the stored settings the start makes, so no second read can fail and leave them out.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hook-binding-unreadable.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-fb53750a7a).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initializeConfig } from '../../src/server-bootstrap/config-init.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { executeHooks } from '../../src/services/hooks/hooks.js';
import { buildHooksOverview, setHookActions } from '../../src/services/hooks/hooks-overview.js';
import { createStoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { logger } from '../../src/utils/logger.js';

const REF = 'gone#bot#alice@node';
let dir: string;
let storage: Storage | null = null;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-hook-unreadable-')); });
afterEach(() => {
  vi.restoreAllMocks();
  (storage as unknown as { close(): void } | null)?.close();
  storage = null;
  rmSync(dir, { recursive: true, force: true });
});

/** A node that starts on a store with these hook rows. */
async function start(rows: Record<string, string>): Promise<{ config: AimeatConfig; storage: Storage }> {
  const file = join(dir, 'node.db');
  const seed = new SqliteStorage(file);
  for (const [k, v] of Object.entries(rows)) await seed.setConfigValue(k, v);
  seed.close();
  const { config } = loadConfig();
  Object.assign(config, { storageProvider: 'sqlite', sqlitePath: file, dbUrl: null, perfTrace: false });
  storage = (await initializeConfig(config)).storage;
  return { config, storage };
}
const judge = (n: { config: AimeatConfig; storage: Storage }) => executeHooks(n.config, n.storage, 'pre_owner_registration', { name: 'bob' });

describe('a stored hook binding the start cannot read', () => {
  it.each(['["mine#bot', '"mine"', '{"a":1}'])('makes the blocking hook refuse, and says so in the log: %s', async (raw) => {
    const errors = vi.spyOn(logger, 'error');
    const node = await start({ 'hooks.pre_owner_registration': raw });
    expect((await judge(node)).allowed).toBe(false);
    expect((errors.mock.calls as unknown[][]).some(([line, more]) => /hook binding/.test(String(line)) && JSON.stringify(more).includes('pre_owner_registration'))).toBe(true);
    expect((await buildHooksOverview(node.config, node.storage)).failing).toEqual(['pre_owner_registration']);
  });

  it('ends when the operator clears the hook', async () => {
    const node = await start({ 'hooks.pre_owner_registration': 'not json' });
    expect((await judge(node)).allowed).toBe(false);
    expect((await setHookActions(node.config, node.storage, 'pre_owner_registration', [])).ok).toBe(true);
    expect((await judge(node)).allowed).toBe(true);
    expect((await buildHooksOverview(node.config, node.storage)).failing).toEqual([]);
  });

  it('ends on this process when another process of the node clears the hook', async () => {
    const node = await start({ 'hooks.pre_owner_registration': 'not json' });
    const reload = createStoredConfigReload(node.config, node.storage);
    await node.storage.deleteConfigValue('hooks.pre_owner_registration');
    await reload.reload();
    expect((await judge(node)).allowed).toBe(true);
  });

  it('changes nothing for the other hooks: a told one lets the event through, an empty list binds nothing', async () => {
    const node = await start({ 'hooks.post_settlement': 'not json', 'hooks.pre_owner_registration': '[]' });
    expect((await executeHooks(node.config, node.storage, 'post_settlement', {})).allowed).toBe(true);
    expect((await judge(node)).allowed).toBe(true);
  });
});

describe('the stored hook bindings', () => {
  it('are taken from the read of the settings the start made, so a second read cannot lose them', async () => {
    const real = SqliteStorage.prototype.getAllConfigValues;
    let reads = 0;
    vi.spyOn(SqliteStorage.prototype, 'getAllConfigValues').mockImplementation(function (this: SqliteStorage) {
      if (++reads === 2) return Promise.reject(new Error('connection lost'));
      return real.call(this);
    });
    const node = await start({ 'hooks.pre_owner_registration': JSON.stringify([REF]) });
    expect(node.config.extensionHooks.pre_owner_registration).toEqual([REF]);
  });
});
