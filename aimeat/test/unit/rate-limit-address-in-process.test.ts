/**
 * @file test/unit/rate-limit-address-in-process.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address count of signed-in requests (src/middleware/rate-limit.ts, 2026-12-15) is
 *   meant for one client address that made many accounts. A request the node sends itself in process
 *   (src/services/request/injector.ts: the connector tunnel's forward, an app tool's capability call)
 *   carries the caller's own bearer but reports the node's own address, 127.0.0.1, whoever the caller
 *   is and wherever they are. So the callers of every account on the node share one address count:
 *   past ten times one caller's limit, a caller who made one request is refused. Each caller here
 *   stays inside its own limit, as each did on origin/main, where every one was answered.
 * @usage cd aimeat && pnpm exec vitest run test/unit/rate-limit-address-in-process.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (change-prover).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerInProcessApp, noteListeningServer, withInProcessFetch } from '../../src/services/request/injector.js';
import { rateLimit } from '../../src/middleware/rate-limit.js';

let server: http.Server;
let port: number;

beforeAll(async () => {
  const app = express();
  // Stands in for requireAuth: the bearer names an agent of its own account, one per caller.
  app.use((req, _res, next) => {
    const n = String(req.headers.authorization ?? '').replace('Bearer caller-', '');
    (req as unknown as { auth: object }).auth = {
      sub: `helper#owner${n}@test-node`, owner: `owner${n}`, node: 'test-node', roles: ['agent'],
      exp: Math.floor(Date.now() / 1000) + 3600, scopes: ['memory:read'],
    };
    next();
  });
  app.use(rateLimit({ windowMs: 60_000, max: 2 }));
  app.get('/x', (req, res) => { res.json({ ip: req.ip }); });
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  port = (server.address() as AddressInfo).port;
  registerInProcessApp(port, app);
  noteListeningServer(port, server);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
});

describe('a request the node sends itself for a caller', () => {
  it('is counted against that caller, not against an address every caller of the node shares', async () => {
    const statuses: number[] = [];
    // Twenty-five callers of twenty-five accounts, one request each, as twenty-five people's
    // connector tunnels forward them: each is far inside its own limit of 2.
    for (let n = 1; n <= 25; n++) {
      const status = await withInProcessFetch({ port }, { forBearer: `caller-${n}` }, async (fetchIn) =>
        (await fetchIn('/x', { headers: { Authorization: `Bearer caller-${n}` } })).status);
      statuses.push(status);
    }
    expect(statuses.filter(s => s !== 200).length).toBe(0);
  });
});
