/**
 * @file test/unit/app-draft-discard-same-moment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Discarding a draft beside another write of the same app (security review portion 60,
 *   F-3153c657f7), on SQLite and, when DATABASE_URL is set, on PostgreSQL. The app's stable id names its
 *   own space, so it goes only when no version and no draft of the app is left: a first version that is
 *   being stored, a fork or a restore that is being stored, and a newer draft keep the id and what the
 *   space holds. A draft nobody published still takes both with it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-draft-discard-same-moment.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. Red on the old code: on PostgreSQL the id and the space went under a
 *     first version not committed yet; on both, the id went under a newer draft.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, settledOrWaiting, type TestStorage } from './erasure-test-kit.js';
import { discardAppDraft } from '../../src/services/app/lifecycle.js';
import { appSpaceOwner } from '../../src/utils/app-id.js';

requirePostgresWhenAsked('app-draft-discard-same-moment');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const FILE = 'notes.html';
const someone = () => { const name = `alice${randomUUID().slice(0, 8)}`; return { name, ghii: `${name}@node-test` }; };
type Who = ReturnType<typeof someone>;
const manifest = { name: 'Notes', description: 'd', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] };
const data = Buffer.from('<p>notes</p>');

const draft = (s: TestStorage, who: Who, updatedAt: string) => s.saveAppDraft({
  ownerGaii: who.ghii, ownerName: who.name, filename: FILE, manifest, mimeType: 'text/html', size: data.length, data, updatedAt,
});
const publish = (s: TestStorage, who: Who) => s.createApp({
  ownerGaii: who.ghii, ownerName: who.name, filename: FILE, versionNumber: 1, manifest, mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
});

/** A draft with one record in the draft side of the app's space. */
async function drafted(s: TestStorage) {
  const who = someone();
  await draft(s, who, '2026-12-25T10:00:00.000Z');
  const { appId } = (await s.getAppIdentityByApp(who.ghii, FILE))!;
  const now = new Date().toISOString();
  await s.setMemory({ key: 'appspace.score', ownerGaii: appSpaceOwner(appId, 'draft'), value: 1, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
  const state = async () => ({
    id: (await s.getAppIdentityByApp(who.ghii, FILE))?.appId === appId,
    record: (await s.getMemory(appSpaceOwner(appId, 'draft'), 'appspace.score'))?.value ?? null,
    draft: !!(await s.getAppDraft(who.ghii, FILE)),
    app: !!(await s.getApp(who.ghii, FILE)),
  });
  return { who, appId, state };
}

describe.each(names)('discarding a draft: %s', which => {
  it('a first version stored at the same moment keeps the app its id and its space', async () => {
    const s = storageOf(which);
    const { who, state } = await drafted(s);
    let release!: () => void;
    let stored!: () => void;
    const released = new Promise<void>(r => { release = r; });
    const inside = new Promise<void>(r => { stored = r; });
    // The version is written and its transaction is still open.
    const publishing = s.transaction(async () => { await publish(s, who); stored(); await released; });
    await inside;
    const discarding = discardAppDraft(s, who.ghii, FILE);
    await settledOrWaiting(discarding);
    release();
    await publishing;
    expect(await discarding).toBe(true);
    expect(await state()).toEqual({ id: true, record: 1, draft: false, app: true });
  }, 30_000);

  it('a newer draft in the slot keeps the id', async () => {
    const s = storageOf(which);
    const { who, state } = await drafted(s);
    await draft(s, who, '2026-12-25T10:05:00.000Z');
    // A promotion ends by deleting the draft it read; another builder saved a newer one meanwhile, and the app was deleted.
    expect(await s.deleteAppDraft(who.ghii, FILE, { ifUpdatedAt: '2026-12-25T10:00:00.000Z' })).toBe(false);
    expect(await state()).toEqual({ id: true, record: 1, draft: true, app: false });
  });

  it('a draft saved while the discard runs has an id afterwards, whichever is first', async () => {
    const s = storageOf(which);
    for (let round = 0; round < 10; round++) {
      const { who } = await drafted(s);
      await Promise.all([discardAppDraft(s, who.ghii, FILE), draft(s, who, new Date().toISOString())]);
      const [slot, id] = [await s.getAppDraft(who.ghii, FILE), await s.getAppIdentityByApp(who.ghii, FILE)];
      expect(!!id, `round ${round}: a draft has an id, and an empty slot has none`).toBe(!!slot);
    }
  }, 30_000);

  it('use kept: a draft nobody published takes its id and its space with it', async () => {
    const s = storageOf(which);
    const { who, appId, state } = await drafted(s);
    expect(await discardAppDraft(s, who.ghii, FILE)).toBe(true);
    expect(await state()).toEqual({ id: false, record: null, draft: false, app: false });
    expect(await s.getAppIdentity(appId)).toBeNull();
    expect(await discardAppDraft(s, who.ghii, FILE), 'nothing is left to discard').toBe(false);
  });

  it('use kept: the draft of a published app goes, and the app keeps its id and its space', async () => {
    const s = storageOf(which);
    const { who, state } = await drafted(s);
    await publish(s, who);
    expect(await discardAppDraft(s, who.ghii, FILE)).toBe(true);
    expect(await state()).toEqual({ id: true, record: 1, draft: false, app: true });
  });
});
