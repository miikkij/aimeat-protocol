/**
 * @file test/unit/prover-own-erasure-confirmation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of one's own account (services/owner/erasure-confirmation.ts,
 *   services/owner/erasure-preview.ts), over the routes, on every backend the run has a database for:
 *   - a session alone cannot make the proof it is then asked for: a second factor armed from that same
 *     session, or a first password set from it, does not stand in for the password or the recent sign-in;
 *   - the same on a node whose id is one word, where the note of the first password goes with the account;
 *   - the preview counts under `goes` only what goes: what the person wrote into a shared place stays;
 *   - the sign-in's own lock answers 429 with Retry-After, as openapi.yaml says.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-own-erasure-confirmation.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The case of a node whose id is one word.
 *   v1.0.0 — 2026-12-24 — Initial (change-prover run on the account deletion).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOTP, Secret } from 'otpauth';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { totpRouter } from '../../src/routes/totp.js';
import { ghiiRouter } from '../../src/routes/ghii.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';

requirePostgresWhenAsked('prover-own-erasure-confirmation');

const N = 'prover-erase-node';
const NOW = new Date().toISOString();
const PASSWORD = 'Alice-password-1';
const config = {
  ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40412', totpEnabled: true,
  totpSecretEncryptionKey: 'a'.repeat(64), encryptionKey: 'b'.repeat(64),
  signInLockout: 'on', passwordLockoutAttempts: 3, passwordLockoutMinutes: 15,
} as AimeatConfig;
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const provs = new Map<string, { s: Storage; url: string; server: Server }>();

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  for (const name of names) {
    const s = await createStorage({ provider: name as 'sqlite', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL });
    const app = express();
    app.use(express.json());
    app.use(ownersRouter(config, s));
    app.use(totpRouter(config, s));
    app.use(ghiiRouter(config, s));
    const server = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    provs.set(name, { s, server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  }
}, 60_000);
afterAll(async () => {
  for (const p of provs.values()) {
    p.server.closeAllConnections();
    await new Promise<void>(r => p.server.close(() => r()));
    await (p.s as unknown as { close?: () => unknown }).close?.();
  }
});

let seq = 0;
async function account(s: Storage, prefix: string, password: string | null): Promise<{ name: string; token: string }> {
  initSessionAuth(s, config);
  const name = `${prefix}${Date.now().toString(36)}${seq++}`;
  await s.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: NOW });
  await s.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, verificationLevel: 0, ownerName: name,
    totpEnabled: false, morselBalance: 0, createdAt: NOW, updatedAt: NOW, ...(password ? { passwordHash: await hashPassword(password) } : {}) } as never);
  // Signed in 11 minutes ago: too old for the recent sign-in.
  const sessionId = `s-${name}`;
  await s.createSession({ sessionId, gaii: name, owner: name, issuedAt: new Date(Date.now() - 11 * 60_000).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
  return { name, token: await issueJWT({ sub: name, owner: name, node: N, roles: ['owner'] } as never, 600, sessionId) };
}
async function send(url: string, method: string, path: string, token: string, body?: unknown) {
  const r = await fetch(url + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, retryAfter: r.headers.get('retry-after'), body: await r.json() as { data?: any; error?: { code: string } } };
}

describe.each(names)('%s: the erasure of one\'s own account', (provider) => {
  it.each([['a password', PASSWORD, 'CONFIRMATION_REQUIRED'], ['no password and an old sign-in', null, 'SIGN_IN_AGAIN']] as const)(
    'an account with %s: a second factor armed from the session alone does not erase it', async (_what, password, refusal) => {
      const { s, url } = provs.get(provider)!;
      const alice = await account(s, 'alice', password);
      const first = await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token);
      expect([first.status, first.body.error?.code]).toEqual([403, refusal]);
      // Whoever holds the session arms a factor of their own; no password is asked.
      const setup = await send(url, 'POST', '/v1/ghii/totp/setup', alice.token, {});
      const code = new TOTP({ secret: Secret.fromBase32(setup.body.data.totp_secret), algorithm: 'SHA1', digits: 6, period: 30 }).generate();
      expect((await send(url, 'POST', '/v1/ghii/totp/verify', alice.token, { code })).status).toBe(200);
      const r = await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token, { backup_code: setup.body.data.backup_codes[0] });
      expect({ status: r.status, account: !!(await s.getOwner(alice.name)) }).toEqual({ status: 403, account: true });
    }, 60_000);

  it('an account with no password and an old sign-in: a first password set from the session alone does not erase it', async () => {
    const { s, url } = provs.get(provider)!;
    const alice = await account(s, 'alice', null);
    const first = await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token);
    expect([first.status, first.body.error?.code]).toEqual([403, 'SIGN_IN_AGAIN']);
    expect((await send(url, 'POST', '/v1/ghii/password/change', alice.token, { new_password: 'Someone-elses-1' })).status).toBe(200);
    const r = await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token, { password: 'Someone-elses-1' });
    expect({ status: r.status, account: !!(await s.getOwner(alice.name)) }).toEqual({ status: 403, account: true });
  }, 60_000);

  it('on a node whose id is one word: the first password counts after a new sign-in, and its record goes with the account', async () => {
    const { s } = provs.get(provider)!;
    const local = { ...config, nodeId: 'localhost' } as AimeatConfig;
    const app = express();
    app.use(express.json());
    app.use(ownersRouter(local, s));
    app.use(ghiiRouter(local, s));
    const server = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      initSessionAuth(s, local);
      const name = `carol${Date.now().toString(36)}${seq++}`, ghii = `${name}@localhost`;
      await s.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: NOW });
      await s.createGHII({ username: name, nodeId: 'localhost', ghii, displayName: name, verificationLevel: 0, ownerName: name,
        totpEnabled: false, morselBalance: 0, createdAt: NOW, updatedAt: NOW } as never);
      const signIn = async (id: string, at: number) => {
        await s.createSession({ sessionId: id, gaii: name, owner: name, issuedAt: new Date(at).toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() });
        return issueJWT({ sub: name, owner: name, node: 'localhost', roles: ['owner'] } as never, 600, id);
      };
      const old = await signIn(`old-${name}`, Date.now() - 11 * 60_000);
      const password = 'First-password-1';
      expect((await send(url, 'POST', '/v1/ghii/password/change', old, { new_password: password })).status).toBe(200);
      const refused = await send(url, 'DELETE', `/v1/owners/${name}`, old, { password });
      expect([refused.status, refused.body.error?.code]).toEqual([403, 'SIGN_IN_AGAIN']);
      expect(await s.countMemory([`svc:${ghii}`])).toBe(1);
      const fresh = await signIn(`new-${name}`, Date.now());
      expect((await send(url, 'DELETE', `/v1/owners/${name}`, fresh, { password })).status).toBe(200);
      expect([await s.getOwner(name), await s.countMemory([`svc:${ghii}`])]).toEqual([null, 0]);
    } finally {
      initSessionAuth(s, config);
      server.closeAllConnections();
      await new Promise<void>(r => server.close(() => r()));
    }
  }, 60_000);

  it('the preview does not count under goes what the person wrote into a shared place, which stays', async () => {
    const { s, url } = provs.get(provider)!;
    const alice = await account(s, 'alice', PASSWORD), bob = await account(s, 'bob', PASSWORD);
    const org = `org-${alice.name}`;
    await s.createOrganism({ id: org, name: 'Harbour', description: 'x', type: 'project', interests: [], creatorGhii: alice.name, createdBy: alice.name,
      owners: [alice.name], admins: [], members: [alice.name, bob.name], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only', maxMembers: 10,
      visibility: 'private', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`,
      createdAt: NOW, updatedAt: NOW } as OrganismRecord);
    for (const who of [alice, bob]) await s.createMembership({ id: `m-${who.name}`, organismId: org, ghii: who.name, role: who === alice ? 'creator' : 'member', status: 'active', joinedAt: NOW } as OrganismMembershipRecord);
    const put = (key: string, value: unknown) => s.setMemory({ key, ownerGaii: `${alice.name}@${N}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW });
    await put('notes.mine', { text: 'mine' });
    const read = async () => (await send(url, 'GET', `/v1/owners/${alice.name}/erasure`, alice.token)).body.data;
    const before = await read();
    const root = `organism.${org}.w.ws1`;
    await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Notes', createdAt: NOW, createdBy: alice.name }] });
    await put(`${root}.meta.manifest`, { manifestVersion: '1.0', name: 'Notes', kind: 'project', objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', backing: 'memory' }] });
    for (let i = 0; i < 5; i++) await put(`${root}.shared.notes.n${i}.latest`, { id: `n${i}`, title: 'N', markdown: 'Alice wrote this.' });
    const after = await read();
    expect(after.stays.places[0]).toMatchObject({ workspaces: 1, documents: 5 });
    expect(after.goes.memory_records, 'the five documents and the workspace stay').toBe(before.goes.memory_records);
  }, 60_000);

  it('the sign-in lock answers 429 with Retry-After', async () => {
    const { s, url } = provs.get(provider)!;
    const alice = await account(s, 'alice', PASSWORD);
    for (let i = 0; i < 3; i++) await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token, { password: `wrong-${i}` });
    const r = await send(url, 'DELETE', `/v1/owners/${alice.name}`, alice.token, { password: PASSWORD });
    expect([r.status, r.body.error?.code]).toEqual([429, 'PASSWORD_LOCKED']);
    expect(Number(r.retryAfter)).toBeGreaterThan(0);
  }, 60_000);
});
