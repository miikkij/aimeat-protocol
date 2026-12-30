/**
 * @file test/unit/app-tools-manifest-bare-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A tool manifest kept under its app's name without `.html` belongs to that app: when the
 *   operator hides the app, or its owner opens it to some people only, the record, the lists and a call
 *   follow the app as they do for a manifest kept under the filename. An extension that buys from a hidden
 *   app gets the answer of an app with no manifest, whatever tool it names. Kept: the owner, a member, the
 *   holder of a contract, and a manifest that belongs to no app here.
 * @structure world · cases
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-tools-manifest-bare-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { listPublicAppTools } from '../../src/commerce/app-tool-catalog.js';
import { appRecordFor, withoutHiddenToolManifests, type ManifestReader } from '../../src/services/app-rights/tools-manifest-reach.js';
import { appToolClosedByHide } from '../../src/services/app-tools/hidden-app.js';
import { readAppTools } from '../../src/services/app-tools/read.js';
import { loadPublicToolManifest } from '../../src/services/app-tools-record/manifest-read.js';
import { putMember } from '../../src/services/app-members/members.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { buyForExtension } from '../../src/services/extension/internal/purchase.js';

const NODE = 'bare-node';
const ghii = (name: string) => `${name}@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://node.test' } as AimeatConfig;
const now = new Date().toISOString();
const person = (owner: string) => ({ owner, auth: { sub: owner, owner, roles: ['owner'], scopes: ['*'] } });
const NOBODY: ManifestReader = { owner: null, auth: null };

let s: Storage;
/** The manifest of each app: `shop` and `ctrl` differ only in the name their record is kept under. */
let recs: Record<string, MemoryRecord>;

beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol', 'dave']) await s.createOwner({ name, publicKey: `pk-${name}`, createdAt: now, roles: ['owner'] } as never);
  for (const filename of ['shop.html', 'ctrl.html', 'club.html', 'mine.html']) {
    await s.createApp({
      ownerGaii: ghii('alice'), ownerName: 'alice', filename, versionNumber: 1,
      manifest: { name: filename, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
      mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
      access: filename === 'club.html' ? 'signed-in' : filename === 'mine.html' ? 'owner' : null,
    } as never);
  }
  recs = {};
  for (const id of ['shop', 'ctrl.html', 'club', 'mine', 'elsewhere']) {
    recs[id] = {
      key: `apps.${id}.tools`, ownerGaii: ghii('alice'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      value: { tools: [{ name: 'ping', description: `ping in ${id}`, inputSchema: { type: 'object', properties: {} }, action_id: 'cap-none' }] },
    } as MemoryRecord;
    await s.setMemory(recs[id]!);
  }
  await s.setAppOperatorHidden(ghii('alice'), 'shop.html', true);
  await s.setAppOperatorHidden(ghii('alice'), 'ctrl.html', true);
});

const contract = (consumer: string, app: string) => createEntitlement(s, {
  consumerGaii: ghii(consumer), appId: null, providerGhii: ghii('alice'), ext: `apptool:alice/${app}`, action: 'ping',
  unit: 'money', currency: 'EUR', pricePerCall: 100, capUnits: null, contractRef: 'c', createdBy: consumer,
} as never);
const member = (who: string, file: string) => putMember(s, {
  appId: `alice/${file}`, account: ghii(who), role: 'member', state: 'active', addedBy: 'alice', addedAt: now, updatedAt: now,
} as never);

describe('the manifest `apps.shop.tools` of a hidden shop.html', () => {
  it('answers as absent to others, as the one kept under the filename does', async () => {
    for (const id of ['shop', 'ctrl.html']) {
      for (const reader of [person('bob'), NOBODY]) expect({ id, shown: await appRecordFor(s, config, recs[id]!, reader) }).toEqual({ id, shown: null });
      expect(await readAppTools({ storage: s, config }, person('bob'), { appRef: `alice/${id}` })).toMatchObject({ ok: false, code: 'APP_TOOLS_NOT_FOUND' });
    }
  });

  it('is in no key list and no tool list', async () => {
    const keys = (await withoutHiddenToolManifests(s, Object.values(recs), null)).map(r => r.key);
    expect(keys).toEqual(['apps.elsewhere.tools']);
    const listed = (await listPublicAppTools(s, config, { pricedOnly: false })).map(t => t.appId);
    expect(listed).toEqual(['elsewhere']);
    expect((await listPublicAppTools(s, config, { pricedOnly: false, reader: person('bob') })).map(t => t.appId).sort()).toEqual(['club', 'elsewhere']);
  });

  it('a call of its tool is closed to a caller who holds nothing for it', async () => {
    const closed = (who: string) => appToolClosedByHide({ storage: s, config }, {
      ownerName: 'alice', filename: 'shop', toolName: 'ping', caller: { identity: ghii(who), meteredAs: ghii(who), auth: person(who).auth },
    });
    expect(await closed('bob')).toBe(true);
    // Kept: the member, the holder of a contract for this manifest, and the owner.
    await member('bob', 'shop.html');
    await contract('carol', 'shop');
    expect([await closed('bob'), await closed('carol'), await closed('alice'), await closed('dave')]).toEqual([false, false, false, true]);
  });

  it('an app only its owner opens lets nobody else read the manifest for a call', async () => {
    expect((await loadPublicToolManifest(s, config, 'alice', 'mine', ghii('bob'))).state).toBe('absent');
    expect((await loadPublicToolManifest(s, config, 'alice', 'mine', ghii('alice'))).state).toBe('ok');
  });
});

describe('kept', () => {
  it('the owner reads every one, the holder of a contract reads the tool, and an id with no app here is as it was', async () => {
    for (const id of Object.keys(recs)) expect((await appRecordFor(s, config, recs[id]!, person('alice')))?.key).toBe(recs[id]!.key);
    await contract('carol', 'shop');
    expect(await appRecordFor(s, config, recs.shop!, person('carol'))).toMatchObject({ value: { tools: [{ name: 'ping' }] } });
    for (const reader of [person('bob'), NOBODY]) expect(await appRecordFor(s, config, recs.elsewhere!, reader)).toEqual(recs.elsewhere);
    expect(await appRecordFor(s, config, recs.club!, person('bob'))).toEqual(recs.club);
    expect(await appRecordFor(s, config, recs.club!, NOBODY)).toBeNull();
  });

  it('an app whose filename has no extension keeps its own manifest when the .html app of that name is hidden', async () => {
    await s.createApp({
      ownerGaii: ghii('alice'), ownerName: 'alice', filename: 'shop', versionNumber: 1,
      manifest: { name: 'shop', description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
      mimeType: 'text/plain', size: 4, data: Buffer.from('test'), createdAt: now,
    } as never);
    expect(await appRecordFor(s, config, recs.shop!, person('bob'))).toEqual(recs.shop);
  });
});

describe('an extension that buys from a hidden app', () => {
  const buy = (app: string, tool: string) => buyForExtension({
    config, storage: s, extName: 'buyerbot', extOwner: 'bob', appRef: `alice/${app}`, tool, input: {}, runSellerAction: (async () => { throw new Error('nothing runs'); }) as never,
  });

  it('gets the same answer for a tool the app has, a tool it has not, and an app that is not there', async () => {
    for (const app of ['ctrl.html', 'shop']) {
      const [has, hasNot, noApp] = [await buy(app, 'ping'), await buy(app, 'nothing'), await buy('none.html', 'ping')];
      expect(has).toMatchObject({ ok: false, code: 'APP_TOOLS_NOT_FOUND' });
      expect(hasNot).toEqual(has);
      expect({ ...noApp, message: noApp.message?.replace('none.html', app) }).toEqual(has);
    }
  });

  it('kept: a member and the holder of a contract reach the tool, and an app that is not hidden answers as it did', async () => {
    // The tool names a capability that is not there, so a purchase that gets this far is refused for that.
    const reached = 'APP_TOOLS_NOT_FOUND';
    await member('bob', 'ctrl.html');
    await contract('bob', 'shop');
    expect((await buy('ctrl.html', 'ping')).code).not.toBe(reached);
    expect((await buy('shop', 'ping')).code).not.toBe(reached);
    expect(await buy('ctrl.html', 'nothing')).toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect(await buy('elsewhere', 'nothing')).toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });
});
