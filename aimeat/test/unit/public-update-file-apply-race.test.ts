/**
 * @file test/unit/public-update-file-apply-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An approved `public-update` request applies a held file only while the public file is
 *   still the version the change was made against (apply-public-update.ts header). The owner's own write
 *   that lands while the applier reads the held bytes is a newer public version, so the item answers
 *   outdated and the owner's bytes stay. The use kept is proved beside it: an unchanged public file whose
 *   bytes are in a file store gets the held bytes, type, tags and provenance in a new object of the
 *   owner's store, its old object is removed, and removing the held content afterwards leaves the public
 *   file's bytes in place. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/public-update-file-apply-race.test.ts
 *   (with PostgreSQL: pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run …)
 * @version-history
 *   v1.2.0 — 2026-12-26 — A held direct upload over the per-file limit stays in its store, one within it
 *     goes to the database, and the approval gives the same bytes in both cases.
 *   v1.1.0 — 2026-12-13 — Both providers, through createStorage; the case of a file kept in a file store.
 *   v1.0.0 — 2026-12-13 — Initial (change-prover run).
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, rmSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import { wrapStorageWithFileStores } from '../../src/storage/blob/file-store-wrap.js';
import type { BlobStore } from '../../src/storage/blob/blob-types.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { listPublishRequests, type PublishRequest } from '../../src/services/publish-requests/store.js';
import { holdFileUpdate } from '../../src/services/publish-requests/public-update.js';
import { applyPublicUpdate } from '../../src/services/publish-requests/internal/apply-public-update.js';
import { heldFileKey, publicUpdateItemId, systemNamespace, type PublicUpdateItem } from '../../src/services/publish-requests/internal/public-update-types.js';
import { HELD_OWNER_TAG, dropHeldContent } from '../../src/services/publish-requests/public-update-content.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const NODE = 'node-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost' } as unknown as AimeatConfig;
const KEY = 'pic.txt';
const SQLITE_PATH = `./test/.public-update-race-${process.pid}.db`;
// A run that asks for PostgreSQL fails here without a URL, never skips the half.
requirePostgresWhenAsked('public-update-file-apply-race');
const PG_URL = process.env.DATABASE_URL ?? '';

const rigs: { name: string; storage: Storage }[] = [];

beforeAll(async () => {
  rigs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) rigs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of rigs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
  }
});

/** An in-memory object store. */
function fakeStore() {
  const map = new Map<string, Buffer>();
  const store = {
    map, kind: 's3', describe: () => 'fake',
    async put(k: string, d: Buffer) { map.set(k, Buffer.from(d)); },
    async get(k: string) { return map.get(k) ?? null; },
    async getRange(k: string, start: number, len: number) { const b = map.get(k); return b ? b.subarray(start, start + len) : null; },
    async head(k: string) { const b = map.get(k); return b ? { size: b.length, contentType: 'application/octet-stream' } : null; },
    async delete(k: string) { map.delete(k); },
    async list() { return { objects: [...map.keys()].map(key => ({ key, lastModified: '', size: 0 })) }; },
  };
  return store as unknown as BlobStore & { map: Map<string, Buffer> };
}

/** A case of its own: a fresh owner and request id, so cases and runs never meet in one database. */
function names() {
  const ghii = `alice-${randomUUID().slice(0, 8)}@${NODE}`;
  const req = randomUUID();
  const id = publicUpdateItemId('file', ghii, KEY);
  return { ghii, req, id, heldKey: heldFileKey(req, id) };
}

function requestOf(req: string, ghii: string, item: PublicUpdateItem): PublishRequest {
  return {
    spec: 'aimeat.publish-request/v1', id: req, kind: 'public-update', target: { group: 'public-updates' },
    title: 't', name: 'n', change: { field: 'content', from: 'public', to: 'public' },
    requested_by: { principal: `claude#${ghii}`, kind: 'agent', sub: `claude#${ghii}` },
    state: 'awaiting_owner', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    decided_at: null, decided_by: null, outcome: null, item_id: null, fingerprint: 'f', updates: [item],
  } as unknown as PublishRequest;
}

async function itemOf(storage: Storage, n: ReturnType<typeof names>): Promise<PublicUpdateItem> {
  const existing = (await storage.getStorageFileMeta(n.ghii, KEY))!;
  return {
    id: n.id, kind: 'file', namespace: n.ghii, key: KEY, size: 4, at: new Date().toISOString(),
    base: { created_at: existing.createdAt, ...(existing.rowVersion ? { row_version: existing.rowVersion } : {}) },
  };
}

describe.each(['sqlite', 'postgres-kysely'])('public-update file apply on %s', (name) => {
  const baseOf = () => rigs.find(r => r.name === name)?.storage;

  it('leaves the public file as it is when the owner wrote it while the approval ran', async (ctx) => {
    const base = baseOf();
    if (!base) return ctx.skip();
    const n = names();
    await base.createStorageFile({ key: KEY, ownerGaii: n.ghii, visibility: 'public', mimeType: 'text/plain', size: 2, data: Buffer.from('v1'), createdAt: new Date().toISOString() });
    await base.createStorageFile({ key: n.heldKey, ownerGaii: systemNamespace(NODE), visibility: 'private', mimeType: 'text/plain', size: 4, data: Buffer.from('held'), tags: [`${HELD_OWNER_TAG}${n.ghii}`], createdAt: new Date().toISOString() });
    const item = await itemOf(base, n);

    // The owner's own write of the public file lands while the applier reads the held bytes.
    let ownerWrote = false;
    const storage = new Proxy(base, {
      get(t, p) {
        if (p === 'getStorageFile') return async (ns: string, key: string) => {
          if (ns === systemNamespace(NODE) && key === n.heldKey && !ownerWrote) {
            ownerWrote = true;
            await t.createStorageFile({ key: KEY, ownerGaii: n.ghii, visibility: 'public', mimeType: 'text/plain', size: 8, data: Buffer.from('owner-v2'), createdAt: new Date().toISOString() });
          }
          return t.getStorageFile(ns, key);
        };
        const v = Reflect.get(t, p);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }) as Storage;

    const out = await applyPublicUpdate({ storage, config }, n.ghii, requestOf(n.req, n.ghii, item));
    expect(ownerWrote).toBe(true);
    // Expected: the owner's newer version stays public (the item moved, so it is skipped).
    expect((await base.getStorageFile(n.ghii, KEY))!.data.toString()).toBe('owner-v2');
    expect(out.ok).toBe(false);

    await base.deleteStorageFile(n.ghii, KEY);
    await base.deleteStorageFile(systemNamespace(NODE), n.heldKey);
  });

  it('gives an unchanged public file in a store the held content in a new object, and the held content goes alone', async (ctx) => {
    const shared = baseOf();
    if (!shared) return ctx.skip();
    const n = names();
    // A per-case object over the provider instance, so the wrapper never changes the shared one.
    const storage = Object.create(shared) as Storage;
    const store = fakeStore();
    wrapStorageWithFileStores(storage, {
      forWrite: async () => ({ storeId: 'node:main', store, prefix: 'p/' }),
      forRead: async (id: string) => (id === 'node:main' ? store : null),
    });
    await storage.createStorageFile({ key: KEY, ownerGaii: n.ghii, visibility: 'public', mimeType: 'text/plain', size: 2, data: Buffer.from('v1'), tags: ['old'], aiProvenanceId: 'prov-old', federate: true, createdAt: new Date().toISOString() });
    await storage.createStorageFile({ key: n.heldKey, ownerGaii: systemNamespace(NODE), visibility: 'private', mimeType: 'text/markdown', size: 4, data: Buffer.from('held'), tags: [`${HELD_OWNER_TAG}${n.ghii}`, 'new'], aiProvenanceId: 'prov-new', createdAt: new Date().toISOString() });
    const before = (await storage.getStorageFileMeta(n.ghii, KEY))!;
    const heldRow = (await storage.getStorageFileMeta(systemNamespace(NODE), n.heldKey))!;
    expect(before.blobRef).toBeTruthy();
    expect(store.map.size).toBe(2);

    const out = await applyPublicUpdate({ storage, config }, n.ghii, requestOf(n.req, n.ghii, await itemOf(storage, n)));
    expect(out).toEqual({ ok: true });

    const after = (await storage.getStorageFileMeta(n.ghii, KEY))!;
    expect(after.blobRef).toBeTruthy();
    expect(after.blobRef).not.toBe(before.blobRef);
    expect(after.blobRef).not.toBe(heldRow.blobRef);
    expect(after.mimeType).toBe('text/markdown');
    expect(after.tags).toEqual(['new']);
    expect(after.aiProvenanceId).toBe('prov-new');
    expect(after.visibility).toBe('public');
    expect(after.federate).toBe(true);
    expect(after.size).toBe(4);
    // The old public object is gone; the held object and the new one remain until the request settles.
    expect(store.map.size).toBe(2);

    // Settling the request removes the held row and its object, never the object the public file names.
    await dropHeldContent({ storage, config }, n.req);
    expect(await storage.getStorageFileMeta(systemNamespace(NODE), n.heldKey)).toBeNull();
    expect(store.map.size).toBe(1);
    expect((await storage.getStorageFile(n.ghii, KEY))!.data.toString()).toBe('held');

    await storage.deleteStorageFile(n.ghii, KEY);
    expect(store.map.size).toBe(0);
  });

  const MB = 1024 * 1024;
  for (const [title, bytes, staysInStore] of [
    ['over the per-file limit stays in its store', MB + 1, true],
    ['of exactly the per-file limit goes to the database', MB, false],
    ['under the per-file limit goes to the database', 1000, false],
  ] as const) {
    it(`a held direct upload the store does not take, ${title}, and the approval gives its bytes`, async (ctx) => {
      const shared = baseOf();
      if (!shared) return ctx.skip();
      const n = names();
      const storage = Object.create(shared) as Storage;
      const store = fakeStore();
      const takes = { minBytes: 100 * MB, kinds: [] };
      wrapStorageWithFileStores(storage, {
        forWrite: async () => ({ storeId: 'node:main', store, prefix: 'p/', takes }),
        forRead: async (id: string) => (id === 'node:main' ? store : null),
        takesOf: async () => takes,
      });
      const cfg = { ...config, storageMaxFileSizeMb: 1 } as AimeatConfig;
      await storage.createStorageFile({ key: KEY, ownerGaii: n.ghii, visibility: 'public', mimeType: 'application/octet-stream', size: 2, data: Buffer.from('v1'), createdAt: new Date().toISOString() });
      const existing = (await storage.getStorageFileMeta(n.ghii, KEY))!;
      const data = randomBytes(bytes);
      store.map.set('p/direct', data);

      const held = await holdFileUpdate({ storage, config: cfg }, { principal: `claude#${n.ghii}`, kind: 'agent', sub: `claude#${n.ghii}` }, existing,
        { object: { blobRef: 'node:main|p/direct', size: bytes }, mimeType: 'application/octet-stream' });
      expect(held.ok).toBe(true);
      const [request] = await listPublishRequests(storage, n.ghii);
      const heldKey = heldFileKey(request.id, n.id);
      const heldRow = (await storage.getStorageFileMeta(systemNamespace(NODE), heldKey))!;
      expect(heldRow.blobRef).toBe(staysInStore ? 'node:main|p/direct' : undefined);
      expect(store.map.has('p/direct')).toBe(staysInStore);
      // Until the owner answers, the public file is what it was.
      expect((await storage.getStorageFile(n.ghii, KEY))!.data.toString()).toBe('v1');

      expect(await applyPublicUpdate({ storage, config: cfg }, n.ghii, request)).toEqual({ ok: true });
      await dropHeldContent({ storage, config: cfg }, request.id);
      const after = (await storage.getStorageFile(n.ghii, KEY))!;
      expect(after.size).toBe(bytes);
      expect(after.data.equals(data)).toBe(true);
      expect(store.map.size).toBe(0);
      await storage.deleteStorageFile(n.ghii, KEY);
    });
  }
});
