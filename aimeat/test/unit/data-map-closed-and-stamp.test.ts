/**
 * @file test/unit/data-map-closed-and-stamp.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map of an app the operator hid, the once-only step over the stored maps of
 *   closed apps, and the stamp an app list carries (security review portion 72): a hidden app's map is
 *   private, one record that cannot be written does not stop the step for the other apps, the stamp stays
 *   small whatever the map holds, and a map with fields of a wrong type is still read and checked.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router } from 'express';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { appsRouter } from '../../src/routes/apps.js';
import { dataMapRouter } from '../../src/routes/data-map.js';
import { DATA_MAP_SPEC, DATA_LOCATIONS, DATA_MAP_FORMS, MACHINERY_WORDS, type DataMap } from '../../src/services/data-map-record/data-map-types.js';
import { stateProgramMap, type DataMapCaller } from '../../src/services/compliance/data-map-access.js';
import { checkMap, stampFor, summariseMap } from '../../src/services/data-map/data-map-check.js';
import { closeMapsOfClosedAppsOnce } from '../../src/services/data-map/close-maps-once.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-map-closed';
const ALICE = `alice@${NODE}`;
const AT = '2026-12-26T10:00:00.000Z';
const owner: DataMapCaller = { principal: ALICE, ownerName: 'alice', roles: ['owner'], scopes: [], member: true };
const row = (over: Record<string, unknown> = {}) => ({
  what: 'orders.*', holds: 'orders', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person',
  readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted', lossRisk: 'only-copy',
  personalData: 'no', why: 'because.', ...over,
});
const mapOf = (over: Record<string, unknown> = {}) => ({
  spec: DATA_MAP_SPEC, what: 'A shop.', usedFor: 'Selling.', form: 'one-person', arrangement: 'Memory.', machinery: [], leaves: [],
  held: [row()], elsewhere: [], ...over,
});
const stored = (over: Record<string, unknown> = {}) => ({ ...mapOf(over), source: 'declared', at: AT }) as unknown as DataMap;

let node: AiUnitNode;
let auth: Record<string, unknown>;
const inPerson = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const operator = { sub: 'olga', owner: 'olga', roles: ['owner', 'operator'], scopes: [] };

const newApp = (filename: string, over: Partial<AppRecord> = {}) => node.storage.createApp({
  ownerGaii: ALICE, ownerName: 'alice', filename, versionNumber: 1, manifest: { name: filename } as AppRecord['manifest'],
  mimeType: 'text/html', size: 10, data: Buffer.from('<html></html>'), createdAt: AT, ...over,
} as AppRecord);
const keyOf = (id: string) => `apps.${id}.datamap`;
const visibility = async (id: string) => (await node.storage.getMemory(ALICE, keyOf(id)))?.visibility;
const putRaw = (id: string, value: unknown) => node.storage.setMemory({
  key: keyOf(id), ownerGaii: ALICE, value, visibility: 'public', tags: ['datamap'], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
} as never);
async function call(as: Record<string, unknown>, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, any> }> {
  auth = as;
  const res = await fetch(`${node.base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as Record<string, any> };
}

beforeEach(async () => {
  node = await aiUnitNode({
    nodeId: NODE, settings: null, config: { aiProvenance: false } as never,
    routers: (config, storage) => {
      const signIn = Router();
      signIn.use((req, _res, next) => { req.auth = auth as never; next(); });
      return [signIn, dataMapRouter(config, storage), appsRouter(config, storage, new Map())];
    },
  });
  await node.storage.createOwner({ name: 'olga', displayName: 'olga', publicKey: 'pk-olga', roles: ['owner', 'operator'], createdAt: AT } as never);
});
afterEach(() => node.close());

describe('the map of an app the operator hid', () => {
  const hide = (hidden: boolean) => call(operator, 'POST', '/v1/admin/apps/alice/shop.html/moderate', { hidden, reason: 'a check' });
  beforeEach(async () => {
    await newApp('shop.html');
    expect(await stateProgramMap(node.storage, node.config, owner, 'alice/shop.html', mapOf() as never, AT)).not.toHaveProperty('refusal');
    expect(await visibility('shop')).toBe('public');
  });

  it('becomes private with the hide, stays private at the next write, and the owner still reads and writes it', async () => {
    expect((await hide(true)).status).toBe(200);
    expect(await visibility('shop')).toBe('private');
    const put = await call(inPerson, 'PUT', '/v1/datamap/apps/alice/shop.html', mapOf({ what: 'New words.' }));
    expect(put.status).toBe(200);
    expect(await visibility('shop')).toBe('private');
    const read = await call(inPerson, 'GET', '/v1/datamap/apps/alice/shop.html');
    expect([read.status, read.body.data.data_map.what]).toEqual([200, 'New words.']);
  });

  it('is public again at the next write after the operator lifts the hide', async () => {
    await hide(true);
    await hide(false);
    await call(inPerson, 'PUT', '/v1/datamap/apps/alice/shop.html', mapOf());
    expect(await visibility('shop')).toBe('public');
  });
});

describe('the once-only step over the maps of closed apps', () => {
  it('closes the map of an app that is only hidden, and leaves an open app\'s map public', async () => {
    await newApp('hidden.html');
    await newApp('open.html');
    await node.storage.setAppOperatorHidden(ALICE, 'hidden.html', true, { by: 'olga', at: AT });
    await putRaw('hidden', stored());
    await putRaw('open', stored());
    expect(await closeMapsOfClosedAppsOnce(node.storage, node.config)).toEqual({ closed: 1 });
    expect([await visibility('hidden'), await visibility('open')]).toEqual(['private', 'public']);
  });

  it('closes a map that a schema lock would not store again, with its content unchanged', async () => {
    await newApp('locked.html');
    await node.storage.setAppListing(ALICE, 'locked.html', 'unlisted');
    await putRaw('locked', stored());
    await node.storage.setSchema({
      keyPattern: keyOf('locked'), applyTo: 'exact', schemaJson: { type: 'object', required: ['another'] }, schemaMode: 'open',
      lockedBy: ALICE, setAt: AT, updatedAt: AT, account: 'alice',
    });
    expect(await closeMapsOfClosedAppsOnce(node.storage, node.config)).toEqual({ closed: 1 });
    expect(await node.storage.getMemory(ALICE, keyOf('locked'))).toMatchObject({ visibility: 'private', value: { what: 'A shop.' } });
  });

  it('goes on after an app whose record cannot be written, and tries that one again at the next start', async () => {
    const ids = ['a', 'b', 'c'];
    for (const id of ids) {
      await newApp(`${id}.html`);
      await node.storage.setAppListing(ALICE, `${id}.html`, 'unlisted');
      await putRaw(id, stored());
    }
    const failing = new Proxy(node.storage, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const key = (args[0] as { key?: string } | undefined)?.key;
          if (['setMemory', 'setMemoryIfVersion'].includes(String(name)) && key?.startsWith('apps.') && failFor.has(key)) return Promise.reject(new Error('disk'));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as Storage;
    for (const failedId of ids) {
      failFor = new Set([keyOf(failedId)]);
      await expect(closeMapsOfClosedAppsOnce(failing, node.config)).rejects.toThrow();
      expect(await Promise.all(ids.map(visibility))).toEqual(ids.map(id => (id === failedId ? 'public' : 'private')));
      failFor = new Set();
      expect(await closeMapsOfClosedAppsOnce(failing, node.config)).toEqual({ closed: 1 });
      expect(await visibility(failedId)).toBe('private');
      for (const id of ids) await putRaw(id, stored());
      for (const r of await node.storage.listMemory(`system@${NODE}`, { prefix: 'migrations.' })) await node.storage.deleteMemory(`system@${NODE}`, r.key);
    }
  });
  let failFor = new Set<string>();
});

describe('the stamp an app list carries', () => {
  const LONG = 'x'.repeat(200_000);
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));

  it.each([
    ['form', { form: LONG }],
    ['a machinery word', { machinery: [LONG] }],
    ['many machinery words', { machinery: Array.from({ length: 5_000 }, (_, i) => `word-${i}`) }],
    ['a place', { held: [row({ where: LONG })] }],
    ['many places', { held: Array.from({ length: 1_000 }, (_, i) => row({ what: `k${i}.*`, where: `place-${i}` })) }],
    ['row names with a wrong value', { held: Array.from({ length: 1_000 }, (_, i) => row({ what: `${i}-${'n'.repeat(300)}`, kind: 'unknown-kind' })) }],
    ['a wrong value', { held: [row({ kind: LONG })] }],
    ['a domain', { held: [row({ domains: [LONG] })] }],
  ])('stays small when the map has %s at any length, and the map is stored whole', async (_name, over) => {
    await newApp('shop.html');
    const put = await call(inPerson, 'PUT', '/v1/datamap/apps/alice/shop.html', mapOf(over));
    expect([put.status, put.body.error?.message]).toEqual([200, undefined]);
    const app = (await node.storage.getApp(ALICE, 'shop.html'))!;
    expect(bytes(app.manifest.dataMap)).toBeLessThan(4_000);
    const list = await call(inPerson, 'GET', '/v1/apps');
    expect(bytes(list.body.data.apps)).toBeLessThan(20_000);
    const value = (await node.storage.getMemory(ALICE, keyOf('shop')))!.value as Record<string, unknown>;
    for (const [field, v] of Object.entries(over)) expect(value[field]).toEqual(v);
  });

  it('keeps every known word: a map with each place, machinery word and form reads as before', () => {
    const everywhere = stored({
      held: DATA_LOCATIONS.map(where => row({ where })), machinery: [...MACHINERY_WORDS], leaves: [{ what: 'a', to: 'b', recallable: false }],
    });
    expect(stampFor(everywhere, 'shop', AT).summary).toBe(summariseMap(everywhere));
    for (const form of DATA_MAP_FORMS) expect(stampFor(stored({ form }), 'shop', AT).form).toBe(form);
    expect(stampFor(stored({ form: 'a-form-of-its-own' }), 'shop', AT).form).toBe('a-form-of-its-own');
  });
});

describe('a map whose fields are of a wrong type', () => {
  it.each([
    ['held is a text', { held: 'orders' }],
    ['held is absent', { held: undefined }],
    ['held has entries that are no rows', { held: [null, 'orders', 5, row()] }],
    ['a row without why and with a number as its name', { held: [row({ why: undefined, what: 5 })] }],
    ['the texts are numbers', { what: 1, usedFor: 2, arrangement: 3, form: 4 }],
    ['the lists are texts', { machinery: 'ai-generation', leaves: 'mail', elsewhere: 'crm' }],
    ['the lists hold nothing', { machinery: null, leaves: null, elsewhere: null }],
  ])('is read, checked and stamped when %s', async (_name, over) => {
    await newApp('shop.html');
    const map = stored(over);
    expect(typeof stampFor(map, 'shop', AT).summary).toBe('string');
    expect(Array.isArray(checkMap(map, AT).findings)).toBe(true);
    await putRaw('shop', JSON.parse(JSON.stringify(map)));
    const read = await call(inPerson, 'GET', '/v1/datamap/apps/alice/shop.html');
    expect(read.status).toBe(200);
  });

  it('is not written back by an agent tie, which would delete the rows nobody can read', async () => {
    await newApp('shop.html');
    await node.storage.createAgent({
      gaii: `claude#${ALICE}`, name: 'claude', owner: 'alice', nodeId: NODE, scopes: ['memory:write'], capabilities: [],
      publicKey: 'pk-claude', status: 'active', trustScore: 1, morselBalance: 0, createdAt: AT, lastSeen: AT,
    } as never);
    const held = ['orders and customers', row()];
    await putRaw('shop', stored({ held }));
    const tie = await call(inPerson, 'PUT', '/v1/datamap/apps/alice/shop.html/agents/claude', {});
    expect([tie.status, tie.body.error?.code]).toEqual([422, 'INVALID_INPUT']);
    expect((await node.storage.getMemory(ALICE, keyOf('shop')))!.value).toMatchObject({ held });
  });

  it('says that rows nobody can read are not "nothing"', () => {
    const map = stored({ held: 'orders and customers' });
    expect(stampFor(map, 'shop', AT).summary).not.toBe('Stores nothing.');
    expect(checkMap(map, AT).findings.map(f => f.code)).toContain('DATAMAP_NO_ROWS');
  });
});
