/**
 * @file test/unit/scim-field-lengths.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The texts a company's directory gives for a user (POST, PUT and PATCH /Users) have a
 *   length, and one over it is answered 400 invalidValue in SCIM's own form, with nothing stored
 *   (services/sso/scim-users.ts). What directories send passes: a UPN, an LDAP name with its whole
 *   path, a GUID and a long opaque id, a name of 256 characters in any script. A user whose stored
 *   value is longer than the limit still takes the directory's routine updates.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/scim-field-lengths.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V8-13).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { scimRouter } from '../../src/routes/scim.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { scimUserKey } from '../../src/services/sso/identity-keys.js';

const CONN = 'directory';
const TOKEN = 'a-test-token-for-field-lengths';
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

let storage: SqliteStorage;
let server: http.Server;
let base = '';
interface Answer { status: number; body: { id?: string; userName?: string; displayName?: string; externalId?: string; scimType?: string; detail?: string } }
const send = async (method: string, path: string, body?: unknown): Promise<Answer> => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/scim+json', Authorization: `Bearer ${TOKEN}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) as Answer['body'] : {} };
};
const user = (over: Record<string, unknown>) => ({ schemas: [USER], userName: `u-${randomUUID()}@example.com`, displayName: 'Alice', active: true, ...over });
const people = async () => (await storage.listOwners()).length;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: 'aimeat-unit-001-scim', ssoEnabled: true } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initRevocationStorage(storage);
  const now = new Date().toISOString();
  await storage.createSsoConnection({
    id: CONN, name: 'Garden club', organismId: null, domains: ['example.com'], saml: null, allowIdpInitiated: false, loginVisibility: 'hidden',
    scimTokenHash: createHash('sha256').update(TOKEN).digest('hex'), scimTokenCreatedAt: now, createdBy: 'op', createdAt: now, updatedAt: now,
  });
  const app = express();
  app.use(scimRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/scim/v2/${CONN}`;
  config.baseUrl = base;
});
afterAll(async () => { await new Promise<void>(r => { server.close(() => r()); }); storage.close(); });

const TOO_LONG: Array<[string, Record<string, unknown>]> = [
  ['userName', { userName: `${'u'.repeat(1025)}` }],
  ['externalId', { externalId: 'e'.repeat(1025) }],
  ['displayName', { displayName: '名'.repeat(501) }],
  ['emails', { emails: [{ value: `${'m'.repeat(250)}@example.com`, primary: true }] }],
];

describe('a text over its length', () => {
  it.each(TOO_LONG)('%s: a new user is refused and nobody is made', async (field, over) => {
    const before = await people();
    const r = await send('POST', '/Users', user(over));
    expect(r.status).toBe(400);
    expect(r.body.scimType).toBe('invalidValue');
    expect(r.body.detail).toContain(field);
    expect(await people()).toBe(before);
  });

  it.each(TOO_LONG)('%s: a change is refused and the user stays as it was', async (_field, over) => {
    const made = await send('POST', '/Users', user({}));
    expect(made.status).toBe(201);
    const full = { schemas: [USER], id: made.body.id, userName: made.body.userName, displayName: 'Alice', active: false, ...over };
    expect((await send('PUT', `/Users/${made.body.id}`, full)).status).toBe(400);
    const after = await send('GET', `/Users/${made.body.id}`);
    expect(after.body).toMatchObject({ userName: made.body.userName, displayName: 'Alice', active: true });
  });
});

describe('USE KEPT: what directories send', () => {
  it.each([
    ['a UPN and a GUID', { userName: 'bob.builder@example.com', externalId: randomUUID() }],
    ['an LDAP name with its path', { userName: `CN=Carol,${'OU=Garden Department,'.repeat(20)}DC=example,DC=com`, externalId: 'x'.repeat(512) }],
    ['a name of 256 characters in another script', { displayName: '花'.repeat(256) }],
    ['an address of 254 characters', { emails: [{ value: `${'m'.repeat(242)}@example.com`, primary: true }] }],
  ])('%s', async (_what, over) => {
    const r = await send('POST', '/Users', user(over));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    for (const [k, v] of Object.entries(over)) if (typeof v === 'string') expect((r.body as Record<string, unknown>)[k]).toBe(v);
  });

  it('a user stored with a longer value before the limit is still switched off and renamed', async () => {
    const made = await send('POST', '/Users', user({}));
    const long = 'L'.repeat(2000);
    const ghii = (await storage.getGHIIByOwner(made.body.id!))!;
    await storage.updateGHII(ghii.ghii, { displayName: long, externalIdentities: { ...ghii.externalIdentities, [scimUserKey(CONN)]: long } });
    const off = await send('PATCH', `/Users/${made.body.id}`, { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'active', value: false }] });
    expect(off.status, JSON.stringify(off.body)).toBeLessThan(300);
    expect((await storage.getOwner(made.body.id!))?.disabledAt).toBeTruthy();
    const renamed = await send('PATCH', `/Users/${made.body.id}`, { schemas: [PATCH], Operations: [{ op: 'Replace', path: 'displayName', value: 'Alice Gardener' }] });
    expect(renamed.status).toBeLessThan(300);
    expect((await storage.getGHIIByOwner(made.body.id!))?.displayName).toBe('Alice Gardener');
  });
});
