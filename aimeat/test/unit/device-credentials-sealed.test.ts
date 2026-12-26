/**
 * @file test/unit/device-credentials-sealed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credentials of an approved agent that wait to be collected (RFC 8628) are sealed with
 *   the node's data key in the database: the private key and the token are in no stored row in clear, and
 *   the agent collects the same ones as before. A row written in clear before the change still answers,
 *   a node with no data key works as before, and a value that does not open here is refused with a
 *   sentence that says to connect again. Real SQLite storage, the real approval step and routes.
 * @usage cd aimeat && pnpm exec vitest run test/unit/device-credentials-sealed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, decision U3-6).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { DeviceAuthorizationRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { approveDeviceAuth } from '../../src/routes/agents/device-auth-approve.js';
import { registerDeviceAuthRoutes } from '../../src/routes/agents/device-auth.js';
import { standingAccount } from '../helpers/standing-account.js';

const N = 'unit-node';
const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const KEY = randomBytes(32).toString('hex');
const configWith = (encryptionKey: string | null) =>
  ({ ...loadConfig().config, nodeId: N, encryptionKey, totpSecretEncryptionKey: null, encryptionKey1: null }) as AimeatConfig;

let storage: SqliteStorage;
let server: Server | null = null;
beforeAll(async () => {
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
});
beforeEach(async () => { storage = new SqliteStorage(':memory:'); await standingAccount(storage, 'alice'); });
afterEach(async () => { await new Promise(r => (server ? server.close(r) : r(null))); server = null; storage.close(); });

function request(over: Partial<DeviceAuthorizationRecord> = {}): DeviceAuthorizationRecord {
  const now = new Date();
  return {
    deviceCode: randomBytes(16).toString('hex'), userCode: randomBytes(4).toString('hex'), ownerName: 'alice', agentName: 'claude',
    status: 'pending', createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    pollInterval: 0, mode: 'interactive', ...over,
  } as DeviceAuthorizationRecord;
}

async function approved(config: AimeatConfig): Promise<string> {
  const req = request();
  await storage.createDeviceAuth(req);
  expect((await approveDeviceAuth(config, storage as unknown as Storage, req, 'alice', ['memory:read'], undefined)).ok).toBe(true);
  return req.deviceCode;
}

async function collect(config: AimeatConfig, deviceCode: string): Promise<{ status: number; body: Record<string, string> }> {
  if (server) { await new Promise(r => server!.close(r)); server = null; }
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerDeviceAuthRoutes(router, config, storage as unknown as Storage);
  app.use(router);
  server = await new Promise<Server>(r => { const s: Server = app.listen(0, '127.0.0.1', () => r(s)); });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/agents/device-token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_code: deviceCode, grant_type: GRANT }),
  });
  return { status: res.status, body: await res.json() as Record<string, string> };
}

/** The stored row as text: what a copy of the database shows. */
const rowText = (deviceCode: string) => JSON.stringify(storage.db.prepare('SELECT * FROM device_auth WHERE deviceCode = ?').get(deviceCode));

describe('the credentials that wait for an approved agent', () => {
  it('are sealed in the database, and the agent collects them twice in the grace window', async () => {
    const config = configWith(KEY);
    const code = await approved(config);
    const stored = rowText(code);
    const first = await collect(config, code);
    expect(first.status).toBe(200);
    expect(first.body.token).toMatch(/^eyJ/);
    expect(first.body.access_token).toBe(first.body.token);
    expect(first.body.privateKey).toBeTruthy();
    expect(first.body.gaii).toBe(`claude#alice@${N}`);
    expect(first.body.publicKey).toBe((await storage.getAgent(first.body.gaii))?.publicKey);
    expect(stored).not.toContain(first.body.token);
    expect(stored).not.toContain(first.body.privateKey);
    const again = await collect(config, code);
    expect([again.body.token, again.body.privateKey]).toEqual([first.body.token, first.body.privateKey]);
  });

  it('a row an earlier version stored in clear is still collected', async () => {
    const req = request({ status: 'approved', approvedBy: 'alice', scopes: ['memory:read'],
      agentCredentials: { gaii: `claude#alice@${N}`, privateKey: 'clear-private', publicKey: 'pk', token: 'clear-token' } });
    await storage.createDeviceAuth(req);
    const r = await collect(configWith(KEY), req.deviceCode);
    expect([r.status, r.body.token, r.body.privateKey]).toEqual([200, 'clear-token', 'clear-private']);
  });

  it('a node with no data key works as before', async () => {
    const config = configWith(null);
    const r = await collect(config, await approved(config));
    expect(r.status).toBe(200);
    expect(r.body.token).toMatch(/^eyJ/);
  });

  it('a sealed value opens for its own request only, and is refused with what to do when it does not open', async () => {
    const config = configWith(KEY);
    const [mine, other] = [await approved(config), await approved(config)];
    // The credentials of one request put into the row of another.
    const row = await storage.getDeviceAuthByDeviceCode(other);
    await storage.updateDeviceAuth(mine, { agentCredentials: row!.agentCredentials });
    for (const [c, code] of [[config, mine], [configWith(randomBytes(32).toString('hex')), other]] as const) {
      const r = await collect(c, code);
      expect([r.status, r.body.error]).toEqual([400, 'expired_token']);
      expect(r.body.error_description).toMatch(/connect .*again/i);
      expect(JSON.stringify(r.body)).not.toContain('v2:');
    }
  });
});
