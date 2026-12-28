/**
 * @file test/unit/data-map-from-publish.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map a publish makes from the app's data model: a map the owner writes while the
 *   publish runs stays, the map of an app that is not open to anyone is private, and an app without a map
 *   may add its model.
 * @version-history
 *   v1.1.1 — 2026-12-25 — The setup makes alice's account; no assertion changed.
 *   v1.2.0 — 2026-12-26 — An app opened while the once-only step runs keeps its map public.
 *   v1.1.0 — 2026-12-25 — A version that closes the app closes the owner's own map, and the records stored
 *     public before the rule become private once.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { applyOwnerSettingsUpdate } from '../../src/services/app/settings.js';
import { owedMissing } from '../../src/services/app/internal/owed-gate.js';
import { stateProgramMap } from '../../src/services/compliance/data-map-access.js';
import { readAppDataMap } from '../../src/services/data-map/data-map-store.js';
import { closeMapsOfClosedAppsOnce } from '../../src/services/data-map/close-maps-once.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;
const FILE = 'lent.html';
const ALICE = 'alice@node-test';
const KEY = 'apps.lent.datamap';
const page = (title: string) => Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<title>${title}</title><script type="application/json" id="aimeat-model">${JSON.stringify({
    app: 'lent', what: 'From the model.', usedFor: 'x',
    kinds: { loan: { label: 'Loan', store: 'mine', why: 'w', fields: { thing: { type: 'text', label: 'Thing' } } } },
  })}</script></head><body><main>${title}</main></body></html>`, 'utf8');

const publish = (storage: SqliteStorage, title: string, callerGaii = ALICE, roadmap?: string, code?: string) => publishApp(storage, config, {
  ownerName: 'alice', ownerGhii: ALICE, callerGaii,
  filename: FILE, data: page(title), mimeType: 'text/html',
  requested: { name: 'Lent', description: 'An app.' }, ...(roadmap ? { roadmap } : {}),
  source: 'inline', accessCode: code ? { mode: 'explicit', value: code } : { mode: 'carry' }, publishGate: null,
});
async function setup() {
  const storage = new SqliteStorage(':memory:');
  stores.push(storage);
  await standingAccount(storage, ALICE);
  const first = await publish(storage, 'v1');
  if ('refusal' in first) throw new Error(JSON.stringify(first.refusal));
  return storage;
}

describe('the data map made from the model', () => {
  it('keeps a map the owner wrote while the publish ran', async () => {
    const storage = await setup();
    const real = storage.transaction.bind(storage);
    let done = false;
    let wrote: unknown;
    storage.transaction = (async (fn: () => Promise<unknown>) => {
      if (!done) {
        done = true;
        const map = (await readAppDataMap(storage, ALICE, 'lent'))!;
        wrote = await stateProgramMap(storage, config, { principal: ALICE, ownerName: 'alice', roles: ['owner'], scopes: [], member: true },
          `alice/${FILE}`, { ...map, held: [], usedFor: 'My own words.' }, new Date().toISOString());
      }
      return real(fn);
    }) as typeof storage.transaction;
    const out = await publish(storage, 'v2');
    expect(out).not.toHaveProperty('refusal');
    expect(wrote).not.toHaveProperty('refusal');
    const stands = await readAppDataMap(storage, ALICE, 'lent');
    expect(stands?.usedFor).toBe('My own words.');
    // The app names the map that stands (the owner's has no rows), not the one the publish had made.
    expect(stands?.held).toEqual([]);
    expect((await storage.getApp(ALICE, FILE))?.manifest.dataMap?.heldRows).toBe(0);
  });

  it('follows the model at the next publish when nobody else wrote it', async () => {
    const storage = await setup();
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('public');
    expect(await publish(storage, 'v2')).not.toHaveProperty('refusal');
    expect(await readAppDataMap(storage, ALICE, 'lent')).toMatchObject({ fromModel: true, usedFor: 'x' });
    expect((await storage.getMemory(ALICE, KEY))?.version).toBe(2);
  });

  it('is not stored public for an app opened to one organism', async () => {
    const storage = await setup();
    await storage.setAppAccess(ALICE, FILE, 'organism:org-1');
    expect((await storage.getApp(ALICE, FILE))?.access).toBe('organism:org-1');
    await storage.deleteMemory(ALICE, KEY);
    expect(await publish(storage, 'v2')).not.toHaveProperty('refusal');
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('private');
  });

  it('is made private when an open app is closed, and the words stay', async () => {
    const storage = await setup();
    const out = await applyOwnerSettingsUpdate(storage, config, { ownerGaii: ALICE, ownerName: 'alice', filename: FILE, callerGaii: ALICE },
      { open_to: 'signed-in' });
    expect(out).not.toHaveProperty('refusal');
    expect(await storage.getMemory(ALICE, KEY)).toMatchObject({ visibility: 'private', value: { usedFor: 'x' } });
  });

  it('is stored private also when the owner writes it by hand for a closed app', async () => {
    const storage = await setup();
    await storage.setAppAccess(ALICE, FILE, 'organism:org-1');
    const map = (await readAppDataMap(storage, ALICE, 'lent'))!;
    const out = await stateProgramMap(storage, config, { principal: ALICE, ownerName: 'alice', roles: ['owner'], scopes: [], member: true },
      `alice/${FILE}`, { ...map, usedFor: 'My own words.' }, new Date().toISOString());
    expect(out).not.toHaveProperty('refusal');
    expect(await storage.getMemory(ALICE, KEY)).toMatchObject({ visibility: 'private', value: { usedFor: 'My own words.' } });
  });

  it('is made private when a version closes the app, also when the owner wrote it', async () => {
    const storage = await setup();
    const map = (await readAppDataMap(storage, ALICE, 'lent'))!;
    await stateProgramMap(storage, config, { principal: ALICE, ownerName: 'alice', roles: ['owner'], scopes: [], member: true },
      `alice/${FILE}`, { ...map, usedFor: 'My own words.' }, new Date().toISOString());
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('public');
    expect(await publish(storage, 'v2', ALICE, undefined, 'code-1234')).not.toHaveProperty('refusal');
    expect(await storage.getMemory(ALICE, KEY)).toMatchObject({ visibility: 'private', value: { usedFor: 'My own words.' } });
  });

  it.each([
    ['opened to some people', (s: SqliteStorage) => s.setAppAccess(ALICE, FILE, 'signed-in')],
    ['behind a code', (s: SqliteStorage) => s.updateAppAccessCode(ALICE, FILE, 'code-1234')],
    ['parked', (s: SqliteStorage) => s.setAppListing(ALICE, FILE, 'unlisted')],
  ])('stored public before the rule becomes private once, for an app %s', async (_how, close) => {
    const storage = await setup();
    await close(storage);
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('public');
    expect(await closeMapsOfClosedAppsOnce(storage, config)).toEqual({ closed: 1 });
    expect(await storage.getMemory(ALICE, KEY)).toMatchObject({ visibility: 'private', value: { usedFor: 'x' } });
    expect(await closeMapsOfClosedAppsOnce(storage, config)).toBeNull();
  });

  it('of an open app stays public in that step', async () => {
    const storage = await setup();
    expect(await closeMapsOfClosedAppsOnce(storage, config)).toEqual({ closed: 0 });
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('public');
  });

  it('of an app that its owner opens while that step runs stays public', async () => {
    const storage = await setup();
    await storage.setAppListing(ALICE, FILE, 'unlisted');
    const list = storage.listApps.bind(storage);
    storage.listApps = async (opts) => {
      const page = await list(opts);
      await storage.setAppListing(ALICE, FILE, 'listed');
      return page;
    };
    expect(await closeMapsOfClosedAppsOnce(storage, config)).toEqual({ closed: 0 });
    expect((await storage.getMemory(ALICE, KEY))?.visibility).toBe('public');
  });

  it('is not owed by an app without a map when this version declares its model', async () => {
    const storage = await setup();
    await storage.deleteMemory(ALICE, KEY);
    const facts = { ownerName: 'alice', ownerGhii: ALICE, filename: FILE, html: String(page('v2')), lacksDataModel: false as const, hasDesignSpec: true, roadmapLine: 'x' };
    const owes = async (hasDataModel: boolean) => (await owedMissing(storage, config, { ...facts, hasDataModel })).map((m) => m.item);
    expect(await owes(false)).toContain('data_map');
    expect(await owes(true)).not.toContain('data_map');
  });
});
