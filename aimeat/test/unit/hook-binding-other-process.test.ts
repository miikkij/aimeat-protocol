/**
 * @file test/unit/hook-binding-other-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hook binding saved on one process of a node reaches the node's other processes, in
 *   both directions: bound, and cleared again. Two running configs share one store, and the second
 *   reads it as services/process/bus-relay.ts makes it do on the first one's `config` event. A save that fails
 *   changes neither process.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hook-binding-other-process.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStoredConfigReload, type StoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { setHookActions } from '../../src/services/hooks/hooks-overview.js';
import { setHookWhenMissing, whenMissingOf } from '../../src/services/hooks/when-missing.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const HOOK = 'pre_owner_registration';
const REF = 'check#bot#alice@node';
let dir: string;
let file: SqliteStorage;
let storage: Storage;
let here: AimeatConfig;
let there: AimeatConfig;
let other: StoredConfigReload;

/** The store with one published action to bind. */
const withAction = (s: Storage): Storage => new Proxy(s, {
  get: (t, k) => (k === 'listActions'
    ? async () => [{ id: 'check', providerGaii: 'bot#alice@node', displayName: 'Check', webhookUrl: 'https://alpha.example/check' }]
    : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, k)),
});

beforeEach(async () => {
  // A file: the in-memory store keeps no settings.
  dir = mkdtempSync(join(tmpdir(), 'aimeat-hooks-'));
  file = new SqliteStorage(join(dir, 'node.db'));
  storage = withAction(file as unknown as Storage);
  here = loadConfig().config;
  there = loadConfig().config;
  other = createStoredConfigReload(there, storage);
  await other.prime();
});

afterEach(async () => { await file.close(); rmSync(dir, { recursive: true, force: true }); });

describe('a hook binding on a node of several processes', () => {
  it('is bound on the other process, and cleared there when it is cleared here', async () => {
    await setHookActions(here, storage, HOOK, [REF]);
    await other.reload();
    expect(there.extensionHooks[HOOK]).toEqual([REF]);

    await setHookActions(here, storage, HOOK, []);
    expect(await other.reload()).toEqual([`hooks.${HOOK}`]);
    expect(there.extensionHooks[HOOK]).toEqual([]);
    expect(await other.reload()).toEqual([]);
  });

  it('that this process made is cleared here when another process clears it', async () => {
    await setHookActions(there, storage, HOOK, [REF]);
    await setHookActions(here, storage, HOOK, []);
    await other.reload();
    expect(there.extensionHooks[HOOK]).toEqual([]);
  });

  it('keeps the bindings nobody cleared, and the choice for a missing action follows too', async () => {
    await setHookActions(here, storage, HOOK, [REF]);
    await setHookActions(here, storage, 'post_settlement', [REF]);
    await setHookWhenMissing(here, storage, HOOK, 'refuse');
    await other.reload();
    await setHookActions(here, storage, 'post_settlement', []);
    await other.reload();
    expect([there.extensionHooks[HOOK], there.extensionHooks.post_settlement, whenMissingOf(there, HOOK)]).toEqual([[REF], [], 'refuse']);
  });

  it.each([['bound', [], [REF]], ['cleared', [REF], []]])('that is %s here while the rows are read keeps what was saved here', async (_name, first, then) => {
    await setHookActions(there, storage, HOOK, first);
    await other.prime();
    // The rows are read now, and the answer arrives later, as over a database connection.
    let open: () => void = () => {};
    let gate: Promise<void> | null = new Promise<void>(r => { open = r; });
    const slow = new Proxy(storage, {
      get: (t, k) => (k === 'getAllConfigValues' ? async () => { const rows = await t.getAllConfigValues(); await gate; return rows; } : Reflect.get(t, k)),
    });
    const reload = createStoredConfigReload(there, slow);
    const reading = reload.reload();
    await new Promise(r => setImmediate(r));
    const saving = setHookActions(there, storage, HOOK, then);
    await new Promise(r => setImmediate(r));
    gate = null;
    open();
    await Promise.all([reading, saving]);
    expect(there.extensionHooks[HOOK]).toEqual(then);
    await reload.reload();
    expect(there.extensionHooks[HOOK]).toEqual(then);
  });

  it('is unchanged when the store does not take the write', async () => {
    await setHookActions(here, storage, HOOK, [REF]);
    const away = new Proxy(storage, {
      get: (t, k) => (k === 'setConfigValue' || k === 'deleteConfigValue' ? async () => { throw new Error('the store is away'); } : Reflect.get(t, k)),
    });
    await expect(setHookActions(here, away, HOOK, [])).rejects.toThrow('the store is away');
    await expect(setHookWhenMissing(here, away, HOOK, 'refuse')).rejects.toThrow('the store is away');
    expect([here.extensionHooks[HOOK], whenMissingOf(here, HOOK)]).toEqual([[REF], 'pass']);
  });
});
