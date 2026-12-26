/**
 * @file test/unit/app-organism-binding-ops.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's app (services/app/organism-binding/), below HTTP on SQLite in memory:
 *   - a repeat of an open binding request told every owner and admin again, at no limit (F-0b2946162c);
 *   - unbindApp asked no caller test when the app's organism record was gone, so any signed-in caller
 *     released the app and revoked every grant people gave it (F-10c3f96dde);
 *   - every unbind read every app grant of the node to find one app's (F-09ff51d90a);
 *   - the open requests were listed as the first 500 keys of the node before the filter, so a later
 *     request never reached its organism's list (F-2651eaf507);
 *   - the owner's list of binding requests answered an app's own token, which the organism lists beside
 *     it refuse (remark 16).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-organism-binding-ops.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The notices of a departed responsible person, of a deleted account and of an
 *     unread space are read back in each recipient's language. They were in English for everybody.
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { newAppId } from '../../src/utils/app-id.js';
import { requestBinding, unbindApp, bindApp, organismApps, bindingRequestsForOwner } from '../../src/services/app/organism-binding/service.js';
import { onResponsibleDeparted, handBoundAppOnErasure } from '../../src/services/app/organism-binding/hooks.js';
import { markUnusedSpaces } from '../../src/services/app-space/unused-sweep.js';
import { writeRequest, listRequestsOf, BINDING_NS, type BindingRequest } from '../../src/services/app/organism-binding/internal/records.js';

const N = 'binding-ops-test';
const config = { nodeId: N, baseUrl: 'http://localhost:40050', appTransferOfferDays: 14, appSpaceOrganismQuotaMb: 100 } as AimeatConfig;
const ORG = 'org-works';
let storage: SqliteStorage;
const deps = () => ({ storage: storage as Storage, config });
const person = (name: string) => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, N, storage);

async function world(): Promise<void> {
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  }
  await storage.createOrganism({
    id: ORG, name: 'Works', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: [], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
  } as OrganismRecord);
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member']] as const) {
    await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now } as OrganismMembershipRecord);
  }
}

/** bob's app, with its stable id. */
async function bobsApp(filename = 'tool.html'): Promise<string> {
  const now = new Date().toISOString();
  await storage.createApp({
    ownerGaii: `bob@${N}`, ownerName: 'bob', filename, versionNumber: 1,
    manifest: { name: filename, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'bob', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  return (await storage.ensureAppIdentity({ ownerGhii: `bob@${N}`, ownerName: 'bob', filename, appId: newAppId(), createdAt: now })).appId;
}

/** The notices of one type `name` holds. */
async function notices(name: string, type: string): Promise<number> {
  const { items } = await storage.listAllMemory({ ownerPrefix: `${name}@${N}`, limit: 1000 });
  return items.filter(r => r.ownerGaii === `${name}@${N}` && (r.value as { type?: string } | null)?.type === type).length;
}

async function grant(by: string, app: string): Promise<void> {
  await storage.createAppGrant({
    grantId: `g-${by}-${app}`, app, appName: app.split('/')[1], appOrigin: 'https://x.node.test', owner: by, gaii: `${by}@${N}`,
    scopes: ['memory:read'], refreshTokenHash: null, createdAt: new Date().toISOString(), lastUsedAt: null, revoked: false,
  } as never);
}

beforeEach(async () => { storage = new SqliteStorage(':memory:'); await world(); });
afterEach(() => { storage.close(); vi.restoreAllMocks(); });

describe('a binding request', () => {
  it('tells the organism\'s owners once, however often the app\'s owner repeats it (F-0b2946162c)', async () => {
    const appId = await bobsApp();
    for (let i = 0; i < 3; i++) {
      const out = await requestBinding(deps(), { caller: person('bob'), appId, organismId: ORG, note: `ask ${i}` });
      expect(out.ok && !out.bound).toBe(true);
    }
    expect(await notices('alice', 'app_organism_request')).toBe(1);
    // Read-back: one open request, with the latest note, waits on the organism's list.
    const list = await organismApps(deps(), { caller: person('alice'), organismId: ORG });
    expect(list.ok && list.requests.map(r => r.note)).toEqual(['ask 2']);
  });
});

describe('unbinding an app whose organism is gone', () => {
  async function dangling(): Promise<string> {
    const appId = await bobsApp();
    const app = (await storage.getAppIdentity(appId))!;
    await bindApp(deps(), app, (await storage.getOrganism(ORG))!, `alice@${N}`);
    await grant('dave', `bob/tool.html`);
    await storage.deleteOrganism(ORG);
    return appId;
  }

  it('is refused to somebody who is not the app\'s owner (F-10c3f96dde)', async () => {
    const appId = await dangling();
    const out = await unbindApp(deps(), { caller: person('carol'), appId });
    expect(out.ok ? 200 : out.status).toBe(403);
    // Read-back: the app keeps its binding, and dave's grant stands.
    expect((await storage.getAppIdentity(appId))?.organismId).toBe(ORG);
    expect((await storage.listAppGrantsByOwner('dave')).filter(g => !g.revoked).length).toBe(1);
  });

  it('is the app\'s owner\'s to do (use kept)', async () => {
    const appId = await dangling();
    const out = await unbindApp(deps(), { caller: person('bob'), appId });
    expect(out.ok).toBe(true);
    expect((await storage.getAppIdentity(appId))?.organismId).toBeNull();
  });
});

describe('an unbind by the organism', () => {
  it('reads the grants of the one app, revokes them and tells each grantee (F-09ff51d90a)', async () => {
    const appId = await bobsApp();
    await bobsApp('other.html');
    await bindApp(deps(), (await storage.getAppIdentity(appId))!, (await storage.getOrganism(ORG))!, `alice@${N}`);
    await grant('carol', 'bob/tool.html');
    await grant('dave', 'bob/tool.html');
    await grant('carol', 'bob/other.html');
    const wide = vi.spyOn(storage, 'listAppGrants');
    const out = await unbindApp(deps(), { caller: person('alice'), appId });
    expect(out.ok).toBe(true);
    expect(wide).not.toHaveBeenCalled();
    // Read-back: the two grants of the app are revoked and their givers told; the other app's stands.
    const live = (await storage.listAppGrantsByOwner('carol')).filter(g => !g.revoked).map(g => g.app);
    expect(live).toEqual(['bob/other.html']);
    expect((await storage.listAppGrantsByOwner('dave')).filter(g => !g.revoked)).toEqual([]);
    expect(await notices('carol', 'app_organism_unbound')).toBe(1);
    expect(await notices('dave', 'app_organism_unbound')).toBe(1);
  });
});

describe('what the owners and admins are told, each in their own language', () => {
  const AT = '2026-12-10T00:00:00.000Z';
  const told = async (name: string, type: string) => (await storage.listAllMemory({ ownerPrefix: `${name}@${N}`, limit: 1000 })).items
    .filter(r => r.ownerGaii === `${name}@${N}`).map(r => r.value as { type?: string; title: string; body: string }).filter(v => v?.type === type);
  /** Works has the owner alice, who reads Finnish, and the admin carol, who has chosen no language; bob's apps are bound to it. */
  async function works(...filenames: string[]): Promise<{ organism: OrganismRecord; ids: string[] }> {
    await storage.updateGHII(`alice@${N}`, { locale: 'fi' });
    await storage.updateOrganism(ORG, { admins: ['carol'] });
    const organism = (await storage.getOrganism(ORG))!;
    const ids: string[] = [];
    for (const f of filenames) {
      const id = await bobsApp(f);
      await bindApp(deps(), (await storage.getAppIdentity(id))!, organism, `alice@${N}`);
      ids.push(id);
    }
    return { organism, ids };
  }

  it('one app whose responsible person left', async () => {
    const { organism } = await works('tool.html');
    expect(await onResponsibleDeparted(deps(), organism, 'bob')).toBe(1);
    const [fi] = await told('alice', 'app_custody');
    expect(fi?.title).toBe('bob ei enää kuulu yhteiseen paikkaan Works: 1 sovellus tarvitsee vastuuhenkilön');
    const [en] = await told('carol', 'app_custody');
    expect(en?.title).toBe('bob left Works: 1 app needs a responsible person');
    for (const n of [fi, en]) expect(n?.body).toMatch(/^tool\.html (?!.*aimeat_)/);
  });

  it('several apps whose responsible person left, in one notice', async () => {
    const { organism } = await works('tool.html', 'other.html');
    expect(await onResponsibleDeparted(deps(), organism, 'bob')).toBe(2);
    expect((await told('alice', 'app_custody')).map(n => n.title)).toEqual(['bob ei enää kuulu yhteiseen paikkaan Works: 2 sovellusta tarvitsee vastuuhenkilön']);
    const [en] = await told('carol', 'app_custody');
    expect(en?.title).toBe('bob left Works: 2 apps need a responsible person');
    expect(en?.body).toContain('tool.html');
    expect(en?.body).toContain('other.html');
  });

  it('an app whose responsible person deleted their account, with who holds it now', async () => {
    const { ids } = await works('tool.html');
    expect(await handBoundAppOnErasure(deps(), (await storage.getAppIdentity(ids[0]!))!, 'bob', `bob@${N}`)).toBe(true);
    expect((await storage.getAppIdentity(ids[0]!))?.ownerName).toBe('alice');
    const [fi] = await told('alice', 'app_custody');
    expect(fi?.title).toBe('Yhteisen paikan Works sovellus tool.html tarvitsee vastuuhenkilön');
    expect(fi?.body).toContain('käyttäjän alice hallussa');
    const [en] = await told('carol', 'app_custody');
    expect(en?.title).toBe('tool.html of Works needs a responsible person');
    expect(`${fi?.body} ${en?.body}`).not.toContain('aimeat_');
  });

  it('an app the place released: the person who gave it access, and its own person', async () => {
    const { ids } = await works('tool.html');
    await storage.updateGHII(`bob@${N}`, { locale: 'fi' });
    await grant('carol', 'bob/tool.html');
    await grant('dave', 'bob/tool.html');
    await storage.updateGHII(`dave@${N}`, { locale: 'es' });
    expect((await unbindApp(deps(), { caller: person('alice'), appId: ids[0]! })).ok).toBe(true);
    expect(await told('dave', 'app_organism_unbound')).toMatchObject([{ title: 'Terminó el permiso que diste a tool.html', body: expect.stringContaining('Works liberó la aplicación.') }]);
    expect((await told('bob', 'app_organism_unbound')).map(n => n.title)).toEqual(['Sovellus tool.html on taas vain sinun']);
    expect((await told('carol', 'app_organism_unbound')).map(n => n.title)).toContain('Your access grant to tool.html has ended');
  });

  it('an app whose data nobody read in a year', async () => {
    const { ids } = await works('tool.html');
    await storage.setMemory({ key: 'appspace.levels.one', ownerGaii: `app:${ids[0]}`, value: { x: 1 }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT });
    expect(await markUnusedSpaces(storage, config, Date.parse('2028-06-01T00:00:00.000Z'))).toBe(1);
    expect((await told('alice', 'app_space_unused')).map(n => n.title)).toEqual(['Kukaan ei ole lukenut sovelluksen tool.html dataa vuoteen']);
    expect((await told('carol', 'app_space_unused')).map(n => n.title)).toEqual(['Nobody has read the data of tool.html in a year']);
    expect(await told('bob', 'app_space_unused')).toEqual([]);
  });
});

describe('the owner\'s list of binding requests', () => {
  it('answers the person and their agent holding memory:read, and no app\'s own token (remark 16)', async () => {
    const appId = await bobsApp();
    expect((await requestBinding(deps(), { caller: person('bob'), appId, organismId: ORG })).ok).toBe(true);
    expect((await bindingRequestsForOwner(deps(), person('bob'))).map(r => r.app_id)).toEqual([appId]);
    const agent = callerFromAuth({ sub: `claude#bob@${N}`, owner: 'bob', roles: ['agent'], scopes: ['memory:read'] }, N, storage);
    expect((await bindingRequestsForOwner(deps(), agent)).map(r => r.app_id)).toEqual([appId]);
    const appToken = callerFromAuth({ sub: `app:tool#bob@${N}`, owner: 'bob', roles: ['app'], scopes: ['memory:read'] }, N, storage);
    expect(await bindingRequestsForOwner(deps(), appToken)).toEqual([]);
  });
});

describe('the open requests of an organism', () => {
  const request = (appId: string, organismId: string): BindingRequest => ({
    appId, filename: 'x.html', organismId, askedBy: 'app', principal: `bob@${N}`, ownerGhii: `bob@${N}`,
    askedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  });

  it('list a request made after 500 others of the node (F-2651eaf507)', async () => {
    for (let i = 0; i < 501; i++) await writeRequest(storage, request(newAppId(), 'org-elsewhere'));
    const mine = newAppId();
    await writeRequest(storage, request(mine, ORG));
    expect((await listRequestsOf(storage, ORG)).map(r => r.appId)).toEqual([mine]);
    // One list answers at most 500 requests, now of its own organism.
    expect((await listRequestsOf(storage, 'org-elsewhere')).length).toBe(500);
  });

  it('list a request stored before the organism\'s list kept its own keys (use kept)', async () => {
    const old = newAppId();
    const now = new Date().toISOString();
    await storage.setMemory({
      key: `appbindreq.${old}`, ownerGaii: BINDING_NS, value: request(old, ORG), visibility: 'private',
      tags: ['app-organism-request'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    expect((await listRequestsOf(storage, ORG)).map(r => r.appId)).toEqual([old]);
  });
});
