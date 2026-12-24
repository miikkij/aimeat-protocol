/**
 * @file test/unit/secret-answer-installer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An answer about a secret goes to the installer the question named. The real secrets
 *   router over in-memory SQLite, with the buttons of the notices the node itself wrote:
 *   the button of carol's question allows nothing once dave installs an extension of the same name,
 *   the button of a notice sent before the installer was in it says which page to open when two
 *   accounts' questions wait, and every answer with one question waiting works as before.
 * @structure servers and people (beforeAll) · ask / buttons / press · the cases
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/secret-answer-installer.test.ts
 * @version-history
 *   2026-12-24 — Initial (security review portion 53, F-5f2a1e69c2 and F-4f6f31316f).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { secretsRouter } from '../../src/routes/secrets.js';
import { requestSecretApproval, findApproval } from '../../src/services/secret/approvals.js';
import { listOwnerNotificationRecords } from '../../src/services/notifications/sweeps.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE_ID = 'aimeat-secret-answer-test';
const ALICE = `alice@${NODE_ID}`;
const HOST = 'api.shop.example';
const at = new Date(Date.now() - 3_600_000).toISOString();

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let token = '';
let n = 0;

/** A secret of alice's with no address yet, and an extension name of its own. */
async function fresh(): Promise<{ secret: string; extension: string }> {
  const secret = `KEY_${++n}`;
  await storage.createSecretIfAbsent({ ownerGaii: ALICE, name: secret, ciphertext: 'x:y:z', setAt: at, updatedAt: at, usedBy: {}, hosts: [], hostBinding: null, approvals: [] });
  return { secret, extension: `shop-${n}` };
}

/** `who` installs the extension now, in place of whoever had the name. */
async function install(extension: string, who: string): Promise<void> {
  await storage.deleteExtension(extension);
  await storage.createExtension({
    name: extension, description: 'd', version: '1.0.0', author: who, installedBy: who, status: 'active',
    requiredApis: [], actions: [], config: {}, limits: {}, federation: {}, installedAt: at, activatedAt: at,
  } as never);
}

/** A call of alice's through the extension is refused, so the node asks her. */
const ask = (secret: string, extension: string, installer: string) => requestSecretApproval({ storage, config }, {
  ownerGhii: ALICE, secret, key: { extension, installer, host: HOST }, requestedBy: ALICE,
});

interface Button { id: string; endpoint: string; body: Record<string, unknown> }
/** Alice's notices, as the node stored them. */
const notices = async () => (await listOwnerNotificationRecords(storage, ALICE)).map(r => r.value as { body: string; actions?: Button[] });
/** The buttons of the notice that names `installer`. */
async function buttons(secret: string, installer: string): Promise<{ allow: Button; deny: Button }> {
  const notice = (await notices()).find(r => r.body.includes(`installed by ${installer}, needs your secret ${secret} `));
  expect(notice, `no notice of ${installer} about ${secret}`).toBeTruthy();
  const by = (id: string) => notice!.actions!.find(a => a.id === id)!;
  return { allow: by('allow'), deny: by('deny') };
}

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() };
}
const press = (b: Button) => call('POST', b.endpoint, b.body);
/** The same button as a notice sent before the installer was in it. */
const old = (b: Button): Button => ({ ...b, body: { extension: b.body.extension, host: b.body.host } });

const entries = async (secret: string) => (await storage.getSecret(ALICE, secret))!.approvals ?? [];
const allowedFor = async (secret: string, extension: string, installer: string) =>
  !!findApproval((await storage.getSecret(ALICE, secret))!, { extension, installer, host: HOST });

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID };
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage, config);
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: kp.publicKey, roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({
    username: 'alice', nodeId: NODE_ID, ghii: ALICE, displayName: 'alice', ownerName: 'alice', totpEnabled: false, verificationLevel: 0, createdAt: at, updatedAt: at,
  } as never);
  token = await issueJWT({ sub: 'alice', owner: 'alice', node: NODE_ID, roles: ['owner'] } as never, 3600);
  const app = express();
  app.use(express.json());
  app.use(secretsRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('an answer about a secret goes to the installer the question named', () => {
  it('Allow on the first installer\'s notice allows nobody after the extension changed hands', async () => {
    const { secret, extension } = await fresh();
    await install(extension, 'carol');
    await ask(secret, extension, 'carol');
    const first = await buttons(secret, 'carol');
    await install(extension, 'dave');
    await ask(secret, extension, 'dave');
    const r = await press(first.allow);
    expect(r.status, JSON.stringify(r.body)).toBe(404);
    expect(r.body.error.code).toBe('APPROVAL_NOT_FOUND');
    expect((await entries(secret)).filter(a => a.approvedAt)).toEqual([]);
    // The second installer's own notice still answers the second installer's question.
    const second = await press((await buttons(secret, 'dave')).allow);
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.data.approval.installer).toBe('dave');
    expect(await allowedFor(secret, extension, 'dave')).toBe(true);
    expect(await allowedFor(secret, extension, 'carol')).toBe(false);
  });

  it('Don\'t allow on one installer\'s notice leaves the other\'s question waiting', async () => {
    const { secret, extension } = await fresh();
    await install(extension, 'carol');
    await ask(secret, extension, 'carol');
    await install(extension, 'dave');
    await ask(secret, extension, 'dave');
    const r = await press((await buttons(secret, 'carol')).deny);
    expect(r.body.data).toEqual({ declined: true });
    expect((await entries(secret)).map(a => a.installer)).toEqual(['dave']);
  });

  it('a notice sent before the installer was in it answers 409 while two accounts\' questions wait, and the page still answers', async () => {
    const { secret, extension } = await fresh();
    await install(extension, 'carol');
    await ask(secret, extension, 'carol');
    const first = await buttons(secret, 'carol');
    await install(extension, 'dave');
    await ask(secret, extension, 'dave');
    for (const b of [old(first.allow), old(first.deny)]) {
      const r = await press(b);
      expect(r.status, `${b.id}: ${JSON.stringify(r.body)}`).toBe(409);
      expect(r.body.error.code).toBe('APPROVAL_AMBIGUOUS');
      expect(r.body.error.message).toContain('Nothing was allowed or refused');
    }
    expect((await entries(secret)).map(a => [a.installer, a.approvedAt ?? null])).toEqual([['carol', null], ['dave', null]]);
    // The page the notice opens shows the question of the account that has the extension now.
    const page = await call('GET', `/v1/secrets/${secret}/approval?extension=${extension}&host=${HOST}`);
    expect(page.body.data.installer).toBe('dave');
    const ok = await call('POST', `/v1/secrets/${secret}/approvals`, { extension, host: HOST, installer: page.body.data.installer });
    expect(ok.body.data.approval.installer).toBe('dave');
  });

  it('the page shows the question of the account that has the extension now, also when it asked first', async () => {
    const { secret, extension } = await fresh();
    await install(extension, 'carol');
    await ask(secret, extension, 'carol');
    await install(extension, 'dave');
    await ask(secret, extension, 'dave');
    await install(extension, 'carol');
    const page = await call('GET', `/v1/secrets/${secret}/approval?extension=${extension}&host=${HOST}`);
    expect(page.body.data).toMatchObject({ installer: 'carol', installer_now: 'carol' });
  });

  it('a question that left a full list takes its buttons with it', async () => {
    const { secret, extension } = await fresh();
    await install(extension, 'carol');
    for (let i = 0; i < 11; i++) {
      await requestSecretApproval({ storage, config }, { ownerGhii: ALICE, secret, key: { extension, installer: 'carol', host: `h${i}.shop.example` }, requestedBy: ALICE });
    }
    const rows = await notices();
    const of = (host: string) => rows.find(r => r.body.includes(`needs your secret ${secret} for ${host}`))!;
    expect(of('h0.shop.example').actions ?? []).toEqual([]);
    expect((of('h1.shop.example').actions ?? []).map(a => a.id)).toEqual(['deny', 'allow']);
  });

  it('kept: with one question waiting, a notice with or without the installer answers it, and a second press says it is allowed', async () => {
    for (const shape of [(b: Button) => b, old]) {
      const { secret, extension } = await fresh();
      await install(extension, 'carol');
      await ask(secret, extension, 'carol');
      const b = await buttons(secret, 'carol');
      expect((await press(shape(b.allow))).status).toBe(200);
      expect(await allowedFor(secret, extension, 'carol')).toBe(true);
      expect((await press(shape(b.allow))).status).toBe(200);
      const other = await fresh();
      await install(other.extension, 'carol');
      await ask(other.secret, other.extension, 'carol');
      expect((await press(shape((await buttons(other.secret, 'carol')).deny))).body.data).toEqual({ declined: true });
      expect(await entries(other.secret)).toEqual([]);
    }
  });
});
