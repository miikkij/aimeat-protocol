/**
 * @file test/unit/registration-mail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail of a registration, through the real GHII router on in-memory SQLite with a mail
 *   service that records what it sends (security review portion 37).
 *   - F-b157b8ea60: one address gets a bounded number of registration codes an hour, whoever asks, and
 *     the answer stays the same. Use kept: other addresses get theirs, and so does an existing account
 *     that adds the same address (its own count).
 *   - F-b4951f41ff: the answer takes the same time for a fresh address and for one an account holds,
 *     also when the mail server is slow and the holder is mailed nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/registration-mail.test.ts
 * @version-history
 *   2026-12-22 — Initial. Red on the old source: seven registrations sent seven codes, and the held
 *     address was answered about as much sooner as the mail server took.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { EmailService } from '../../src/services/email.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { ghiiRouter } from '../../src/routes/ghii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { SIGN_IN_MAIL_LIMIT } from '../../src/services/email/sign-in-mail-limit.js';

const NODE_ID = 'aimeat-registration-mail';
const PASSWORD = 'Str0ng-Register-Pw';
let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let client = 0;
/** Holds every send while it is set, as a mail server that does not answer does. */
let mailHold: Promise<void> | null = null;

const codes: Array<{ to: string; code: string }> = [];
const slow = () => mailHold ?? Promise.resolve();
/**
 * Every evenAnswer call the routes make, and whether its wait had ended. The real function runs; the
 * record says how each answer was delayed without measuring the machine's clock.
 */
const evenCalls = vi.hoisted(() => [] as Array<{ what: string; ms: number | undefined; done: boolean }>);
vi.mock('../../src/utils/even-answer.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/even-answer.js')>();
  return {
    ...real,
    evenAnswer: async (work: () => Promise<void>, what: string, ms?: number) => {
      const call = { what, ms, done: false };
      evenCalls.push(call);
      await real.evenAnswer(work, what, ms);
      call.done = true;
    },
  };
});

const mailer = {
  enabled: true,
  sendVerificationCode: async (to: string, code: string) => { await slow(); codes.push({ to, code }); return true; },
  sendRaw: async () => { await slow(); return true; },
  sendMagicLink: async () => { await slow(); return true; },
  sendNotification: async () => true,
} as unknown as EmailService;

/** Every request has its own client address, so no count per network address is in the way. */
const post = async (path: string, body: unknown) => {
  client += 1;
  const r = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${client % 250}` },
    body: JSON.stringify(body),
  });
  const answer = await r.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
  return { status: r.status, body: answer };
};

let seq = 0;
const name = (prefix: string) => `${prefix}${++seq}`;
const register = (username: string, email: string) =>
  post('/v1/ghii', { username, display_name: username, password: PASSWORD, email });

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, registrationMode: 'open', emailConfirmationRequired: false, registrationRateLimitMax: 1000 } as AimeatConfig;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(ghiiRouter(config, storage as never, mailer));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: 'regmailop', displayName: 'regmailop', verifiedEmail: 'regmailop@example.test' });
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });
beforeEach(() => { codes.length = 0; mailHold = null; });

describe('registration codes to one address (F-b157b8ea60)', () => {
  it('one address gets the limit of codes an hour, and every registration gets the same answer', async () => {
    const address = 'bob@example.test';
    const answers = [];
    for (let i = 0; i < SIGN_IN_MAIL_LIMIT.max + 2; i++) answers.push(await register(name('flood'), i % 2 ? address : ' BOB@example.test '.trim()));
    expect(answers.map(a => a.status)).toEqual(answers.map(() => 201));
    expect(answers.map(a => a.body.data?.email_sent)).toEqual(answers.map(() => true));
    expect(answers.map(a => typeof a.body.data?.verification_id)).toEqual(answers.map(() => 'string'));
    expect(codes.filter(c => c.to === address)).toHaveLength(SIGN_IN_MAIL_LIMIT.max);
  });

  it('another address still gets its code, and the code confirms it (use kept)', async () => {
    const reg = await register(name('carol'), 'carol@example.test');
    expect(reg.status).toBe(201);
    const code = codes.find(c => c.to === 'carol@example.test')?.code;
    expect(code).toMatch(/^\d{6}$/);
    const ok = await post('/v1/ghii/verify-email', { verification_id: reg.body.data?.verification_id, code });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
  });

  it('strangers\' registrations do not use up the count of an account that adds the address (use kept)', async () => {
    const address = 'dave@example.test';
    const own = name('dave');
    expect((await post('/v1/ghii', { username: own, display_name: own, password: PASSWORD })).status).toBe(201);
    for (let i = 0; i < SIGN_IN_MAIL_LIMIT.max + 1; i++) expect((await register(name('stranger'), address)).status).toBe(201);
    codes.length = 0;
    const added = await post('/v1/ghii/login/attach-email', { username: own, password: PASSWORD, email: address });
    expect(added.status, JSON.stringify(added.body.error)).toBe(200);
    expect(codes.filter(c => c.to === address)).toHaveLength(1);
  });
});

describe('the time of the answer (F-b4951f41ff)', () => {
  it('a fresh and a held address are both answered after the same wait, whatever the mail server does', async () => {
    // A deactivated holder is mailed nothing, so this branch has no send to wait for.
    const { ghii } = await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: 'erinheld', displayName: 'erinheld', verifiedEmail: 'erin@example.test' });
    await storage.updateGHII(ghii.ghii, { notificationEmail: 'erin@example.test' });
    await storage.updateOwner('erinheld', { disabledAt: new Date().toISOString() });
    await register(name('warm'), `${name('warm')}@example.test`);
    evenCalls.length = 0;
    codes.length = 0;
    let letGo!: () => void;
    mailHold = new Promise<void>(r => { letGo = r; });
    const fresh = await register(name('fresh'), `${name('fresh')}@example.test`);
    const held = await register(name('held'), 'erin@example.test');
    expect([fresh.status, held.status]).toEqual([201, 201]);
    // Both answers came after one whole even wait of the usual length, while the mail was still held.
    expect(evenCalls.map(c => ({ ms: c.ms, done: c.done }))).toEqual([{ ms: undefined, done: true }, { ms: undefined, done: true }]);
    expect(codes).toEqual([]);
    letGo();
  });
});
