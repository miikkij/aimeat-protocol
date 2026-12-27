/**
 * @file test/unit/hook-moved-binding-reload.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hook binding the operator's decision on a held name moves to the full identity
 *   (services/account-name/held-account-names.ts), while this process reads the rows another process changed: the
 *   running node keeps the moved binding.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hook-moved-binding-reload.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { followActionsToFullIdentity, setHookActions } from '../../src/services/hooks/hooks-overview.js';
import { indexActionRefs } from '../../src/services/hooks/hooks.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';

const HOOK = 'pre_owner_registration';
const action = (id: string, providerGaii: string) => ({ id, providerGaii, displayName: id, webhookUrl: 'https://alpha.example/check' });
let dir: string;
let raw: Storage;
let published: ReturnType<typeof action>[];
let gate: Promise<void> | null;
let storage: Storage;
let here: AimeatConfig;
let there: AimeatConfig;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-moved-binding-'));
  raw = new SqliteStorage(join(dir, 'node.db')) as unknown as Storage;
  published = [action('check', 'alice'), action('second', 'bot#bob@node')];
  gate = null;
  storage = new Proxy(raw, { get: (t, k) => {
    if (k === 'listActions') return async () => published;
    if (k === 'getAllConfigValues') return async () => { const rows = await raw.getAllConfigValues(); await gate; return rows; };
    const v = Reflect.get(t, k) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } });
  here = loadConfig().config;
  there = loadConfig().config;
});
afterEach(async () => { await (raw as unknown as { close: () => Promise<void> }).close(); rmSync(dir, { recursive: true, force: true }); });

describe('a binding that follows its action to the full identity', () => {
  it('a binding moved here while the rows are read stays moved here, as it is stored', async () => {
    await setHookActions(there, storage, HOOK, ['check#alice']);
    const relay = createStoredConfigReload(here, storage);
    await relay.reload();
    expect(here.extensionHooks[HOOK]).toEqual(['check#alice']);
    // Another process binds one more action, and this one reads the rows on its event.
    await setHookActions(there, storage, HOOK, ['check#alice', 'second#bot#bob@node']);
    let open: () => void = () => {};
    gate = new Promise<void>(r => { open = r; });
    const reading = relay.reload();
    await new Promise(r => setTimeout(r, 20));
    // held-account-names.ts resolveHeldName, resolution holder: the rows move, then the bindings.
    published = [action('check', 'alice@node'), published[1]];
    const moving = followActionsToFullIdentity(here, storage, new Map([['alice', 'alice@node']]), indexActionRefs(published as never).byRef as never);
    await new Promise(r => setTimeout(r, 20));
    gate = null;
    open();
    await reading;
    expect((await moving).moved).toHaveLength(1);
    const stored = JSON.parse((await raw.getAllConfigValues())[`hooks.${HOOK}`]) as string[];
    expect(stored[0]).toBe('check#alice@node');
    expect(here.extensionHooks[HOOK]).toEqual(stored);
  });
});
