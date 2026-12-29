/**
 * @file test/unit/account-restore-tables.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The restore of one account knows every table an account has rows in. A new table is restored
 *   (ACCOUNT_TABLES) or left out with its reason (LEFT_OUT), never forgotten. The columns the lists name are
 *   there on both databases, and a write for an account that is gone, or for an agent that is removed, adds
 *   nothing.
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { ACCOUNT_TABLES, LEFT_OUT, tableOf } from '../../src/storage/backup/account-tables.js';
import { openAccountRows, type AccountRows } from '../../src/storage/backup/account-present.js';
import { CASCADE_TABLES_IN_EXPORT } from '../../src/services/owner-export/erasure-map.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('account-restore-tables');

describe('the tables of an account', () => {
  it('are each restored or left out with a reason', () => {
    const restored = new Set(ACCOUNT_TABLES.map(t => t.names[1]));
    const cascade = Object.keys(CASCADE_TABLES_IN_EXPORT);
    expect(cascade.filter(t => !restored.has(t) && !LEFT_OUT[t]), 'name each of these in ACCOUNT_TABLES or LEFT_OUT (src/storage/backup/account-tables.ts)').toEqual([]);
    expect(Object.keys(LEFT_OUT).filter(t => restored.has(t)), 'a table is in one of the two lists').toEqual([]);
  });
});

const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const dir = mkdtempSync(join(tmpdir(), 'aimeat-account-rows-'));
const open = new Map<string, { storage: Storage & { close(): void | Promise<void> }; rows: AccountRows }>();

beforeAll(async () => {
  for (const name of names) {
    const sqlitePath = join(dir, 'unit.db');
    const provider = name === 'sqlite' ? 'sqlite' as const : 'postgres-kysely' as const;
    const storage = await createStorage({ provider, sqlitePath, dbUrl: process.env.DATABASE_URL }) as Storage & { close(): void | Promise<void> };
    open.set(name, { storage, rows: await openAccountRows({ storageProvider: provider, sqlitePath, dbUrl: process.env.DATABASE_URL ?? null }) });
  }
}, 60_000);
afterAll(async () => {
  for (const { storage, rows } of open.values()) { await rows.close(); await storage.close(); }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe.each(names)('%s rows of one account', (name) => {
  it('has every column the list names', async () => {
    const { rows } = open.get(name)!;
    for (const t of ACCOUNT_TABLES) {
      const has = await rows.columns(t);
      const named = [...t.key[rows.side], ...t.unit, ...t.content, ...t.mine.map(([c]) => c), ...(t.empty ?? []), ...(t.bytes ? [t.bytes] : [])];
      expect(named.filter(c => !has.has(c)), t.names[rows.side]).toEqual([]);
    }
  });

  it('adds a row once, and none for an account that is gone or an agent that is not there', async () => {
    const { storage, rows } = open.get(name)!;
    const owner = `rows${randomUUID().slice(0, 8)}`;
    const ghii = `${owner}@unit-node`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: owner, publicKey: 'k', publicKeyThumbprint: owner, createdAt: at, roles: [] } as never);
    const made = await rows.made(owner);
    const cells = (holder: string) => ({ ownerGaii: holder, key: 'a.b', version: 3, value: '"kept"', recordedAt: at });
    const t = tableOf('history');
    const holder = { owner, made, identity: ghii };

    expect(await rows.add([{ t, cells: cells(ghii), bytes: null }], holder, 1)).toEqual([true]);
    expect(await rows.add([{ t, cells: cells(ghii), bytes: null }], holder, 0)).toEqual([false]);
    // A row that has to be new and is not: what was written with it is undone.
    expect(await rows.add([{ t, cells: { ...cells(ghii), key: 'c.d' }, bytes: null }, { t, cells: cells(ghii), bytes: null }], holder, 2)).toEqual([true, false]);
    expect(await storage.listMemoryHistory(ghii, 'c.d')).toEqual([]);
    // One that may be there already does not undo the others.
    expect(await rows.add([{ t, cells: { ...cells(ghii), key: 'c.d' }, bytes: null }, { t, cells: cells(ghii), bytes: null }], holder, 1)).toEqual([true, false]);
    expect((await storage.listMemoryHistory(ghii, 'c.d')).length).toBe(1);
    expect((await storage.listMemoryHistory(ghii, 'a.b')).map(v => [v.version, v.value])).toEqual([[3, 'kept']]);

    const agent = `helper#${ghii}`;
    expect(await rows.add([{ t, cells: cells(agent), bytes: null }], { ...holder, identity: agent }, 1)).toBeNull();
    expect(await rows.add([{ t, cells: { ...cells(ghii), version: 4 }, bytes: null }], { ...holder, made: '2020-01-01T00:00:00.000Z' }, 1)).toBeNull();
    await storage.deleteOwner(owner);
    expect(await rows.add([{ t, cells: { ...cells(ghii), version: 5 }, bytes: null }], holder, 1)).toBeNull();
    // The row of version 3 goes with the erasure's own list (services/owner-export/erasure-map.ts), not with this call.
    expect((await storage.listMemoryHistory(ghii, 'a.b')).map(v => v.version)).toEqual([3]);
    expect(await storage.listMemoryHistory(agent, 'a.b')).toEqual([]);
  });
});
