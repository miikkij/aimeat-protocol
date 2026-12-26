/**
 * @file test/unit/ecosystem-credentials-sealed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The token that waits for an approved ecosystem app is sealed with the node's data key in
 *   the database, as an approved agent's credentials are (device-credentials-sealed.test.ts): the stored
 *   row does not hold it in clear, and the app collects a token that signs it in. A row written in clear
 *   before the change is still collected, a node with no data key works as before, and a value that does
 *   not open here is refused with a sentence that says to connect again. Real SQLite storage and routes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-credentials-sealed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U3-6).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { requireAuth } from '../../src/auth/middleware.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Scheduler } from '../../src/services/scheduler.js';

const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const KEY = randomBytes(32).toString('hex');
let node: AdminNode;

function whoami(): Router {
  const r = Router();
  r.get('/probe/whoami', requireAuth(), (req, res) => { res.json({ data: { sub: req.auth!.sub } }); });
  return r;
}
const useKey = (encryptionKey: string | null) =>
  Object.assign(node.config, { encryptionKey, encryptionKey1: null, totpSecretEncryptionKey: null });

beforeAll(async () => {
  node = await startAdminNode('eco-sealed', (config, storage) => [
    ecosystemAppsRouter(config, storage, { removeJob: () => undefined } as unknown as Scheduler), whoami(),
  ]);
}, 60_000);
beforeEach(() => { useKey(KEY); });
afterAll(async () => { await node.stop(); });

/** hello and the owner's approval; the token waits under the device code it answers. */
async function approved(app: string): Promise<{ code: string; geai: string }> {
  const hello = await node.call('POST', '/v1/ecosystem-apps/hello', '', { owner: 'alice', app, public_key: (await generateKeyPair()).publicKey, scopes: ['memory:read'] });
  expect(hello.status).toBe(200);
  const ok = await node.call('POST', `/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, node.aliceToken, { action: 'approve', scopes: ['memory:read'] });
  expect(ok.status).toBe(200);
  // No wait between two polls: the poll interval is not what these tests are about.
  await node.storage.updateEcoAuth(hello.body.data.device_code, { pollInterval: 0 });
  return { code: hello.body.data.device_code, geai: ok.body.data.geai };
}

async function collect(code: string): Promise<{ status: number; body: Record<string, string> }> {
  const r = await node.call('POST', '/v1/ecosystem-apps/token', '', { grant_type: GRANT, device_code: code });
  return { status: r.status, body: JSON.parse(r.text) as Record<string, string> };
}

/** The stored row as text: what a copy of the database shows. */
const rowText = (code: string) =>
  JSON.stringify((node.storage as unknown as SqliteStorage).db.prepare('SELECT * FROM eco_auth WHERE deviceCode = ?').get(code));

describe('the token that waits for an approved ecosystem app', () => {
  it('is sealed in the database, and the app collects it once and signs in with it', async () => {
    const { code, geai } = await approved('ledger');
    const stored = rowText(code);
    const got = await collect(code);
    expect(got.status).toBe(200);
    expect(got.body.token).toMatch(/^eyJ/);
    expect([got.body.access_token, got.body.geai]).toEqual([got.body.token, geai]);
    expect(stored).toContain(geai);
    expect(stored).not.toContain(got.body.token);
    const me = await node.call('GET', '/probe/whoami', got.body.token);
    expect([me.status, me.body.data.sub]).toEqual([200, geai]);
    expect((await collect(code)).body.error_description).toMatch(/already been retrieved/);
  });

  it('a row an earlier version stored in clear is still collected', async () => {
    const { code, geai } = await approved('earlier');
    await node.storage.updateEcoAuth(code, { appCredentials: { geai, publicKey: 'pk', token: 'clear-token', expires_at: '2027-01-01T00:00:00.000Z' } });
    const got = await collect(code);
    expect([got.status, got.body.token, got.body.publicKey, got.body.expires_at]).toEqual([200, 'clear-token', 'pk', '2027-01-01T00:00:00.000Z']);
  });

  it('a node with no data key works as before', async () => {
    useKey(null);
    const { code } = await approved('keyless');
    const stored = rowText(code);
    const got = await collect(code);
    expect(got.status).toBe(200);
    expect(got.body.token).toMatch(/^eyJ/);
    expect(stored).toContain(got.body.token);
  });

  it('a sealed value opens for its own request only, and is refused with what to do when it does not open', async () => {
    const mine = await approved('board');
    const other = await approved('desk');
    // The token of one request put into the row of another.
    const row = await node.storage.getEcoAuthByDeviceCode(other.code);
    await node.storage.updateEcoAuth(mine.code, { appCredentials: row!.appCredentials });
    const refused = async (code: string) => {
      const r = await collect(code);
      expect([r.status, r.body.error]).toEqual([400, 'expired_token']);
      expect(r.body.error_description).toMatch(/connect .*again/i);
      expect(JSON.stringify(r.body)).not.toContain('v2:');
    };
    await refused(mine.code);
    useKey(randomBytes(32).toString('hex'));
    await refused(other.code);
    // The refusal takes nothing away: under the right key the app still collects its token.
    useKey(KEY);
    expect((await collect(other.code)).body.token).toMatch(/^eyJ/);
  });
});
