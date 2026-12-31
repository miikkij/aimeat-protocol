/**
 * @file test/unit/datapackage-foreign-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data package's pointer, descriptor and manifest are files and records of its owner, so
 *   the owner can rewrite them in a shape no publish makes. One such package stops nothing of the others:
 *   the DCAT feed lists them with their schedules, the data space catalogue holds them, and the package
 *   itself says it cannot be read. A manifest with tens of thousands of keywords costs no more than a
 *   published one. The schema gate answers what is wrong with a table that has no columns.
 *
 *   FAIL FIRST: the four rewritten files and the 50 000 keywords were run red on the code before the fix
 *   on 2026-12-29 (security review portion 98, V2-4, V2-5, V2-6, V2-13: a throw in withLiveSchedules and
 *   catalogPage, 22.5 seconds in the JSON-LD); the validate tests were red on 2026-12-30.
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-foreign-files.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-31 — The keyword limit is 2 seconds, clear of a slow CI machine; the old code took 22.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { openPackage, publishPackage, listVersions } from '../../src/services/datapackage/store.js';
import { parseDescriptor, parsePointer } from '../../src/services/datapackage-record/stored-files.js';
import { descriptorKey, latestKey } from '../../src/services/datapackage-record/contract.js';
import { invalidateDatasetFacts, publicDatasetFacts } from '../../src/services/datapackage/catalogue-facts.js';
import { withLiveSchedules } from '../../src/services/datapackage/freshness-read.js';
import { buildDcatGraph, dcatToJsonLd } from '../../src/services/datapackage/dcat.js';
import { catalogPage } from '../../src/services/dataspace/catalog.js';
import { dataPackagesRouter } from '../../src/routes/datapackages.js';
import { cpuNow } from '../helpers/cpu-time.js';

const NODE = 'test-node';
const TEXTS = ['我能吞下玻璃而不傷身體', 'أنا قادر على أكل الزجاج', '👩‍👩‍👧‍👦 𠜎𠜱 café'];
const BUYER = { id: 'did:web:buyer.example', method: 'dcp' } as never;
const ghii = (name: string) => `${name}@${NODE}`;

let raw: SqliteStorage;
let storage: Storage;
let config: AimeatConfig;
let server: Server | null = null;
let round = 0;

const publish = async (owner: string, name: string, more: object = {}) => {
  const out = await publishPackage({ storage, config }, ghii(owner), {
    name, changes: 'First.', visibility: 'public', resources: [{ name: 'items', rows: [{ id: 1, note: 'one' }], schema: 'infer' }], ...more,
  } as never, { gaii: ghii(owner), kind: 'workflow', ref: 'wf/one' });
  invalidateDatasetFacts();
  return out;
};
/** Write a file of the package again with its JSON changed. */
const rewrite = async (owner: string, key: string, change: (v: any) => unknown) => {
  const file = (await storage.getStorageFile(ghii(owner), key))!;
  const data = Buffer.from(JSON.stringify(change(JSON.parse(file.data.toString('utf8')))));
  await storage.replaceStorageFile({ ...file, data, size: data.length });
  invalidateDatasetFacts();
};
const hashOf = async (owner: string, name: string) =>
  (JSON.parse((await storage.getStorageFile(ghii(owner), latestKey(name)))!.data.toString('utf8')) as { contentHash: string }).contentHash;

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://node.test', dataspaceEnabled: true, classificationMode: 'off', aiProvenance: false } as AimeatConfig;
  raw = new SqliteStorage(':memory:');
  storage = raw as unknown as Storage;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, totpEnabled: false } as never);
  }
  round += 1; // the schedule cache is per process and keyed by the package id, so each test has its own names
});
afterEach(async () => {
  if (server) { await new Promise((ok) => server!.close(ok)); server = null; }
  raw.close();
});

/** What the owner can make of the package's two files. */
const FILES: Array<[string, (name: string) => Promise<void>]> = [
  ['a pointer whose hash is a number', (name) => rewrite('bob', latestKey(name), (v) => ({ ...v, contentHash: 5, producer: undefined }))],
  ['a pointer whose producer reference is a number', (name) => rewrite('bob', latestKey(name), (v) => ({ ...v, producer: { kind: 'workflow', ref: 5 } }))],
  ['a pointer that is a list', (name) => rewrite('bob', latestKey(name), () => [1])],
  ['a descriptor without its aimeat block', async (name) => {
    const hash = await hashOf('bob', name);
    await rewrite('bob', latestKey(name), (v) => ({ ...v, producer: undefined }));
    await rewrite('bob', descriptorKey(name, hash), (v) => ({ ...v, aimeat: undefined }));
  }],
  ['a descriptor whose blocks are of a wrong type', async (name) => {
    const hash = await hashOf('bob', name);
    await rewrite('bob', descriptorKey(name, hash), (v) => ({ ...v, title: 5, keywords: 'a', resources: [null, 5, ...v.resources], aimeat: { ...v.aimeat, producer: { kind: 5, ref: { a: 1 } }, license: 7, createdAt: { a: 1 } } }));
  }],
  ['a descriptor that is null', async (name) => rewrite('bob', descriptorKey(name, await hashOf('bob', name)), () => null)],
];

describe.each(FILES)('beside a package with %s', (_what, change) => {
  it('the DCAT feed and the data space catalogue hold the other account\'s package', async () => {
    const [mine, foreign] = [`one-${round}`, `two-${round}`];
    await publish('alice', mine);
    await publish('bob', foreign);
    await change(foreign);
    const facts = await withLiveSchedules({ storage, config }, await publicDatasetFacts(config, storage));
    expect(facts.map((f) => f.name)).toContain(mine);
    expect(() => JSON.stringify(dcatToJsonLd(buildDcatGraph({ config, facts, total: facts.length, page: 1, pageSize: 100, format: 'jsonld' })))).not.toThrow();
    const page = await catalogPage({ storage, config }, BUYER, 0, 100);
    expect(JSON.stringify(page.datasets)).toContain(mine);
  });

  it('the package itself answers without an exception, and a new version of the other is published', async () => {
    const [mine, foreign] = [`one-${round}`, `two-${round}`];
    await publish('alice', mine);
    await publish('bob', foreign);
    const hash = await hashOf('bob', foreign);
    await change(foreign);
    for (const ref of [`pkg:bob/${foreign}`, `pkg:bob/${foreign}@${hash}`]) {
      const opened = await openPackage({ storage, config }, ref, NODE, { principal: ghii('bob'), scopes: ['*'], roles: ['owner'] } as never);
      if (opened) expect(opened.descriptor.aimeat.contentHash).toBe(hash);
    }
    expect((await publish('alice', mine, { changes: 'Second.', resources: [{ name: 'items', rows: [{ id: 2, note: 'two' }], schema: 'infer' }] })).ok).toBe(true);
  });
});

describe('the two files of a package', () => {
  it('read back unchanged as a publish writes them, in every script', async () => {
    const name = `words-${round}`;
    await publish('alice', name, { title: TEXTS[0], description: TEXTS.join(' '), resources: [{ name: 'items', title: TEXTS[1], rows: TEXTS.map((t, id) => ({ id, [TEXTS[0]!]: t })), schema: 'infer' }] });
    const pointer = (await storage.getStorageFile(ghii('alice'), latestKey(name)))!.data;
    const stored = JSON.parse(pointer.toString('utf8'));
    expect(parsePointer(pointer, name)).toEqual(stored);
    const descriptor = (await storage.getStorageFile(ghii('alice'), descriptorKey(name, stored.contentHash)))!.data;
    expect(parseDescriptor(descriptor, name)).toEqual(JSON.parse(descriptor.toString('utf8')));
    expect(await listVersions({ storage, config }, ghii('alice'), name, null)).toHaveLength(1);
    const opened = await openPackage({ storage, config }, `pkg:alice/${name}`, NODE);
    expect(opened?.descriptor.title).toBe(TEXTS[0]);
  });

  it('a pointer nobody can read is not taken for a first version: the publish says so', async () => {
    const name = `broken-${round}`;
    await publish('bob', name);
    await rewrite('bob', latestKey(name), () => [1]);
    await expect(publish('bob', name, { changes: 'Second.', resources: [{ name: 'items', rows: [{ id: 2 }], schema: 'infer' }] })).rejects.toThrow(/latest\.json/);
  });

  it('a pointer that only tells of a failed run, and one from before the producer was kept, are read', () => {
    const failure = { contentHash: '', lastError: { at: '2026-12-01T00:00:00.000Z', message: 'no rows' } };
    expect(parsePointer(Buffer.from(JSON.stringify(failure)), 'x')).toMatchObject(failure);
    const old = { contentHash: `sha256:${'a'.repeat(64)}`, updatedAt: '2026-08-20T00:00:00.000Z' };
    expect(parsePointer(Buffer.from(JSON.stringify(old)), 'x')).toMatchObject(old);
    expect(parsePointer(Buffer.from('not json'), 'x')).toBeNull();
    expect(parseDescriptor(Buffer.from('{"name":5}'), 'x')).toBeNull();
  });
});

describe('a manifest with very many keywords', () => {
  it('costs the feed under 2 seconds, and the feed keeps the words of a published size', async () => {
    const name = `many-${round}`;
    await publish('alice', name, { title: TEXTS[0] });
    const [fact] = await publicDatasetFacts(config, storage);
    const row = (await storage.getMemory(ghii('alice'), fact!.manifestKey))!;
    await storage.setMemory({ ...row, value: { ...(row.value as object), tags: [...TEXTS, 5, null, ...Array.from({ length: 50_000 }, (_, i) => i.toString(36))] } } as never);
    invalidateDatasetFacts();
    const facts = await publicDatasetFacts(config, storage);
    const graph = buildDcatGraph({ config, facts, total: 1, page: 1, pageSize: 100, format: 'jsonld' });
    const start = cpuNow();
    const text = JSON.stringify(dcatToJsonLd(graph));
    expect(cpuNow() - start).toBeLessThan(2000);
    for (const word of TEXTS) expect(text).toContain(JSON.stringify(word).slice(1, -1));
    expect(text).toContain(TEXTS[0]);
  });
});

describe('POST /v1/datapackages/validate', () => {
  const validate = async (body: object): Promise<{ status: number; data?: any; error?: any }> => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] } as never; next(); });
    app.use(dataPackagesRouter(config, storage));
    server = await new Promise<Server>((ok) => { const h = app.listen(0, '127.0.0.1', () => ok(h)); });
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/datapackages/validate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, ...(text.startsWith('{') ? JSON.parse(text) : {}) };
  };

  it.each<[string, unknown, RegExp]>([
    ['an empty schema', {}, /"prices".*no fields/],
    ['no columns', { fields: [] }, /"prices".*no fields/],
    ['fields that are a text', { fields: 'item' }, /"prices".*fields/],
    ['a field that is null', { fields: [null] }, /"prices".*field 1/],
    ['a field without a name', { fields: [{ name: 'item', type: 'string' }, { type: 'string' }] }, /"prices".*field 2/],
    ['a schema that is a word', 'frictionless', /"prices".*no fields/],
    ['a key that is a number', { fields: [{ name: 'item', type: 'string' }], primaryKey: 5 }, /"prices".*primaryKey/],
  ])('answers 400 with the reason for a schema with %s', async (_what, schema, reason) => {
    const out = await validate({ resources: [{ name: 'prices', rows: [{ item: 'yarn' }], schema }] });
    expect([out.status, out.error?.code]).toEqual([400, 'INVALID_INPUT']);
    expect(out.error.message).toMatch(reason);
    const published = await publish('alice', `bad-${round}`, { resources: [{ name: 'prices', rows: [{ item: 'yarn' }], schema }] });
    expect(published).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('answers 400 for a table without rows and without a schema, as a publish does, and for resources that are no list', async () => {
    const out = await validate({ resources: [{ name: 'prices', rows: [] }] });
    expect([out.status, out.error?.message]).toEqual([400, expect.stringMatching(/"prices".*no fields/)]);
    expect((await validate({ resources: { a: 1 } })).status).toBe(400);
    expect((await validate({ resources: [null] })).status).toBe(400);
  });

  it('use kept: a good table passes, a wrong cell is named by row and column, and the words come back', async () => {
    const rows = TEXTS.map((note, n) => ({ note, price: n }));
    const good = await validate({ resources: [{ name: 'prices', rows }] });
    expect([good.status, good.data.ok, good.data.schemas.prices.fields.map((f: { name: string }) => f.name)]).toEqual([200, true, ['note', 'price']]);
    await new Promise((ok) => server!.close(ok));
    const wrong = await validate({ resources: [{ name: 'prices', rows: [{ price: 1 }, { price: 'n/a' }], schema: { fields: [{ name: 'price', type: 'integer' }], primaryKey: ['price'] } }] });
    expect(wrong.status).toBe(200);
    expect(wrong.data).toMatchObject({ ok: false, issues: [{ resource: 'prices', row: 2, field: 'price', code: 'type' }] });
  });
});
