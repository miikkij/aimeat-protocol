/**
 * @file test/unit/sign-in-ticket-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two tickets that carry a half-finished sign-in to its next step end when the
 *   account's credentials change (services/sign-in/two-step-setup.ts credentialStateOf):
 *   - the setup token of a required two-step enrolment (routes/ghii/login-two-step.ts), after the
 *     password is replaced, between the sign-in and start and between start and finish;
 *   - the second-factor ticket of an emailed link (routes/ghii/login-link-second-factor.ts), after the
 *     password or the account's address is replaced, and after its second factor is switched off.
 *   A setup token that was spent while start was writing its secret does not come back. An account whose
 *   home is another node is refused at the enrolment step before anything is written, and its token ends.
 *   The uses that stay: the enrolment and the code step finish on an account whose other fields changed
 *   meanwhile (a display name, a sign-in on another device), and after the sign-in that moved an old
 *   password hash to the current parameters.
 *   Real routes on in-memory SQLite.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sign-in-ticket-ends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { Router, type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { scryptSync, randomBytes } from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { provisionOwner, emailHashOf } from '../../src/services/owner/provisioning.js';
import { hashPassword, isLegacyHash } from '../../src/services/sign-in/password.js';
import { setupTotp, totpConfigOf } from '../../src/services/sign-in/totp.js';
import { issueSetupToken, readSetupTicket, spendSetupTicket, storePendingSecret } from '../../src/services/sign-in/two-step-setup.js';
import { issueLoginLink, LOGIN_LINK_TTL_MS } from '../../src/services/sign-in-mail/login-link.js';
import { registerLoginLinkOpenRoute } from '../../src/routes/ghii/login-link-open.js';
import { registerLoginTwoStepRoutes } from '../../src/routes/ghii/login-two-step.js';
import { registerRegisterLoginRoutes } from '../../src/routes/ghii/register-login.js';

const NODE_ID = 'aimeat-ticket-ends';
const PASSWORD = 'Ticket-Ends-Pw1';
const HOME = 'federation:home.example';
const noLimit: RequestHandler = (_req, _res, next) => next();
const codeOf = (base32: string) => new TOTP({ secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 }).generate();

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

interface Answer { status: number; code: string; data: any; details: any; cookies: string[]; location: string }
async function post(path: string, body: unknown, cookie?: string): Promise<Answer> {
  const r = await fetch(`${base}${path}`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
  });
  const text = await r.text();
  const j = r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {};
  return { status: r.status, code: j.error?.code ?? (j.ok ? 'ok' : ''), data: j.data, details: j.error?.details, cookies: r.headers.getSetCookie(), location: r.headers.get('location') ?? '' };
}
const session = (a: Answer) => a.cookies.some(c => /^(__Host-)?aimeat_rt=[^;]/.test(c));

async function person(name: string, extra: Record<string, unknown> = {}): Promise<void> {
  const email = `${name}@example.test`;
  const { ghii } = await provisionOwner(storage as never, config, {
    via: 'direct', fromLoopback: true, username: name, displayName: name, verifiedEmail: email, passwordHash: await hashPassword(PASSWORD),
  });
  await storage.updateGHII(ghii.ghii, { notificationEmail: email, magicLinkEnabled: true, ...extra });
}
const record = async (name: string) => (await storage.getGHII(`${name}@${NODE_ID}`))!;

/** The password sign-in of a covered account without a code app: 403 and the setup token. */
async function setupToken(name: string): Promise<string> {
  const r = await post('/v1/ghii/login', { username: name, password: PASSWORD });
  expect(r.code).toBe('TWO_STEP_SETUP_REQUIRED');
  return r.details.setup_token as string;
}
const start = (token: string) => post('/v1/ghii/login/two-step/start', { setup_token: token });
const finish = (token: string, secret: string) => post('/v1/ghii/login/two-step/finish', { setup_token: token, code: codeOf(secret) });

/** An account with a code app, and the ticket cookie its emailed link gave. */
async function linkTicket(name: string): Promise<{ cookie: string; secret: string }> {
  const t = await setupTotp(name, totpConfigOf(config));
  await person(name, { totpSecret: t.encryptedSecret, totpBackupCodes: t.hashedBackupCodes, totpEnabled: true });
  const link = await issueLoginLink(storage as never, config, await record(name), `${name}@example.test`, LOGIN_LINK_TTL_MS);
  const opened = await post('/v1/ghii/magic-link/open', { token: new URL(link).searchParams.get('token') });
  expect(opened.location).toContain('auth_step=second_factor');
  return { cookie: opened.cookies.find(c => c.startsWith('aimeat_link_2fa='))!.split(';')[0], secret: t.secret };
}
const second = (cookie: string, secret: string) => post('/v1/ghii/magic-link/second-factor', { totp_code: codeOf(secret) }, cookie);

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, totpEnabled: true, encryptionKey: '11'.repeat(32), twoStepRequired: 'everyone', passwordSignIn: 'on', emailConfirmationRequired: false };
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  initSessionAuth(storage as never, config);
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  const router = Router();
  registerRegisterLoginRoutes(router, config, storage as never, undefined, undefined, noLimit);
  registerLoginLinkOpenRoute(router, config, storage as never);
  registerLoginTwoStepRoutes(router, config, storage as never);
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  config.rlSignIn = 1000;
  await person('operator');
}, 60_000);
afterAll(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('the setup token of a required two-step enrolment', () => {
  it('ends when the password is replaced before start', async () => {
    await person('alice');
    const token = await setupToken('alice');
    await storage.updateGHII(`alice@${NODE_ID}`, { passwordHash: await hashPassword('Another-Pw-2') });
    const r = await start(token);
    expect([r.status, r.code]).toEqual([401, 'SETUP_TOKEN_EXPIRED']);
  });

  it('ends when the password is replaced between start and finish: no factor is armed, no session opens', async () => {
    await person('bob');
    const token = await setupToken('bob');
    const secret = (await start(token)).data.secret as string;
    await storage.updateGHII(`bob@${NODE_ID}`, { passwordHash: await hashPassword('Another-Pw-2') });
    const r = await finish(token, secret);
    expect([r.status, r.code]).toEqual([401, 'SETUP_TOKEN_EXPIRED']);
    expect(session(r)).toBe(false);
    expect((await record('bob')).totpEnabled).toBeFalsy();
  });

  it('spent while start was working, it does not come back', async () => {
    await person('carol');
    const { token } = await issueSetupToken(storage as never, await record('carol'));
    const ticket = (await readSetupTicket(storage as never, token))!;
    // The row is read, then spent by another request, before this one deletes it.
    const slow = new Proxy(storage, {
      get: (t, prop): unknown => {
        if (prop === 'getVerificationNonce') {
          return async (key: string) => { const row = await t.getVerificationNonce(key); await spendSetupTicket(storage as never, ticket); return row; };
        }
        const member: unknown = Reflect.get(t, prop);
        return typeof member === 'function' ? member.bind(t) : member;
      },
    });
    await storePendingSecret(slow as never, ticket, 'sealed');
    expect(await readSetupTicket(storage as never, token)).toBeNull();
  });

  it('an account whose home is another node is refused at start and at the password, and its token ends', async () => {
    await person('dave');
    const token = await setupToken('dave');
    await storage.updateOwner('dave', { managedBy: HOME });
    const r = await start(token);
    expect([r.status, r.code, r.details?.home_node]).toEqual([403, 'SIGN_IN_AT_HOME', 'home.example']);
    expect((await start(token)).code).toBe('SETUP_TOKEN_EXPIRED');
    const again = await post('/v1/ghii/login', { username: 'dave', password: PASSWORD });
    expect([again.status, again.code, again.details?.home_node]).toEqual([403, 'SIGN_IN_AT_HOME', 'home.example']);
  });

  it('use kept: other fields change and the enrolment still finishes', async () => {
    await person('erin');
    const token = await setupToken('erin');
    await storage.updateGHII(`erin@${NODE_ID}`, { displayName: 'Erin E', lastLoginAt: new Date().toISOString(), loginCount: 3 });
    const secret = (await start(token)).data.secret as string;
    const r = await finish(token, secret);
    expect([r.status, r.code]).toEqual([200, 'ok']);
    expect(session(r)).toBe(true);
    expect((await record('erin')).totpEnabled).toBe(true);
  });

  it('use kept: the sign-in that moved an old password hash gives a token that works', async () => {
    const salt = randomBytes(16);
    const legacy = `${salt.toString('hex')}:${scryptSync(PASSWORD, salt, 64).toString('hex')}`;
    expect(isLegacyHash(legacy)).toBe(true);
    await person('frank', { passwordHash: legacy });
    const token = await setupToken('frank');
    expect(isLegacyHash((await record('frank')).passwordHash!)).toBe(false);
    expect((await start(token)).status).toBe(200);
  });
});

describe('the second-factor ticket of an emailed link', () => {
  const changes: Array<[string, () => Promise<Record<string, unknown>>]> = [
    ['the password is replaced', async () => ({ passwordHash: await hashPassword('Another-Pw-2') })],
    ['the address is replaced', async () => ({ notificationEmail: 'new@example.test', emailHash: emailHashOf('new@example.test') })],
    ['the second factor is switched off', async () => ({ totpEnabled: false, totpSecret: null, totpBackupCodes: null })],
  ];
  it.each(changes)('ends when %s', async (what, change) => {
    const name = `link${what.length}`;
    const { cookie, secret } = await linkTicket(name);
    await storage.updateGHII(`${name}@${NODE_ID}`, await change());
    const r = await second(cookie, secret);
    expect([r.status, r.code]).toEqual([401, 'SECOND_FACTOR_EXPIRED']);
    expect(session(r)).toBe(false);
  });

  it('use kept: other fields change and the code still signs the person in', async () => {
    const { cookie, secret } = await linkTicket('linkkept');
    await storage.updateGHII(`linkkept@${NODE_ID}`, { displayName: 'Kept', loginCount: 5, verificationLevel: 1 });
    const r = await second(cookie, secret);
    expect([r.status, r.code]).toEqual([200, 'ok']);
    expect(session(r)).toBe(true);
  });
});
