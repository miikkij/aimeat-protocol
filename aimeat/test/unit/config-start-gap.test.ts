/**
 * @file test/unit/config-start-gap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A setting and a hook another process saves while this one starts, after the stored rows were
 *   read and before the event bus listens: this process takes them (services/bus-relay.ts startBusRelay).
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-start-gap.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { applyConfigOverrides } from '../../src/config/overrides.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { setHookWhenMissing, whenMissingOf } from '../../src/services/hooks/when-missing.js';
import { startNodeBusRelay } from '../../src/server-bootstrap/bus-relay-start.js';
import { stopBusRelays } from '../../src/services/bus-relay.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { ownNodeDb } from '../helpers/own-node-db.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('config-start-gap');

/** This file's own database: the settings are rows every file of a shared one would write. */
let ownUrl: string | undefined;
const pgUrl = async (): Promise<string> => ownUrl ??= (await ownNodeDb('cfg-start-gap', { backend: 'postgres-kysely' })).dbUrl as string;

const HOOK = 'pre_owner_registration';
const KEYS = ['registration.mode', `hooks.${HOOK}.when_missing`];
const backends = [['sqlite'], ...(process.env.DATABASE_URL ? [['postgres-kysely']] : [])] as string[][];

describe.each(backends)('a node of several processes on %s', provider => {
  let dir: string;
  let raw: Storage;
  let storage: Storage;
  const clean = async () => { for (const k of KEYS) await raw.deleteConfigValue(k); };
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'aimeat-start-gap-'));
    raw = provider === 'sqlite' ? new SqliteStorage(join(dir, 'node.db')) as unknown as Storage
      : await createStorage({ provider: 'postgres-kysely', dbUrl: await pgUrl() });
    await clean();
    // SQLite has no wire, so it gets one that carries nothing; PostgreSQL runs its own.
    storage = provider !== 'sqlite' ? raw : new Proxy(raw, { get: (t, k) => {
      if (k === 'busWire') return () => ({ send: async () => {}, listen: async () => {}, close: async () => {} });
      const v = Reflect.get(t, k) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } });
  });
  afterEach(async () => { await stopBusRelays(); await clean(); await (raw as unknown as { close?: () => Promise<void> }).close?.(); rmSync(dir, { recursive: true, force: true }); });

  const node = (): AimeatConfig => ({ ...loadConfig().config, nodeId: 'gap-node', nodeProcesses: 'multiple', registrationMode: 'open' });

  it.each([['before the start reads the rows (control)', true], ['after the start read the rows, before it listens', false]])('takes what is saved there %s', async (_n, first) => {
    const here = node();
    const there = node();
    const save = async () => {
      const r = await applyConfigChanges({ config: there, storage, caller: { roles: ['owner', 'operator'] } as never }, [{ path: 'registration.mode', value: 'invite' }]);
      expect(r.applied).toHaveLength(1);
      await setHookWhenMissing(there, storage, HOOK, 'refuse');
    };
    if (first) await save();
    // server-bootstrap/config-init.ts
    await applyConfigOverrides(here, storage, new ConfigProvenance());
    if (!first) await save();
    // server-bootstrap/service-init.ts, at its end
    const none = { refresh: async () => {} } as never;
    await startNodeBusRelay({ storage, config: here, peers: new Map(), maintenance: none });
    await new Promise(r => setTimeout(r, 200));
    expect.soft(here.registrationMode).toBe('invite');
    if (!first) expect.soft(whenMissingOf(here, HOOK)).toBe('refuse');
  });
});
