/**
 * @file test/unit/app-rights-of-gone-apps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rights on an app end with the app. Deleting the last version by its number removes what
 *   the delete of the whole app removes; discarding the draft of an app with no version ends the rights on
 *   it; a build right counts only while the app or its draft is there; and one step at start removes the
 *   rights that earlier deletes left. Kept: every right on an app with a version, with a draft only and in
 *   custody, a right on all of an owner's apps, and one of several versions deleted. Runs on SQLite, and on
 *   PostgreSQL where DATABASE_URL is set.
 * @structure helpers · the last version by its number · a discarded draft · the build right · the start step
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-rights-of-gone-apps.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { deleteOwnedApp, discardAppDraft } from '../../src/services/app/lifecycle.js';
import { APP_DEV_LEVELS, effectiveDevLevel, listDevGrants, putBlanketGrant, putDevGrant, resolveAppTarget } from '../../src/services/app-rights/dev-grant.js';
import { putMember } from '../../src/services/app-members/members.js';
import { APP_SCOPE_ALLOWANCE_NS, appScopeAllowanceKey } from '../../src/services/app-record/scope-allowance-store.js';
import { appConfigKey } from '../../src/services/app/config.js';
import { appPlanKey } from '../../src/services/app/plan.js';
import { openingKey, openingOwner } from '../../src/services/internet-opening/opening-types.js';
import { APP_PARTIES_MOVED_KEY } from '../../src/services/app-parties/move-to-tables.js';
import { GONE_APP_RIGHTS_KEY, removeRightsOfGoneAppsOnce } from '../../src/services/app/gone-app-rights-once.js';
import { onceOnlyStepState } from '../../src/services/once-only-step.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('app-rights-of-gone-apps');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const SYSTEM = `system@${NODE}`;

const record = (s: Storage, ownerGaii: string, key: string, value: unknown) => {
  const at = new Date().toISOString();
  return s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

async function people(s: Storage) {
  const tag = randomUUID().slice(0, 8);
  const [alice, bob, carol] = [`alice${tag}`, `bob${tag}`, `carol${tag}`];
  const at = new Date(Date.now() - 60_000).toISOString();
  for (const name of [alice, bob, carol]) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
  }
  return { alice, bob, carol, ghii: `${alice}@${NODE}` };
}
type P = Awaited<ReturnType<typeof people>>;

const manifestOf = (name: string) => ({ name, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] });
const publish = (s: Storage, p: P, filename: string, versionNumber = 1) => s.createApp({
  ownerGaii: p.ghii, ownerName: p.alice, filename, versionNumber, manifest: manifestOf(filename),
  mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(),
} as never);
const draft = (s: Storage, p: P, filename: string) => s.saveAppDraft({
  ownerGaii: p.ghii, ownerName: p.alice, filename, manifest: manifestOf(filename), mimeType: 'text/html', size: 4, data: Buffer.from('test'), updatedAt: new Date().toISOString(),
} as never);

/** Everything somebody can hold on one app: bob builds it, carol is a member and signed in, and dora registered to it. */
async function rightsOn(s: Storage, p: P, filename: string) {
  const appId = `${p.alice}/${filename}`;
  const at = new Date().toISOString();
  await putDevGrant(s, { appId, account: p.bob, level: APP_DEV_LEVELS.publisher, grantedBy: p.ghii });
  await putMember(s, { appId, account: p.carol, role: 'member', approvedBy: p.ghii });
  await record(s, APP_SCOPE_ALLOWANCE_NS, appScopeAllowanceKey(appId), { appId, words: ['memory:read'] });
  await record(s, openingOwner(NODE), openingKey(p.alice, filename), { spec: 'aimeat.internet-opening/v1', id: appId, owner: p.alice, filename, state: 'open', forms: [], history: [], days: 30, reason: 'x', requestedBy: p.ghii, requestedAt: at });
  await s.createAppGrant({ grantId: randomUUID(), owner: p.carol, gaii: `${p.carol}@${NODE}`, app: appId, appName: filename, appOrigin: 'https://x.test', scopes: ['memory:read'], refreshTokenHash: randomUUID(), createdAt: at, lastUsedAt: at, revoked: false } as never);
  await s.importAppParty({
    uid: randomUUID(), appId, ownerGhii: p.ghii, name: `ap-${randomUUID().slice(0, 12)}`, emailHash: randomUUID(), status: 'active', linkHash: null, linkExpiresAt: null,
    verifiedAt: at, pendingSince: at, epoch: 0, record: {}, createdAt: at, updatedAt: at, version: 1,
  });
  return appId;
}
/** Which of them are left. */
async function left(s: Storage, p: P, filename: string) {
  const appId = `${p.alice}/${filename}`;
  return {
    build: (await listDevGrants(s, appId)).length,
    members: (await s.listMemoryKeysByPrefix('appmember.')).filter(r => r.key.includes(Buffer.from(appId).toString('hex'))).length,
    allowance: !!(await s.getMemory(APP_SCOPE_ALLOWANCE_NS, appScopeAllowanceKey(appId))),
    opening: !!(await s.getMemory(openingOwner(NODE), openingKey(p.alice, filename))),
    grants: (await s.listAppGrantsForApp(appId)).length,
    parties: await s.countAppParties(appId),
  };
}
const NONE = { build: 0, members: 0, allowance: false, opening: false, grants: 0, parties: 0 };
const ALL = { build: 1, members: 2, allowance: true, opening: true, grants: 1, parties: 1 };
const remove = (s: Storage, p: P, filename: string, version?: number) =>
  deleteOwnedApp(s, { ownerName: p.alice, ownerGhii: p.ghii, callerGaii: p.ghii, filename, version, config });
const mayPublish = async (s: Storage, p: P, filename: string) =>
  (await resolveAppTarget(s, config, { callerOwner: p.bob, requestedOwner: p.alice, filename, act: 'publish' })).ok;

describe.each(names)('the rights on an app that is gone [%s]', which => {
  it('the last version deleted by its number removes what the delete of the whole app removes', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'one.html', 1);
    await publish(s, p, 'one.html', 2);
    await rightsOn(s, p, 'one.html');
    await record(s, p.ghii, appConfigKey('one.html'), { a: 1 });
    expect(await left(s, p, 'one.html')).toEqual(ALL);

    // Kept: one of several versions is still an app.
    expect(await remove(s, p, 'one.html', 1)).toEqual({ filename: 'one.html', versionDeleted: 1 });
    expect(await left(s, p, 'one.html')).toEqual(ALL);
    expect(await mayPublish(s, p, 'one.html')).toBe(true);

    expect(await remove(s, p, 'one.html', 2)).toEqual({ filename: 'one.html', versionDeleted: 2 });
    expect(await left(s, p, 'one.html')).toEqual(NONE);
    expect(await s.getMemory(p.ghii, appConfigKey('one.html'))).toBeNull();
    // A later app of the name starts with nobody on it.
    await publish(s, p, 'one.html');
    expect(await mayPublish(s, p, 'one.html')).toBe(false);
  });

  it('with a draft left the rights stay, and discarding that draft ends them and keeps the plan', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'two.html');
    await draft(s, p, 'two.html');
    const appId = await rightsOn(s, p, 'two.html');
    await record(s, 'app-plan', appPlanKey(appId), { appId });
    await remove(s, p, 'two.html', 1);
    expect(await left(s, p, 'two.html')).toEqual(ALL);
    expect(await mayPublish(s, p, 'two.html')).toBe(true);
    expect(await discardAppDraft(s, p.ghii, 'two.html')).toBe(true);
    expect(await left(s, p, 'two.html')).toEqual(NONE);
    expect(await s.getMemory('app-plan', appPlanKey(appId))).not.toBeNull();
    // Kept: a discarded draft of a published app changes no right.
    await publish(s, p, 'live.html');
    await draft(s, p, 'live.html');
    await rightsOn(s, p, 'live.html');
    expect(await discardAppDraft(s, p.ghii, 'live.html')).toBe(true);
    expect(await left(s, p, 'live.html')).toEqual(ALL);
  });

  it('a build right on one app counts only while the app or its draft is there; one on all apps always', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await putDevGrant(s, { appId: `${p.alice}/three.html`, account: p.bob, level: APP_DEV_LEVELS.publisher, grantedBy: p.ghii });
    const level = () => effectiveDevLevel(s, { owner: p.alice, filename: 'three.html', principal: p.bob });
    expect(await level()).toBeNull();
    expect(await mayPublish(s, p, 'three.html')).toBe(false);
    await draft(s, p, 'three.html');
    expect(await level()).toEqual({ level: APP_DEV_LEVELS.publisher, via: 'app' });
    await s.deleteAppDraft(p.ghii, 'three.html');
    await putBlanketGrant(s, { owner: p.alice, grantee: p.bob, level: APP_DEV_LEVELS.full, grantedBy: p.ghii });
    expect(await level()).toEqual({ level: APP_DEV_LEVELS.full, via: 'all' });
    expect(await mayPublish(s, p, 'three.html')).toBe(true);
  });

  it('the start step removes the rights of apps that are gone, once, and no other', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'live.html');
    await draft(s, p, 'drafted.html');
    await publish(s, p, 'held.html');
    const at = new Date().toISOString();
    const { appId: heldId } = await s.ensureAppIdentity({ ownerGhii: p.ghii, ownerName: p.alice, filename: 'held.html', appId: `app_${randomUUID()}`, createdAt: at });
    await s.setAppCustody(heldId, 'operator');
    const files = ['gone.html', 'live.html', 'drafted.html', 'held.html'];
    for (const f of files) await rightsOn(s, p, f);
    await record(s, 'app-plan', appPlanKey(`${p.alice}/gone.html`), { appId: `${p.alice}/gone.html` });

    // The people of the apps are not in their tables yet: the step waits for that move.
    await s.deleteMemory(SYSTEM, APP_PARTIES_MOVED_KEY);
    await s.deleteMemory(SYSTEM, GONE_APP_RIGHTS_KEY);
    await removeRightsOfGoneAppsOnce(s, config);
    expect(await onceOnlyStepState(s, SYSTEM, GONE_APP_RIGHTS_KEY)).toBe('open');

    await record(s, SYSTEM, APP_PARTIES_MOVED_KEY, { at });
    expect(await removeRightsOfGoneAppsOnce(s, config)).toMatchObject({ apps: expect.any(Number) });
    expect(await left(s, p, 'gone.html')).toEqual(NONE);
    for (const f of files.slice(1)) expect({ f, ...(await left(s, p, f)) }).toEqual({ f, ...ALL });
    expect(await s.getMemory('app-plan', appPlanKey(`${p.alice}/gone.html`))).not.toBeNull();
    expect(await onceOnlyStepState(s, SYSTEM, GONE_APP_RIGHTS_KEY)).toBe('done');

    await rightsOn(s, p, 'later.html');
    expect(await removeRightsOfGoneAppsOnce(s, config)).toBeNull();
    expect(await left(s, p, 'later.html')).toEqual(ALL);
  });
});
