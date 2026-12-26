/**
 * @file test/unit/app-publish-carries-live-row.test.ts
 * @description publishApp against real SQLite: a new version keeps what the app row holds at the
 *   write. The operator's search block survives a republish and a rollback (F-40d0b32454); an operator
 *   hide, an access code, a listing and an owner's manifest setting made while a publish runs survive
 *   it (F-34f87f51fd, remark 9); a publish whose app was transferred meanwhile stores nothing under the
 *   former owner (coherence C4). The race is driven by a storage wrapper that runs the other write
 *   when the publish opens its transaction, after its first read of the live row.
 * @usage pnpm exec vitest run test/unit/app-publish-carries-live-row.test.ts
 * @version-history
 *   2026-12-25 — The setup makes alice's account; no assertion changed.
 *   2026-12-17 — Initial (security review portion 25). Red on the old code: the search block was false
 *     after the republish and the rollback; the hide, the code, the listing and the marks set during
 *     the publish were gone from the new version; the transferred app's publish stored version 1 under
 *     alice again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import type { AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { rollbackAppFor } from '../../src/services/app/rollback-ops.js';

const stores: SqliteStorage[] = [];
afterEach(() => { for (const s of stores.splice(0)) s.close(); });

const config = {
  nodeId: 'node-test', baseUrl: 'http://localhost:40319', port: 40319,
  aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false,
} as unknown as AimeatConfig;

const FILE = 'carry.html';
const ALICE = 'alice@node-test';
const page = (title: string) => Buffer.from('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<title>${title}</title></head><body><main>${title}</main></body></html>`, 'utf8');

function publish(storage: SqliteStorage, title: string) {
  return publishApp(storage, config, {
    ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE,
    filename: FILE, data: page(title), mimeType: 'text/html',
    requested: { name: 'Carry', description: 'An app the carry test publishes.' },
    source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  });
}

async function setup() {
  const storage = new SqliteStorage(':memory:');
  stores.push(storage);
  await standingAccount(storage, ALICE);
  const first = await publish(storage, 'v1');
  if ('refusal' in first) throw new Error(JSON.stringify(first.refusal));
  return storage;
}

/** Run `meanwhile` once, when the publish opens its transaction: after it read the live row. */
function during(storage: SqliteStorage, meanwhile: () => Promise<unknown>) {
  const real = storage.transaction.bind(storage);
  let done = false;
  storage.transaction = (async (fn: () => Promise<unknown>) => {
    if (!done) { done = true; await meanwhile(); }
    return real(fn);
  }) as typeof storage.transaction;
}

describe('the operator\'s search block survives a new version (F-40d0b32454)', () => {
  it('a republish keeps the block', async () => {
    const storage = await setup();
    await storage.setAppOperatorSeoBlocked(ALICE, FILE, true, { by: 'op@node-test', at: '2026-12-17T00:00:00.000Z', reason: 'keyword farm' });
    const out = await publish(storage, 'v2');
    expect(out).not.toHaveProperty('refusal');
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(2);
    expect(live?.operatorSeoBlocked).toBe(true);
    expect(live?.operatorSeoBlockReason).toBe('keyword farm');
  });

  it('a rollback keeps the block', async () => {
    const storage = await setup();
    await publish(storage, 'v2');
    await storage.setAppOperatorSeoBlocked(ALICE, FILE, true, { by: 'op@node-test', reason: 'keyword farm' });
    const out = await rollbackAppFor(storage, config, { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, { owner: 'me', filename: FILE }, { version: 1, note: 'back to v1' });
    expect(out.ok).toBe(true);
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(3);
    expect(live?.operatorSeoBlocked).toBe(true);
  });
});

describe('a change made while a publish runs is kept (F-34f87f51fd, remark 9)', () => {
  it('an operator hide made during the publish stays on the new version', async () => {
    const storage = await setup();
    during(storage, () => storage.setAppOperatorHidden(ALICE, FILE, true, { by: 'op@node-test', reason: 'abuse' }));
    expect(await publish(storage, 'v2')).not.toHaveProperty('refusal');
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(2);
    expect(live?.operatorHidden).toBe(true);
    expect(live?.operatorHideReason).toBe('abuse');
  });

  it('an access code and an unlisting the owner set during the publish stay', async () => {
    const storage = await setup();
    during(storage, async () => {
      await storage.updateAppAccessCode(ALICE, FILE, 'SECRET42');
      await storage.setAppListing(ALICE, FILE, 'unlisted');
    });
    const out = await publish(storage, 'v2');
    if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
    expect(out.accessCode).toBe('SECRET42');
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(2);
    expect(live?.accessCode).toBe('SECRET42');
    expect(live?.parked).toBe(true);
  });

  it('the owner\'s marks and about text written during the publish stay', async () => {
    const storage = await setup();
    during(storage, () => storage.updateAppMeta(ALICE, FILE, { marks: { badge: false }, about: { text: 'Written meanwhile', lang: 'en' } }));
    expect(await publish(storage, 'v2')).not.toHaveProperty('refusal');
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(2);
    expect(live?.manifest.marks).toMatchObject({ badge: false });
    expect(live?.manifest.about).toMatchObject({ text: 'Written meanwhile' });
  });

  it('use kept: an ordinary republish keeps the owner\'s settings and an explicit code still replaces the old one', async () => {
    const storage = await setup();
    await storage.updateAppMeta(ALICE, FILE, { about: { text: 'Kept', lang: 'en' }, screenshotPublic: true });
    await storage.updateAppAccessCode(ALICE, FILE, 'OLDCODE1');
    const out = await publishApp(storage, config, {
      ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename: FILE, data: page('v2'), mimeType: 'text/html',
      requested: {}, source: 'inline', accessCode: { mode: 'explicit', value: 'NEWCODE2' }, publishGate: null,
    });
    if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
    const live = await storage.getApp(ALICE, FILE);
    expect(live?.versionNumber).toBe(2);
    expect(live?.accessCode).toBe('NEWCODE2');
    expect(live?.manifest.about).toMatchObject({ text: 'Kept' });
    expect(live?.manifest.screenshotPublic).toBe(true);
    expect(live?.operatorSeoBlocked).toBeFalsy();
  });
});

describe('a publish whose app was transferred meanwhile (coherence C4)', () => {
  it('stores nothing under the former owner', async () => {
    const storage = await setup();
    during(storage, () => storage.moveAppOwnership({ ownerGhii: ALICE, filename: FILE }, { ownerGhii: 'bob@node-test', ownerName: 'bob' }));
    const out = await publish(storage, 'v2');
    expect(out).toMatchObject({ refusal: { status: 409, code: 'APP_CHANGED' } });
    expect(await storage.getApp(ALICE, FILE)).toBeNull();
    const moved = await storage.getApp('bob@node-test', FILE);
    expect(moved?.versionNumber).toBe(1);
  });
});
