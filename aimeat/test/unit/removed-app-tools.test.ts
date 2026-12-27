/**
 * @file test/unit/removed-app-tools.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed app offered to others (services/app/removed-app-tools.ts), on real storage
 *   through the real package install and removal, publish, copy, backup restore and delete: the tool list is
 *   no longer public and the EXCHANGE listings end when the app goes, and an app that comes back under the
 *   name gets its list, its prices and its listings back.
 * @usage cd aimeat && pnpm exec vitest run test/unit/removed-app-tools.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review follow-up).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, MemoryRecord, PackageInstanceRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { listPublicAppTools } from '../../src/commerce/app-tool-catalog.js';
import { exportAppsBackup } from '../../src/services/apps-backup/export.js';
import { parseAppsBackup, restoreAppsBackup } from '../../src/services/apps-backup/import.js';
import { deleteOwnedApp, forkApp } from '../../src/services/app/lifecycle.js';
import { readAppTools } from '../../src/services/app-tools/read.js';
import { listByHand } from '../../src/services/exchange/hand-listing.js';
import { listAllOfferings } from '../../src/services/exchange/market.js';
import { reconcileOwnerOfferings } from '../../src/services/exchange/projection.js';
import { publishApp } from '../../src/services/app/publish.js';
import { addPackageVersion, createPackageGroup } from '../../src/services/packages/compose/package-create.js';
import { applyInstanceMigration } from '../../src/services/packages/install/internal/package-migrate.js';
import { installPackage } from '../../src/services/packages/install/package-install.js';
import { removePackageInstance } from '../../src/services/packages/install/package-remove.js';

const NODE = 'aimeat-removed-tools-001';
const ALICE = `alice@${NODE}`;
const HTML = '<!doctype html><html><head><title>Shop</title></head><body>Shop</body></html>';
const schema = { type: 'object', properties: { q: { type: 'string' } } };
const PRICE = { amount: 2_000_000, currency: 'EUR' };
const tool = (name: string, more: object = {}) => ({ name, description: `The ${name} tool.`, inputSchema: schema, outputSchema: schema, priceMoney: PRICE, action_id: 'shop/find', ...more });

let storage: SqliteStorage;
let config: AimeatConfig;
const s = (): Storage => storage as unknown as Storage;

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  }
});
afterEach(() => { setThisNodeId(null); storage.close(); });

/** Alice installs Bob's package, whose one part is the app. Answers the instance and the app's file name. */
async function install(): Promise<{ inst: PackageInstanceRecord; app: string }> {
  const pkg = await createPackageGroup({ storage: s(), config }, { owner: 'bob' }, {
    name: 'shopkit', visibility: 'public', status: 'published', category: 'utility', description: 'A shop, a fixture',
    components: [{ id: 'shop.html', type: 'app', label: 'Shop', dependencies: [], content: HTML }],
  });
  if (!pkg.ok) throw new Error(`${pkg.code} ${pkg.message}`);
  const out = await installPackage({ storage: s(), config }, { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] }, { groupId: pkg.package.packageGroupId });
  if (!out.ok || out.kind !== 'installed') throw new Error(JSON.stringify(out).slice(0, 400));
  const app = out.instance.installedComponents.find(c => c.type === 'app')!.registeredAs;
  expect(await s().getAppByOwnerName('alice', app)).toBeTruthy();
  return { inst: out.instance, app };
}
const remove = async (inst: PackageInstanceRecord) => {
  const out = await removePackageInstance({ storage: s(), config }, { owner: 'alice', ownerGhii: ALICE, sub: 'alice', roles: ['owner'], scopes: [] }, inst.id, { removeComponents: true });
  expect(out).toMatchObject({ ok: true });
};
const keyOf = (app: string) => `apps.${app}.tools`;
/** The tools Alice priced: one the projection lists and one she lists by hand. */
async function price(app: string, visibility: MemoryRecord['visibility'] = 'public'): Promise<void> {
  const at = new Date().toISOString();
  await s().setMemory({ key: keyOf(app), ownerGaii: ALICE, value: { tools: [tool('find', { exchange: true }), tool('order')] }, visibility, tags: ['shop'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await reconcileOwnerOfferings(s(), ALICE, { appId: app });
}
const byHand = (app: string) => listByHand({ storage: s(), config } as never, { owner: 'alice', principal: ALICE }, { kind: 'app-tool', app_id: app, tool: 'order', title: 'Order', usage_terms: { derivatives: true } });
/** Alice publishes an app under the name, as any app of hers. */
const publish = async (filename: string) => {
  const out = await publishApp(s(), config, {
    ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename, data: Buffer.from(HTML), mimeType: 'text/html',
    requested: { name: 'Shop', description: 'A shop.' }, source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
  expect(out).not.toHaveProperty('refusal');
};
const list = async (app: string) => (await s().getMemory(ALICE, keyOf(app)))!;
/** Which tools of the app are for sale on the market now. */
const listed = async () => (await listAllOfferings(s())).filter(o => o.state === 'listed').map(o => (o.surface as { tool: string }).tool).sort();
const publicTools = async () => (await listPublicAppTools(s(), config, { pricedOnly: false, cap: 1000, reader: { owner: 'bob', auth: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: ['*'] } } } as never)).map(t => t.name).sort();
const readAs = (who: string, app: string) => readAppTools({ storage: s(), config }, { owner: who, auth: { sub: who, owner: who, roles: ['owner'], scopes: ['*'] } } as never, { appRef: `alice/${app}` });

describe('an app that is removed with its package', () => {
  it('takes its tool list out of public reach and ends its listings, one made by hand included', async () => {
    const { inst, app } = await install();
    await price(app);
    expect(await byHand(app)).toMatchObject({ ok: true });
    expect({ listed: await listed(), tools: await publicTools(), read: (await readAs('bob', app)).ok }).toEqual({ listed: ['find', 'order'], tools: ['find', 'order'], read: true });

    await remove(inst);
    expect(await s().getAppByOwnerName('alice', app)).toBeFalsy();
    expect({ listed: await listed(), tools: await publicTools(), read: (await readAs('bob', app)).ok }).toEqual({ listed: [], tools: [], read: false });
    const rec = await list(app);
    expect(rec.visibility).toBe('owner');
    // The prices wait: nothing in the list itself changed.
    expect((rec.value as { tools: unknown[] }).tools).toHaveLength(2);
    // It cannot be put back on the market while the app is gone, by hand or by a later pass.
    expect(await byHand(app)).toMatchObject({ ok: false, status: 409, code: 'APP_REMOVED' });
    await reconcileOwnerOfferings(s(), ALICE);
    expect(await listed()).toEqual([]);
  });

  it('comes back when the name is published again: the list is public with its prices, and the tool is for sale', async () => {
    const { inst, app } = await install();
    await price(app);
    await remove(inst);
    await publish(app);
    const rec = await list(app);
    expect({ visibility: rec.visibility, tags: rec.tags }).toEqual({ visibility: 'public', tags: ['shop'] });
    expect((rec.value as { tools: Array<{ priceMoney: unknown }> }).tools[0]!.priceMoney).toEqual(PRICE);
    expect({ listed: await listed(), tools: await publicTools() }).toEqual({ listed: ['find'], tools: ['find', 'order'] });
    expect(await byHand(app)).toMatchObject({ ok: true });
  });

  it('leaves a list that was private as private, before and after the app comes back', async () => {
    const { inst, app } = await install();
    await price(app, 'private');
    await remove(inst);
    expect((await list(app)).visibility).toBe('private');
    await publish(app);
    expect(await list(app)).toMatchObject({ visibility: 'private', tags: ['shop'] });
  });

  it('keeps a list the owner made public again meanwhile, and touches no other app\'s list', async () => {
    const { inst, app } = await install();
    await price(app);
    const at = new Date().toISOString();
    await s().createApp({
      ownerGaii: ALICE, ownerName: 'alice', filename: 'other.html', versionNumber: 1, manifest: { name: 'Other', description: '', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
    } as unknown as AppRecord);
    await price('other.html');
    await remove(inst);
    expect(await list('other.html')).toMatchObject({ visibility: 'public', tags: ['shop'] });
    expect(await publicTools()).toEqual(['find', 'order']);
    const closed = await list(app);
    await s().setMemory({ ...closed, visibility: 'public', version: closed.version + 1 });
    await publish(app);
    expect(await list(app)).toMatchObject({ visibility: 'public', tags: ['shop'] });
  });

  it('keeps its tools on the market through an update of the package, and loses them when the new version could not be stored', async () => {
    const { inst, app } = await install();
    await price(app);
    const update = async (version: string) => {
      const next = await addPackageVersion({ storage: s(), config }, { owner: 'bob' }, {
        groupId: inst.packageGroupId, status: 'published', changelog: version,
        components: [{ id: 'shop.html', type: 'app', label: 'Shop', dependencies: [], content: HTML.replace('<body>', `<body>${version} `) }],
      });
      if (!next.ok) throw new Error(`${next.code} ${next.message}`);
      return applyInstanceMigration({ storage: s(), config }, { sub: 'alice', owner: 'alice', ownerGhii: ALICE, roles: ['owner'], scopes: [] },
        { instanceId: inst.id, targetVersion: next.package.version, actions: [{ componentId: 'shop.html', action: 'replace' }] });
    };
    expect(await update('second')).toMatchObject({ ok: true });
    expect({ listed: await listed(), tools: await publicTools() }).toEqual({ listed: ['find'], tools: ['find', 'order'] });

    const store = storage.createApp;
    storage.createApp = async () => { throw new Error('the disk is full'); };
    const out = await update('third');
    storage.createApp = store;
    expect(out).toMatchObject({ outcome: { failedComponents: [{ componentId: 'shop.html' }] } });
    expect(await s().getAppByOwnerName('alice', app)).toBeFalsy();
    expect({ listed: await listed(), tools: await publicTools(), visibility: (await list(app)).visibility }).toEqual({ listed: [], tools: [], visibility: 'owner' });
  });
});

describe('the other ways an app comes back under the name', () => {
  const removed = async () => {
    const { inst, app } = await install();
    const zip = await exportAppsBackup(s(), config, { owner: 'alice', ownerGhii: ALICE, exportedAt: new Date().toISOString() });
    await price(app);
    await remove(inst);
    expect(await listed()).toEqual([]);
    return { app, zip };
  };
  const back = async (app: string) => expect({ visibility: (await list(app)).visibility, listed: await listed() }).toEqual({ visibility: 'public', listed: ['find'] });

  it('a restore from a backup gives the list back', async () => {
    const { app, zip } = await removed();
    const parsed = await parseAppsBackup(zip.buffer);
    const out = await restoreAppsBackup(s(), { owner: 'alice', ownerGhii: ALICE, parsed, selections: [{ filename: app }], config });
    expect(out.errors).toEqual([]);
    await back(app);
  });

  it('a copy of another app under the name gives the list back', async () => {
    const { app } = await removed();
    const at = new Date().toISOString();
    const source = {
      ownerGaii: `bob@${NODE}`, ownerName: 'bob', filename: 'stall.html', versionNumber: 1, forkable: true, manifest: { name: 'Stall', description: '', version: '1', category: 'tool', tags: [], authorDisplay: 'bob', usesCortex: [] },
      mimeType: 'text/html', size: HTML.length, data: Buffer.from(HTML), createdAt: at,
    } as unknown as AppRecord;
    await s().createApp(source);
    const out = await forkApp(s(), config, { source: (await s().getAppByOwnerName('bob', 'stall.html'))!, callerOwner: 'alice', callerGhii: ALICE, callerGaii: ALICE, newFilename: app } as never);
    expect(out).not.toHaveProperty('refusal');
    await back(app);
  });
});

describe('an app the owner deletes', () => {
  it('ends the listing made by hand too, not only those of the projection', async () => {
    const { app } = await install();
    await price(app);
    expect(await byHand(app)).toMatchObject({ ok: true });
    expect(await listed()).toEqual(['find', 'order']);
    const out = await deleteOwnedApp(s(), { config, ownerName: 'alice', ownerGhii: ALICE, filename: app, callerGaii: ALICE } as never);
    expect(out).not.toHaveProperty('refusal');
    expect(await s().getAppByOwnerName('alice', app)).toBeFalsy();
    expect(await listed()).toEqual([]);
  });
});
