/**
 * @file test/unit/app-origin-host-header.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address an app's page names as its own comes from the Host header as a name and a
 *   port number, and nothing else a request put in that header is written into a page another visitor
 *   gets (security review portion 77, F-613ea08f37). Over HTTP with real Host headers and an in-memory
 *   SQLite storage. And two visitors of a protected app get each their own page (F-56486afe38).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-origin-host-header.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { subdomainMiddleware } from '../../src/middleware/subdomain.js';
import { subdomainServeRouter } from '../../src/routes/subdomains.js';
import { ensureAppSubdomain } from '../../src/services/subdomain/names.js';
import { setServedDomainsForTest } from '../../src/services/app-domains-record/registry.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { hostRequest } from '../helpers/host-request.js';

const NODE = 'host-header-node';
const APEX = 'node.header.test';
const APPS = `apps.${APEX}`;
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function publish(filename: string, protection?: Record<string, boolean>): Promise<string> {
  const data = Buffer.from(`<!doctype html><html><head><title>t</title></head><body>${filename}<script>go(1)</script></body></html>`);
  await storage.createApp({
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: 'Bakery', description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [], ...(protection ? { protection } : {}) } as never,
    mimeType: 'text/html', size: data.length, data, createdAt: new Date().toISOString(),
  } as never);
  return `${await ensureAppSubdomain(storage, config, 'alice', filename)}.${APPS}`;
}
const get = (host: string, path = '/') => hostRequest(base, path, host, { headers: { accept: 'text/html' } });

beforeAll(async () => {
  setThisNodeId(NODE);
  setServedDomainsForTest([]);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE, baseUrl: `https://${APEX}`, appHost: APPS, appOriginEnabled: true,
    portfolioHost: `portfolio.${APEX}`, coHost: `co.${APEX}`, contentAccess: 'open', appHeldLabelDays: 90,
  } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
  await storage.createGHII({ ghii: `alice@${NODE}`, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  const app = express();
  app.use(subdomainMiddleware(config));
  app.use(subdomainServeRouter(config, storage));
  app.use((_req, res) => { res.status(404).type('text').send('nothing'); });
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { setThisNodeId(null); await new Promise(r => server.close(r)); });

describe('the address an app names as its own', () => {
  it('kept: a name, and a name with a port, are written as they came', async () => {
    const host = await publish('plain.html');
    expect((await get(host)).body).toContain(`<link rel="canonical" href="https://${host}/">`);
    expect((await get(`${host}:40050`)).body).toContain(`<link rel="canonical" href="https://${host}:40050/">`);
    expect((await get(`${host}:40050`, '/llms.txt')).body).toContain(`https://${host}:40050`);
  });

  it('text after the port is not written into the page or a discovery document', async () => {
    const host = await publish('extra.html', { domainLock: true });
    const first = await get(`${host}:"><script>planted()</script>`);
    expect(first.status).toBe(200);
    expect(first.body).not.toContain('planted');
    expect(first.body).toContain(`<link rel="canonical" href="https://${host}/">`);
    expect((await get(`${host}:80 planted`, '/llms.txt')).body).not.toContain('planted');
    // The next visitor of the same version gets the page of their own request.
    const next = await get(host);
    expect(next.body).toContain(`<link rel="canonical" href="https://${host}/">`);
    expect(next.body).not.toContain('planted');
  });

  it('two addresses of one protected app each get the page made for them (F-56486afe38)', async () => {
    const host = await publish('locked.html', { domainLock: true });
    expect((await get(`${host}:40050`)).body).toContain(`href="https://${host}:40050/"`);
    const second = (await get(host)).body;
    expect(second).toContain(`href="https://${host}/"`);
    expect(second).not.toContain(':40050');
    expect(second).toContain('location.hostname');
  });
});
