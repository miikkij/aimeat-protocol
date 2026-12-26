/**
 * @file test/unit/app-takeover-name-taken.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Taking over an app while the new owner publishes or drafts an app of the same file name
 *   (security review portion 60, F-f324b0eba6), on SQLite and, when DATABASE_URL is set, on PostgreSQL.
 *   The recipient is told FILENAME_TAKEN, nothing has moved, and the offer is still open for them; a
 *   first step that fails for any reason moves nothing; and a hand-on to the custody account or to an
 *   organism's next holder passes over a holder whose name was taken in between.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-takeover-name-taken.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. Red on the old code: the accept answered ok with "versions and
 *     identity" failed, the app's settings were bob's while its code was alice's, and the offer was gone.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, type TestStorage, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { acceptTransfer, placeInCustody } from '../../src/services/app/transfer/service.js';
import { handAppsOnBeforeErasure } from '../../src/services/app/transfer/erasure-apps.js';
import { handBoundAppOnErasure } from '../../src/services/app/organism-binding/hooks.js';
import { publishApp } from '../../src/services/app/publish.js';
import { readOffer, writeOffer } from '../../src/services/app/transfer/internal/offers.js';
import { appConfigKey } from '../../src/services/app/config.js';

requirePostgresWhenAsked('app-takeover-name-taken');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const FILE = 'shop.html';
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, maxAppsPerAgent: 0, aiProvenance: false, appAssetProbe: false } as AimeatConfig);
const page = (word: string) => Buffer.from(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${word}</title></head><body><main>${word}</main></body></html>`);

async function app(s: TestStorage, owner: string, word: string): Promise<void> {
  const data = page(word);
  await s.createApp({
    ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename: FILE, versionNumber: 1, manifest: { name: word, description: 'd', version: '1.0.0', category: 'tool', tags: [] } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  });
}
const draft = (s: TestStorage, owner: string, word: string) => s.saveAppDraft({
  ownerGaii: `${owner}@${NODE}`, ownerName: owner, filename: FILE, manifest: { name: word, description: 'd', version: '1.0.0', category: 'tool', tags: [] } as never,
  mimeType: 'text/html', size: 4, data: Buffer.from(word), updatedAt: new Date().toISOString(),
});

/** alice's app with a draft and a settings record, offered to bob. */
async function offered(s: TestStorage) {
  const p = await people(s);
  await app(s, p.alice, 'hers');
  await draft(s, p.alice, 'next');
  const at = new Date().toISOString();
  await s.setMemory({ key: appConfigKey(FILE), ownerGaii: p.aliceGhii, value: { colour: 'red' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  const { appId } = (await s.getAppIdentityByApp(p.aliceGhii, FILE))!;
  await writeOffer(s, {
    appId, filename: FILE, from: { ownerGhii: p.aliceGhii, ownerName: p.alice }, to: { ownerGhii: p.bobGhii, ownerName: p.bob },
    choices: { domains: 'remove', opening: 'end', formerOwner: 'none' }, offeredBy: p.aliceGhii, offeredAt: at, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const accept = () => acceptTransfer({ storage: s, config: configOf() }, {
    caller: callerFromAuth({ sub: p.bobGhii, owner: p.bob, roles: ['owner'], scopes: [] } as never, NODE, s), appId,
  });
  return { p, appId, accept };
}
/** What each of the two holds under the file name. */
const held = async (s: TestStorage, p: People, appId: string) => {
  const of = async (ghii: string) => ({
    app: (await s.getApp(ghii, FILE))?.manifest.name ?? null, draft: (await s.getAppDraft(ghii, FILE))?.manifest.name ?? null,
    settings: !!(await s.getMemory(ghii, appConfigKey(FILE))),
  });
  return { alice: await of(p.aliceGhii), bob: await of(p.bobGhii), id: (await s.getAppIdentity(appId))?.ownerName === p.alice ? 'alice' : 'bob', offer: !!(await readOffer(s, appId)), former: (await s.listAppFormerNames(appId)).length };
};
const HERS = { app: 'hers', draft: 'next', settings: true };
const NONE = { app: null, draft: null, settings: false };

describe.each(names)('taking over an app: %s', which => {
  beforeEach(() => setThisNodeId(NODE));

  it.each([
    ['publishes an app', async (s: TestStorage, p: People) => app(s, p.bob, 'his'), { app: 'his', draft: null, settings: false }],
    ['saves a draft', async (s: TestStorage, p: People) => { await draft(s, p.bob, 'his'); }, { app: null, draft: 'his', settings: false }],
  ])('the recipient %s of that name after the first look: refused, nothing moved, the offer kept', async (_what, meanwhile, his) => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    const look = holdFirst(s, 'getAppIdentityByApp', 'after', a => a[0] === p.bobGhii);
    const accepting = accept();
    await look.began;
    await meanwhile(s, p);
    look.release();
    const out = await accepting;
    look.restore();
    expect(out).toMatchObject({ ok: false, status: 409, code: 'FILENAME_TAKEN' });
    expect(await held(s, p, appId)).toEqual({ alice: HERS, bob: his, id: 'alice', offer: true, former: 0 });
    // The offer is still there: bob frees the name and takes the app.
    await s.deleteApp(p.bobGhii, FILE);
    await s.deleteAppDraft(p.bobGhii, FILE);
    const own = await s.getAppIdentityByApp(p.bobGhii, FILE);
    if (own) await s.deleteAppIdentity(own.appId);
    expect(await accept()).toMatchObject({ ok: true, failed: [] });
    expect(await held(s, p, appId)).toEqual({ alice: NONE, bob: HERS, id: 'bob', offer: false, former: 1 });
  }, 30_000);

  it('the recipient\'s own app is stored in a transaction still open when the move runs', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    let release!: () => void;
    let stored!: () => void;
    const released = new Promise<void>(r => { release = r; });
    const inside = new Promise<void>(r => { stored = r; });
    const publishing = s.transaction(async () => { await app(s, p.bob, 'his'); stored(); await released; });
    await inside;
    const accepting = accept();
    await settledOrWaiting(accepting);
    release();
    await publishing;
    expect(await accepting).toMatchObject({ ok: false, status: 409, code: 'FILENAME_TAKEN' });
    expect(await held(s, p, appId)).toEqual({ alice: HERS, bob: { app: 'his', draft: null, settings: false }, id: 'alice', offer: true, former: 0 });
  }, 30_000);

  it('a publish that began before the move stores nothing over the app that arrived', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    const began = holdFirst(s, 'getLatestVersionNumber', 'after', a => a[0] === p.bobGhii);
    const publishing = publishApp(s, configOf(), {
      ownerName: p.bob, ownerGhii: p.bobGhii, callerGaii: p.bobGhii, filename: FILE, data: page('his'), mimeType: 'text/html',
      requested: { name: 'his', description: 'Another app.' }, source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
    });
    await began.began;
    expect(await accept()).toMatchObject({ ok: true, failed: [] });
    began.release();
    const out = await publishing;
    began.restore();
    expect('refusal' in out ? out.refusal : out).toMatchObject({ status: 409, code: 'APP_CHANGED' });
    expect(await held(s, p, appId)).toMatchObject({ alice: NONE, bob: HERS, id: 'bob' });
    expect((await s.listAppVersionSizes(p.bobGhii, FILE)).length).toBe(1);
  }, 30_000);

  it('a first step that fails moves nothing and keeps the offer', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    (s as unknown as Record<string, unknown>).moveAppOwnership = async () => { throw new Error('the database went away'); };
    try { await expect(accept()).rejects.toThrow('the database went away'); }
    finally { delete (s as unknown as Record<string, unknown>).moveAppOwnership; }
    expect(await held(s, p, appId)).toEqual({ alice: HERS, bob: NONE, id: 'alice', offer: true, former: 0 });
  });

  it('two accepts of one offer at the same moment move the app once', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    const both = await Promise.all([accept(), accept()]);
    expect(both.filter(r => r.ok)).toHaveLength(1);
    expect(both.find(r => !r.ok)).toMatchObject({ status: 409, code: 'OFFER_STALE' });
    expect(await held(s, p, appId)).toEqual({ alice: NONE, bob: HERS, id: 'bob', offer: false, former: 1 });
  }, 30_000);

  it('use kept: an accept with nothing in the way moves the app, its draft and its settings, and ends the offer', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    expect(await accept()).toMatchObject({ ok: true, app: `${p.bob}/${FILE}`, failed: [] });
    expect(await held(s, p, appId)).toEqual({ alice: NONE, bob: HERS, id: 'bob', offer: false, former: 1 });
  });

  it('a leftover download count under the name does not stop the accept, and a failed later step is named', async () => {
    const s = storageOf(which);
    const { p, appId, accept } = await offered(s);
    await s.incrementAppDownloads(p.aliceGhii, FILE);
    await s.incrementAppDownloads(p.aliceGhii, FILE);
    await s.incrementAppDownloads(p.bobGhii, FILE); // an app bob had once
    (s as unknown as Record<string, unknown>).moveAppParties = async () => { throw new Error('one store is away'); };
    const out = await accept();
    delete (s as unknown as Record<string, unknown>).moveAppParties;
    expect(out).toMatchObject({ ok: true, failed: ['registered people'] });
    expect(await held(s, p, appId)).toEqual({ alice: NONE, bob: HERS, id: 'bob', offer: false, former: 1 });
    expect(await s.getAppDownloads(p.bobGhii, FILE)).toBe(2);
  });

  it('a hand-on to the custody account whose name was taken in between is refused and moves nothing', async () => {
    const s = storageOf(which);
    const { p, appId } = await offered(s);
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const config = { ...configOf(), appCustodyAccount: p.bob };
    const look = holdFirst(s, 'getAppIdentityByApp', 'after', a => a[0] === p.bobGhii);
    const placing = placeInCustody({ storage: s, config }, (await s.getAppIdentity(appId))!, p.aliceGhii);
    await look.began;
    await app(s, p.bob, 'his');
    look.release();
    expect(await placing).toBeNull();
    look.restore();
    await s.updateOwner(p.bob, { roles: ['owner'] });
    expect(await held(s, p, appId)).toMatchObject({ alice: HERS, bob: { app: 'his' }, id: 'alice' });
    expect((await s.getAppIdentity(appId))?.custody).toBeNull();
  }, 30_000);

  /** alice erases her account and leaves the app to bob, the custody account; its audit log is a record the law asks to keep. */
  async function erasing(s: TestStorage) {
    const made = await offered(s);
    const { p } = made;
    const at = new Date().toISOString();
    await s.setMemory({ key: `audit.apps.${FILE}`, ownerGaii: p.aliceGhii, value: { entries: [{ at, action: 'app.published', by: p.aliceGhii }] }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
    const pseudonym = `erased-${p.alice}`;
    const config = { ...configOf(), appCustodyAccount: p.bob, appLegalRecords: 'keep' } as AimeatConfig;
    const handOn = () => handAppsOnBeforeErasure({ storage: s, config }, { name: p.alice, ghii: p.aliceGhii, pseudonym, by: p.aliceGhii, choices: { [FILE]: 'operator' } });
    const legalHolds = async () => (await s.listMemoryKeysByPrefix(`legalhold.${pseudonym}.`)).length;
    return { ...made, handOn, legalHolds };
  }

  it('an erasure whose hand-on finds the name taken holds the records a law asks to keep, because the app is deleted then', async () => {
    const s = storageOf(which);
    const { p, appId, handOn, legalHolds } = await erasing(s);
    // The plan's look finds the name free, and so does the hand-on's own; bob takes it before the move.
    let looks = 0;
    const look = holdFirst(s, 'getAppIdentityByApp', 'after', a => a[0] === p.bobGhii && ++looks === 2);
    const handing = handOn();
    await look.began;
    await app(s, p.bob, 'his');
    look.release();
    const log = await handing;
    look.restore();
    await s.updateOwner(p.bob, { roles: ['owner'] });
    expect(log).toEqual(expect.arrayContaining([`app_custody_refused:${FILE}`, `app_deleted_no_holder:${FILE}`]));
    expect(log).not.toContain('apps_to_custody:1');
    expect(await legalHolds()).toBeGreaterThan(0);
    expect(await held(s, p, appId)).toMatchObject({ alice: HERS, bob: { app: 'his' }, id: 'alice' });
  }, 30_000);

  it('an erasure whose hand-on the database fails stops before it deletes anything, and the app is where it was', async () => {
    const s = storageOf(which);
    const { p, appId, handOn } = await erasing(s);
    (s as unknown as Record<string, unknown>).moveAppOwnership = async () => { throw new Error('the database went away'); };
    try { await expect(handOn()).rejects.toThrow('the database went away'); }
    finally { delete (s as unknown as Record<string, unknown>).moveAppOwnership; await s.updateOwner(p.bob, { roles: ['owner'] }); }
    expect(await held(s, p, appId)).toMatchObject({ alice: HERS, bob: NONE, id: 'alice' });
  });

  it('use kept: an erasure hands the app to the custody account and holds nothing', async () => {
    const s = storageOf(which);
    const { p, appId, handOn, legalHolds } = await erasing(s);
    const log = await handOn();
    await s.updateOwner(p.bob, { roles: ['owner'] });
    expect(log).toContain('apps_to_custody:1');
    expect(await legalHolds()).toBe(0);
    expect(await held(s, p, appId)).toMatchObject({ alice: NONE, bob: HERS, id: 'bob' });
    expect((await s.getAppIdentity(appId))?.custody).toBe('operator');
  });

  it('an organism\'s app goes to the next holder when the first one takes the name in between', async () => {
    const s = storageOf(which);
    const { p, appId } = await offered(s);
    const q = await people(s);
    const id = randomUUID();
    await s.createOrganism({
      id, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob, q.bob],
      admins: [], members: [p.alice, p.bob, q.bob], agentGaiis: [], boardId: `org-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as never);
    await s.setAppOrganism(appId, id);
    const look = holdFirst(s, 'getAppIdentityByApp', 'after', a => a[0] === p.bobGhii);
    const handing = handBoundAppOnErasure({ storage: s, config: configOf() }, (await s.getAppIdentity(appId))!, p.alice, p.aliceGhii);
    await look.began;
    await app(s, p.bob, 'his');
    look.release();
    expect(await handing).toBe(true);
    look.restore();
    expect(await s.getAppIdentity(appId)).toMatchObject({ ownerName: q.bob, custody: 'organism' });
    expect((await s.getApp(q.bobGhii, FILE))?.manifest.name).toBe('hers');
    expect((await s.getApp(p.bobGhii, FILE))?.manifest.name).toBe('his');
  }, 30_000);
});
