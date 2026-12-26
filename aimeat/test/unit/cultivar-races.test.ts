/**
 * @file test/unit/cultivar-races.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cultivar under two requests at once, and what one account may hold (security review
 *   portion 71):
 *   - F-bce7bc238e: the first offer of a name that loses to another account's first offer of the same
 *     name answers NAME_TAKEN, takes over none of the winner's versions and leaves the winner's promises;
 *   - coherence Q3: a removal that meets an offer of a new version removes nothing, so no version's
 *     text is left without its part;
 *   - F-9b64898ceb: the harvest queue names no part behind an urgent version that the caller may not read;
 *   - F-34313d6537: one account runs one set of promises at a time; another account runs beside it.
 *
 *   Real SQLite store, real services; the browser run itself (runPromises) is replaced by a held one.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/cultivar-races.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { hashOf } from '../../src/services/cultivar/marks.js';

let release: (() => void) | null = null;
const runs: string[] = [];
vi.mock('../../src/services/cultivar/internal/promise-run.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/cultivar/internal/promise-run.js')>();
  return {
    ...real,
    runPromises: async (_config: unknown, input: { text: string; promisesHash: string }) => {
      runs.push(input.text);
      if (release === null) await new Promise<void>((done) => { release = done; });
      return { ran: true, at: new Date().toISOString(), promises_hash: input.promisesHash, results: [{ name: 'x', since: 1, ok: true, note: '' }] };
    },
  };
});
const { offerPart, removePart, setPartStatus, tryText } = await import('../../src/services/cultivar/service.js');
const { harvestQueue } = await import('../../src/services/cultivar/overview.js');
const { readPart, readPromises, cultivarOwner, partRecordKey } = await import('../../src/services/cultivar/internal/store.js');

const NODE = 'node-test';
let storage: Storage;
let config: AimeatConfig;
const deps = (s: Storage = storage) => ({ storage: s, config });

async function account(name: string): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z';
  await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
}
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
const card = (name: string) => ({
  name, job: 'Reads a thing.', use: 'general' as const, use_when: 'When a thing is read.', not_when: 'Never for other things.',
  entry_points: ['read()'], origin: { note: 'cut from an app' },
});
const first = (who: string, name: string, text: string, script = `promise(1, "${who}", () => true);`) =>
  ({ part: card(name), text, promises: { script }, run: false });

/** The storage, with `hook` run once just after the first read of `key` and before the caller sees it. */
function afterFirstRead(key: string, hook: () => Promise<unknown>): Storage {
  let done = false;
  return new Proxy(storage, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop !== 'getMemory') return typeof v === 'function' ? v.bind(target) : v;
      return async (owner: string, k: string) => {
        const r = await target.getMemory(owner, k);
        if (!done && k === key) { done = true; await hook(); }
        return r;
      };
    },
  });
}

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  await account('alice');
  await account('bob');
  runs.length = 0;
  release = () => undefined;   // runs answer at once unless a test holds them
});
afterEach(() => { (storage as unknown as SqliteStorage).close(); });

describe('the first offer of a name, two accounts at once (F-bce7bc238e)', () => {
  it('the later writer gets NAME_TAKEN and the part stays the first claimant\'s, with its promises', async () => {
    const raced = afterFirstRead(partRecordKey('zip-read'), () => offerPart(deps(), person('bob'), first('bob', 'zip-read', 'export const bob = 1;')));
    const out = await offerPart(deps(raced), person('alice'), first('alice', 'zip-read', 'export const alice = 1;'));
    expect(out).toMatchObject({ ok: false, status: 409, code: 'NAME_TAKEN' });
    const part = (await readPart(deps(), 'zip-read'))!;
    expect(part.offered_by_owner).toBe(`bob@${NODE}`);
    expect(part.versions.map((v) => v.hash)).toEqual([hashOf('export const bob = 1;')]);
    expect((await readPromises(deps(), 'zip-read'))!.script).toBe('promise(1, "bob", () => true);');
    // The loser's text is not kept under the winner's part name.
    expect(await storage.getMemory(cultivarOwner(config), `cultivar.text.zip-read.${hashOf('export const alice = 1;')}`)).toBeNull();
  });

  it('use kept: one first offer alone claims the name', async () => {
    expect(await offerPart(deps(), person('alice'), first('alice', 'zip-read', 'export const alice = 1;'))).toMatchObject({ ok: true, status: 201 });
    expect((await readPart(deps(), 'zip-read'))!.offered_by_owner).toBe(`alice@${NODE}`);
  });
});

describe('a removal that meets a new version (coherence Q3)', () => {
  it('leaves no version text without its part', async () => {
    await offerPart(deps(), person('alice'), first('alice', 'zip-read', 'export const v1 = 1;'));
    let edgesRead = false;
    const raced = new Proxy(storage, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver);
        if (prop !== 'listDependencyEdges') return typeof v === 'function' ? v.bind(target) : v;
        return async (filter: unknown) => {
          if (!edgesRead) { edgesRead = true; await offerPart(deps(), person('alice'), { part: { name: 'zip-read' }, text: 'export const v2 = 2;', run: false }); }
          return target.listDependencyEdges(filter as never);
        };
      },
    });
    await removePart(deps(raced), person('alice'), 'zip-read');
    const texts = await storage.listMemory(cultivarOwner(config), { prefix: 'cultivar.text.zip-read.' });
    const part = await readPart(deps(), 'zip-read');
    for (const t of texts) expect(part?.versions.map((v) => v.hash) ?? [], t.key).toContain(t.key.slice(-12));
  });

  it('use kept: a removal alone removes the part whole', async () => {
    await offerPart(deps(), person('alice'), first('alice', 'zip-read', 'export const v1 = 1;'));
    expect(await removePart(deps(), person('alice'), 'zip-read')).toMatchObject({ ok: true, data: { removed: true } });
    expect(await readPart(deps(), 'zip-read')).toBeNull();
    expect(await storage.listMemory(cultivarOwner(config), { prefix: 'cultivar.text.zip-read.' })).toEqual([]);
  });
});

describe('the harvest queue names only parts the caller reads (F-9b64898ceb)', () => {
  async function urgentPart(owner: string, name: string): Promise<string> {
    await offerPart(deps(), person(owner), first(owner, name, `export const ${owner}1 = 1;`));
    await offerPart(deps(), person(owner), { part: { name }, text: `export const ${owner}2 = 2;`, run: false });
    expect(await setPartStatus(deps(), person(owner), name, { urgent: { version: 2, why: `${owner} secret reason` } })).toMatchObject({ ok: true });
    return hashOf(`export const ${owner}1 = 1;`);
  }
  const edge = (app: string, part: string, hash: string) => storage.replaceDependencyEdges('app', app, [{
    fromKind: 'app', fromRef: app, fromVersion: '1', toKind: 'part', toName: part, toVersion: hash, via: 'copy', updatedAt: new Date().toISOString(),
  } as never]);

  it('a private part of another account behind an urgent version is not named', async () => {
    const old = await urgentPart('alice', 'alice-private');
    await edge('bob/app.html', 'alice-private', old);
    const out = await harvestQueue(deps(), person('bob'));
    expect(out).toMatchObject({ ok: true });
    expect(JSON.stringify((out as unknown as { data: { behind_urgent: unknown } }).data.behind_urgent)).not.toContain('alice');
  });

  it('use kept: the caller\'s own part behind an urgent version is named', async () => {
    const old = await urgentPart('bob', 'bob-own');
    await edge('bob/app.html', 'bob-own', old);
    const out = await harvestQueue(deps(), person('bob')) as { ok: true; data: { behind_urgent: Array<{ part: string; urgent: { why: string } }> } };
    expect(out.data.behind_urgent).toEqual([expect.objectContaining({ part: 'bob-own', urgent: expect.objectContaining({ why: 'bob secret reason' }) })]);
  });
});

describe('one promise run at a time per account (F-34313d6537)', () => {
  it('a second try of the same account while one runs answers busy and starts no browser', async () => {
    await offerPart(deps(), person('alice'), first('alice', 'zip-read', 'export const v1 = 1;'));
    await offerPart(deps(), person('bob'), first('bob', 'bob-part', 'export const b1 = 1;'));
    release = null;
    const one = tryText(deps(), person('alice'), 'zip-read', { text: 'export const t1 = 1;' });
    for (let i = 0; i < 50 && runs.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(runs).toEqual(['export const t1 = 1;']);
    const two = await tryText(deps(), person('alice'), 'zip-read', { text: 'export const t2 = 2;' });
    expect(two).toMatchObject({ ok: true, data: { ran: false } });
    expect(runs).toHaveLength(1);
    // Another account runs beside it (use kept).
    const held = release as unknown as () => void;
    release = () => undefined;
    const bobs = await tryText(deps(), person('bob'), 'bob-part', { text: 'export const b2 = 2;' });
    expect(bobs).toMatchObject({ ok: true, data: { ran: true } });
    held();
    expect(await one).toMatchObject({ ok: true, data: { ran: true } });
    // The run ended, so the account runs again.
    expect(await tryText(deps(), person('alice'), 'zip-read', { text: 'export const t3 = 3;' })).toMatchObject({ ok: true, data: { ran: true } });
  });
});
