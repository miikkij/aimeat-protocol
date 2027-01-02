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
 *   What other people let the app do by its name (a shared channel, adding members to an organism, a remote MCP
 *   server, a company's page, their notification choice) ends the same way, and with the account that owns it.
 * @structure helpers · the last version by its number · a discarded draft · the build right · the start step
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-rights-of-gone-apps.test.ts
 * @version-history
 *   v1.1.0 — 2027-01-02 — The permissions that name the app (services/app-rename/ended-permissions.ts), a no the app
 *     has not met, and an erased person's app whose name somebody has now.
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
import { bindDelegationApp, forgetRemovedDelegations, noteAsked, noteDeclined, readDelegationApp } from '../../src/services/connections/delegation-binding.js';
import { applyDelegationBinding } from '../../src/services/publish-decisions/internal/apply-delegation-binding.js';
import { listMcpGrants, putMcpGrant } from '../../src/services/mcp-client/grants.js';
import { COMPANY_PAGE_WRITERS_PREFIX, companyPageWriteRefusal } from '../../src/services/company/company-page-key.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { delegationCallerDecision } from '../../src/services/connections/delegation-caller.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { decidePublishRequest } from '../../src/services/publish-decisions/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { endAppInFilesWriteKeep, FILES_WRITE_KEEP_KEY } from '../../src/services/extension/files-write-keep.js';
import { endAppInNotificationSettings, NOTIF_SETTINGS_KEY } from '../../src/services/notifications/settings.js';
import { renameAppInItsPermissions } from '../../src/services/app-rename/kept-permissions.js';
import { appendRequest } from '../../src/services/compliance-record/docs.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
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
/** What bob let the app do by its name: two channels (its full name, and a file name bound to it), his choir, a server, his company's page, a mute. */
async function permissionsOf(s: Storage, p: P, filename: string) {
  const appId = `${p.alice}/${filename}`;
  const at = new Date().toISOString();
  const bob = `${p.bob}@${NODE}`;
  const tag = randomUUID().slice(0, 8);
  const conn = `c-${tag}`;
  await s.createConnection({
    id: conn, principal: bob, mode: 'shared', provider: 'x', instance: null, accountLabel: '@bob', externalId: conn, credential: 'none', credentialShape: 'oauth2',
    scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null, createdAt: at, updatedAt: at, providerClientId: null,
  } as never);
  const delegation = (id: string, label: string) => s.upsertDelegation({
    id, connectionId: conn, appId: label, action: 'publish-video', fixed: {}, perUserLimit: null, moderation: 'auto', enabled: true, createdAt: at, updatedAt: at,
  });
  // The app every list names beside this one is there too.
  if (!(await s.getAppByOwnerName('dora', 'other.html'))) await publish(s, { ...p, alice: 'dora', ghii: `dora@${NODE}` }, 'other.html');
  const ids = { full: `d-full-${tag}`, bare: `d-bare-${tag}`, asked: `d-asked-${tag}`, choir: `org-${tag}` };
  await delegation(ids.full, appId);
  await delegation(ids.bare, `video-${tag}`);
  await bindDelegationApp(s, NODE, ids.bare, appId, 'owner-allowed');
  await delegation(ids.asked, `clip-${tag}`);
  await noteAsked(s, NODE, ids.asked, appId, 'rq-1');
  await noteDeclined(s, NODE, ids.asked, appId);
  await s.createOrganism({
    id: ids.choir, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob], admins: [], members: [p.bob], agentGaiis: [],
    boardId: `b-${tag}`, joinPolicy: 'open', maxMembers: 500, visibility: 'public', joinApps: [appId, 'dora/other.html'],
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${tag}`, createdAt: at, updatedAt: at,
  } as never);
  await putMcpGrant(s, { type: 'aimeat:McpGrant', ownerGhii: bob, server: `srv-${tag}`, serverId: `srv-${tag}`, grantee: `app:${appId}`, tools: ['read'], grantedAt: at } as never);
  await record(s, bob, `${COMPANY_PAGE_WRITERS_PREFIX}co-${tag}`, { writers: { [appId]: { allowedAt: at }, 'dora/other.html': { allowedAt: at } } });
  const keep = (await s.getMemory(SYSTEM, FILES_WRITE_KEEP_KEY))?.value as { apps?: unknown[] } | undefined;
  await s.deleteMemory(SYSTEM, FILES_WRITE_KEEP_KEY);
  await record(s, SYSTEM, FILES_WRITE_KEEP_KEY, { at, word: 'storage:write', ecosystem: [], apps: [...(keep?.apps ?? []), { id: appId, ownerGaii: p.ghii, filename }] });
  const carol = `${p.carol}@${NODE}`;
  const chosen = (await s.getMemory(carol, NOTIF_SETTINGS_KEY))?.value as { senders?: object } | undefined;
  await s.deleteMemory(carol, NOTIF_SETTINGS_KEY);
  await record(s, carol, NOTIF_SETTINGS_KEY, { senders: { ...chosen?.senders, [`app:${appId}`]: { muted: true }, 'app:dora/other.html': { muted: true } } });
  return { ...ids, bob, carol, company: `${COMPANY_PAGE_WRITERS_PREFIX}co-${tag}`, server: `srv-${tag}` };
}
type Given = Awaited<ReturnType<typeof permissionsOf>>;
/** Which of them still name `appId`. */
async function permitted(s: Storage, g: Given, appId: string) {
  const asked = await readDelegationApp(s, NODE, g.asked);
  const writers = ((await s.getMemory(g.bob, g.company))?.value as { writers: object }).writers;
  const senders = ((await s.getMemory(g.carol, NOTIF_SETTINGS_KEY))?.value as { senders: object }).senders;
  // What names another app is there always.
  expect((await s.getOrganism(g.choir))?.joinApps).toContain('dora/other.html');
  expect(Object.keys(writers)).toContain('dora/other.html');
  expect(Object.keys(senders)).toContain('app:dora/other.html');
  return {
    channel: (await s.getDelegation(g.full))?.appId === appId,
    bound: (await readDelegationApp(s, NODE, g.bare)).app === appId,
    asked: Object.keys(asked.asked).includes(appId), declined: asked.declined.includes(appId),
    choir: !!(await s.getOrganism(g.choir))?.joinApps?.includes(appId),
    server: (await listMcpGrants(s, g.bob)).some(x => x.server === g.server && x.grantee === `app:${appId}`),
    company: Object.keys(writers).includes(appId), sender: Object.keys(senders).includes(`app:${appId}`),
    files: JSON.stringify((await s.getMemory(SYSTEM, FILES_WRITE_KEEP_KEY))?.value ?? {}).includes(`"${appId}"`),
  };
}
const every = (is: boolean) => ({ channel: is, bound: is, asked: is, declined: is, choir: is, server: is, company: is, sender: is, files: is });
/** After a plain delete: what somebody allowed has ended, and what they refused or limited stays. */
const ENDED = { ...every(false), declined: true, server: true, sender: true };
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

  it('what other people let the app do ends with it, and another app keeps what it has', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const [gone, live] = [`${p.alice}/gone.html`, `${p.alice}/live.html`];
    for (const f of ['gone.html', 'live.html']) await publish(s, p, f);
    const [g, l] = [await permissionsOf(s, p, 'gone.html'), await permissionsOf(s, p, 'live.html')];
    expect(await permitted(s, g, gone)).toEqual(every(true));
    await remove(s, p, 'gone.html');
    expect(await permitted(s, g, gone)).toEqual(ENDED);
    expect(await permitted(s, l, live)).toEqual(every(true));
    // The channel whose label names no author stays, and waits for the next app; the one in the app's name is gone.
    expect(await s.getDelegation(g.bare)).toBeTruthy();
    expect(await s.getDelegation(g.full)).toBeUndefined();

    // A later app of the name: the question about the first one gives it nothing, and a new question does.
    await publish(s, p, 'gone.html');
    const d = (await s.getDelegation(g.asked))!;
    const request = { id: 'rq-1', target: { delegation: d.id, app: gone, label: d.appId, action: d.action } } as never;
    expect(await applyDelegationBinding({ storage: s, config }, g.bob, request)).toMatchObject({ ok: false });
    expect((await readDelegationApp(s, NODE, d.id)).app).toBeNull();
    await noteAsked(s, NODE, d.id, gone, 'rq-1');
    expect(await applyDelegationBinding({ storage: s, config }, g.bob, request)).toEqual({ ok: true });
  });

  it('a grant for a server ends with the app only when it gives more than the rule for every app', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const [bob, at] = [`${p.bob}@${NODE}`, new Date().toISOString()];
    const app = `app:${p.alice}/gone.html`;
    await publish(s, p, 'gone.html');
    const grant = (server: string, grantee: string, more: object) =>
      putMcpGrant(s, { type: 'aimeat:McpGrant', ownerGhii: bob, server, serverId: server, grantee, tools: '*', grantedAt: at, ...more } as never);
    const cases: Array<[string, object, object, boolean]> = [
      ['same', {}, {}, true], ['fewer-tools', { tools: ['read'] }, {}, true], ['other-tools', { tools: ['write'] }, { tools: ['read'] }, true],
      ['may-write', {}, { readOnly: true }, false], ['only-reads', { readOnly: true }, {}, true],
      ['no-cap', {}, { callCap: { count: 5, windowHours: 1 } }, false], ['faster', { callCap: { count: 5, windowHours: 1 } }, { callCap: { count: 5, windowHours: 24 } }, false],
      ['lower-cap', { callCap: { count: 2, windowHours: 1 } }, { callCap: { count: 5, windowHours: 1 } }, true],
      ['longer', {}, { expires: '2030-01-01T00:00:00.000Z' }, false],
      ['free-input', {}, { lockedInput: { room: 'hall' } }, false], ['locked-input', { lockedInput: { room: 'hall', day: 1 } }, { lockedInput: { room: 'hall' } }, true],
      ['mixed', { tools: ['read', 'write'], callCap: { count: 1000, windowHours: 1 }, expires: '2031-01-01T00:00:00.000Z' }, { tools: ['read', 'delete'], callCap: { count: 100, windowHours: 2 }, readOnly: true, lockedInput: { room: 'hall' } }, true],
      ['two-rooms', { lockedInput: { room: 'attic' }, callCap: { count: 5, windowHours: 1 } }, { lockedInput: { room: 'hall' } }, true],
    ];
    for (const [server, mine, all] of cases) { await grant(server, app, mine); await grant(server, '*', all); }
    await remove(s, p, 'gone.html');
    const now = (await listMcpGrants(s, bob)).filter(g => g.grantee === app).map(g => g.server).sort();
    expect(now).toEqual(cases.filter(c => c[3]).map(c => c[0]).sort());
    // One that gives more in one way and less in another is narrowed to what both allow.
    const of = async (server: string) => (await listMcpGrants(s, bob)).find(g => g.grantee === app && g.server === server);
    expect(await of('other-tools')).toMatchObject({ tools: [] });
    expect(await of('mixed')).toMatchObject({ tools: ['read'], callCap: { count: 100, windowHours: 2 }, readOnly: true, lockedInput: { room: 'hall' }, expires: '2031-01-01T00:00:00.000Z' });
    expect(await of('two-rooms')).toMatchObject({ tools: [], callCap: { count: 5, windowHours: 1 } });
    expect(await of('fewer-tools')).toMatchObject({ tools: ['read'] });
    // The rule for every app is not the app's.
    expect((await listMcpGrants(s, bob)).filter(g => g.grantee === '*')).toHaveLength(cases.length);
  });

  it('a no that the app has not met yet stays when the app is deleted and published again', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const [bob, carol, at] = [`${p.bob}@${NODE}`, `${p.carol}@${NODE}`, new Date().toISOString()];
    const tag = randomUUID().slice(0, 8);
    // A channel is found by its label on the whole node, so the name is this run's own.
    const file = `asks-${tag}.html`;
    const appId = `${p.alice}/${file}`;
    const signIn = () => s.createAppGrant({ grantId: randomUUID(), owner: p.carol, gaii: carol, app: appId, appName: 'x', appOrigin: 'https://x.test', scopes: ['memory:read'], refreshTokenHash: randomUUID(), createdAt: at, lastUsedAt: at, revoked: false } as never);
    await publish(s, p, file);
    await signIn();
    await s.createConnection({
      id: `c-${tag}`, principal: bob, mode: 'shared', provider: 'x', instance: null, accountLabel: '@bob', externalId: tag, credential: 'none', credentialShape: 'oauth2',
      scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null, createdAt: at, updatedAt: at, providerClientId: null,
    } as never);
    await s.upsertDelegation({ id: `d-${tag}`, connectionId: `c-${tag}`, appId: file, action: 'publish-video', fixed: {}, perUserLimit: null, moderation: 'auto', enabled: true, createdAt: at, updatedAt: at });
    const company = await createCompany(s, bob, { name: 'Choir shop', slug: `co-${tag}` } as never);
    const channel = async () => (await delegationCallerDecision({ storage: s, config }, { sub: carol, owner: p.carol, roles: ['app'], scopes: ['memory:read'], app: appId } as never, file, 'publish-video')).kind;
    const page = () => companyPageWriteRefusal({ storage: s, config }, bob, company.id, { requester: { principal: `eco:asks#${bob}`, kind: 'app', sub: bob, app: appId }, inPerson: false, writesCompany: false } as never);
    const waiting = async () => (await listPublishRequests(s, bob)).filter(r => r.state === 'awaiting_owner');
    expect(await channel()).toBe('pending');
    expect(await page()).toMatchObject({ code: 'FORBIDDEN' });
    const questions = await waiting();
    expect(questions).toHaveLength(2);
    const inPerson = callerFromAuth({ sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] } as never, NODE, s);
    for (const q of questions) expect(await decidePublishRequest({ storage: s, config }, { caller: inPerson }, q.id, 'decline')).toMatchObject({ ok: true });

    await remove(s, p, file);
    await publish(s, p, file);
    await signIn();
    expect(await channel()).toBe('refuse');
    expect(await page()).toMatchObject({ code: 'FORBIDDEN' });
    expect(await waiting(), 'bob is not asked again').toEqual([]);
  });

  it('the start step ends what an erased person\'s app was given, also when the next holder of the name has such an app', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'taken.html');
    const appId = `${p.alice}/taken.html`;
    const g = await permissionsOf(s, p, 'taken.html');
    const given = new Date(Date.now() - 3_600_000).toISOString();
    const erasedAt = new Date(Date.now() - 1_800_000).toISOString();
    const older = async (id: string) => s.upsertDelegation({ ...(await s.getDelegation(id))!, id: `${id}-old`, action: 'old', createdAt: given, updatedAt: given } as never);
    await older(g.full);
    await older(g.bare);
    await record(s, SYSTEM, `connections.delegation-app.${g.bare}-old`, { spec: 'aimeat.delegation-app/v1', delegation: `${g.bare}-old`, app: appId, how: 'owner-allowed', boundAt: given, asked: {}, declined: [] });
    await record(s, g.bob, `${g.company}-old`, { writers: { [appId]: { allowedAt: given }, 'dora/other.html': { allowedAt: given } } });
    const run = async () => { await s.deleteMemory(SYSTEM, GONE_APP_RIGHTS_KEY); await record(s, SYSTEM, APP_PARTIES_MOVED_KEY, { at: given }).catch(() => undefined); await removeRightsOfGoneAppsOnce(s, config); };
    const old = async () => ({
      channel: !!(await s.getDelegation(`${g.full}-old`)), bound: (await readDelegationApp(s, NODE, `${g.bare}-old`)).app,
      company: Object.keys(((await s.getMemory(g.bob, `${g.company}-old`))?.value as { writers: object }).writers).sort(),
    });
    // Nothing says that somebody had the name before: everything stays.
    await run();
    expect(await old()).toEqual({ channel: true, bound: appId, company: [appId, 'dora/other.html'] });

    await appendRequest(s, NODE, { kind: 'node' }, { kind: 'erasure', subject: p.alice, receivedAt: erasedAt, status: 'done', closedAt: erasedAt, channel: 'node', auto: true });
    await run();
    expect(await old()).toEqual({ channel: false, bound: null, company: ['dora/other.html'] });
    // What was given to the app that is there now stays.
    expect(await permitted(s, g, appId)).toEqual(every(true));
  });

  it('a record that by its name also means an app the owner still has stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'shop');
    await publish(s, p, 'shop.html');
    const g = await permissionsOf(s, p, 'shop');
    await remove(s, p, 'shop');
    // The choir, the company and the rest compare the name exactly. The channel's label names shop.html too.
    expect(await permitted(s, g, `${p.alice}/shop`)).toMatchObject({ choir: false, company: false, bound: false, channel: true });
  });

  it('a moved app takes its place in an organism\'s list with it', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const g = await permissionsOf(s, p, 'moved.html');
    await renameAppInItsPermissions(s, { nodeId: NODE, fromRef: `${p.alice}/moved.html`, toRef: `${p.carol}/moved.html`, remaining: [] });
    expect((await s.getOrganism(g.choir))?.joinApps).toEqual([`${p.carol}/moved.html`, 'dora/other.html']);
  });

  it('the erasure of the account ends them for a published app, a draft and a name never published', async () => {
    const s = storageOf(which);
    const p = await people(s);
    await publish(s, p, 'one.html');
    await draft(s, p, 'two.html');
    await rightsOn(s, p, 'two.html');
    const given = [] as Array<[Given, string]>;
    for (const f of ['one.html', 'two.html', 'three.html']) given.push([await permissionsOf(s, p, f), `${p.alice}/${f}`]);
    const out = await eraseOwner(s, NODE, p.alice, config);
    expect(out.nameReservedFor).toBeUndefined();
    for (const [g, appId] of given) expect({ appId, ...await permitted(s, g, appId) }).toEqual({ appId, ...every(false) });
    expect(await left(s, p, 'two.html')).toEqual(NONE);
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
    const given = new Map<string, Given>();
    for (const f of files) given.set(f, await permissionsOf(s, p, f));
    // A channel for an app its author has not published yet: nothing says it was ever there.
    const early = await permissionsOf(s, p, 'early.html');
    for (const id of [early.bare, early.asked]) await s.deleteDelegation(id);
    await forgetRemovedDelegations(s, NODE);
    await s.changeOrganismJoinApp(`${p.alice}/early.html`, null);
    await s.deleteMemory(early.bob, early.company);
    await endAppInNotificationSettings(s, `${p.alice}/early.html`);
    await endAppInFilesWriteKeep(s, NODE, `${p.alice}/early.html`);
    // One for an account that was erased, whose name somebody took since.
    const old = new Date(Date.now() - 3_600_000).toISOString();
    await s.upsertDelegation({ ...(await s.getDelegation(early.full))!, id: `d-old-${p.alice}`, appId: `${p.alice}/former.html`, action: 'old', createdAt: old } as never);
    const erasedAt = new Date(Date.now() - 1_800_000).toISOString();
    await appendRequest(s, NODE, { kind: 'node' }, { kind: 'erasure', subject: p.alice, receivedAt: erasedAt, status: 'done', closedAt: erasedAt, channel: 'node', auto: true });
    // And one whose label is no app at all, of a name nobody had.
    const label = `marketing${p.alice}/summer`;
    await s.upsertDelegation({ ...(await s.getDelegation(early.full))!, id: `d-label-${p.alice}`, appId: label, action: 'label', createdAt: old } as never);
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
    for (const [f, g] of given) {
      const stands = files.slice(1).includes(f);
      expect({ f, ...await permitted(s, g, `${p.alice}/${f}`) }).toEqual({ f, ...(stands ? every(true) : ENDED) });
    }
    expect(await s.getDelegation(early.full)).toBeTruthy();
    expect(await s.getDelegation(`d-old-${p.alice}`)).toBeUndefined();
    expect((await s.getDelegation(`d-label-${p.alice}`))?.appId).toBe(label);
    expect(await s.getMemory('app-plan', appPlanKey(`${p.alice}/gone.html`))).not.toBeNull();
    expect(await onceOnlyStepState(s, SYSTEM, GONE_APP_RIGHTS_KEY)).toBe('done');

    await rightsOn(s, p, 'later.html');
    expect(await removeRightsOfGoneAppsOnce(s, config)).toBeNull();
    expect(await left(s, p, 'later.html')).toEqual(ALL);
  });
});
