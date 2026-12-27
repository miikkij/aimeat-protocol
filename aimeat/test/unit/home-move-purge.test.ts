/**
 * @file test/unit/home-move-purge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the old home removes after a home move (federation phase 4, 4.2;
 *   services/identity/move-home.ts moveDone, move-files.ts purgeMovedFiles): when the new home says
 *   the person confirmed that everything arrived, the records and files that moved are removed, and
 *   what was written after the confirmation stays. A done message without the person's word removes
 *   nothing of theirs.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-move-purge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { homeLogOf } from '../../src/services/identity-record/person-store.js';
import { confirmMoveOut, moveDone, receiveMoveRequest } from '../../src/services/identity/move-home.js';

const SQLITE_PATH = `./test/.home-move-purge-${process.pid}.db`;
const HOME = 'aimeat-unit-purge-home';
const NEW = 'aimeat-unit-purge-new';
const DAVE = `dave@${HOME}`;
let storage: Storage;
const peers = new Map<string, PeerInfo>();
const rec = (key: string, shift: number) => {
  const at = new Date(Date.now() + shift).toISOString();
  return { ownerGaii: DAVE, key, value: { text: key }, visibility: 'private', tags: [], version: 1, createdAt: at, updatedAt: at } as never;
};
const config = () => ({ ...loadConfig({}).config, nodeId: HOME, baseUrl: 'https://old.test', federationTimeoutMs: 200 });

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const k = await generateKeyPair();
  await storage.setNodeKey(k.publicKey, k.privateKey);
  const newKey = await generateKeyPair();
  peers.set(NEW, { nodeId: NEW, url: 'https://new.test', publicKey: newKey.publicKey, status: 'active', tier: 'member' } as PeerInfo);
  await provisionOwner(storage, config(), { via: 'provisioning', username: 'dave', displayName: 'dave', noWelcomeBonus: true });
  const id = (await homeLogOf(storage, config(), DAVE)).id;
  const deps = { storage, config: config(), peers };
  await storage.setMemory(rec('notes.moved', -60_000));
  await storage.createStorageFile({ key: 'docs/moved.txt', ownerGaii: DAVE, visibility: 'private', mimeType: 'text/plain', size: 5, data: Buffer.from('moved'), createdAt: new Date(Date.now() - 60_000).toISOString() } as never);
  const asked = await receiveMoveRequest(deps, {
    node: NEW, kind: 'move-request',
    body: { request_id: 'mv-unitpurge0001', person_id: id, ghii: DAVE, to: { node_id: NEW, url: 'https://new.test', key: newKey.publicKey, ghii: `fx-d@${NEW}` } },
  });
  expect(asked.ok).toBe(true);
  expect((await confirmMoveOut(deps, DAVE, {})).ok).toBe(true);
  // Written after the confirmation: the account here is used through the new home, and this stays.
  await new Promise(r => setTimeout(r, 20));
  await storage.setMemory(rec('notes.later', 60_000));
  await storage.createStorageFile({ key: 'docs/later.txt', ownerGaii: DAVE, visibility: 'private', mimeType: 'text/plain', size: 5, data: Buffer.from('later'), createdAt: new Date(Date.now() + 60_000).toISOString() } as never);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const s of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + s)) { try { rmSync(SQLITE_PATH + s); } catch { /* scratch */ } }
});

describe('after a home move the old home', () => {
  it('removes nothing on a done message without the person\'s word', async () => {
    const id = (await homeLogOf(storage, config(), DAVE)).id;
    const out = await moveDone({ storage, config: config(), peers }, { node: NEW, kind: 'move-done', body: { request_id: 'mv-unitpurge0001', person_id: id } });
    expect(out.ok && out.purged).toBe(false);
    expect(await storage.getMemory(DAVE, 'notes.moved')).not.toBeNull();
    expect(await storage.getStorageFileMeta(DAVE, 'docs/moved.txt')).not.toBeNull();
  });

  it('removes what moved, and keeps what was written after the confirmation, when the person said everything arrived', async () => {
    const id = (await homeLogOf(storage, config(), DAVE)).id;
    const stranger = await moveDone({ storage, config: config(), peers }, { node: 'aimeat-unit-stranger', kind: 'move-done', body: { request_id: 'mv-unitpurge0001', person_id: id, purge: true } });
    expect(stranger.ok === false && stranger.code).toBe('NO_MOVE');
    expect(await storage.getMemory(DAVE, 'notes.moved')).not.toBeNull();
    const out = await moveDone({ storage, config: config(), peers }, { node: NEW, kind: 'move-done', body: { request_id: 'mv-unitpurge0001', person_id: id, purge: true } });
    expect(out.ok && out.purged).toBe(true);
    expect(await storage.getMemory(DAVE, 'notes.moved')).toBeNull();
    expect(await storage.getStorageFileMeta(DAVE, 'docs/moved.txt')).toBeNull();
    expect(await storage.getMemory(DAVE, 'notes.later')).not.toBeNull();
    expect(await storage.getStorageFileMeta(DAVE, 'docs/later.txt')).not.toBeNull();
  });
});
