/**
 * @file test/unit/owner-export-app-spaces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's data export carries the app spaces they own (services/owner-export/internal/app-spaces.ts),
 *   over a real SQLite storage and the export's own section generator (account-sections.ts): the keys of
 *   both sides with their values, the files' metadata with the address of their bytes, the rows of every
 *   row space with `mine` and never the author; a key and a file outside the space's prefixes and
 *   another person's app are left out; the ZIP's account.json form (memories off) lists the files only;
 *   the size measured before a start counts the space in its parts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-app-spaces.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppRecord, OwnerRecord } from '../../src/storage/interface.js';
import type { AppRowRecord } from '../../src/storage/types/app-rows.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { ownerExportSections } from '../../src/services/owner-export/account-sections.js';
import { sectionsAsJsonObject } from '../../src/services/owner-export/json-stream.js';
import { measureExport } from '../../src/services/owner-export/parts.js';

const SQLITE_PATH = `./test/.owner-export-app-spaces-${process.pid}.db`;
const NODE = 'ai-node';
const RUN = randomUUID().slice(0, 8);
const ALICE = `alice${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;
const BOB_GHII = `bob${RUN}@${NODE}`;
const CAROL_GHII = `carol${RUN}@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let appId = '';
let bobApp = '';

async function publish(ownerGhii: string, ownerName: string, filename: string): Promise<string> {
  await storage.createApp({
    ownerGaii: ownerGhii, ownerName, filename, versionNumber: 1, manifest: { name: filename } as AppRecord['manifest'],
    mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: new Date().toISOString(),
  } as AppRecord);
  return (await storage.getAppIdentityByApp(ownerGhii, filename))!.appId;
}

const now = () => new Date().toISOString();
const key = (owner: string, k: string, value: unknown) => storage.setMemory({
  key: k, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
});
const file = (owner: string, k: string, size: number) => storage.createStorageFile({
  key: k, ownerGaii: owner, visibility: 'private', mimeType: 'image/png', size, data: Buffer.alloc(size, 7), tags: [], createdAt: now(),
} as never);
const row = (rowId: string, author: string, best: number): AppRowRecord => ({
  id: randomUUID(), appId, side: 'live', space: 'scores', rowId, author, writtenBy: author, k1: '', k2: '', k3: '',
  rank: best, occurredAt: now(), createdAt: now(), updatedAt: now(), body: { best }, bytes: 12,
});

/** The export's JSON object, as the REST route streams it. */
async function exportJson(memories: boolean): Promise<Record<string, unknown>> {
  const owner = (await storage.getOwner(ALICE)) as OwnerRecord;
  const reader = readerFor({ storage, config }, { sub: ALICE, owner: ALICE, roles: ['owner'], scopes: [] });
  let text = '';
  for await (const piece of sectionsAsJsonObject(ownerExportSections({ storage, config }, { name: ALICE, owner, reader, memories, provenance: false }))) text += piece;
  return JSON.parse(text) as Record<string, unknown>;
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.example' };
  await storage.createOwner({ name: ALICE, displayName: ALICE, publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
  await storage.createGHII({
    username: ALICE, nodeId: NODE, ghii: ALICE_GHII, displayName: 'Alice', verificationLevel: 0, ownerName: ALICE, createdAt: now(), updatedAt: now(),
  } as never);
  appId = await publish(ALICE_GHII, ALICE, 'game.html');
  bobApp = await publish(BOB_GHII, `bob${RUN}`, 'other.html');
  await key(`app:${appId}`, 'appspace.levels.one', { size: 3 });
  await key(`app:${appId}~draft`, 'appspace.levels.next', { size: 4 });
  await key(`app:${appId}`, 'outside.key', { not: 'the space' });
  await key(`app:${bobApp}`, 'appspace.bob.key', { bob: true });
  await file(`app:${appId}`, 'appspace/art/ship.png', 4);
  await file(`app:${appId}`, 'other/stray.png', 9);
  await storage.appendAppRows([row('r-alice', ALICE_GHII, 10), row('r-carol', CAROL_GHII, 20)]);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

describe('the data export carries the app spaces the person owns', () => {
  it('the JSON export lists each owned space with its keys, files and rows, and no author', async () => {
    const out = await exportJson(true);
    const spaces = out.app_spaces as Array<Record<string, unknown>>;
    expect(spaces.map(s => s.app_id)).toEqual([appId]);
    const [s] = spaces;
    expect(s.app).toBe(`${ALICE}/game.html`);
    expect((s.keys as Array<Record<string, unknown>>).map(k => [k.side, k.key, k.value])).toEqual([
      ['live', 'levels.one', { size: 3 }], ['draft', 'levels.next', { size: 4 }],
    ]);
    expect((s.files as Array<Record<string, unknown>>).map(f => [f.side, f.path, f.size, f.download])).toEqual([
      ['live', 'art/ship.png', 4, `https://node.example/v1/apps/${appId}/space/files/art/ship.png`],
    ]);
    const rows = s.rows as Array<Record<string, unknown>>;
    expect(rows.map(r => [r.space, r.row_id, r.mine, (r.body as { best: number }).best]).sort()).toEqual([
      ['scores', 'r-alice', true, 10], ['scores', 'r-carol', false, 20],
    ]);
    expect(rows.every(r => !('author' in r) && !('written_by' in r))).toBe(true);
    const text = JSON.stringify(spaces);
    expect(text).not.toContain(CAROL_GHII);
    expect(text).not.toContain('outside.key');
    expect(text).not.toContain('stray.png');
  });

  it('without the memory lists (the ZIP\'s account.json) a space lists its files only', async () => {
    const out = await exportJson(false);
    const [s] = out.app_spaces as Array<Record<string, unknown>>;
    expect(s.app_id).toBe(appId);
    expect('keys' in s || 'rows' in s).toBe(false);
    expect((s.files as unknown[]).length).toBe(1);
  });

  it('the size measured before a start counts the space\'s keys and rows as records and its files as files', async () => {
    const sizes = await measureExport(storage, { ghii: ALICE_GHII, agents: [] });
    expect(sizes.files).toEqual({ count: 1, bytes: 4 });
    expect(sizes.memories.count).toBeGreaterThanOrEqual(4);
  });
});
