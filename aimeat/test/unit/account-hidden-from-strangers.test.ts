/**
 * @file test/unit/account-hidden-from-strangers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description visibility.hide_accounts_from_strangers (services/known/account.ts; Jouni, 2026-12-28). On: the
 *   owner profile, the owner's trust figures and the public profile of an account answer a caller with no
 *   relation to it as they answer a name nobody has, unless the account has something public. The account
 *   itself, its agents, the operator, a contact and a member of a shared organism read them as before. Off,
 *   the default: anybody reads them. The routes are the real ones, on SQLite.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-hidden-from-strangers.test.ts
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { registerProfileRoutes } from '../../src/routes/ghii/profile.js';
import { verificationRouter } from '../../src/routes/verification.js';
import { createVcIssuerService } from '../../src/services/credentials/vc-issuer.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { listContactsFor } from '../../src/services/contact/contacts.js';

const NODE = 'accounts-test';
const AT = '2026-06-01T00:00:00.000Z';
const ghii = (name: string) => `${name}@${NODE}`;
const person = (name: string, roles = ['owner']) => ({ sub: name, owner: name, roles, scopes: ['*'] });
const agentOf = (name: string) => ({ sub: `scout#${name}@${NODE}`, owner: name, roles: ['agent'], scopes: ['memory:read'] });
const visitor = { sub: 'alice@elsewhere', owner: 'alice@elsewhere', roles: ['federated'], scopes: [], federated: true };
type Who = { sub: string; owner: string; roles: string[]; scopes: string[] };

/** The three reads of one account, by its name. */
const READS: Array<[string, (name: string) => string]> = [
  ['the owner profile', name => `/v1/owners/${name}`],
  ['the trust figures', name => `/v1/owners/${ghii(name)}/trust`],
  ['the public profile', name => `/v1/ghii/${ghii(name)}`],
];
const STRANGERS: Array<[string, Who | undefined]> = [
  ['signed out', undefined], ['another account', person('mallory')], ['another account\'s agent', agentOf('mallory')], ['a person of another node', visitor],
];

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function start(more: Partial<AimeatConfig>): Promise<void> {
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', ...more } as AimeatConfig;
  const app = express();
  app.use((req, _res, next) => {
    const as = req.get('x-as');
    if (as) req.auth = { ...JSON.parse(as), node: NODE } as never;
    next();
  });
  const profile = Router();
  registerProfileRoutes(profile, config, storage, undefined);
  app.use(ownersRouter(config, storage), profile);
  app.use(verificationRouter(config, storage, {} as never, createVcIssuerService(config), {} as never, null));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The status and the answer, with the asked name taken out of it. */
async function read(path: string, name: string, who?: Who): Promise<{ status: number; body: string }> {
  const r = await fetch(`${base}${path}`, { headers: who ? { 'x-as': JSON.stringify(who) } : {} });
  const { data, error } = await r.json() as { data?: unknown; error?: unknown };
  return { status: r.status, body: JSON.stringify(data ?? error).replaceAll(name, '<name>') };
}

const memory = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: ghii(owner), value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
} as never);
const app = (owner: string, access: string | null, more: object = {}) => storage.createApp({
  ownerGaii: ghii(owner), ownerName: owner, filename: 'budget.html', versionNumber: 1, forkable: false, access,
  manifest: { name: 'Budget', description: 'x', version: '1.0.0', category: 'utility', tags: [], authorDisplay: owner, usesCortex: [] },
  mimeType: 'text/html', size: 3, data: Buffer.from('<p>'), createdAt: AT, ...more,
} as never);
const agent = (owner: string, name: string, tags: string[]) => storage.createAgent({
  name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags, createdAt: AT, lastSeen: AT,
} as never);
const company = async (owner: string, access: string | null) => {
  const made = await createCompany(storage, ghii(owner), { name: 'Harbour Salon' } as never);
  await storage.updateCompany({ ...made, frontPage: { kind: 'portfolio', target: '' }, frontPageAccess: access });
};
const consent = (owner: string, scope: string) => storage.createConsent({
  id: `c-${owner}`, ownerGaii: ghii(owner), dataPattern: 'profile.*', recipient: '*', purpose: 'discovery', scope, expires: null, status: 'active', grantedAt: AT, revokedAt: null,
} as never);

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'mallory', 'root']) {
    await storage.createOwner({ name, displayName: `Real ${name}`, publicKey: 'pk', roles: name === 'root' ? ['owner', 'operator'] : ['owner'], createdAt: AT } as never);
    await storage.createGHII({ ghii: ghii(name), username: name, nodeId: NODE, ownerName: name, displayName: `Real ${name}`, bio: 'about me', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
  }
  for (const name of ['alice', 'bob', 'mallory']) await agent(name, 'scout', ['unlisted']);
  // Alice knows bob, and shares an organism with carol. Mallory saved alice, which anybody can.
  await storage.setContactState(ghii('alice'), ghii('bob'), 'accepted');
  await storage.setContactState(ghii('mallory'), ghii('alice'), 'accepted');
  await storage.createOrganism({
    id: 'org-1', name: 'Team', description: '', type: 'project', interests: [], creatorGhii: 'carol', createdBy: 'carol', owners: ['carol'], admins: ['carol'], members: ['carol', 'alice'],
    agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-1', createdAt: AT, updatedAt: AT,
  } as never);
  for (const [name, status] of [['carol', 'active'], ['alice', 'active'], ['mallory', 'pending']] as const) {
    await storage.createMembership({ id: `m-${name}`, organismId: 'org-1', ghii: name, role: 'member', status, joinedAt: AT } as never);
  }
});
afterEach(async () => { if (server) await new Promise(r => server.close(r)); });

describe('with the setting on', () => {
  beforeEach(() => start({ hideAccountsFromStrangers: true } as never));

  it.each(STRANGERS)('an account with nothing public answers as a name nobody has: %s', async (_w, who) => {
    for (const [, path] of READS) {
      const missing = await read(path('nosuch'), 'nosuch', who);
      expect(missing.status).toBe(404);
      expect(await read(path('alice'), 'alice', who)).toEqual(missing);
    }
  });

  it('the credential of another account answers as for a name nobody has', async () => {
    const path = (name: string) => `/v1/ghii/${ghii(name)}/credential`;
    const missing = await read(path('nosuch'), 'nosuch', person('mallory'));
    expect(missing.status).toBe(404);
    expect(await read(path('alice'), 'alice', person('mallory'))).toEqual(missing);
    expect((await read(path('alice'), 'alice', person('carol'))).status).toBe(403);
    expect((await read(path('alice'), 'alice', person('alice'))).status).toBe(200);
  });

  it('a saved address shows no name of the account behind it, and a contact is shown by name', async () => {
    const nameFor = async (reader: string, id: string) => {
      const { contacts } = await listContactsFor(storage, config, { ...person(reader) }, {});
      return contacts.find(c => c.contact_id === id)?.display_name;
    };
    expect(await nameFor('mallory', ghii('alice'))).toBeNull();
    await storage.setContactState(ghii('bob'), ghii('alice'), 'accepted');
    expect(await nameFor('bob', ghii('alice'))).toBe('Real alice');
  });

  it.each([
    ['the account itself', person('alice')], ['its agent', agentOf('alice')], ['the operator', person('root', ['owner', 'operator'])],
    ['a contact of the account', person('bob')], ['a contact\'s agent', agentOf('bob')], ['a member of a shared organism', person('carol')],
  ])('%s reads it as before', async (_w, who) => {
    for (const [, path] of READS) expect((await read(path('alice'), 'alice', who)).status).toBe(200);
    expect((await read('/v1/ghii/' + ghii('alice'), '-', who)).body).toContain('Real alice');
  });

  it.each<[string, () => Promise<unknown>]>([
    ['an app anybody can open', () => app('dave', null)],
    ['a welcome page anybody can open', () => memory('dave', 'portfolio.config', { enabled: true })],
    ['a company page anybody can open', () => company('dave', null)],
    ['a place in the member list', () => memory('dave', 'profile.dave.directory_listed', true)],
    ['a place in the public directory', async () => { await agent('dave', 'helper', ['unlisted']); await consent('dave', 'federation'); }],
    ['an agent in the public list', () => agent('dave', 'helper', [])],
  ])('an account with %s is read by everybody', async (_w, publish) => {
    for (const [, path] of READS) expect((await read(path('dave'), 'dave')).status).toBe(404);
    await publish();
    for (const [, path] of READS) for (const [, who] of STRANGERS) expect((await read(path('dave'), 'dave', who)).status).toBe(200);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['an app for signed-in people', () => app('dave', 'signed-in')],
    ['an app of its own', () => app('dave', 'owner')],
    ['an app an operator hid', async () => { await app('dave', null); await storage.setAppOperatorHidden(ghii('dave'), 'budget.html', true); }],
    ['an unlisted app behind a code', async () => app('dave', null, { accessCode: 'x', parked: true })],
    ['a welcome page for signed-in people', () => memory('dave', 'portfolio.config', { enabled: true, access: 'signed-in' })],
    ['a welcome page that is off', () => memory('dave', 'portfolio.config', { enabled: false })],
    ['a company page for signed-in people', () => company('dave', 'signed-in')],
    ['a consent that stays on this node', async () => { await agent('dave', 'helper', ['unlisted']); await consent('dave', 'local'); }],
  ])('an account with %s has nothing public', async (_w, make) => {
    await make();
    for (const [, path] of READS) expect((await read(path('dave'), 'dave')).status).toBe(404);
  });
});

it('a node where members see each other shows an account to every account, and not to the internet', async () => {
  await start({ hideAccountsFromStrangers: true, membersSeeEachOther: true } as never);
  for (const [, path] of READS) {
    expect((await read(path('alice'), 'alice', person('mallory'))).status).toBe(200);
    expect((await read(path('alice'), 'alice')).status).toBe(404);
    expect((await read(path('alice'), 'alice', visitor)).status).toBe(404);
  }
});

it('with the setting unset, everybody reads an account', async () => {
  await start({});
  for (const [, path] of READS) for (const [, who] of STRANGERS) expect((await read(path('alice'), 'alice', who)).status).toBe(200);
  const { contacts } = await listContactsFor(storage, config, person('mallory'), {});
  expect(contacts.find(c => c.contact_id === ghii('alice'))?.display_name).toBe('Real alice');
});
