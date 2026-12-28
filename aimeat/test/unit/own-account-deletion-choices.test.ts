/**
 * @file test/unit/own-account-deletion-choices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What DELETE /v1/owners/:name takes from a person who deletes their own account, over the route
 *   on a real storage:
 *   - an app is given to an account of this server, named bare or with this server's id; an address of
 *     another server and an email address are nobody here, and nothing is deleted;
 *   - a file name that is no app of the account is refused with the name, and nothing is deleted;
 *   - an account whose home is another server confirms with a recent sign-in, and one that signs in here
 *     with its password, as before;
 *   - the preview reads the rows in shared places once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-account-deletion-choices.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { listOffersTo } from '../../src/services/app/transfer/internal/offers.js';
import type { ErasureChoice } from '../../src/services/app/transfer/erasure-plan.js';
import { eraseOwnerByOperator } from '../../src/services/owner/operator-erase.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { newAppId } from '../../src/utils/app-id.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const N = 'own-deletion-node';
const PASSWORD = 'Alice-password-1';
const FILE = 'notes.html';
const config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40413', encryptionKey: 'b'.repeat(64) } as AimeatConfig;
let s: Storage, server: Server, url = '';

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  setThisNodeId(N);
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
  initSessionAuth(s, config);
  const app = express();
  app.use(express.json());
  app.use(ownersRouter(config, s));
  server = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  setThisNodeId(null);
  server.closeAllConnections();
  await new Promise<void>(r => server.close(() => r()));
  await (s as unknown as { close?: () => unknown }).close?.();
});

let seq = 0;
/** An account with a password, signed in `minutes` ago. */
async function account(prefix: string, opts: { minutes?: number; roles?: string[]; managedBy?: string } = {}): Promise<{ name: string; token: string }> {
  const name = `${prefix}${Date.now().toString(36)}${seq++}`;
  const at = new Date().toISOString();
  const roles = opts.roles ?? ['owner'];
  await s.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles, createdAt: at } as never);
  await s.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, verificationLevel: 0, ownerName: name,
    totpEnabled: false, morselBalance: 0, createdAt: at, updatedAt: at, passwordHash: await hashPassword(PASSWORD) } as never);
  if (opts.managedBy) await s.updateOwner(name, { managedBy: opts.managedBy } as never);
  const sessionId = `s-${name}`;
  await s.createSession({ sessionId, gaii: name, owner: name, issuedAt: new Date(Date.now() - (opts.minutes ?? 11) * 60_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
  return { name, token: await issueJWT({ sub: name, owner: name, node: N, roles } as never, 600, sessionId) };
}
async function publish(owner: string, filename = FILE): Promise<void> {
  const at = new Date().toISOString();
  await s.createApp({
    ownerGaii: `${owner}@${N}`, ownerName: owner, filename, versionNumber: 1,
    manifest: { name: filename, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: owner, usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
  } as never);
  await s.ensureAppIdentity({ ownerGhii: `${owner}@${N}`, ownerName: owner, filename, appId: newAppId(), createdAt: at });
}
async function send(method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(url + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() as { data?: any; error?: { code: string; message: string; details?: any } } };
}
const erase = (who: { token: string }, name: string, body?: unknown) => send('DELETE', `/v1/owners/${name}`, who.token, body);
const offersTo = async (name: string) => (await listOffersTo(s, `${name}@${N}`)).map(o => o.filename);

describe('who an app is given to', () => {
  it.each([['the bare name', (n: string) => n], ['the full identity on this server', (n: string) => `${n}@${N}`]] as const)(
    '%s offers the app to the account here', async (_what, spelled) => {
      await account('operator', { roles: ['owner', 'operator'] });
      const alice = await account('alice'), bob = await account('bob');
      // A name of its own: the operator holds the app until bob accepts, and has one app of a name.
      const file = `given-${bob.name}.html`;
      await publish(alice.name, file);
      const r = await erase(alice, alice.name, { password: PASSWORD, apps: { [file]: { give: spelled(bob.name) } } });
      expect([r.status, r.body.error?.code]).toEqual([200, undefined]);
      expect(await s.getOwner(alice.name)).toBeNull();
      expect(await offersTo(bob.name)).toEqual([file]);
    });

  it.each(['other-node', 'example.com'])('a namesake at %s is nobody here: refused with the address, and nothing is deleted', async (place) => {
    const alice = await account('alice'), bob = await account('bob');
    await publish(alice.name);
    const to = `${bob.name}@${place}`;
    const r = await erase(alice, alice.name, { password: PASSWORD, apps: { [FILE]: { give: to } } });
    expect([r.status, r.body.error?.code, r.body.error?.details?.accounts]).toEqual([400, 'APP_RECEIVER_NOT_FOUND', [to]]);
    expect(await s.getOwner(alice.name)).not.toBeNull();
    expect(await offersTo(bob.name)).toEqual([]);
  });

  it('the person\'s own account is refused in both spellings', async () => {
    const alice = await account('alice');
    await publish(alice.name);
    for (const to of [alice.name, `${alice.name}@${N}`]) {
      const r = await erase(alice, alice.name, { password: PASSWORD, apps: { [FILE]: { give: to } } });
      expect([r.status, r.body.error?.code]).toEqual([400, 'APP_RECEIVER_NOT_FOUND']);
    }
  });
});

describe('a choice for a file name that is no app of the account', () => {
  it('is refused with the name before anything is written, for the person and for an operator', async () => {
    const operator = await account('operator', { roles: ['owner', 'operator'] });
    const alice = await account('alice'), bob = await account('bob');
    await publish(alice.name);
    await publish(bob.name, 'theirs.html');
    const apps = { 'notes.htm': 'operator', 'theirs.html': 'operator', [FILE]: 'operator' };
    for (const [who, body] of [[alice, { password: PASSWORD, apps }], [operator, { apps }]] as const) {
      const r = await erase(who, alice.name, body);
      expect([r.status, r.body.error?.code, r.body.error?.details?.apps]).toEqual([400, 'APP_NOT_FOUND', ['notes.htm', 'theirs.html']]);
      expect(r.body.error?.message).toContain('notes.htm');
      expect(await s.getOwner(alice.name)).not.toBeNull();
      expect(await s.getAppByOwnerName(alice.name, FILE)).not.toBeNull();
    }
  });

  it('is refused the same way where an operator erases a deactivated account, and so is a receiver nobody here is', async () => {
    const operator = await account('operator', { roles: ['owner', 'operator'] });
    const alice = await account('alice'), bob = await account('bob');
    await publish(alice.name);
    await s.updateOwner(alice.name, { disabledAt: new Date().toISOString() } as never);
    // The service of DELETE /v1/admin/owners/:name and of the MCP tool aimeat_admin_owner_delete.
    const byOperator = (apps: Record<string, ErasureChoice>) => eraseOwnerByOperator(s, config, alice.name, operator.name, `${operator.name}@${N}`, { apps });
    expect(await byOperator({ 'notes.htm': 'operator', [FILE]: 'operator' })).toMatchObject({ ok: false, status: 400, code: 'APP_NOT_FOUND', details: { apps: ['notes.htm'] } });
    expect(await byOperator({ [FILE]: { give: `${bob.name}@other-node` } })).toMatchObject({ ok: false, status: 400, code: 'APP_RECEIVER_NOT_FOUND' });
    expect(await s.getOwner(alice.name)).not.toBeNull();
    expect(await s.getAppByOwnerName(alice.name, FILE)).not.toBeNull();
    // The right name goes through, as before.
    expect(await byOperator({ [FILE]: 'delete' })).toMatchObject({ ok: true });
    expect(await s.getOwner(alice.name)).toBeNull();
  });

  it('one word for every app, and a right file name, delete the account as before', async () => {
    const operator = await account('operator', { roles: ['owner', 'operator'] });
    const alice = await account('alice'), carol = await account('carol');
    await publish(alice.name);
    await publish(carol.name);
    expect((await erase(alice, alice.name, { password: PASSWORD, apps: { [FILE]: 'delete' } })).status).toBe(200);
    expect((await erase(operator, carol.name, { apps: 'delete' })).status).toBe(200);
    expect([await s.getOwner(alice.name), await s.getOwner(carol.name)]).toEqual([null, null]);
  });
});

describe('an account whose home is another server', () => {
  const HOME = 'federation:new-home-node';
  const confirmOf = async (who: { name: string; token: string }) => (await send('GET', `/v1/owners/${who.name}/erasure`, who.token)).body.data.confirm;

  it('confirms with a recent sign-in, without the password or the code of its time here', async () => {
    const alice = await account('alice', { minutes: 1, managedBy: HOME });
    await s.updateGHII(`${alice.name}@${N}`, { totpEnabled: true, totpSecret: 'kept-from-before' } as never);
    expect(await confirmOf(alice)).toMatchObject({ with: 'recent_sign_in', recent: true, two_step: false });
    const r = await erase(alice, alice.name);
    expect([r.status, r.body.error?.code]).toEqual([200, undefined]);
    expect(await s.getOwner(alice.name)).toBeNull();
  });

  it('an old session is told to sign in at the home, and deletes nothing', async () => {
    const alice = await account('alice', { managedBy: HOME });
    const r = await erase(alice, alice.name, { password: PASSWORD });
    expect([r.status, r.body.error?.code]).toEqual([403, 'SIGN_IN_AGAIN']);
    expect(r.body.error?.message).toContain('new-home-node');
    expect(await s.getOwner(alice.name)).not.toBeNull();
  });

  it('an account that signs in here is asked for its password, also in a new session', async () => {
    const alice = await account('alice', { minutes: 1 });
    expect(await confirmOf(alice)).toMatchObject({ with: 'password', two_step: false });
    const none = await erase(alice, alice.name);
    expect([none.status, none.body.error?.code]).toEqual([403, 'CONFIRMATION_REQUIRED']);
    expect((await erase(alice, alice.name, { password: PASSWORD })).status).toBe(200);
  });
});

describe('what the preview reads', () => {
  it('the rows in shared places are read once, and both counts are right', async () => {
    const alice = await account('alice');
    const org = `org-${alice.name}`, at = new Date().toISOString(), root = `organism.${org}.w.ws1`;
    await s.createOrganism({ id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: alice.name, createdBy: alice.name,
      owners: [alice.name], admins: [], members: [alice.name], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only', maxMembers: 10,
      visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`,
      createdAt: at, updatedAt: at } as never);
    await s.createMembership({ id: `m-${alice.name}`, organismId: org, ghii: alice.name, role: 'creator', status: 'active', joinedAt: at } as never);
    const put = (key: string, value: unknown) => s.setMemory({ key, ownerGaii: `${alice.name}@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    await put('notes.mine', { text: 'mine' });
    await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Notes', createdAt: at, createdBy: alice.name }] });
    await put(`${root}.meta.manifest`, { manifestVersion: '1.0', name: 'Notes', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', backing: 'memory' }] });
    for (let i = 0; i < 3; i++) await put(`${root}.shared.notes.n${i}.latest`, { id: `n${i}`, title: 'N', markdown: 'Alice wrote this.' });
    const reads = vi.spyOn(s, 'listMemoryMeta');
    try {
      const r = await send('GET', `/v1/owners/${alice.name}/erasure`, alice.token);
      expect(r.status).toBe(200);
      expect(r.body.data.goes.memory_records).toBe(1);
      expect(r.body.data.stays.places).toEqual([{ organism_id: org, organism_name: 'Harbour', workspaces: 1, documents: 3, records: 0, comments: 0 }]);
      expect(reads.mock.calls.filter(([, o]) => (o as { prefix?: string } | undefined)?.prefix === 'organism.')).toHaveLength(1);
    } finally { reads.mockRestore(); }
  });
});
