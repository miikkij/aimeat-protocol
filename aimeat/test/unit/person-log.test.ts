/**
 * @file test/unit/person-log.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's persistent identifier and its log (services/identity-record/person-log.ts and
 *   person-store.ts, federation phase 4, 4.1): a valid log is read; a changed entry, a log of another
 *   identifier, a second move key, a move the home signs when the person holds a move key, and an
 *   entry out of order are refused; a move the move key signs is taken; a node keeps a copy only
 *   while each new log extends it, and a fork is refused; an erasure forgets the home log.
 * @usage cd aimeat && pnpm exec vitest run test/unit/person-log.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-14 — The people are real accounts: a home makes a log only for an account it holds.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import {
  PERSON_LOG_KIND, entryHash, personIdOf, verifyPersonLog, type PersonLog, type PersonLogEntry,
} from '../../src/services/identity-record/person-log.js';
import {
  createMoveKey, forgetHomeLog, homeLogOf, keepRemoteLog, personOfId, remoteLogOf,
} from '../../src/services/identity-record/person-store.js';

const SQLITE_PATH = `./test/.person-log-${process.pid}.db`;
const config = { nodeId: 'aimeat-unit-home', baseUrl: 'https://home.test' };
let storage: Storage;
let nodeKey: { publicKey: string; privateKey: string };

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  nodeKey = await generateKeyPair();
  await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
  const full = { ...loadConfig({}).config, ...config };
  for (const name of ['alice', 'bob', 'carol', 'dave']) await provisionOwner(storage, full, { via: 'provisioning', username: name, displayName: name, noWelcomeBonus: true });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

/** A log signed by hand: inception by `home`, then the given entries signed as asked. */
async function handLog(home: { publicKey: string; privateKey: string }, more: Array<{ entry: Partial<PersonLogEntry>; by: { publicKey: string; privateKey: string }; signer: 'home' | 'move'; possession?: string }> = []): Promise<PersonLog> {
  const inception: PersonLogEntry = {
    kind: PERSON_LOG_KIND, op: 'inception', seq: 0, prev: null, at: '2026-12-14T00:00:00.000Z',
    home: { node_id: 'aimeat-hand-home', url: 'https://hand.test', key: home.publicKey }, ghii: 'alice@aimeat-hand-home',
  };
  const text0 = JSON.stringify(inception);
  const log: PersonLog = { id: personIdOf(text0), entries: [{ text: text0, signature: await sign(home.privateKey, text0), signer: 'home' }] };
  for (const m of more) {
    const prev = log.entries[log.entries.length - 1]!.text;
    const e = { kind: PERSON_LOG_KIND, seq: log.entries.length, prev: entryHash(prev), at: '2026-12-14T01:00:00.000Z', ...m.entry } as PersonLogEntry;
    const text = JSON.stringify(e);
    const possessionKey = m.possession;
    log.entries.push({ text, signature: await sign(m.by.privateKey, text), signer: m.signer, ...(possessionKey ? { possession: await sign(possessionKey, text) } : {}) });
  }
  return log;
}

describe('a person log', () => {
  it('reads a log its home made, and the identifier names it', async () => {
    const log = await homeLogOf(storage, config, 'alice@aimeat-unit-home');
    const read = await verifyPersonLog(log);
    expect(read.ok && read.state.home.node_id).toBe('aimeat-unit-home');
    expect(read.ok && read.state.moveKey).toBeNull();
    expect(await personOfId(storage, log.id)).toBe('alice@aimeat-unit-home');
    expect((await homeLogOf(storage, config, 'alice@aimeat-unit-home')).id).toBe(log.id);
  });

  it('refuses a changed entry and a log of another identifier', async () => {
    const log = await homeLogOf(storage, config, 'alice@aimeat-unit-home');
    const changed: PersonLog = { id: log.id, entries: [{ ...log.entries[0]!, text: log.entries[0]!.text.replace('alice@', 'mallory@') }] };
    expect((await verifyPersonLog(changed)).ok).toBe(false);
    const other = await homeLogOf(storage, config, 'bob@aimeat-unit-home');
    expect((await verifyPersonLog({ id: other.id, entries: log.entries })).ok).toBe(false);
  });

  it('adds a move key once, and refuses a second', async () => {
    const made = await createMoveKey(storage, config, 'carol@aimeat-unit-home');
    expect(made.state.moveKey).toBe(made.publicKey);
    await expect(createMoveKey(storage, config, 'carol@aimeat-unit-home')).rejects.toMatchObject({ code: 'MOVE_KEY_SET' });
  });

  it('takes a move the move key signs, and refuses one the home signs when a move key exists', async () => {
    const home = await generateKeyPair();
    const moveKey = await generateKeyPair();
    const newHome = await generateKeyPair();
    const withKey = [{ entry: { op: 'move-key' as const, move_key: moveKey.publicKey }, by: home, signer: 'home' as const, possession: moveKey.privateKey }];
    const moveEntry = { op: 'move' as const, home: { node_id: 'aimeat-new-home', url: 'https://new.test', key: newHome.publicKey }, ghii: 'alice@aimeat-new-home' };
    const byKey = await handLog(home, [...withKey, { entry: moveEntry, by: moveKey, signer: 'move' }]);
    const read = await verifyPersonLog(byKey);
    expect(read.ok && read.state.home.node_id).toBe('aimeat-new-home');
    expect(read.ok && read.state.addresses).toEqual(['alice@aimeat-hand-home', 'alice@aimeat-new-home']);
    const byHome = await handLog(home, [...withKey, { entry: moveEntry, by: home, signer: 'home' }]);
    const refused = await verifyPersonLog(byHome);
    expect(refused.ok).toBe(false);
    // Without a move key the home that holds the person may move them.
    const noKey = await handLog(home, [{ entry: moveEntry, by: home, signer: 'home' }]);
    expect((await verifyPersonLog(noKey)).ok).toBe(true);
    // A move key named without its own signature is refused.
    const unproven = await handLog(home, [{ entry: { op: 'move-key', move_key: moveKey.publicKey }, by: home, signer: 'home' }]);
    expect((await verifyPersonLog(unproven)).ok).toBe(false);
  });

  it('refuses an entry out of order', async () => {
    const home = await generateKeyPair();
    const log = await handLog(home, [{ entry: { op: 'move', home: { node_id: 'aimeat-x', url: 'https://x.test', key: home.publicKey }, ghii: 'a@aimeat-x', prev: 'nothing' }, by: home, signer: 'home' }]);
    expect((await verifyPersonLog(log)).ok).toBe(false);
  });

  it('keeps a copy only while the next log extends it, and refuses a fork', async () => {
    const home = await generateKeyPair();
    const newHome = await generateKeyPair();
    const base = await handLog(home);
    expect((await keepRemoteLog(storage, base)).ok).toBe(true);
    const moved = await handLog(home, [{ entry: { op: 'move', home: { node_id: 'aimeat-b', url: 'https://b.test', key: newHome.publicKey }, ghii: 'alice@aimeat-b' }, by: home, signer: 'home' }]);
    const kept = await keepRemoteLog(storage, moved);
    expect(kept.ok && kept.changed && kept.state.home.node_id).toBe('aimeat-b');
    // An older copy is no news.
    const older = await keepRemoteLog(storage, base);
    expect(older.ok && older.state.home.node_id).toBe('aimeat-b');
    const fork = await handLog(home, [{ entry: { op: 'move', home: { node_id: 'aimeat-c', url: 'https://c.test', key: newHome.publicKey }, ghii: 'alice@aimeat-c' }, by: home, signer: 'home' }]);
    const refused = await keepRemoteLog(storage, fork);
    expect(refused.ok === false && refused.code).toBe('LOG_FORK');
    expect((await remoteLogOf(storage, base.id))?.entries.length).toBe(2);
  });

  it('forgets the home log at an erasure, and the freed name gets a new identifier', async () => {
    const first = await homeLogOf(storage, config, 'dave@aimeat-unit-home');
    expect(await forgetHomeLog(storage, 'dave@aimeat-unit-home')).toBe(true);
    expect(await personOfId(storage, first.id)).toBeNull();
    const next = await homeLogOf(storage, config, 'dave@aimeat-unit-home');
    expect(next.id).not.toBe(first.id);
  });
});
