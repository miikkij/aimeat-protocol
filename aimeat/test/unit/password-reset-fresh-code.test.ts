/**
 * @file test/unit/password-reset-fresh-code.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description F-36d5e168fb, through the real recovery routes on a SQLite store with a mail service
 *   that records what it sends: each new password reset code starts at zero failed tries, so a
 *   stranger who guessed wrong on a code cannot keep the person's own reset refused. What stays:
 *   five wrong tries on one code still lock that code, and one address gets at most five reset codes
 *   an hour (services/email/sign-in-mail-limit.ts), so the code mailed last keeps working after that.
 * @usage cd aimeat && pnpm exec vitest run test/unit/password-reset-fresh-code.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-36d5e168fb).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { EmailService } from '../../src/services/email.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerRecoveryRoutes } from '../../src/routes/ghii/recovery.js';

const NODE_ID = 'aimeat-reset-fresh-test';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const sent: Array<{ to: string; text: string }> = [];

const mailer = {
  enabled: true,
  sendRaw: async (to: string, _subject: string, _html: string, text: string) => { sent.push({ to, text }); return true; },
} as unknown as EmailService;

async function person(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createGHII({
    username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name, verificationLevel: 1,
    ownerName: name, notificationEmail: `${name}@example.test`, emailVerifiedAt: now,
    emailHash: createHash('sha256').update(`${name}@example.test`).digest('hex'), createdAt: now, updatedAt: now,
  } as never);
}

const post = async (path: string, body: unknown) => {
  const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as { ok: boolean; error?: { code: string } } };
};

/** Ask a reset code for `name` and read it from the mail sent to the person's address. */
async function askCode(name: string): Promise<string | undefined> {
  sent.length = 0;
  const ask = await post('/v1/ghii/password/reset-request', { username: name });
  expect(ask.status).toBe(200);
  const mail = sent.find(m => m.to === `${name}@example.test`);
  return mail ? /\b(\d{6})\b/.exec(mail.text)?.[1] : undefined;
}

const wrongFor = (code: string) => (code === '222222' ? '333333' : '222222');
const reset = (name: string, code: string) => post('/v1/ghii/password/reset', { username: name, code, newPassword: 'Str0ng-Reset-Pw' });

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  // Every request here comes from 127.0.0.1, so the per-network-address limit of the recovery routes
  // (three in ten minutes) is raised; the per-recipient mail limit under test is not a setting.
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    rateLimits: { accountRecovery: { windowMs: 10 * 60_000, max: 1000 } },
  } as AimeatConfig;
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerRecoveryRoutes(router, config, storage, mailer);
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('each password reset code starts at zero failed tries (F-36d5e168fb)', () => {
  it('a reset locked by wrong guesses works again with the next code the person asks', async () => {
    await person('lockedout');
    const first = await askCode('lockedout');
    expect(first).toMatch(/^\d{6}$/);
    // A stranger guesses five times: the first code is spent.
    for (let i = 0; i < 5; i++) expect((await reset('lockedout', wrongFor(first!))).status).toBe(400);
    expect((await reset('lockedout', first!)).status).toBe(429);

    const second = await askCode('lockedout');
    expect(second).toMatch(/^\d{6}$/);
    const fresh = await storage.getActiveEmailVerification('lockedout', 'password_reset');
    expect(fresh?.attempts).toBe(0);
    const ok = await reset('lockedout', second!);
    expect(ok.status).toBe(200);
  });

  it('after four wrong guesses on the old code, the person may mistype the new code once and still reset', async () => {
    await person('fourwrong');
    const first = await askCode('fourwrong');
    for (let i = 0; i < 4; i++) expect((await reset('fourwrong', wrongFor(first!))).status).toBe(400);
    const second = await askCode('fourwrong');
    expect((await reset('fourwrong', wrongFor(second!))).status).toBe(400);
    expect((await reset('fourwrong', second!)).status).toBe(200);
  });
});

describe('what the reset keeps (use kept)', () => {
  it('five wrong tries on one code still lock that code, the right code included', async () => {
    await person('fivetries');
    const code = await askCode('fivetries');
    for (let i = 0; i < 5; i++) expect((await reset('fivetries', wrongFor(code!))).status).toBe(400);
    const right = await reset('fivetries', code!);
    expect(right.status).toBe(429);
    expect(right.body.error?.code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('the sixth reset code in an hour to one address is not sent, and the fifth still works', async () => {
    await person('sixthcode');
    let fifth: string | undefined;
    for (let i = 0; i < 5; i++) {
      fifth = await askCode('sixthcode');
      expect(fifth).toMatch(/^\d{6}$/);
    }
    const sixth = await askCode('sixthcode');
    expect(sixth).toBeUndefined();
    expect((await reset('sixthcode', fifth!)).status).toBe(200);
  });
});
