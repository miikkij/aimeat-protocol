/**
 * @file test/unit/package-account-gone-halfway.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an install, an update and a compose leave when the account is erased while they run
 *   (security review portion 60): each answers ACCOUNT_GONE, takes back every part it made with the
 *   records of an app among them, and stores no package or install for the next holder of the name. The
 *   last two cases hold the uses that stay: an update and an uninstall with a standing account keep the
 *   tool list the person wrote. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/package-account-gone-halfway.test.ts
 * @version-history
 *   2026-12-27 — An ordinary uninstall takes the app's data map too (Jouni, 2026-12-27).
 *   v1.0.0 — 2026-12-26 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, onTestFinished } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { addPackageVersion, createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { composePackageFromApps } from '../../src/services/packages/compose/internal/package-compose.js';
import { composeSet } from '../../src/services/packages/compose/internal/package-compose-set.js';
import { composeWithPublishGate } from '../../src/services/packages/compose/package-publish-ask.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { removePackageInstance } from '../../src/services/packages/install/package-remove.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

requirePostgresWhenAsked('package-account-gone-halfway');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32), packageCreateRole: 'owner',
  extensionMaxInstalled: 10_000, cortexMaxInstalled: 10_000,
} as unknown as AimeatConfig;
const person = (p: People) => ({ owner: p.alice, ownerGhii: p.aliceGhii, sub: p.alice, roles: ['owner'], scopes: [] as string[] });
const csm = (id = 'core') => ({ id, type: 'csm', label: 'Core', dependencies: [], content: JSON.stringify({ fields: ['a'] }) });
const mem = { id: 'notes', type: 'memory', label: 'Notes', dependencies: [], content: JSON.stringify({ entries: [{ key: 'kit.notes', value: { text: 'hello' } }] }) };
const ext = {
  id: 'clock', type: 'extension', label: 'Clock', dependencies: ['notes'],
  content: JSON.stringify({
    manifest: ['metadata:', '  name: clock', '  version: 1.0.0', '  description: a clock', '  author: bob', 'actions:', '  - id: ping', '    method: POST', '    path: /ping', '    script: ping'].join('\n'),
    scripts: { ping: 'export default async function(){ return { ok: true }; }' },
  }),
};
const HTML = '<!doctype html><html><head><title>Notes</title></head><body><h1>Notes</h1></body></html>';
const must = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => { if (!r.ok) throw new Error(JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const kit = async (s: TestStorage, owner: string, components: unknown[]) =>
  must(await createPackageGroup({ storage: s, config }, { owner }, { name: 'kit', components, visibility: 'public', status: 'published', category: 'utility', description: 'A kit' } as never));
function hold(...args: Parameters<typeof holdFirst<TestStorage>>): ReturnType<typeof holdFirst> {
  const held = holdFirst(...args);
  onTestFinished(() => { held.release(); held.restore(); });
  return held;
}
/** Erase alice at the held write of `work`, then let it go on; its answer. */
async function erasedAt(s: TestStorage, p: People, held: ReturnType<typeof holdFirst>, work: Promise<unknown>): Promise<{ code?: string }> {
  expect(await Promise.race([held.began.then(() => 'waiting'), work.then(a => JSON.stringify(a))])).toBe('waiting');
  await eraseOwner(s, NODE, p.alice, config);
  held.release();
  const out = await work as { code?: string };
  held.restore();
  return out;
}
/** Every record under alice's identity, the bin included: the next holder of the name could restore from it. */
const keysLeft = async (s: TestStorage, p: People) =>
  [...await s.listMemory(p.aliceGhii), ...await s.listDeletedMemory(p.aliceGhii)].map(m => m.key).sort();
/** The app of the kit with a tool list, a data map and a config field. */
const fullApp = (text = 'Notes') => ({
  id: 'notes.html', type: 'app', label: 'Notes', dependencies: [],
  content: `<!doctype html><html><head><title>Notes</title><script type="application/json" id="aimeat-config">${
    JSON.stringify({ type: 'object', properties: { place: { type: 'string', description: 'Where' } } })}</script></head><body><h1>${text}</h1></body></html>`,
  meta: { app: {
    name: 'Notes', tools: [{ name: 'add_note', description: 'Adds a note', inputSchema: { type: 'object', properties: {} } }],
    datamap: { spec: 'aimeat.datamap/2', what: 'Notes.', usedFor: 'Keeping notes.', form: 'one-person', arrangement: 'Nothing is stored yet.', machinery: [], leaves: [], held: [], elsewhere: [] },
  } },
});
const saveApp = (s: TestStorage, p: People, filename: string) => s.createApp({
  ownerGaii: p.aliceGhii, ownerName: p.alice, filename, versionNumber: 1,
  manifest: { name: filename, description: 'Notes', version: '1.0.0', category: 'utility', tags: [], authorDisplay: p.alice, usesCortex: [] },
  mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now(),
} as never);
/** Erase alice at the held call of `work`, let another person take the name, then let it go on. */
async function takenAt(s: TestStorage, p: People, held: ReturnType<typeof holdFirst>, work: Promise<unknown>): Promise<{ code?: string }> {
  expect(await Promise.race([held.began.then(() => 'waiting'), work.then(a => JSON.stringify(a))])).toBe('waiting');
  await eraseOwner(s, NODE, p.alice, config);
  const at = now();
  await s.createOwner({ name: p.alice, displayName: 'Carol', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Carol', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  held.release();
  return await work as { code?: string };
}
const packagesLeft = async (s: TestStorage, p: People) =>
  (await s.listPackages({ author: p.alice, limit: 10, offset: 0 } as never)).packages.map(x => x.packageGroupId);

describe.each(names)('packages beside an erased account: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('an install refused with ACCOUNT_GONE leaves no memory part', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [mem, ext]);
    const held = hold(s, 'setMemory', 'before', a => (a[0] as { key: string }).key === 'kit.notes');
    const out = await erasedAt(s, p, held, installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` }));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an update refused with ACCOUNT_GONE leaves no memory part', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [csm()]);
    const installed = must(await installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` })) as unknown as { instance: { id: string } };
    const v2 = must(await addPackageVersion({ storage: s, config }, { owner: p.bob }, { groupId: `kit::${p.bob}`, components: [csm(), mem, ext], status: 'published' } as never));
    const held = hold(s, 'setMemory', 'before', a => (a[0] as { key: string }).key === 'kit.notes');
    const out = await erasedAt(s, p, held, applyInstanceMigration({ storage: s, config }, person(p), {
      instanceId: installed.instance.id, targetVersion: v2.package.version,
      actions: [{ componentId: 'notes', action: 'install_new' }, { componentId: 'clock', action: 'install_new' }],
    } as never));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an install refused with ACCOUNT_GONE leaves no tool list of its app', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [{ id: 'notes.html', type: 'app', label: 'Notes', dependencies: [], content: HTML,
      meta: { app: { name: 'Notes', tools: [{ name: 'add_note', description: 'Adds a note', inputSchema: { type: 'object', properties: {} } }] } } }]);
    const held = hold(s, 'createMemoryIfAbsent', 'before', a => /\.tools$/.test((a[0] as { key: string }).key));
    const out = await erasedAt(s, p, held, installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` }));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('a package composed for an erased account does not go to the next holder of the name', async () => {
    const s = storageOf(which); const p = await people(s);
    await s.createApp({
      ownerGaii: p.aliceGhii, ownerName: p.alice, filename: 'notes.html', versionNumber: 1,
      manifest: { name: 'Notes', description: 'Notes', version: '1.0.0', category: 'utility', tags: [], authorDisplay: p.alice, usesCortex: [] },
      mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: now(),
    } as never);
    const held = hold(s, 'listVersions', 'after');
    const work = composePackageFromApps({ storage: s, config }, { owner: p.alice, ownerGhii: p.aliceGhii }, { name: 'mine', apps: ['notes.html'] });
    expect(await Promise.race([held.began.then(() => 'waiting'), work.then(a => JSON.stringify(a))])).toBe('waiting');
    await eraseOwner(s, NODE, p.alice, config);
    const at = now();
    await s.createOwner({ name: p.alice, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
    await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    held.release();
    const out = await work as { code?: string };
    const left = (await s.listPackages({ author: p.alice, limit: 10, offset: 0 } as never)).packages.map(x => x.packageGroupId);
    expect({ code: out.code, left }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an install refused with ACCOUNT_GONE leaves no data map and no config value of its app', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [fullApp()]);
    // Nobody erased: all three records are there, so the empty list below is not a record that was never written.
    const at = { groupId: `kit::${p.bob}`, config: { 'notes.html': { place: 'home' } } };
    must(await installPackage({ storage: s, config }, { owner: p.bob, ownerGhii: p.bobGhii, sub: p.bob, roles: ['owner'], scopes: [] }, at));
    const written = (await s.listMemory(p.bobGhii)).map(m => m.key).filter(k => k.startsWith('apps.')).map(k => k.split('.').pop()).sort();
    expect(written).toEqual(['config', 'datamap', 'tools']);

    // Held at the first read of the app after its publish is stored, before the three records.
    let stored = false;
    const createApp = s.createApp.bind(s);
    s.createApp = async (...a) => { const made = await createApp(...a); stored = true; return made; };
    onTestFinished(() => { delete (s as { createApp?: unknown }).createApp; });
    const held = hold(s, 'getApp', 'before', () => stored);
    const out = await erasedAt(s, p, held, installPackage({ storage: s, config }, person(p), at));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an install refused at its last write leaves no record of its app', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [fullApp()]);
    const held = hold(s, 'createMemoryIfAbsent', 'before', a => /\.tools$/.test((a[0] as { key: string }).key));
    const out = await erasedAt(s, p, held, installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}`, config: { 'notes.html': { place: 'home' } } }));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an install answers ACCOUNT_GONE when the erasure already took an app it made', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [fullApp(), { ...ext, dependencies: ['notes.html'] }]);
    const held = hold(s, 'createMemoryIfAbsent', 'before', a => /\.tools$/.test((a[0] as { key: string }).key));
    const out = await erasedAt(s, p, held, installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` }));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an update whose last part is a memory part answers ACCOUNT_GONE and leaves nothing', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [csm()]);
    const installed = must(await installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` })) as unknown as { instance: { id: string } };
    const v2 = must(await addPackageVersion({ storage: s, config }, { owner: p.bob }, { groupId: `kit::${p.bob}`, components: [csm(), mem], status: 'published' } as never));
    const held = hold(s, 'setMemory', 'before', a => (a[0] as { key: string }).key === 'kit.notes');
    const out = await erasedAt(s, p, held, applyInstanceMigration({ storage: s, config }, person(p), {
      instanceId: installed.instance.id, targetVersion: v2.package.version, actions: [{ componentId: 'notes', action: 'install_new' }],
    } as never));
    expect({ code: out.code, left: await keysLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('an update for an erased account installs no package it depends on for the next holder of the name', async () => {
    const s = storageOf(which); const p = await people(s);
    const core = `core${p.bob}`;
    must(await createPackageGroup({ storage: s, config }, { owner: p.bob }, { name: core, components: [mem], visibility: 'public', status: 'published', category: 'utility', description: 'Core' } as never));
    await kit(s, p.bob, [csm()]);
    const installed = must(await installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}` })) as unknown as { instance: { id: string } };
    const v2 = must(await addPackageVersion({ storage: s, config }, { owner: p.bob }, {
      groupId: `kit::${p.bob}`, components: [csm(), csm('more')], status: 'published', manifest: JSON.stringify({ expects: { packages: [`${core}::${p.bob}`] } }),
    } as never));
    const held = hold(s, 'getInstance', 'after');
    const out = await takenAt(s, p, held, applyInstanceMigration({ storage: s, config }, person(p), {
      instanceId: installed.instance.id, targetVersion: v2.package.version, actions: [{ componentId: 'more', action: 'install_new' }],
    } as never));
    expect({ code: out.code, left: await keysLeft(s, p), installs: (await s.listInstances({ owner: p.alice } as never)).instances.map(i => i.packageGroupId) })
      .toEqual({ code: 'ACCOUNT_GONE', left: [], installs: [] });
  }, 60_000);

  it('the bundle of a set, its last write, does not go to the next holder of the name', async () => {
    const s = storageOf(which); const p = await people(s);
    await saveApp(s, p, 'one.html');
    let seen = 0;
    const held = hold(s, 'listVersions', 'after', a => a[0] === `bundle::${p.alice}` && ++seen === 2);
    const out = await takenAt(s, p, held, composeSet({ storage: s, config }, { owner: p.alice, ownerGhii: p.aliceGhii }, { name: 'bundle', apps: ['one.html'] }));
    expect({ code: out.code, bundle: (await packagesLeft(s, p)).includes(`bundle::${p.alice}`) }).toEqual({ code: 'ACCOUNT_GONE', bundle: false });
  }, 60_000);

  it('a compose behind the publish gate reads the account before its own lookup', async () => {
    const s = storageOf(which); const p = await people(s);
    await saveApp(s, p, 'notes.html');
    const getApp = s.getApp.bind(s);
    // The app the request read is alice's; the next holder has none of that name.
    const record = await getApp(p.aliceGhii, 'notes.html');
    (s as { getApp: unknown }).getApp = async (...a: Parameters<typeof getApp>) => (a[1] === 'notes.html' ? record : getApp(...a));
    onTestFinished(() => { delete (s as { getApp?: unknown }).getApp; });
    const held = hold(s, 'listVersions', 'after');
    const caller = callerFromAuth({ sub: p.alice, owner: p.alice, roles: ['owner'], scopes: [] }, NODE, s);
    const out = await takenAt(s, p, held, composeWithPublishGate({ storage: s, config }, caller, undefined, { owner: p.alice, ownerGhii: p.aliceGhii }, { name: 'mine', apps: ['notes.html'] }));
    expect({ code: out.code, left: await packagesLeft(s, p) }).toEqual({ code: 'ACCOUNT_GONE', left: [] });
  }, 60_000);

  it('with a standing account an update keeps the tool list and the config the person changed', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [fullApp()]);
    const { instance } = must(await installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}`, config: { 'notes.html': { place: 'home' } } })) as unknown as { instance: { id: string; installedComponents: Array<{ registeredAs: string }> } };
    const name = instance.installedComponents[0]!.registeredAs;
    const tools = (await s.getMemory(p.aliceGhii, `apps.${name}.tools`))!;
    await s.setMemory({ ...tools, value: { ...(tools.value as object), note: 'priced by the person' } });
    const v2 = must(await addPackageVersion({ storage: s, config }, { owner: p.bob }, { groupId: `kit::${p.bob}`, components: [fullApp('Notes 2')], status: 'published' } as never));
    const out = await applyInstanceMigration({ storage: s, config }, person(p), {
      instanceId: instance.id, targetVersion: v2.package.version, actions: [{ componentId: 'notes.html', action: 'replace' }],
    } as never) as { ok: boolean };
    expect(out.ok).toBe(true);
    expect((await s.getApp(p.aliceGhii, name))!.data.toString()).toContain('Notes 2');
    expect((await s.getMemory(p.aliceGhii, `apps.${name}.tools`))!.value).toMatchObject({ note: 'priced by the person' });
    expect((await keysLeft(s, p)).filter(k => k === `apps.${name}.config`)).toHaveLength(1);
  }, 60_000);

  // The data map goes with the app since 2026-12-27; the prices in the tool list and the config stay.
  it('an ordinary uninstall removes the app and its data map and keeps the other records beside it, as before', async () => {
    const s = storageOf(which); const p = await people(s);
    await kit(s, p.bob, [fullApp()]);
    const { instance } = must(await installPackage({ storage: s, config }, person(p), { groupId: `kit::${p.bob}`, config: { 'notes.html': { place: 'home' } } })) as unknown as { instance: { id: string; installedComponents: Array<{ registeredAs: string }> } };
    const name = instance.installedComponents[0]!.registeredAs;
    expect(await removePackageInstance({ storage: s, config }, { owner: p.alice, ownerGhii: p.aliceGhii }, instance.id, { removeComponents: true })).toEqual({ ok: true, componentsRemoved: 1 });
    expect(await s.getApp(p.aliceGhii, name)).toBeNull();
    expect((await keysLeft(s, p)).filter(k => k.startsWith('apps.')).map(k => k.split('.').pop()).sort()).toEqual(['config', 'tools']);
  }, 60_000);
});
