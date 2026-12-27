/**
 * @file test/unit/sign-in-link-recipient-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/ghii/magic-link through the real route on in-memory SQLite, each request from its
 *   own client address, with a mail service that records what it sends. One address gets at most
 *   rate_limits.sign_in_link_recipient sign-in links an hour (default 10), whoever asks: the route's
 *   limiter counts per network address only, so a client with many addresses could flood one mailbox
 *   (security audit lead u004). The answer stays the same either way. Use kept: the links under the
 *   cap arrive, and the link mailed last still opens.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sign-in-link-recipient-limit.test.ts
 * @version-history
 *   2026-12-15 — Initial (security audit lead u004).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { Router, type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { EmailService } from '../../src/services/email.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { checkLoginLink } from '../../src/services/sign-in-mail/login-link.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';

const NODE_ID = 'aimeat-link-recipient-limit';
let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let client = 0;
const links: Array<{ to: string; url: string }> = [];

const mailer = {
  enabled: true,
  sendMagicLink: async (to: string, url: string) => { links.push({ to, url }); return true; },
} as unknown as EmailService;

const noLimit: RequestHandler = (_q, _s, next) => next();

const ask = async (email: string) => {
  client += 1;
  const r = await fetch(`${base}/v1/ghii/magic-link`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `203.0.113.${client % 250}` },
    body: JSON.stringify({ email }),
  });
  return { status: r.status, body: await r.json() as { data?: { sent?: boolean } } };
};

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID } as AimeatConfig;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  const router = Router();
  registerWebVerifyRoutes(router, config, storage as never, mailer, undefined, noLimit);
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  // The first account becomes the operator; made here so the one below is ordinary.
  await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: 'linkop', displayName: 'linkop', verifiedEmail: 'linkop@example.test' });
  const { ghii } = await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: 'flooded', displayName: 'flooded', verifiedEmail: 'flooded@example.test' });
  await storage.updateGHII(ghii.ghii, { notificationEmail: 'flooded@example.test', magicLinkEnabled: true });
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('sign-in links to one address (rate_limits.sign_in_link_recipient)', () => {
  it('ten links an hour reach one address, the eleventh is not sent, and the answer is the same', async () => {
    for (let i = 0; i < 12; i++) {
      const r = await ask('flooded@example.test');
      expect(r.status).toBe(200);
      expect(r.body.data?.sent).toBe(true);
    }
    const mine = links.filter(l => l.to === 'flooded@example.test');
    expect(mine).toHaveLength(10);
    // Use: the link mailed last still opens.
    const token = new URL(mine[mine.length - 1].url).searchParams.get('token')!;
    expect((await checkLoginLink(storage as never, config, token)).ok).toBe(true);
  });
});
