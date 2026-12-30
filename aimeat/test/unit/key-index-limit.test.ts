/**
 * @file test/unit/key-index-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PostgreSQL refuses a key that does not fit its index (2704 bytes with the owner, counted
 *   after compression; measured on PostgreSQL 17). The three writers of a key a caller chooses answer
 *   that with a sentence about the key: a memory record, a stored file and an extension's own record. The
 *   storage here is SQLite, which has no such limit, with the refusal PostgreSQL gave in its place. Every
 *   other failure of the database stays a failure, and a key the database keeps is stored.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/key-index-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-16).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { GHIIRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { buildExtensionCtx } from '../../src/services/extension/internal/ctx.js';

const EXT = 'ext:garden';
let storage: SqliteStorage;
let config: AimeatConfig;
let alice = '';

/** The database's refusal, as node-postgres throws it. */
const refusal = (routine: string) => Object.assign(new Error('index row size 3128 exceeds btree version 4 maximum 2704 for index'), { code: '54000', routine });
/** Every write of a record or a file fails like this. */
function failingWith(err: Error): void {
  const fail = async (): Promise<never> => { throw err; };
  Object.assign(storage, { setMemory: fail, setMemoryIfVersion: fail, createMemoryIfAbsent: fail, createStorageFile: fail, replaceStorageFile: fail });
}
const deps = () => ({ storage: storage as unknown as Storage, config });
const writeRecord = (key: string) => writeMemoryRecord(deps(), { principal: alice, targetGaii: alice, roles: ['owner'], scopes: [] }, { key, value: { a: 1 }, visibility: 'private', pipeline: 'test' });
const writeFile = (key: string) => writeStorageFile(deps(), alice, { key, data: Buffer.from('hello'), mimeType: 'text/plain', visibility: 'private' });
const extension = () => buildExtensionCtx({
  capabilities: { network: false, ai: false, email: false, payments: false, declared: true },
  config, storage: storage as never, extMemoryOwner: EXT, caller: { gaii: alice, owner: 'alice', roles: ['owner'] } as never, extConfig: {}, logPrefix: 'test',
}).memory;

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:');
  alice = `alice@${config.nodeId}`;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: [], createdAt: now } as never);
  await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii: alice, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as GHIIRecord);
});
afterEach(() => { storage.close(); });

describe('a key the database cannot index', () => {
  // The two places PostgreSQL 17 refuses from: an entry over 2704 bytes, and one over 8 kB.
  it.each(['_bt_check_third_page', 'index_form_tuple_context'])('a record and a file answer 400 with a sentence about the key (%s)', async routine => {
    failingWith(refusal(routine));
    expect(await writeRecord('garden.長')).toMatchObject({ ok: false, status: 400, code: 'VALIDATION_ERROR', message: expect.stringMatching(/key is too long/) });
    expect(await writeFile('garden/長.txt')).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT', message: expect.stringMatching(/key is too long/) });
  });

  it('an extension gets the same sentence, whichever of its three writes it used', async () => {
    const memory = extension();
    await memory.set('here', 1);
    failingWith(refusal('_bt_check_third_page'));
    await expect(memory.set('garden.長', 1)).rejects.toThrow(/INVALID_KEY: The key is too long/);
    await expect(memory.set('garden.長', 1, { ifVersion: 0 })).rejects.toThrow(/INVALID_KEY: The key is too long/);
    await expect(memory.set('here', 2, { ifVersion: 1 })).rejects.toThrow(/INVALID_KEY: The key is too long/);
  });
});

describe('USE KEPT', () => {
  it('another failure of the database is no answer about the key', async () => {
    // A search text over its own limit has the same code; a lost connection has another.
    for (const err of [refusal('make_tsvector'), Object.assign(new Error('gone'), { code: '57P01' })]) {
      failingWith(err);
      await expect(writeRecord('garden.plan')).rejects.toBe(err);
      await expect(writeFile('garden/plan.txt')).rejects.toBe(err);
      await expect(extension().set('plan', 1)).rejects.toBe(err);
    }
  });

  it('a key of the longest length and one of 800 characters in any script are stored and read back', async () => {
    for (const key of [`garden.${'長'.repeat(1017)}`, `garden.${'\u{1F33B}'.repeat(396)}`, 'garden.plan']) {
      expect(await writeRecord(key), key.slice(0, 20)).toMatchObject({ ok: true });
      expect((await storage.getMemory(alice, key))?.value).toEqual({ a: 1 });
      expect(await writeFile(key)).toMatchObject({ ok: true });
      expect((await storage.getStorageFile(alice, key))?.data.toString()).toBe('hello');
      expect(await extension().set(key, 1)).toMatchObject({ ok: true });
    }
  });
});
