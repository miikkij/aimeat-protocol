/**
 * @file test/unit/magic-link-verify-guard.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /v1/ghii/magic-link/verify, the program endpoint of an emailed sign-in link, which
 *   hands out an agent token and the app agent's private key. Driven through the real routes on
 *   in-memory SQLite, with the node's default sign-in lock (auth.sign_in_lockout off).
 *   - F-d09e526393: a code sent with a link counts against that link. Five codes, then the link ends
 *     (429 TOO_MANY_ATTEMPTS) and the right code with it is refused; before, every wrong code left the
 *     link usable for its fifteen minutes, so a mailbox holder could guess the TOTP code. The endpoint
 *     has the sign-in limiter per network address (rate_limits.sign_in).
 *   - Coherence C4: with two-step sign-in required, an account without TOTP gets 403
 *     TWO_STEP_SETUP_REQUIRED and no key; the link stays unspent for the browser enrolment. POST
 *     /v1/ghii/verify-email proves such an account's address and answers two_step_setup_required with
 *     no key; the password sign-in after it (the SDK's registration flow) goes to the enrolment.
 *   - The uses that stay: the right code after four wrong ones gives the key; an account without TOTP
 *     that the policy does not cover gets the key from the link alone; a covered account with TOTP gives
 *     its code and gets the key.
 * @usage cd aimeat && pnpm exec vitest run test/unit/magic-link-verify-guard.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-d09e526393, coherence C4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express, { Router, type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOTP, Secret } from 'otpauth';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { issueLoginLink, checkLoginLink, LOGIN_LINK_TTL_MS } from '../../src/services/sign-in-mail/login-link.js';
import { setupTotp, totpConfigOf } from '../../src/services/sign-in/totp.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';
import { registerRegisterLoginRoutes } from '../../src/routes/ghii/register-login.js';
import { hashPassword } from '../../src/services/sign-in/password.js';
import { createHash } from 'node:crypto';

const NODE_ID = 'aimeat-link-verify-guard';
const PASSWORD = 'Link-Verify-Guard-Pw1';

const codeOf = (base32: string, offsetPeriods = 0) =>
  new TOTP({ secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 })
    .generate({ timestamp: Date.now() + offsetPeriods * 30_000 });

/** A six-digit code that is not the current one, nor one in the window around it. */
function wrongCode(base32: string, skip = 0): string {
  const near = new Set([-2, -1, 0, 1, 2].map(o => codeOf(base32, o)));
  let seen = 0;
  for (let n = 0; ; n++) {
    const c = String(n).padStart(6, '0');
    if (!near.has(c) && seen++ >= skip) return c;
  }
}

let storage: SqliteStorage;
let config: AimeatConfig;
let limited: AimeatConfig;
let server: http.Server;
let limitedServer: http.Server;
let base = '';
let limitedBase = '';

const noLimit: RequestHandler = (_req, _res, next) => next();

async function serve(cfg: AimeatConfig): Promise<{ server: http.Server; base: string }> {
  const app = express();
  app.use(express.json());
  const router = Router();
  registerWebVerifyRoutes(router, cfg, storage as never, undefined, undefined, noLimit);
  // The password sign-in, which the person runs after verify-email (the SDK's registration flow).
  registerRegisterLoginRoutes(router, cfg, storage as never, undefined, undefined, noLimit);
  app.use(router);
  const s = http.createServer(app);
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  return { server: s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` };
}

async function account(name: string, withTotp: boolean): Promise<{ ghii: Awaited<ReturnType<SqliteStorage['getGHII']>>; email: string; secret: string }> {
  const email = `${name}@example.test`;
  const { ghii } = await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: name, displayName: name, verifiedEmail: email });
  const updates: Record<string, unknown> = { notificationEmail: email, magicLinkEnabled: true };
  let secret = '';
  if (withTotp) {
    const t = await setupTotp(name, totpConfigOf(config));
    secret = t.secret;
    Object.assign(updates, { totpSecret: t.encryptedSecret, totpBackupCodes: t.hashedBackupCodes, totpEnabled: true });
  }
  await storage.updateGHII(ghii.ghii, updates);
  return { ghii: await storage.getGHII(ghii.ghii), email, secret };
}

async function linkToken(name: string, withTotp: boolean): Promise<{ token: string; secret: string }> {
  const { ghii, email, secret } = await account(name, withTotp);
  const url = await issueLoginLink(storage as never, config, ghii!, email, LOGIN_LINK_TTL_MS);
  return { token: new URL(url).searchParams.get('token')!, secret };
}

const verify = async (at: string, token: string, code?: string) => {
  const r = await fetch(`${at}/v1/ghii/magic-link/verify?token=${token}${code ? `&totp_code=${code}` : ''}`);
  return { status: r.status, body: await r.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
};

beforeAll(async () => {
  storage = new SqliteStorage(':memory:');
  const loaded = loadConfig().config;
  // A key, because a node without one does not set TOTP up (services/sign-in/totp.ts). The node's own lock
  // stays as it ships: auth.sign_in_lockout off.
  const common = { ...loaded, nodeId: NODE_ID, totpEnabled: true, encryptionKey: '22'.repeat(32), signInLockout: 'off' as const, twoStepRequired: 'off' as const };
  config = { ...common, rateLimits: { ...loaded.rateLimits, signIn: { windowMs: 600_000, max: 10_000 } } } as AimeatConfig;
  limited = { ...common } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  ({ server, base } = await serve(config));
  ({ server: limitedServer, base: limitedBase } = await serve(limited));
  config.baseUrl = base;
  limited.baseUrl = limitedBase;
  // The first account becomes the operator; made here so the accounts below are ordinary ones.
  await account('verifyop', false);
});

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
  await new Promise<void>(r => limitedServer.close(() => r()));
  storage.close();
});

describe('GET /v1/ghii/magic-link/verify and the second factor (F-d09e526393)', () => {
  it('five wrong codes end the link, and the right code with it is refused', async () => {
    const { token, secret } = await linkToken('guessed', true);
    for (let i = 0; i < 5; i++) {
      const wrong = await verify(base, token, wrongCode(secret, i));
      expect(wrong.status).toBe(401);
      expect(wrong.body.error?.code).toBe('INVALID_TOTP');
    }
    const sixth = await verify(base, token, wrongCode(secret, 5));
    expect(sixth.status).toBe(429);
    expect(sixth.body.error?.code).toBe('TOO_MANY_ATTEMPTS');
    const right = await verify(base, token, codeOf(secret));
    expect(right.status).not.toBe(200);
    expect(JSON.stringify(right.body)).not.toContain('agent_private_key');
    // The link is ended for the browser endpoint too.
    expect((await checkLoginLink(storage as never, config, token)).ok).toBe(false);
  });

  it('use: the right code after four wrong ones gives the agent key', async () => {
    const { token, secret } = await linkToken('typo', true);
    for (let i = 0; i < 4; i++) expect((await verify(base, token, wrongCode(secret, i))).status).toBe(401);
    const right = await verify(base, token, codeOf(secret));
    expect(right.status).toBe(200);
    expect(typeof right.body.data?.agent_private_key).toBe('string');
    expect(typeof right.body.data?.token).toBe('string');
  });

  it('use: asking without a code counts nothing, and the code then works', async () => {
    const { token, secret } = await linkToken('nocode', true);
    for (let i = 0; i < 6; i++) expect((await verify(base, token)).body.error?.code).toBe('TOTP_REQUIRED');
    expect((await verify(base, token, codeOf(secret))).status).toBe(200);
  });

  it('the endpoint has the sign-in limiter per network address', async () => {
    const answers: number[] = [];
    for (let i = 0; i < 25; i++) answers.push((await verify(limitedBase, `not-a-token-${i}`)).status);
    expect(answers.slice(0, 20).every(s => s === 401)).toBe(true);
    expect(answers.slice(20)).toContain(429);
  });
});

describe('GET /v1/ghii/magic-link/verify and required two-step sign-in (coherence C4)', () => {
  it('a covered account without TOTP gets no key, and the link stays usable', async () => {
    const { token } = await linkToken('notenrolled', false);
    config.twoStepRequired = 'everyone';
    try {
      const r = await verify(base, token);
      expect(r.status).toBe(403);
      expect(r.body.error?.code).toBe('TWO_STEP_SETUP_REQUIRED');
      expect(JSON.stringify(r.body)).not.toContain('agent_private_key');
      expect((await checkLoginLink(storage as never, config, token)).ok).toBe(true);
    } finally {
      config.twoStepRequired = 'off';
    }
  });

  it('use: a covered account with TOTP gives its code and gets the key', async () => {
    const { token, secret } = await linkToken('enrolled', true);
    config.twoStepRequired = 'everyone';
    try {
      const r = await verify(base, token, codeOf(secret));
      expect(r.status).toBe(200);
      expect(typeof r.body.data?.agent_private_key).toBe('string');
    } finally {
      config.twoStepRequired = 'off';
    }
  });

  /** A registered account with a password and an unproven address, and the registration code mailed to it. */
  async function registered(name: string, withTotp: boolean): Promise<{ verificationId: string; email: string }> {
    const email = `${name}@example.test`;
    const { ghii } = await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: name, displayName: name, passwordHash: await hashPassword(PASSWORD) });
    const updates: Record<string, unknown> = { notificationEmail: email };
    if (withTotp) {
      const t = await setupTotp(name, totpConfigOf(config));
      Object.assign(updates, { totpSecret: t.encryptedSecret, totpBackupCodes: t.hashedBackupCodes, totpEnabled: true });
    }
    await storage.updateGHII(ghii.ghii, updates);
    const now = Date.now();
    const verificationId = `reg-${name}`;
    await storage.createEmailVerification({
      id: verificationId, ownerName: name, emailHash: createHash('sha256').update(email).digest('hex'),
      code: createHash('sha256').update('474747').digest('hex'), purpose: 'registration', status: 'pending', attempts: 0,
      expiresAt: new Date(now + 15 * 60_000).toISOString(), createdAt: new Date(now).toISOString(), verifiedAt: null,
    });
    return { verificationId, email };
  }
  const verifyEmail = async (verificationId: string) => {
    const r = await fetch(`${base}/v1/ghii/verify-email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verification_id: verificationId, code: '474747' }) });
    return { status: r.status, body: await r.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } };
  };

  it('verify-email: a covered account without TOTP has its address proven and gets no key', async () => {
    const { verificationId, email } = await registered('regcovered', false);
    config.twoStepRequired = 'everyone';
    config.emailConfirmationRequired = true;
    try {
      const r = await verifyEmail(verificationId);
      expect(r.status).toBe(200);
      expect(r.body.data?.verified).toBe(true);
      expect(r.body.data?.two_step_setup_required).toBe(true);
      expect(JSON.stringify(r.body)).not.toContain('agent_private_key');
      expect(r.body.data?.token).toBeUndefined();
      const after = await storage.getGHII(`regcovered@${NODE_ID}`);
      expect(after?.emailHash).toBe(createHash('sha256').update(email).digest('hex'));
      expect(after?.verificationLevel).toBe(1);
      // Use: the SDK's next step, the password sign-in, leads to the enrolment, not to EMAIL_NOT_VERIFIED.
      const login = await fetch(`${base}/v1/ghii/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'regcovered', password: PASSWORD }) });
      const loginBody = await login.json() as { error?: { code: string; details?: Record<string, unknown> } };
      expect(login.status).toBe(403);
      expect(loginBody.error?.code).toBe('TWO_STEP_SETUP_REQUIRED');
    } finally {
      config.twoStepRequired = 'off';
      config.emailConfirmationRequired = false;
    }
  });

  it('use: verify-email gives the key as today to an uncovered account and to a covered account with TOTP', async () => {
    const uncovered = await registered('reguncovered', false);
    const plain = await verifyEmail(uncovered.verificationId);
    expect(plain.status).toBe(200);
    expect(typeof plain.body.data?.agent_private_key).toBe('string');
    const armed = await registered('regarmed', true);
    config.twoStepRequired = 'everyone';
    try {
      const r = await verifyEmail(armed.verificationId);
      expect(r.status).toBe(200);
      expect(typeof r.body.data?.agent_private_key).toBe('string');
    } finally {
      config.twoStepRequired = 'off';
    }
  });

  it('use: an account the policy does not cover gets the key from the link alone', async () => {
    const { token } = await linkToken('uncovered', false);
    const r = await verify(base, token);
    expect(r.status).toBe(200);
    expect(typeof r.body.data?.agent_private_key).toBe('string');
  });
});
