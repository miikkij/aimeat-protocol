/**
 * @file test/unit/cortex-holder-freed-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description After an account is erased, an app that loaded its cortex library loads another account's
 *   library at the same address only when the app's owner allowed it, whatever the order of events:
 *   - the other account installed its library of the same name before the erasure, so no install follows it;
 *   - the erased account held the plain address through `<account>/<name>`;
 *   - the account name is registered again and the same cortex is installed under it.
 *   The same holds when the account that answered the plain address through `<account>/<name>` uninstalls.
 *   Only an account whose library the app loaded, or that the app's owner allowed, comes back with no
 *   question, whoever answered between. An erasure takes the account's name out of the node's records of it.
 *   The library route runs on express over a real storage, with the real installs, erasure and decision.
 *
 *   FAIL FIRST, 2026-12-28: the seven "asks" tests were red on the old code (the library was served and no
 *   question was filed); the "KEPT" tests were green. The tests of the last group were red on the
 *   code of v1.1.0 (the library was served or held for the wrong account, or a record named the erased
 *   one), except the one of the moved app, which was green.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-holder-freed-address.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-30 — An approval that arrives before the question's id is on the holder record.
 *   v1.2.0 — 2026-12-28 — The return of an account in every order of events, and the erased name in the records.
 *   v1.1.0 — 2026-12-28 — The uninstall of the account that answered the plain address.
 *   v1.0.0 — 2026-12-28 — Initial (security review portions 85 and 86, F-3 and F-4).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { holdFirst, twoProviders, until, NODE, type Held, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { cortexRouter } from '../../src/routes/cortex.js';
import { activateCortex, deleteCortex, installCortex } from '../../src/services/cortex/lifecycle.js';
import { moveAppInHolderChanges } from '../../src/services/cortex/holder-change.js';
import { upsertCortex } from '../../src/services/cortex/upsert.js';
import { seedBundledCortexes } from '../../src/services/cortex/seeder.js';
import { refreshAppDependencies } from '../../src/services/dependency-map.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';

requirePostgresWhenAsked('cortex-holder-freed-address');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
const ghii = (name: string): string => `${name}@${NODE}`;
let base = '';
let config: AimeatConfig;
let server: http.Server;
let storage: TestStorage;

beforeAll(async () => {
  setThisNodeId(NODE);
  const app = express();
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: base, extensionMaxInstalled: 10_000 } as AimeatConfig;
  app.use((req, res, next) => cortexRouter(config, storage)(req, res, next));
}, 60_000);
afterAll(async () => {
  setThisNodeId(null);
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
});

async function register(name: string, createdAt: string): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
  await storage.createGHII({
    ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt,
  });
}
const installer = (name: string) => ({ ownerName: name, gaii: ghii(name), identity: ghii(name), isOperator: false });
/** Install and activate `asked` for `owner`; answers the stored name. */
async function install(owner: string, asked: string): Promise<string> {
  const manifest = ['apiVersion: cortex.aimeat.org/v1', 'kind: Extension', 'metadata:', `  name: ${asked}`, `  namespace: ${owner}`,
    'spec:', '  version: 1.0.0', '  components:', '    - type: lib', '      name: demo', '      filename: demo.js', '      exports: [demo]'].join('\n');
  const out = await installCortex({ storage, config }, installer(owner), { manifest, libs: { 'demo.js': `window.demo = '${owner}';` } });
  if (!out.ok) throw new Error(JSON.stringify(out));
  const name = (await storage.listCortexExtensions({})).find(c => c.installedBy === owner && (c.name === asked || c.name.endsWith(`/${asked}`)))!.name;
  const on = await activateCortex({ storage, config }, installer(owner), name);
  if (!on.ok) throw new Error(JSON.stringify(on));
  return name;
}
/** An app of `owner` that loads the library at `/v1/cortex/<address>/libs/demo.js`. */
async function app(owner: string, address: string, createdAt: string): Promise<string> {
  const filename = `uses${randomUUID().slice(0, 8)}.html`;
  const data = Buffer.from(`<!doctype html><html><head><script src="/v1/cortex/${address}/libs/demo.js"></script></head><body>x</body></html>`);
  const row = {
    ownerGaii: ghii(owner), ownerName: owner, filename, versionNumber: 1, forkable: true,
    manifest: { name: 'Uses', description: 'Uses a library', version: '1.0.0', category: 'utility', tags: [], authorDisplay: owner, usesCortex: [] },
    mimeType: 'text/html', size: data.length, data, createdAt,
  };
  await storage.createApp(row as never);
  await refreshAppDependencies(storage, row as never);
  return `${owner}/${filename}`;
}
async function load(address: string, fromApp?: string): Promise<string> {
  const res = await fetch(`${base}/v1/cortex/${address}/libs/demo.js`, fromApp ? { headers: { Referer: `${base}/v1/apps/${fromApp}?mode=inline` } } : {});
  return res.status === 200 ? (/'(.*)'/.exec(await res.text())?.[1] ?? '?') : String(res.status);
}
const questions = async (owner: string) => (await listPublishRequests(storage, ghii(owner))).filter(r => r.kind === 'cortex-holder');
/** The owner has one question, allows it, and it is accepted. */
async function allow(owner: string, holder: string): Promise<void> {
  await until(async () => (await questions(owner)).length > 0, 'the question');
  const [ask, ...more] = await questions(owner);
  expect(more).toEqual([]);
  expect(ask!.target).toMatchObject({ holder });
  const caller = callerFromAuth({ sub: owner, owner, roles: ['owner'], scopes: [] } as never, NODE, storage);
  expect(await decidePublishRequest({ storage, config }, { caller }, ask!.id, 'approve')).toMatchObject({ ok: true });
  expect((await questions(owner))[0]!.state).toBe('approved');
}

describe.each(names)('a library address after its account was erased: %s', (which) => {
  let carol = '', dave = '', erin = '', lib = '';
  beforeEach(async () => {
    storage = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    [carol, dave, erin, lib] = [`carol${tag}`, `dave${tag}`, `erin${tag}`, `recipes-${tag}`];
    for (const name of [carol, dave, erin]) await register(name, ago(60));
  });

  it('asks before the plain address loads the library of an account that installed it before the erasure', async () => {
    expect(await install(dave, lib)).toBe(lib);
    expect(await install(erin, lib)).toBe(`${erin}/${lib}`);
    const uses = await app(carol, lib, ago(30));
    const erins = await app(erin, lib, ago(30));
    expect(await load(lib, uses)).toBe(dave);
    await eraseOwner(storage, NODE, dave, config);

    expect(await load(lib, uses)).toBe('404');
    expect(await load(`${lib}@1.0.0`, uses)).toBe('404');
    // KEPT: a request from no app, erin's own app, and an app made after the change.
    expect(await load(lib)).toBe(erin);
    expect(await load(lib, erins)).toBe(erin);
    expect(await load(lib, await app(carol, lib, new Date(Date.now() + 1000).toISOString()))).toBe(erin);
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('asks when the erased account answered the plain address by its full name', async () => {
    expect(await install(dave, `${dave}/${lib}`)).toBe(`${dave}/${lib}`);
    expect(await install(erin, lib)).toBe(`${erin}/${lib}`);
    const uses = await app(carol, lib, ago(30));
    expect(await load(lib, uses)).toBe(dave);
    await eraseOwner(storage, NODE, dave, config);

    expect(await load(lib, uses)).toBe('404');
    expect(await load(lib)).toBe(erin);
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('KEPT: the erasure of an account that did not answer the plain address asks nobody', async () => {
    await install(dave, lib);
    await install(erin, lib);
    const uses = await app(carol, lib, ago(30));
    await eraseOwner(storage, NODE, erin, config);
    expect(await load(lib, uses)).toBe(dave);
    expect(await questions(carol)).toEqual([]);
  }, 60_000);

  it('asks before the exact address loads the library of the next holder of the account name', async () => {
    await install(erin, lib);
    expect(await install(dave, lib)).toBe(`${dave}/${lib}`);
    const uses = await app(carol, `${dave}/${lib}`, ago(30));
    expect(await load(`${dave}/${lib}`, uses)).toBe(dave);
    await eraseOwner(storage, NODE, dave, config);
    expect(await load(`${dave}/${lib}`, uses)).toBe('404');
    await register(dave, new Date().toISOString());
    expect(await install(dave, lib)).toBe(`${dave}/${lib}`);

    expect(await load(`${dave}/${lib}`, uses)).toBe('404');
    expect(await load(`${dave}/${lib}`)).toBe(dave);
    await allow(carol, dave);
    expect(await load(`${dave}/${lib}`, uses)).toBe(dave);
  }, 60_000);

  it('asks also when the next holder of the account name takes the plain name', async () => {
    expect(await install(dave, lib)).toBe(lib);
    const exact = await app(carol, `${dave}/${lib}`, ago(30));
    expect(await load(`${dave}/${lib}`, exact)).toBe(dave);
    await eraseOwner(storage, NODE, dave, config);
    await register(dave, new Date().toISOString());
    expect(await install(dave, lib)).toBe(lib);

    expect(await load(`${dave}/${lib}`, exact)).toBe('404');
    await allow(carol, dave);
    expect(await load(`${dave}/${lib}`, exact)).toBe(dave);
  }, 60_000);

  it('KEPT: an account that uninstalls and installs its own again asks nobody, at either address', async () => {
    await install(erin, lib);
    for (const owner of [erin, dave]) {
      const stored = await install(owner, `${owner}/${owner === erin ? 'other' : lib}`);
      // One app from before the account, whose later version began to load the library, and one from after.
      const uses = [await app(carol, stored, ago(90)), await app(carol, stored, ago(30))];
      expect(await deleteCortex({ storage, config }, installer(owner), stored, { force: true })).toMatchObject({ ok: true });
      expect(await load(stored, uses[0])).toBe('404');
      expect(await install(owner, stored)).toBe(stored);
      for (const a of uses) expect(await load(stored, a)).toBe(owner);
    }
    expect(await questions(carol)).toEqual([]);
  }, 60_000);
});

describe.each(names)('a plain library address after the account that answered it uninstalled: %s', (which) => {
  let carol = '', dave = '', erin = '', lib = '';
  const uninstall = async (owner: string, stored: string): Promise<void> =>
    expect(await deleteCortex({ storage, config }, installer(owner), stored, { force: true })).toMatchObject({ ok: true });
  beforeEach(async () => {
    storage = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    [carol, dave, erin, lib] = [`carol${tag}`, `dave${tag}`, `erin${tag}`, `recipes-${tag}`];
    for (const name of [carol, dave, erin]) await register(name, ago(60));
    expect(await install(dave, `${dave}/${lib}`)).toBe(`${dave}/${lib}`);
  });

  it('asks before it loads the library of the next account that has one of that name', async () => {
    expect(await install(erin, lib)).toBe(`${erin}/${lib}`);
    const uses = await app(carol, lib, ago(30));
    const erins = await app(erin, lib, ago(30));
    expect(await load(lib, uses)).toBe(dave);
    await uninstall(dave, `${dave}/${lib}`);

    expect(await load(lib, uses)).toBe('404');
    expect(await load(`${lib}@1.0.0`, uses)).toBe('404');
    // KEPT: a request from no app, erin's own app, her exact address, and an app made after the change.
    expect(await load(lib)).toBe(erin);
    expect(await load(lib, erins)).toBe(erin);
    expect(await load(`${erin}/${lib}`, uses)).toBe(erin);
    expect(await load(lib, await app(carol, lib, new Date(Date.now() + 1000).toISOString()))).toBe(erin);
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('asks when the next account installs after the uninstall and takes the plain name', async () => {
    const uses = await app(carol, lib, ago(30));
    await uninstall(dave, `${dave}/${lib}`);
    expect(await load(lib, uses)).toBe('404');
    expect(await questions(carol)).toEqual([]);
    expect(await install(erin, lib)).toBe(lib);

    expect(await load(lib, uses)).toBe('404');
    expect(await load(lib)).toBe(erin);
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('asks when the account was erased after its uninstall and another person registered its name', async () => {
    const uses = await app(carol, lib, ago(30));
    await uninstall(dave, `${dave}/${lib}`);
    await eraseOwner(storage, NODE, dave, config);
    // No row that stays names the erased person.
    expect((await storage.getReleasedComponentName('cortex', lib))?.holder ?? '').not.toContain(dave);
    expect(await storage.getReleasedComponentName('cortex', `${dave}/${lib}`)).toBeNull();
    await register(dave, new Date().toISOString());
    expect(await install(dave, `${dave}/${lib}`)).toBe(`${dave}/${lib}`);

    expect(await load(lib, uses)).toBe('404');
    await allow(carol, dave);
    expect(await load(lib, uses)).toBe(dave);
  }, 60_000);

  it('KEPT: the holder\'s own reinstall asks nobody, by its full name and by the plain one', async () => {
    const uses = await app(carol, lib, ago(30));
    for (const asked of [`${dave}/${lib}`, lib]) {
      await uninstall(dave, `${dave}/${lib}`);
      const stored = await install(dave, asked);
      expect(await load(lib, uses)).toBe(dave);
      expect(await load(`${dave}/${lib}`, uses)).toBe(dave);
      expect(stored).toBe(asked);
    }
    expect(await questions(carol)).toEqual([]);
  }, 60_000);

  it('KEPT: a holder who installs again after another account answered has the address back, with no question about it', async () => {
    await install(erin, lib);
    const uses = await app(carol, lib, ago(30));
    await uninstall(dave, `${dave}/${lib}`);
    expect(await load(lib, uses)).toBe('404');
    await until(async () => (await questions(carol)).length > 0, 'the question about erin');
    expect(await install(dave, `${dave}/${lib}`)).toBe(`${dave}/${lib}`);

    expect(await load(lib, uses)).toBe(dave);
    expect(await load(lib)).toBe(dave);
    expect((await questions(carol)).map(r => r.target)).toMatchObject([{ holder: erin }]);
  }, 60_000);

  it('KEPT: an app that never loaded the earlier library, and the uninstall of one that did not answer, ask nobody', async () => {
    await install(erin, lib);
    const uses = await app(carol, lib, ago(30));
    await uninstall(erin, `${erin}/${lib}`);
    expect(await load(lib, uses)).toBe(dave);
    expect(await install(erin, lib)).toBe(`${erin}/${lib}`);
    const other = await app(carol, `other-${lib}`, ago(30));
    await uninstall(dave, `${dave}/${lib}`);
    expect(await load(lib, other)).toBe(erin);
    expect(await questions(carol)).toEqual([]);
  }, 60_000);

  it('KEPT: an app whose owner has a copy of their own goes on loading it', async () => {
    expect(await install(carol, lib)).toBe(`${carol}/${lib}`);
    expect(await install(erin, lib)).toBe(`${erin}/${lib}`);
    const [plain, exact] = [await app(carol, lib, ago(30)), await app(carol, `${carol}/${lib}`, ago(30))];
    await uninstall(dave, `${dave}/${lib}`);
    expect(await load(`${carol}/${lib}`, exact)).toBe(carol);
    expect(await load(lib, plain)).toBe(carol);
    expect(await questions(carol)).toEqual([]);
  }, 60_000);

  it('KEPT: an operator\'s replacement of a library the node ships asks nobody', async () => {
    const shipped = 'aimeat-dag';
    const text = async (fromApp: string): Promise<string> => {
      const res = await fetch(`${base}/v1/cortex/${shipped}/libs/${shipped}.js`, { headers: { Referer: `${base}/v1/apps/${fromApp}?mode=inline` } });
      return res.status === 200 ? res.text() : String(res.status);
    };
    await seedBundledCortexes(storage, `system@${NODE}`);
    const uses = await app(carol, shipped, ago(30));
    const original = await text(uses);
    expect(original.length).toBeGreaterThan(1000);
    const operator = { ...installer(erin), isOperator: true };
    const manifest = (await storage.getCortexExtension(shipped))!.manifest.replace(/^(\s+version: ).*$/m, '$1"99.0.0"');
    const put = await upsertCortex({ storage, config }, operator, { name: shipped, manifest, libs: { [`${shipped}.js`]: '/* replaced */' } });
    expect(put).toMatchObject({ ok: true });
    expect(await text(uses)).toBe('/* replaced */');
    // Removed, the plain address serves nothing until the node ships it again.
    expect(await deleteCortex({ storage, config }, operator, shipped, { force: true })).toMatchObject({ ok: true });
    expect(await text(uses)).toBe('404');
    await seedBundledCortexes(storage, `system@${NODE}`);
    expect(await text(uses)).toBe(original);
    expect(await questions(carol)).toEqual([]);
  }, 60_000);
});

describe.each(names)('an account that comes back to a plain library address: %s', (which) => {
  let carol = '', dave = '', erin = '', frank = '', lib = '', uses = '';
  const own = (owner: string): string => `${owner}/${lib}`;
  const put = (owner: string): Promise<string> => install(owner, own(owner));
  const uninstall = async (owner: string): Promise<void> =>
    expect(await deleteCortex({ storage, config }, installer(owner), own(owner), { force: true })).toMatchObject({ ok: true });
  const holdersAsked = async (): Promise<string[]> => (await questions(carol)).map(r => String(r.target.holder)).sort();
  /** The node's holder records that name `name`, in the key or in the value. */
  const naming = async (name: string): Promise<string[]> => (await storage.listMemory(`system@${NODE}`, { prefix: 'cortex.holder-change.' }))
    .filter(r => JSON.stringify([r.key, r.value]).includes(name)).map(r => r.key);
  beforeEach(async () => {
    storage = storageOf(which);
    const tag = randomUUID().slice(0, 8);
    [carol, dave, erin, frank, lib] = [`carol${tag}`, `dave${tag}`, `erin${tag}`, `frank${tag}`, `recipes-${tag}`];
    for (const name of [carol, dave, erin, frank]) await register(name, ago(60));
    await put(dave);
    await put(erin);
    uses = await app(carol, lib, ago(30));
    expect(await load(lib, uses)).toBe(dave);
  });

  it('asks when the next account uninstalls and installs its own again before the first load', async () => {
    await uninstall(dave);
    await uninstall(erin);
    await put(erin);
    expect(await questions(carol)).toEqual([]);
    expect(await load(lib, uses)).toBe('404');
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('asks for the same after an erasure of the first holder', async () => {
    await eraseOwner(storage, NODE, dave, config);
    await uninstall(erin);
    await put(erin);
    expect(await load(lib, uses)).toBe('404');
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);

  it('asks when an account that was not allowed comes back after a third one answered', async () => {
    await put(frank);
    await uninstall(dave);
    expect(await load(lib, uses)).toBe('404');
    await uninstall(erin);
    expect(await load(lib, uses)).toBe('404');
    await put(erin);
    expect(await load(lib)).toBe(erin);
    expect(await load(lib, uses)).toBe('404');
  }, 60_000);

  it('asks about the first holder for an app made while the next account answered', async () => {
    await uninstall(dave);
    expect(await load(lib)).toBe(erin);
    const later = await app(carol, lib, new Date().toISOString());
    expect(await load(lib, later)).toBe(erin);
    await put(dave);
    expect(await load(lib, later)).toBe('404');
    // KEPT: the app that loaded his library has it back.
    expect(await load(lib, uses)).toBe(dave);
    await until(async () => (await holdersAsked()).length > 0, 'the question about dave');
    expect(await holdersAsked()).toEqual([dave]);
  }, 60_000);

  it('KEPT: an account the app owner allowed, and the first holder, come back with no new question', async () => {
    await uninstall(dave);
    expect(await load(lib, uses)).toBe('404');
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
    await uninstall(erin);
    await put(erin);
    expect(await load(lib, uses)).toBe(erin);
    await uninstall(erin);
    await put(dave);
    expect(await load(lib, uses)).toBe(dave);
    expect(await holdersAsked()).toEqual([erin]);
  }, 60_000);

  it('KEPT: an app that moved to another owner has the first holder\'s library back, and waits for the next account\'s', async () => {
    await uninstall(dave);
    expect(await load(lib, uses)).toBe('404');
    const moved = uses.replace(carol, frank);
    await moveAppInHolderChanges(storage, config, uses, moved);
    expect(await load(lib, moved)).toBe('404');
    await put(dave);
    expect(await load(lib, moved)).toBe(dave);
  }, 60_000);

  it('no record of the node names an account after its erasure, and the app owner is still asked', async () => {
    const exact = await app(carol, own(dave), ago(30));
    await eraseOwner(storage, NODE, dave, config);
    expect(await load(lib, uses)).toBe('404');
    await register(dave, new Date().toISOString());
    await put(dave);
    expect(await load(own(dave), exact)).toBe('404');
    expect((await naming(dave)).length).toBeGreaterThan(0);
    await eraseOwner(storage, NODE, dave, config);
    expect(await naming(dave)).toEqual([]);
    // The question about erin stands, and the erasure of the account it is about ends with the next one asked.
    expect(await load(lib, uses)).toBe('404');
    expect(await holdersAsked()).toContain(erin);
    expect((await naming(erin)).length).toBeGreaterThan(0);
    await put(frank);
    await eraseOwner(storage, NODE, erin, config);
    expect(await naming(erin)).toEqual([]);
    expect(await load(lib)).toBe(frank);
    expect(await load(lib, uses)).toBe('404');
    await until(async () => (await holdersAsked()).includes(frank), 'the question about frank');
  }, 60_000);

  /** Hold the write that puts the id of carol's question on the holder record: the question is filed and can be answered. */
  const holdTheId = (): Held => holdFirst(storage, 'setMemoryIfVersion', 'before', ([record]) => {
    const { key, value } = record as { key: string; value: { owners?: Record<string, { request_id: string | null }> } };
    return key === `cortex.holder-change.${lib}` && !!value.owners?.[carol]?.request_id;
  });
  const approve = async (id: string): Promise<{ ok: boolean }> => decidePublishRequest(
    { storage, config }, { caller: callerFromAuth({ sub: carol, owner: carol, roles: ['owner'], scopes: [] } as never, NODE, storage) }, id, 'approve');

  it('takes an approval that arrives before the id of the question is on the holder record', async () => {
    const held = holdTheId();
    try {
      await uninstall(dave);
      expect(await load(lib, uses)).toBe('404');
      await held.began;
      const [ask] = await questions(carol);
      const answered = await approve(ask!.id);
      held.release();
      expect(answered).toMatchObject({ ok: true });
      expect((await questions(carol)).map(r => r.state)).toEqual(['approved']);
      expect(await load(lib, uses)).toBe(erin);
    } finally { held.release(); held.restore(); }
  }, 60_000);

  it('KEPT: such an approval does not cover an app that came to the owner after the question was filed', async () => {
    const franks = await app(frank, lib, ago(30));
    const held = holdTheId();
    try {
      await uninstall(dave);
      expect(await load(lib, uses)).toBe('404');
      await held.began;
      const [ask] = await questions(carol);
      const moved = franks.replace(frank, carol);
      await moveAppInHolderChanges(storage, config, franks, moved);
      const answered = await approve(ask!.id);
      held.release();
      expect(answered).toMatchObject({ ok: false, status: 409 });
      expect(await load(lib, moved)).toBe('404');
    } finally { held.release(); held.restore(); }
  }, 60_000);

  it('an approval does not cover the next person who registers the holder\'s name while it is applied', async () => {
    await uninstall(dave);
    expect(await load(lib, uses)).toBe('404');
    const idWritten = async (): Promise<boolean> => {
      const row = await storage.getMemory(`system@${NODE}`, `cortex.holder-change.${lib}`);
      return !!(row!.value as { owners: Record<string, { request_id: string | null }> }).owners[carol]?.request_id;
    };
    await until(idWritten, 'the id of the question');
    const [ask] = await questions(carol);
    const held = holdFirst(storage, 'getMemory', 'before', a => a[1] === `cortex.holder-change.${lib}`);
    try {
      const deciding = approve(ask!.id);
      await held.began;
      await eraseOwner(storage, NODE, erin, config);
      await register(erin, new Date().toISOString());
      await put(erin);
      held.release();
      expect(await deciding).toMatchObject({ ok: false, status: 409 });
      expect(await load(lib, uses)).toBe('404');
    } finally { held.release(); held.restore(); }
  }, 60_000);

  it('KEPT: the erasure of an account whose library an app had loaded keeps the wait of the other apps', async () => {
    const hers = await app(frank, lib, ago(30));
    await uninstall(dave);
    expect(await load(lib, uses)).toBe('404');
    await until(async () => (await holdersAsked()).length > 0, 'the question about erin');
    expect((await naming(dave)).length).toBeGreaterThan(0);
    await eraseOwner(storage, NODE, dave, config);
    await eraseOwner(storage, NODE, frank, config);
    expect([...await naming(dave), ...await naming(frank)]).toEqual([]);
    expect(hers).toContain(frank);
    expect(await load(lib, uses)).toBe('404');
    await allow(carol, erin);
    expect(await load(lib, uses)).toBe(erin);
  }, 60_000);
});
