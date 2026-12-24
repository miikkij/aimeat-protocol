/**
 * @file test/unit/memory-write-kept-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory write that waits for the owner's answer stores the values, or the level, the
 *   record had. The owner's own write lands between that read and the write: the owner's change stays,
 *   the agent's write is made again on it, and 409 VERSION_CONFLICT is the answer only when the record
 *   changes at every attempt (security review portion 42). A write with no question and no version is
 *   last write wins, as before. On a real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-write-kept-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteInput } from '../../src/services/memory/write.js';

const NODE = 'aimeat-kept-values-001';
const OWNER = `alice@${NODE}`;
const KEY = 'mailbox.config';
const NOTE = 'notes.plan';

let sqlite: SqliteStorage;
let storage: Storage;
let config: AimeatConfig;

const definition = (over: Record<string, unknown> = {}) => ({
  connectionId: 'c1', provider: 'google-mail', since: '2026-10-01', query: '', organismId: 'org-a', workspaceId: 'ws-old', classes: ['receipt'], ...over,
});
const OWNER_IN_PERSON: MemoryWriteCaller = { principal: OWNER, targetGaii: OWNER, roles: ['owner'], scopes: [] };
const ROBOT: MemoryWriteCaller = { principal: `robot#${OWNER}`, targetGaii: OWNER, roles: ['agent'], scopes: ['memory:write', 'memory:write-as-owner'] };
const write = (caller: MemoryWriteCaller, key: string, value: unknown, more: Partial<MemoryWriteInput> = {}) =>
  writeMemoryRecord({ storage, config }, caller, { key, value, visibility: 'private', gatePublic: true, pipeline: 'rest.memory', ...more });
const stored = async (key: string) => (await storage.getMemory(OWNER, key))!;

/** Run `between` just before the next `times` writes of `key` land, after their checks. Answers how many ran. */
function race(key: string, times: number, between: (n: number) => Promise<unknown>): () => number {
  let ran = 0;
  let inside = false;
  const before = async (written: string): Promise<void> => {
    if (inside || written !== key || ran >= times) return;
    inside = true;
    ran += 1;
    try { await between(ran); } finally { inside = false; }
  };
  const set = storage.setMemory.bind(storage);
  const setIf = storage.setMemoryIfVersion.bind(storage);
  storage.setMemory = async (record) => { await before(record.key); return set(record); };
  storage.setMemoryIfVersion = async (record, version) => {
    await before(record.key);
    const outer = inside;
    inside = true; // the provider's own call of setMemory is the same write
    try { return await setIf(record, version); } finally { inside = outer; }
  };
  return () => ran;
}

beforeEach(async () => {
  setThisNodeId(NODE);
  sqlite = new SqliteStorage(':memory:');
  storage = sqlite as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', publishGate: 'agents' } as AimeatConfig;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: OWNER, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  expect(await write(OWNER_IN_PERSON, KEY, definition())).toMatchObject({ ok: true });
  expect(await write(OWNER_IN_PERSON, NOTE, 'Plan', { visibility: 'members' })).toMatchObject({ ok: true });
});
afterEach(() => { sqlite.close(); });

describe('a change that asks the owner, and the owner\'s own write in between', () => {
  const robotMoves = () => write(ROBOT, KEY, definition({ workspaceId: 'ws-robot', thresholds: { clear: 0.9 } }));

  it('the owner\'s workspace stays, and the rest of the agent\'s change and its question land on it', async () => {
    const ran = race(KEY, 1, () => write(OWNER_IN_PERSON, KEY, definition({ workspaceId: 'ws-owner' })));
    const out = await robotMoves();
    expect(ran()).toBe(1);
    expect(out).toMatchObject({ ok: true, publishRequest: { kind: 'refinery-definition' } });
    expect((await stored(KEY)).value).toMatchObject({ workspaceId: 'ws-owner', thresholds: { clear: 0.9 } });
    expect((await stored(KEY)).version).toBe(3);
  });

  it('a record that changes at every attempt answers 409 VERSION_CONFLICT, and the owner\'s last value stays', async () => {
    const ran = race(KEY, 100, (n) => write(OWNER_IN_PERSON, KEY, definition({ workspaceId: `ws-owner-${n}` })));
    const out = await robotMoves();
    expect(out).toMatchObject({ ok: false, status: 409, code: 'VERSION_CONFLICT' });
    expect(ran()).toBe(4);
    expect((await stored(KEY)).value).toEqual(definition({ workspaceId: 'ws-owner-4' }));
  });

  it('use kept: with no write in between the agent gets the same answer in one attempt', async () => {
    const ran = race(KEY, 100, async () => undefined);
    expect(await robotMoves()).toMatchObject({ ok: true, publishRequest: { kind: 'refinery-definition' } });
    expect(ran()).toBe(1);
    expect((await stored(KEY)).value).toMatchObject({ workspaceId: 'ws-old', thresholds: { clear: 0.9 } });
  });
});

describe('a write to public that waits for the owner keeps the record\'s level', () => {
  it('a level the owner narrowed in between stays narrow', async () => {
    race(NOTE, 1, () => write(OWNER_IN_PERSON, NOTE, 'Plan', { visibility: 'private' }));
    expect(await write(ROBOT, NOTE, 'Plan, second round', { visibility: 'public' })).toMatchObject({ ok: true, publishRequest: { kind: 'memory' } });
    expect(await stored(NOTE)).toMatchObject({ visibility: 'private', value: 'Plan, second round' });
  });

  it('use kept: a new record, and one whose expired row still takes the key, are stored private with the question', async () => {
    expect(await write(ROBOT, 'notes.new', 'New', { visibility: 'public' })).toMatchObject({ ok: true, record: { visibility: 'private' }, publishRequest: { kind: 'memory' } });
    // PostgreSQL keeps an expired row until the sweep, and a create against it answers null.
    const create = storage.createMemoryIfAbsent.bind(storage);
    storage.createMemoryIfAbsent = async (record) => (record.key === 'notes.expired' ? null : create(record));
    expect(await write(ROBOT, 'notes.expired', 'New', { visibility: 'public' })).toMatchObject({ ok: true, record: { visibility: 'private' }, publishRequest: { kind: 'memory' } });
    expect((await stored('notes.expired')).value).toBe('New');
  });
});

describe('use kept: a write with no question', () => {
  it('and no version is last write wins, in one attempt', async () => {
    const ran = race(NOTE, 100, () => write(OWNER_IN_PERSON, NOTE, 'Owner', { visibility: 'members' }));
    expect(await write(ROBOT, NOTE, 'Robot', { visibility: 'members' })).toMatchObject({ ok: true });
    expect(ran()).toBe(1);
    expect((await stored(NOTE)).value).toBe('Robot');
  });

  it('and with a version is refused once, on the version the caller named', async () => {
    const ran = race(NOTE, 100, () => write(OWNER_IN_PERSON, NOTE, 'Owner', { visibility: 'members' }));
    expect(await write(ROBOT, NOTE, 'Robot', { visibility: 'members', expectedVersion: 1 }))
      .toMatchObject({ ok: false, code: 'VERSION_CONFLICT', details: { currentVersion: 2, expectedVersion: 1 } });
    expect(ran()).toBe(1);
    expect((await stored(NOTE)).value).toBe('Owner');
  });
});
