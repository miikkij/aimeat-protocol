/**
 * @file test/unit/work-read-by-owner.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/work/:tc answers the person whose agent requested or provides the work item, as
 *   accept, deliver and rate take them (security review portion 62, CA4): they read what was asked
 *   before they accept it. The real router over the real SQLite store. The controls: another agent of
 *   the same owner, an app the owner signed in to, another account and the item's other side keep the
 *   answer they had; the two agents read their own item as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/work-read-by-owner.test.ts
 * @version-history
 *   2026-12-26 — Another account is answered as for a code that names nothing (services/work/known-to.ts).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { workRouter } from '../../src/routes/work.js';

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const TC = 'tc-week-50';
const agent = (name: string, owner: string) => `${name}#${owner}@${config.nodeId}`;

type Who = { sub: string; owner: string; roles: string[]; scopes: string[] };
const person = (name: string): Who => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
const asAgent = (name: string, owner: string): Who => ({ sub: agent(name, owner), owner, roles: ['agent'], scopes: ['work:read'] });
async function read(who: Who, code = TC): Promise<{ status: number; body: any }> {
  const res = await fetch(`${base}/v1/work/${code}`, { headers: { 'x-auth': JSON.stringify(who) } });
  return { status: res.status, body: await res.json() };
}

beforeAll(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await storage.createWork({
    trackingCode: TC, status: 'pending', actionId: 'act-1', providerGaii: agent('writer', 'alice'), requesterGaii: agent('buyer', 'carol'),
    input: { text: 'Write the week 50 report.' }, cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 },
    ttlExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), createdAt: now, updatedAt: now,
  });
  const app = express();
  app.use((req, _res, next) => { req.auth = JSON.parse(String(req.headers['x-auth'])) as never; next(); });
  app.use(workRouter(config, storage, new Map()));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('who reads one work item', () => {
  it.each(['alice', 'carol'])('%s, whose agent is a party, reads what was asked', async (name) => {
    const { status, body } = await read(person(name));
    expect(status).toBe(200);
    expect(body.data.input).toEqual({ text: 'Write the week 50 report.' });
    expect(body.data.provider_gaii).toBe(agent('writer', 'alice'));
  });

  it('usage: the two agents of the item read it as before', async () => {
    for (const who of [asAgent('writer', 'alice'), asAgent('buyer', 'carol')]) {
      const { status, body } = await read(who);
      expect([status, body.data.tracking_code]).toEqual([200, TC]);
    }
  });

  it('a sibling agent and an app of the owner are refused as before', async () => {
    // An app's token carries the owner's full identity as `sub` (routes/app-grants.ts issueAccessToken).
    const app: Who = { sub: `alice@${config.nodeId}`, owner: 'alice', roles: ['app'], scopes: ['work:read'] };
    for (const who of [asAgent('helper', 'alice'), app]) {
      const { status, body } = await read(who);
      expect([status, body.error.code]).toEqual([403, 'ACCESS_DENIED']);
      expect(JSON.stringify(body)).not.toContain('week 50 report');
    }
  });

  it('another account and its agent are answered as for a code that names nothing', async () => {
    const noSuch = 'tc-week-99';
    for (const who of [person('dave'), asAgent('writer', 'dave')]) {
      const [hidden, missing] = [await read(who), await read(who, noSuch)];
      expect([hidden.status, hidden.body.error.code]).toEqual([404, 'NOT_FOUND']);
      expect(hidden.body.error.message.replaceAll(TC, '<code>')).toBe(missing.body.error.message.replaceAll(noSuch, '<code>'));
      expect(missing.status).toBe(404);
    }
  });
});
