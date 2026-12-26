/**
 * @file test/unit/app-silent-own-fetch-only.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/auth/app-grant-silent writes the owner's grant for an app and is called by the
 *   node's own bridge pages with fetch. A page of the same origin also draws pictures whose address
 *   another person wrote, and the browser sends those with the owner's cookie: such a request, which the
 *   browser marks with another Sec-Fetch-Dest, gets no answer and changes no grant. A fetch, and a
 *   client that sends no such header, work as before. Drives the real appGrantsRouter over in-memory
 *   SQLite and reads the grant from storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-silent-own-fetch-only.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portions 81 and 82).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { appGrantsRouter } from '../../src/routes/app-grants.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE_ID = 'aimeat-local-001-dev';
const APP_HOST = 'apps.aimeat.test';
const OWNER = 'alice';
const FILE = 'notes.html';
const BOTH = ['memory:read', 'memory:write'];

describe('the silent bridge answers a page\'s own fetch and nothing else a browser sends', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base = '';
  const cookie = randomBytes(32).toString('hex');

  async function ask(scope: string, headers: Record<string, string>): Promise<{ ok: boolean; error?: string }> {
    const url = `${base}/v1/auth/app-grant-silent?origin=${encodeURIComponent(`https://notes.${APP_HOST}`)}&scope=${encodeURIComponent(scope)}`;
    const res = await fetch(url, { headers: { Cookie: `aimeat_rt=${cookie}`, ...headers } });
    return (await res.json() as { data: { ok: boolean; error?: string } }).data;
  }
  const words = async () => (await storage.getAppGrantByOwnerAndApp(OWNER, `${OWNER}/${FILE}`))?.scopes.slice().sort();

  beforeAll(async () => {
    storage = new SqliteStorage(':memory:');
    const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE_ID, appHost: APP_HOST };
    const node = await generateKeyPair();
    await initNodeKeys(node.publicKey, node.privateKey);
    initSessionAuth(storage, config);
    const app = express();
    app.use(appGrantsRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    config.baseUrl = base;

    const now = new Date(Date.now() - 60_000).toISOString();
    const far = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const gaii = `${OWNER}@${NODE_ID}`;
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: (await generateKeyPair()).publicKey, roles: ['owner'], createdAt: now });
    await storage.createGHII({ username: OWNER, nodeId: NODE_ID, ghii: gaii, displayName: OWNER, ownerName: OWNER, totpEnabled: false, verificationLevel: 0, createdAt: now, updatedAt: now });
    await storage.createOwnerSession({ sessionId: 'sess-alice', gaii, owner: OWNER, issuedAt: now, refreshTokenHash: createHash('sha256').update(cookie).digest('hex'), idleExpiresAt: far, absoluteExpiresAt: far, lastUsedAt: now });
    await storage.createSubdomainSite({ subdomain: 'notes', kind: 'app', target: `${OWNER}/${FILE}`, enabled: true, createdBy: gaii, createdAt: now, updatedAt: now });
    const html = Buffer.from('<!DOCTYPE html><html><body>app</body></html>');
    await (storage as unknown as Storage).createApp({
      ownerGaii: gaii, ownerName: OWNER, filename: FILE, versionNumber: 1,
      manifest: { name: FILE, description: '', version: '1.0.0', category: 'utility', tags: [], authorDisplay: OWNER, usesCortex: [] },
      mimeType: 'text/html', size: html.length, data: html, createdAt: now,
    });
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    storage.close();
  });

  it('the bridge page\'s fetch signs the owner in, and so does a client that is no browser', async () => {
    expect((await ask(BOTH.join(' '), { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' })).ok).toBe(true);
    expect((await ask(BOTH.join(' '), {})).ok).toBe(true);
    expect(await words()).toEqual(BOTH);
  });

  for (const dest of ['image', 'document', 'iframe', 'script']) {
    it(`a request the browser marks as ${dest} gets no answer, and the grant keeps its words`, async () => {
      expect(await ask('memory:read', { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': dest })).toEqual({ ok: false, error: 'bad_caller' });
      expect(await words()).toEqual(BOTH);
    });
  }

  it('designed use: the app asks for less, and the bridge page\'s fetch narrows the grant', async () => {
    expect((await ask('memory:read', { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' })).ok).toBe(true);
    expect(await words()).toEqual(['memory:read']);
  });
});
