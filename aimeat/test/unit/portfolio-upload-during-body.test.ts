/**
 * @file test/unit/portfolio-upload-during-body.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PUT /v1/portfolio/upload with a raw body, when something changes while the page arrives,
 *   through the real route with real tokens on both backends: the agent's storage:write taken away, the
 *   sign-out, the owner deactivated or the account erased. The page is refused and the stored one stays; an
 *   account erased while the page is stored takes none (410 ACCOUNT_GONE). With nothing changed a slow page
 *   lands, the owner's and the agent's.
 * @usage cd aimeat && pnpm exec vitest run test/unit/portfolio-upload-during-body.test.ts
 *   With DATABASE_URL set it runs on PostgreSQL as well.
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { installRequestMemo } from '../../src/services/request/memo.js';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { PORTFOLIO_HTML_KEY } from '../../src/services/portfolio-record/config.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { twoProviders, NODE } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('portfolio-upload-during-body');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const FIRST = '<p>the first page</p>';
const SECOND = '<p>the second page</p>';
type During = () => Promise<unknown>;
let count = 0;
/** Run once: right before the page's row is written. */
let beforeRow: During | null = null;

describe.each(names)('a portfolio page whose bytes are on the way: %s', which => {
  let storage: Storage, config: AimeatConfig, server: http.Server;
  let port = 0, owner = '', ALICE = '', BOT = '', alice = '', bot = '';

  beforeAll(() => {
    storage = storageOf(which);
    const real = storage.createStorageFile.bind(storage);
    storage.createStorageFile = async (...a) => {
      const run = beforeRow;
      beforeRow = null;
      await run?.();
      return real(...a);
    };
    installRequestMemo(storage);
  });

  const token = async (sub: string, roles: string[], scopes: string[]): Promise<string> => {
    const sid = `s-${owner}-${roles[0]}`;
    await storage.createSession({ sessionId: sid, gaii: sub, owner, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    return issueJWT({ sub, owner, node: NODE, roles, scopes } as never, 3600, sid);
  };

  beforeEach(async () => {
    beforeRow = null;
    setThisNodeId(NODE);
    owner = `pa${Date.now().toString(36)}${count++}`;
    ALICE = `${owner}@${NODE}`;
    BOT = `bot#${ALICE}`;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    initSessionAuth(storage, config);
    initRevocationStorage(storage, NODE);
    await initStats();
    const made = new Date(Date.now() - 60_000).toISOString();
    await storage.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: made } as never);
    await storage.createGHII({ username: owner, nodeId: NODE, ghii: ALICE, displayName: owner, ownerName: owner, verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made } as never);
    await storage.createAgent({ name: 'bot', owner, gaii: BOT, publicKey: 'pk-b', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['storage:write'], createdAt: made, lastSeen: made } as never);
    alice = await token(owner, ['owner'], []);
    bot = await token(BOT, ['agent'], ['storage:write']);
    const web = express();
    web.use(requestIdMiddleware());
    web.use(express.json({ limit: '1mb' }));
    web.use(portfolioRouter(config, storage));
    web.use((err: Error & { status?: number; answerCode?: string }, _q: express.Request, res: express.Response, _n: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: { code: err.answerCode ?? 'INTERNAL', message: err.message } });
    });
    server = http.createServer(web);
    port = await new Promise<number>(r => { server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)); });
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(r => { server.close(() => r()); });
  });

  /** Send half the page, run `during`, send the rest. */
  const upload = (as: string, html: string, during: During = async () => undefined) => new Promise<{ status: number; code?: string }>((ok, bad) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/v1/portfolio/upload', headers: { 'Content-Type': 'text/html', 'Content-Length': String(html.length), Authorization: `Bearer ${as}` } }, res => {
      let out = '';
      res.on('data', d => { out += d; });
      res.on('end', () => { ok({ status: res.statusCode!, code: /"code":"([A-Z_]+)"/.exec(out)?.[1] }); });
    });
    req.on('error', bad);
    req.write(html.slice(0, 4));
    void (async () => { await new Promise(r => { setTimeout(r, 150); }); await during(); req.end(html.slice(4)); })().catch(bad);
  });
  /** The page of the account, under whichever of its identities it is kept. */
  const page = async (): Promise<string | null> => {
    for (const g of await storage.storageFileHolders([ALICE, BOT], PORTFOLIO_HTML_KEY)) return (await storage.getStorageFile(g, PORTFOLIO_HTML_KEY))!.data.toString();
    return null;
  };

  it('a slow page lands, the owner\'s and the agent\'s', async () => {
    expect((await upload(alice, FIRST)).status).toBe(200);
    expect(await page()).toBe(FIRST);
    expect((await upload(bot, SECOND)).status).toBe(200);
    expect(await page()).toBe(SECOND);
  });

  const CHANGES: Array<[string, () => string, During, number]> = [
    ['the agent\'s storage:write taken away', () => bot, () => storage.updateAgent(BOT, { defaultScopes: ['memory:read'] }), 403],
    ['the owner signed out', () => alice, () => storage.revokeSession(`s-${owner}-owner`), 401],
    ['the owner deactivated', () => alice, () => storage.updateOwner(owner, { disabledAt: new Date().toISOString() } as never), 401],
  ];
  it.each(CHANGES)('%s while the page arrives: refused, the stored page stays', async (_what, who, during, status) => {
    expect((await upload(alice, FIRST)).status).toBe(200);
    expect((await upload(who(), SECOND, during)).status).toBe(status);
    expect(await page()).toBe(FIRST);
  });

  it('the account erased while the page arrives: refused, no page under the freed name', async () => {
    expect((await upload(alice, FIRST, () => eraseOwner(storage, NODE, owner, config))).status).toBe(401);
    expect(await page()).toBeNull();
  });

  it('the account erased right before the page is stored: 410, no page under the freed name', async () => {
    beforeRow = () => eraseOwner(storage, NODE, owner, config);
    expect(await upload(alice, FIRST)).toEqual({ status: 410, code: 'ACCOUNT_GONE' });
    expect(await page()).toBeNull();
  });
});
