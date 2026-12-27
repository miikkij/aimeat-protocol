/**
 * @file test/unit/email-code-spent-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An emailed code is spent after the last refusal and in one conditional write, at
 *   POST /v1/ghii/verify-email and POST /v1/ghii/email/confirm, as at POST /v1/ghii/password/reset:
 *   - of two requests with the right code at the same moment one goes on, and the key verify-email
 *     answers is the one the agent keeps;
 *   - a refusal (the address is verified on another account) leaves the code as it was.
 *   And a password reset for an account whose home is another node is refused once the code is proven,
 *   before the code is spent or anything is written; without the right code the answer is the one any
 *   other account gives.
 *   Real routes on in-memory SQLite.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/email-code-spent-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53, C5 and coherence remark 1).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { EmailService } from '../../src/services/email.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign, verify } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { hashPassword, verifyPassword } from '../../src/services/sign-in/password.js';
import { emailHashOf } from '../../src/services/owner/provisioning.js';
import { registerRecoveryRoutes } from '../../src/routes/ghii/recovery.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';

const NODE_ID = 'aimeat-email-code-once';
const PASSWORD = 'Email-Code-Once-Pw1';

let storage: Storage;
let server: http.Server;
let base = '';
let client = 0;
/** How many requests pass the guess count before any of them goes on; 0 lets each go on by itself. */
let together = 0;
let waiting: Array<() => void> = [];

/** The real store; while `together` is set, that many counted guesses are answered at one moment. */
const routeStore = (real: Storage): Storage => new Proxy(real, {
  get(target, prop, receiver) {
    const v = Reflect.get(target, prop, receiver);
    if (prop === 'reserveEmailVerificationAttempt') {
      return async (...args: unknown[]) => {
        const out = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (together) {
          await new Promise<void>(r => {
            waiting.push(r);
            if (waiting.length === together) { for (const go of waiting) go(); waiting = []; together = 0; }
          });
        }
        return out;
      };
    }
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

const signedIn: RequestHandler = (req, _res, next) => {
  const who = req.headers['x-test-owner'];
  if (typeof who === 'string' && who) {
    (req as unknown as { auth: unknown }).auth = { sub: who, owner: who, roles: ['owner'], scopes: [], sessionId: `s-${who}` };
  }
  next();
};

const post = async (path: string, body: unknown, owner?: string) => {
  client += 1;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${client % 250}` };
  if (owner) headers['x-test-owner'] = owner;
  const r = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const parsed = await r.json() as { data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } };
  return { status: r.status, code: parsed.error?.code ?? 'ok', message: parsed.error?.message ?? '', data: parsed.data, details: parsed.error?.details };
};

/** An account with an address that is not proven yet, or is (`proven`). */
async function person(name: string, opts: { email?: string; proven?: boolean } = {}): Promise<string> {
  const now = new Date().toISOString();
  const email = opts.email ?? `${name}@example.test`;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name, ownerName: name, verificationLevel: opts.proven ? 1 : 0,
    totpEnabled: false, passwordHash: await hashPassword(PASSWORD), notificationEmail: email,
    ...(opts.proven ? { emailVerifiedAt: now, emailHash: emailHashOf(email) } : {}), createdAt: now, updatedAt: now,
  } as never);
  return email;
}
async function codeRow(id: string, name: string, email: string, purpose: 'registration' | 'email_verification' | 'password_reset', code = '424242'): Promise<void> {
  const now = Date.now();
  await storage.createEmailVerification({
    id, ownerName: name, emailHash: emailHashOf(email), code: createHash('sha256').update(code).digest('hex'), purpose, status: 'pending', attempts: 0,
    expiresAt: new Date(now + 10 * 60_000).toISOString(), createdAt: new Date(now).toISOString(), verifiedAt: null,
  });
}
const statusOf = async (id: string) => (await storage.getEmailVerification(id))?.status;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(signedIn);
  const router = express.Router();
  const mailer = { enabled: true, sendRaw: async () => true, sendVerificationCode: async () => true } as unknown as EmailService;
  registerRecoveryRoutes(router, config, routeStore(storage), mailer);
  registerWebVerifyRoutes(router, config, routeStore(storage), mailer, undefined, (_q, _s, next) => next());
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await person('operator');
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('one emailed code sent twice at the same moment', () => {
  it('/verify-email: one request goes on, and the key it answers is the agent\'s key', async () => {
    const email = await person('alice');
    await codeRow('verify-twice', 'alice', email, 'registration');
    together = 2;
    const answers = await Promise.all([1, 2].map(() => post('/v1/ghii/verify-email', { verification_id: 'verify-twice', code: '424242' })));
    expect(answers.map(a => [a.status, a.code]).sort()).toEqual([[200, 'ok'], [400, 'ALREADY_VERIFIED']]);
    const privateKey = String(answers.find(a => a.status === 200)!.data!.agent_private_key);
    const agent = (await storage.getAgent(`app#alice@${NODE_ID}`))!;
    expect(await verify(agent.publicKey!, 'hello', await sign(privateKey, 'hello'))).toBe(true);
    expect((await storage.getGHII(`alice@${NODE_ID}`))!.loginCount).toBe(1);
  });

  it('/email/confirm: one request goes on, the other is answered as for a code already used', async () => {
    const email = await person('bob');
    await codeRow('confirm-twice', 'bob', email, 'email_verification');
    together = 2;
    const answers = await Promise.all([1, 2].map(() => post('/v1/ghii/email/confirm', { verification_id: 'confirm-twice', code: '424242' }, 'bob')));
    expect(answers.map(a => [a.status, a.code]).sort()).toEqual([[200, 'ok'], [404, 'NOT_FOUND']]);
    expect((await storage.getGHII(`bob@${NODE_ID}`))!.verificationLevel).toBe(1);
  });
});

describe('a refused code is not used up', () => {
  it('an address verified on another account: EMAIL_TAKEN at both routes, and the code still waits', async () => {
    const email = await person('carol', { proven: true });
    await person('dave', { email });
    for (const [id, purpose, path] of [
      ['taken-registration', 'registration', '/v1/ghii/verify-email'], ['taken-change', 'email_verification', '/v1/ghii/email/confirm'],
    ] as const) {
      await codeRow(id, 'dave', email, purpose);
      const r = await post(path, { verification_id: id, code: '424242' }, 'dave');
      expect([r.status, r.code]).toEqual([409, 'EMAIL_TAKEN']);
      expect(await statusOf(id)).toBe('pending');
    }
    expect((await storage.getGHII(`dave@${NODE_ID}`))!.verificationLevel).toBe(0);
    // Use kept: once the address is free, the same code confirms it.
    await storage.updateGHII(`carol@${NODE_ID}`, { emailHash: null } as never);
    expect((await post('/v1/ghii/email/confirm', { verification_id: 'taken-change', code: '424242' }, 'dave')).status).toBe(200);
  });
});

describe('a password reset for an account whose home is another node', () => {
  const reset = (username: string, code: string) => post('/v1/ghii/password/reset', { username, code, newPassword: 'Another-Str0ng-Pw' });

  it('is refused after the right code with the home, sets no password and leaves the code', async () => {
    const email = await person('erin', { proven: true });
    await storage.updateOwner('erin', { managedBy: 'federation:aimeat-new-home' });
    await codeRow('erin-reset', 'erin', email, 'password_reset');
    const r = await reset('erin', '424242');
    expect([r.status, r.code]).toEqual([403, 'SIGN_IN_AT_HOME']);
    expect(r.details).toMatchObject({ home_node: 'aimeat-new-home' });
    expect(await verifyPassword(PASSWORD, (await storage.getGHII(`erin@${NODE_ID}`))!.passwordHash!)).toBe(true);
    expect(await statusOf('erin-reset')).toBe('pending');
  });

  it('answers a wrong code and a missing one exactly as for an account that lives here', async () => {
    const homeEmail = await person('frank', { proven: true });
    await codeRow('frank-reset', 'frank', homeEmail, 'password_reset');
    const [here, away] = [await reset('frank', '000000'), await reset('erin', '000000')];
    expect(away).toEqual(here);
    expect(here.code).toBe('INVALID_CODE');
    await storage.updateEmailVerification('frank-reset', { status: 'expired' });
    await storage.updateEmailVerification('erin-reset', { status: 'expired' });
    expect(await reset('erin', '424242')).toEqual(await reset('frank', '424242'));
    // Use kept: the account that lives here resets its password.
    await codeRow('frank-reset-2', 'frank', homeEmail, 'password_reset');
    expect((await reset('frank', '424242')).status).toBe(200);
    expect(await verifyPassword('Another-Str0ng-Pw', (await storage.getGHII(`frank@${NODE_ID}`))!.passwordHash!)).toBe(true);
  });
});
