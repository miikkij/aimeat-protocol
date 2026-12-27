/**
 * @file test/unit/app-space-part-live.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The live event of a key or a file of an app's own space (services/app-space-record/part-live.ts),
 *   over a real SQLite storage and the real write paths (memory.ts writeSpaceKey and deleteSpaceKey,
 *   files.ts uploadSpaceFile and deleteSpaceFile): each write and delete fires one change whose domain
 *   names the app, the side, the kind and the key or path, carries the part's audience from the data
 *   map (builders on the draft side), never the value, and no bare `memory` or `files` change that would
 *   reach every stream on the node. Then the per-stream decision (live.ts appSpaceHearing): a visitor
 *   hears the public file and not the signed-in key, another person hears the signed-in key and not the
 *   draft, the owner hears all of it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-part-live.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AppRecord, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { writeSpaceKey, deleteSpaceKey } from '../../src/services/app-space/memory.js';
import { uploadSpaceFile, deleteSpaceFile } from '../../src/services/app-space/files.js';
import { appSpaceHearing } from '../../src/services/app-space/live.js';
import { onChangeEvent, offChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';

const SQLITE_PATH = `./test/.app-space-part-live-${process.pid}.db`;
const NODE = 'ai-node';
const RUN = randomUUID().slice(0, 8);
const ALICE = `alice${RUN}`;
const ALICE_GHII = `${ALICE}@${NODE}`;
const FILE = 'game.html';
const MARK = `value-mark-${RUN}`;
let storage: Storage;
let config: AimeatConfig;
let appId = '';

const owner = (): CallerContext => callerFromAuth({ sub: ALICE, owner: ALICE, roles: ['owner'], scopes: [] }, NODE, storage);

/** The change events `act` fires. */
async function changesOf(act: () => Promise<unknown>): Promise<ChangeEvent[]> {
  const seen: ChangeEvent[] = [];
  const h = (e: ChangeEvent): void => { seen.push(e); };
  onChangeEvent(h);
  try { await act(); } finally { offChangeEvent(h); }
  return seen;
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  config = { ...loadConfig().config, nodeId: NODE };
  await storage.createApp({
    ownerGaii: ALICE_GHII, ownerName: ALICE, filename: FILE, versionNumber: 1, manifest: { name: 'game' } as AppRecord['manifest'],
    mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: new Date().toISOString(),
  } as AppRecord);
  appId = (await storage.getAppIdentityByApp(ALICE_GHII, FILE))!.appId;
  const now = new Date().toISOString();
  await storage.setMemory({
    ownerGaii: ALICE_GHII, key: appDataMapKey('game'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    value: {
      spec: DATA_MAP_SPEC, what: 'x', usedFor: 'x', form: 'static', arrangement: 'x', machinery: [], leaves: [], held: [], elsewhere: [],
      source: 'declared', at: now,
      space: { parts: [
        { kind: 'files', prefix: 'art/', audience: 'public' },
        { kind: 'keys', prefix: 'board.', audience: 'signed-in' },
      ] },
    },
  } as MemoryRecord);
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

const view = (e: ChangeEvent) => ({ domain: e.domain, appSpace: e.appSpace ?? null });

describe('the live event of a key or a file of an app space', () => {
  it('a key write and delete name the key and its audience, never the value, and send no bare memory change', async () => {
    const written = await changesOf(() => writeSpaceKey({ storage, config }, { caller: owner(), appId, key: 'board.top', value: { mark: MARK } }));
    expect(written.map(view)).toEqual([{ domain: `appspace:${appId}/keys:board.top`, appSpace: { appId, side: 'live', audience: 'signed-in' } }]);
    expect(JSON.stringify(written)).not.toContain(MARK);
    const deleted = await changesOf(() => deleteSpaceKey({ storage, config }, { caller: owner(), appId, key: 'board.top' }));
    expect(deleted.map(view)).toEqual([{ domain: `appspace:${appId}/keys:board.top`, appSpace: { appId, side: 'live', audience: 'signed-in' } }]);
  });

  it('a key no part names is for the builders, and the draft side is for the builders', async () => {
    const live = await changesOf(() => writeSpaceKey({ storage, config }, { caller: owner(), appId, key: 'levels.one', value: 1 }));
    expect(live.map(view)).toEqual([{ domain: `appspace:${appId}/keys:levels.one`, appSpace: { appId, side: 'live', audience: 'builders' } }]);
    const draft = await changesOf(() => writeSpaceKey({ storage, config }, { caller: owner(), appId, side: 'draft', key: 'board.top', value: 2 }));
    expect(draft.map(view)).toEqual([{ domain: `appspace:${appId}~draft/keys:board.top`, appSpace: { appId, side: 'draft', audience: 'builders' } }]);
  });

  it('a file upload and delete name the path and its audience, and send no bare files or memory change', async () => {
    const up = await changesOf(() => uploadSpaceFile({ storage, config }, {
      caller: owner(), appId, path: 'art/ship.png', data: Buffer.from([1, 2, 3, 4]), mimeType: 'image/png',
    }));
    expect(up.map(view)).toEqual([{ domain: `appspace:${appId}/files:art/ship.png`, appSpace: { appId, side: 'live', audience: 'public' } }]);
    const gone = await changesOf(() => deleteSpaceFile({ storage, config }, { caller: owner(), appId, path: 'art/ship.png' }));
    expect(gone.map(view)).toEqual([{ domain: `appspace:${appId}/files:art/ship.png`, appSpace: { appId, side: 'live', audience: 'public' } }]);
  });

  it('each stream hears the parts its holder reads', async () => {
    const pub = { appId, side: 'live' as const, audience: 'public' };
    const signedIn = { appId, side: 'live' as const, audience: 'signed-in' };
    const draft = { appId, side: 'draft' as const, audience: 'builders' };
    const visitor = appSpaceHearing(storage, { kind: 'visitor', principal: '' });
    const other = appSpaceHearing(storage, { kind: 'owner', principal: `bob${RUN}@${NODE}` });
    const own = appSpaceHearing(storage, { kind: 'owner', principal: ALICE_GHII });
    expect([await visitor(pub), await visitor(signedIn), await visitor(draft)]).toEqual([true, false, false]);
    expect([await other(pub), await other(signedIn), await other(draft)]).toEqual([true, true, false]);
    expect([await own(pub), await own(signedIn), await own(draft)]).toEqual([true, true, true]);
  });
});
