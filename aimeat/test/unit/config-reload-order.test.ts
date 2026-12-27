/**
 * @file test/unit/config-reload-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored settings on a node of several processes (services/hooks/settings-reload.ts and
 *   stored-rows.ts): a process that changed a hook or a setting itself takes the change another process
 *   saves after it, also when that brings back the row it read before its own, and a save and a reload of
 *   one process never overlap, so neither puts an older value back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-reload-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createStoredConfigReload, type StoredConfigReload } from '../../src/services/hooks/settings-reload.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { setHookActions } from '../../src/services/hooks/hooks-overview.js';
import { setHookWhenMissing, whenMissingOf } from '../../src/services/hooks/when-missing.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { createBusRelay } from '../../src/services/process/bus-relay.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('config-reload-order');

/** This file's own database: the settings are rows every file of a shared one would write. */
let ownUrl: string | undefined;
const pgUrl = async (): Promise<string> => ownUrl ??= (await ownNodeDb('cfg-reload-order', { backend: 'postgres-kysely' })).dbUrl as string;

const HOOK = 'pre_owner_registration';
const REF = 'check#bot#alice@node';
const REF2 = 'second#bot#alice@node';

const withAction = (s: Storage, over: Record<string, unknown> = {}): Storage => new Proxy(s, {
  get: (t, k) => {
    if (k === 'listActions') return async () => ['check', 'second'].map(id => ({ id, providerGaii: 'bot#alice@node', displayName: id, webhookUrl: 'https://alpha.example/check' }));
    if (typeof k === 'string' && k in over) return over[k];
    const v = Reflect.get(t, k) as unknown;
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  },
});

const backends = [['sqlite'], ...(process.env.DATABASE_URL ? [['postgres-kysely']] : [])] as string[][];

describe.each(backends)('two processes of one node on %s', provider => {
  let dir: string;
  let raw: Storage;
  let storage: Storage;
  let here: AimeatConfig;
  let there: AimeatConfig;
  let relayHere: StoredConfigReload;
  let relayThere: StoredConfigReload;
  const clean = async (): Promise<void> => {
    for (const k of [`hooks.${HOOK}`, `hooks.${HOOK}.when_missing`, 'email.confirmation_required']) await raw.deleteConfigValue(k);
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aimeat-reload-order-'));
    raw = provider === 'sqlite' ? new SqliteStorage(join(dir, 'node.db')) as unknown as Storage
      : await createStorage({ provider: 'postgres-kysely', dbUrl: await pgUrl() });
    await clean();
    storage = withAction(raw);
    here = loadConfig().config;
    there = loadConfig().config;
    relayHere = createStoredConfigReload(here, storage);
    relayThere = createStoredConfigReload(there, storage);
    await relayHere.prime();
    await relayThere.prime();
  });
  afterEach(async () => { await clean(); await (raw as unknown as { close?: () => Promise<void> }).close?.(); rmSync(dir, { recursive: true, force: true }); });

  it('a hook cleared here and bound again there is bound here', async () => {
    await setHookActions(there, storage, HOOK, [REF]);
    await relayHere.reload();
    expect(here.extensionHooks[HOOK]).toEqual([REF]);
    await setHookActions(here, storage, HOOK, []);
    await relayThere.reload();
    await setHookActions(there, storage, HOOK, [REF]);
    await relayHere.reload();
    await relayHere.reload();
    expect(await raw.getAllConfigValues()).toHaveProperty([`hooks.${HOOK}`], JSON.stringify([REF]));
    expect(here.extensionHooks[HOOK]).toEqual([REF]);
  });

  it('a hook bound to another action here and to the first one again there calls the first one here', async () => {
    await setHookActions(there, storage, HOOK, [REF]);
    await relayHere.reload();
    await setHookActions(here, storage, HOOK, [REF2]);
    await relayThere.reload();
    await setHookActions(there, storage, HOOK, [REF]);
    await relayHere.reload();
    expect(here.extensionHooks[HOOK]).toEqual([REF]);
  });

  it('the choice for a missing action: refuse there, pass here, refuse there', async () => {
    await setHookWhenMissing(there, storage, HOOK, 'refuse');
    await relayHere.reload();
    await setHookWhenMissing(here, storage, HOOK, 'pass');
    await relayThere.reload();
    await setHookWhenMissing(there, storage, HOOK, 'refuse');
    await relayHere.reload();
    expect(whenMissingOf(here, HOOK)).toBe('refuse');
  });

  it('a setting: off there, on here, off there', async () => {
    const save = async (config: AimeatConfig, value: boolean): Promise<void> => {
      const r = await applyConfigChanges({ config, storage } as never, [{ path: 'email.confirmation_required', value }]);
      expect(r.applied).toHaveLength(1);
    };
    await save(there, false);
    await relayHere.reload();
    await save(here, true);
    await relayThere.reload();
    await save(there, false);
    await relayHere.reload();
    const { MUTABLE_CONFIG_MAP, readConfigField } = await import('../../src/services/config/schema.js');
    expect(readConfigField(here, MUTABLE_CONFIG_MAP['email.confirmation_required'])).toBe(false);
  });

  it('the choice for a missing action saved here while the rows are read stays', async () => {
    await setHookWhenMissing(there, storage, HOOK, 'pass');
    let open: () => void = () => {};
    let gate: Promise<void> | null = new Promise<void>(r => { open = r; });
    const slow = withAction(raw, { getAllConfigValues: async () => { const rows = await raw.getAllConfigValues(); await gate; return rows; } });
    const relay = createStoredConfigReload(here, slow);
    const reading = relay.reload();
    await new Promise(r => setTimeout(r, 50));
    const saving = setHookWhenMissing(here, storage, HOOK, 'refuse');
    await new Promise(r => setTimeout(r, 50));
    gate = null;
    open();
    await Promise.all([reading, saving]);
    expect((await raw.getAllConfigValues())[`hooks.${HOOK}.when_missing`]).toBe('refuse');
    expect(whenMissingOf(here, HOOK)).toBe('refuse');
  });

  it.each([['bound', [REF], []], ['cleared', [], [REF]]])('%s here, changed there before the answer to the write is here', async (_n, mine, theirs) => {
    if (mine.length === 0) { await setHookActions(there, storage, HOOK, [REF2]); await relayHere.reload(); }
    let open: () => void = () => {};
    const gate = new Promise<void>(r => { open = r; });
    const late = withAction(raw, {
      setConfigValue: async (k: string, v: string) => { await raw.setConfigValue(k, v); await gate; },
      deleteConfigValue: async (k: string) => { await raw.deleteConfigValue(k); await gate; },
    });
    const writing = setHookActions(here, late, HOOK, mine);
    await new Promise(r => setTimeout(r, 50));
    await setHookActions(there, storage, HOOK, theirs);
    const reading = relayHere.reload();
    await new Promise(r => setTimeout(r, 50));
    open();
    await Promise.all([writing, reading]);
    expect(here.extensionHooks[HOOK]).toEqual(theirs);
  });

  it('over the event bus itself: bound there, cleared here, bound there again', async () => {
    const make = (relay: StoredConfigReload, to: () => ReturnType<typeof createBusRelay>): ReturnType<typeof createBusRelay> => createBusRelay({
      nodeId: here.nodeId, reloads: [{ name: 'settings', domains: ['config'], run: async () => { await relay.reload(); } }],
      wire: { send: async (messages: string[]) => { for (const m of messages) to().receive(m); } },
    } as never);
    const busHere: ReturnType<typeof createBusRelay> = make(relayHere, () => busThere);
    const busThere: ReturnType<typeof createBusRelay> = make(relayThere, () => busHere);
    const told = async (from: ReturnType<typeof createBusRelay>): Promise<void> => {
      from.publish('change', { nodeId: here.nodeId, domain: 'config', at: Date.now() } as never);
      await from.idle(); await busHere.idle(); await busThere.idle();
    };
    await setHookActions(there, storage, HOOK, [REF]); await told(busThere);
    expect(here.extensionHooks[HOOK]).toEqual([REF]);
    await setHookActions(here, storage, HOOK, []); await told(busHere);
    expect(there.extensionHooks[HOOK]).toEqual([]);
    await setHookActions(there, storage, HOOK, [REF]); await told(busThere);
    expect({ here: here.extensionHooks[HOOK], there: there.extensionHooks[HOOK] }).toEqual({ here: [REF], there: [REF] });
  });

  it.skipIf(provider === 'sqlite')('nothing held back: refuse saved here beside the read of a pass saved there, 60 rounds', async () => {
    let lost = 0;
    for (let i = 0; i < 60; i++) {
      const config = loadConfig().config;
      await raw.deleteConfigValue(`hooks.${HOOK}.when_missing`);
      const relay = createStoredConfigReload(config, storage);
      await relay.prime();
      await setHookWhenMissing(there, storage, HOOK, 'pass');
      const saving = setHookWhenMissing(config, storage, HOOK, 'refuse');
      if (i % 2) await new Promise(r => setImmediate(r));
      await Promise.all([relay.reload(), saving]);
      if (whenMissingOf(config, HOOK) !== 'refuse') lost++;
    }
    expect(lost).toBe(0);
  });

  it('a save that fails leaves the next reload and the next save working', async () => {
    const away = withAction(raw, { setConfigValue: async () => { throw new Error('the store is away'); } });
    await expect(setHookActions(here, away, HOOK, [REF])).rejects.toThrow('the store is away');
    await setHookActions(there, storage, HOOK, [REF2]);
    await relayHere.reload();
    expect(here.extensionHooks[HOOK]).toEqual([REF2]);
    await setHookActions(here, storage, HOOK, [REF]);
    expect(here.extensionHooks[HOOK]).toEqual([REF]);
  });
});
