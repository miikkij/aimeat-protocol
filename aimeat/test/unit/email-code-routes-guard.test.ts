/**
 * @file test/unit/email-code-routes-guard.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes that take an emailed code or mail one to an account, driven through the real
 *   routes on in-memory SQLite with a mail service that records what it sends. Each request names its
 *   own client address, so the per-address limiters do not decide what is measured.
 *   - F-497afad884, F-44abedb2b6: twelve overlapping wrong guesses at POST /v1/ghii/email/confirm and at
 *     POST /v1/ghii/verify-email; at most five are compared, and the right code is then refused.
 *     Coherence N2: /email/confirm has a limiter of its own.
 *   - Coherence C3: a deactivated account is mailed no reset code and no username, its password is not
 *     reset (403 ACCOUNT_DISABLED after the right code, nothing changed), and attach-email answers 403
 *     ACCOUNT_DISABLED and writes no address.
 *   - Coherence C2: an address proven at /email/confirm turns sign-in links on; an account that signs in
 *     through an identity provider is left as it was.
 *   - F-41c0b50763, F-8e53b7f33a: one address gets at most five reset mails and five username reminders
 *     an hour, whoever asks; attach-email takes at most five codes an hour from one account.
 *   - F-bc4892b134: the reset request answers after the same even wait (utils/even-answer.ts, recorded
 *     by a wrapper, not timed) for an account with an address and for a name nobody has, while the
 *     mail server has not answered.
 *   - The uses that stay: the right code after a wrong one confirms an address; a reset with the right
 *     code sets the password; a live account gets its reset code and its username.
 * @usage cd aimeat && pnpm exec vitest run test/unit/email-code-routes-guard.test.ts
 * @version-history
 *   2026-12-15 — The even-answer test records each evenAnswer call and holds the mail, instead of
 *     comparing elapsed milliseconds (check:unit-clock-bounds).
 *   2026-12-15 — Initial (F-497afad884, F-44abedb2b6, F-41c0b50763, F-8e53b7f33a, F-bc4892b134; coherence C2, C3, N2).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express, { type RequestHandler } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { EmailService } from '../../src/services/email.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { hashPassword, verifyPassword } from '../../src/services/sign-in/password.js';
import { registerRecoveryRoutes } from '../../src/routes/ghii/recovery.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';
import { registerAttachEmailRoute } from '../../src/routes/ghii/attach-email.js';

const NODE_ID = 'aimeat-email-code-guard';
const PASSWORD = 'Email-Code-Guard-Pw1';
const hashOf = (s: string) => createHash('sha256').update(s.toLowerCase().trim()).digest('hex');

interface Mail { to: string; kind: 'code' | 'reset' | 'username'; code?: string }
let mails: Mail[] = [];
/** While set, every mail send waits for it: a mail server that has not answered yet. */
let mailGate: Promise<void> | null = null;
const slow = async () => { if (mailGate) await mailGate; };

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
  sendVerificationCode: async (to: string, code: string) => { await slow(); mails.push({ to, kind: 'code', code }); return true; },
  sendRaw: async (to: string, _s: string, _h: string, text: string) => {
    await slow(); mails.push({ to, kind: 'reset', code: /\b(\d{6})\b/.exec(text)?.[1] }); return true;
  },
  sendNotification: async (to: string) => { await slow(); mails.push({ to, kind: 'username' }); return true; },
} as unknown as EmailService;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let client = 0;

/** An account holder in person, as the session middleware would have resolved it (x-test-owner). */
const signedIn: RequestHandler = (req, _res, next) => {
  const who = req.headers['x-test-owner'];
  if (typeof who === 'string' && who) {
    (req as unknown as { auth: unknown }).auth = { sub: who, owner: who, roles: ['owner'], scopes: [], sessionId: `s-${who}` };
  }
  next();
};

const post = async (path: string, body: unknown, owner?: string, sameClient = false) => {
  if (!sameClient) client += 1;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.${Math.floor(client / 250) % 250}.${client % 250}` };
  if (owner) headers['x-test-owner'] = owner;
  const r = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
};

/** An account: the owner row and the profile, with a proven address unless `level` is 0. */
async function person(name: string, opts: { email?: string; level?: number; idp?: boolean } = {}): Promise<string> {
  const now = new Date().toISOString();
  const email = opts.email ?? `${name}@example.test`;
  const level = opts.level ?? 1;
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
  await storage.createGHII({
    username: name, nodeId: NODE_ID, ghii: `${name}@${NODE_ID}`, displayName: name, ownerName: name,
    verificationLevel: level, totpEnabled: false, morselBalance: 0, loginCount: 0,
    passwordHash: await hashPassword(PASSWORD), notificationEmail: email,
    ...(level >= 1 ? { emailVerifiedAt: now, emailHash: hashOf(email), magicLinkEnabled: true } : {}),
    ...(opts.idp ? { externalIdentities: { google: `sub-${name}` }, magicLinkEnabled: false } : {}),
    createdAt: now, updatedAt: now,
  } as never);
  return email;
}

/** A pending code row of `purpose` for `name`, with the code `code`. */
async function codeRow(id: string, name: string, email: string, purpose: 'registration' | 'email_verification', code: string): Promise<void> {
  const now = Date.now();
  await storage.createEmailVerification({
    id, ownerName: name, emailHash: hashOf(email), code: createHash('sha256').update(code).digest('hex'), purpose,
    status: 'pending', attempts: 0, expiresAt: new Date(now + 10 * 60_000).toISOString(), createdAt: new Date(now).toISOString(), verifiedAt: null,
  });
}

/**
 * The store the routes use: the real one, except that a code row's read waits 40 ms while `slowReads`
 * is on, as a PostgreSQL round trip does, so requests sent together all read the row before any writes.
 */
let slowReads = false;
const routeStore = (real: Storage): Storage => new Proxy(real, {
  get(target, prop, receiver) {
    const v = Reflect.get(target, prop, receiver);
    if (prop === 'getEmailVerification' || prop === 'getActiveEmailVerification') {
      return async (...args: unknown[]) => {
        const out = await (v as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        if (slowReads) await new Promise(r => setTimeout(r, 40));
        return out;
      };
    }
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

const disable = (name: string) => storage.updateOwner(name, { disabledAt: new Date().toISOString() } as never);

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', signInLockout: 'off' } as AimeatConfig;
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(signedIn);
  const router = express.Router();
  const routes = routeStore(storage);
  registerRecoveryRoutes(router, config, routes, mailer);
  registerWebVerifyRoutes(router, config, routes, mailer, undefined, (_q, _s, next) => next());
  registerAttachEmailRoute(router, config, routes, mailer);
  app.use(router);
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // The first account would be the operator; made here so the accounts below are ordinary ones.
  await person('guardop');
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); });
beforeEach(() => { mails = []; mailGate = null; slowReads = false; });

describe('an emailed code is counted before it is compared (F-497afad884, F-44abedb2b6)', () => {
  it('/email/confirm: twelve overlapping wrong guesses, at most five compared, then the right code is refused', async () => {
    const email = await person('confirmrace');
    await codeRow('confirm-race', 'confirmrace', email, 'email_verification', '424242');
    slowReads = true;
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      post('/v1/ghii/email/confirm', { verification_id: 'confirm-race', code: String(100000 + i) }, 'confirmrace')));
    expect(answers.filter(a => a.body.error?.code === 'INVALID_CODE').length).toBeLessThanOrEqual(5);
    const right = await post('/v1/ghii/email/confirm', { verification_id: 'confirm-race', code: '424242' }, 'confirmrace');
    expect(right.body.error?.code).toBe('TOO_MANY_ATTEMPTS');
  });

  it('/verify-email: twelve overlapping wrong guesses, at most five compared, then the right code is refused', async () => {
    const email = await person('verifyrace', { level: 0 });
    await codeRow('verify-race', 'verifyrace', email, 'registration', '434343');
    slowReads = true;
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      post('/v1/ghii/verify-email', { verification_id: 'verify-race', code: String(200000 + i) })));
    expect(answers.filter(a => a.body.error?.code === 'INVALID_CODE').length).toBeLessThanOrEqual(5);
    const right = await post('/v1/ghii/verify-email', { verification_id: 'verify-race', code: '434343' });
    expect(right.body.error?.code).toBe('TOO_MANY_ATTEMPTS');
    expect((await storage.getGHII(`verifyrace@${NODE_ID}`))?.verificationLevel).toBe(0);
  });

  it('use: the right code after a wrong one confirms the address, at both routes', async () => {
    const email = await person('confirmok');
    await codeRow('confirm-ok', 'confirmok', email, 'email_verification', '515151');
    expect((await post('/v1/ghii/email/confirm', { verification_id: 'confirm-ok', code: '000001' }, 'confirmok')).body.error?.code).toBe('INVALID_CODE');
    expect((await post('/v1/ghii/email/confirm', { verification_id: 'confirm-ok', code: '515151' }, 'confirmok')).status).toBe(200);

    const reg = await person('verifyok', { level: 0 });
    await codeRow('verify-ok', 'verifyok', reg, 'registration', '525252');
    expect((await post('/v1/ghii/verify-email', { verification_id: 'verify-ok', code: '000002' })).body.error?.code).toBe('INVALID_CODE');
    const ok = await post('/v1/ghii/verify-email', { verification_id: 'verify-ok', code: '525252' });
    expect(ok.status).toBe(200);
    expect((await storage.getGHII(`verifyok@${NODE_ID}`))?.emailHash).toBe(hashOf(reg));
  });

  it('/email/confirm has a limiter of its own (N2)', async () => {
    const email = await person('confirmlimit');
    const statuses: number[] = [];
    for (let i = 0; i < config.loginRateLimitMax + 2; i++) {
      await codeRow(`confirm-limit-${i}`, 'confirmlimit', email, 'email_verification', '616161');
      statuses.push((await post('/v1/ghii/email/confirm', { verification_id: `confirm-limit-${i}`, code: '000003' }, 'confirmlimit')).status);
    }
    expect(statuses).toContain(429);
  });
});

describe('a deactivated account (coherence C3)', () => {
  it('is mailed no reset code and no username', async () => {
    const email = await person('offmail');
    await disable('offmail');
    const ask = await post('/v1/ghii/password/reset-request', { username: 'offmail' });
    const recover = await post('/v1/ghii/account/recover', { email });
    expect(ask.status).toBe(200);
    expect(recover.status).toBe(200);
    expect(mails.filter(m => m.to === email)).toHaveLength(0);
  });

  it('gets no new password from a reset code it already holds, and nothing changes', async () => {
    const email = await person('offreset');
    expect((await post('/v1/ghii/password/reset-request', { username: 'offreset' })).status).toBe(200);
    const code = mails.find(m => m.to === email && m.kind === 'reset')?.code;
    expect(code).toMatch(/^\d{6}$/);
    await disable('offreset');
    const reset = await post('/v1/ghii/password/reset', { username: 'offreset', code, newPassword: 'Another-Str0ng-Pw' });
    expect(reset.status).toBe(403);
    expect(reset.body.error?.code).toBe('ACCOUNT_DISABLED');
    const after = await storage.getGHII(`offreset@${NODE_ID}`);
    expect(await verifyPassword(PASSWORD, after!.passwordHash!)).toBe(true);
  });

  it('attach-email answers ACCOUNT_DISABLED and writes no address', async () => {
    await person('offattach', { level: 0, email: 'offattach-old@example.test' });
    await disable('offattach');
    const r = await post('/v1/ghii/login/attach-email', { username: 'offattach', password: PASSWORD, email: 'offattach-new@example.test' });
    expect(r.status).toBe(403);
    expect(r.body.error?.code).toBe('ACCOUNT_DISABLED');
    expect((await storage.getGHII(`offattach@${NODE_ID}`))?.notificationEmail).toBe('offattach-old@example.test');
    expect(mails).toHaveLength(0);
  });

  it('use: a live account gets its reset code, resets, and gets its username', async () => {
    const email = await person('livereset');
    await post('/v1/ghii/password/reset-request', { username: 'livereset' });
    const code = mails.find(m => m.to === email && m.kind === 'reset')?.code;
    expect((await post('/v1/ghii/password/reset', { username: 'livereset', code, newPassword: 'Another-Str0ng-Pw' })).status).toBe(200);
    expect(await verifyPassword('Another-Str0ng-Pw', (await storage.getGHII(`livereset@${NODE_ID}`))!.passwordHash!)).toBe(true);
    await post('/v1/ghii/account/recover', { email });
    expect(mails.filter(m => m.to === email && m.kind === 'username')).toHaveLength(1);
  });
});

describe('a proven address turns sign-in links on (coherence C2)', () => {
  async function changeAddress(name: string, to: string): Promise<void> {
    const ask = await post('/v1/ghii/email/verify', { email: to }, name);
    expect(ask.status).toBe(200);
    expect((await storage.getGHII(`${name}@${NODE_ID}`))?.magicLinkEnabled).toBeFalsy();
    const code = mails.find(m => m.to === to && m.kind === 'code')?.code;
    const done = await post('/v1/ghii/email/confirm', { verification_id: ask.body.data?.verification_id, code }, name);
    expect(done.status).toBe(200);
  }

  it('a person who changed their address has sign-in links again', async () => {
    await person('mover');
    await changeAddress('mover', 'mover-new@example.test');
    const after = await storage.getGHII(`mover@${NODE_ID}`);
    expect(after?.emailHash).toBe(hashOf('mover-new@example.test'));
    expect(after?.magicLinkEnabled).toBe(true);
  });

  it('an account that signs in through an identity provider is left without links', async () => {
    await person('idpmover', { idp: true });
    await changeAddress('idpmover', 'idpmover-new@example.test');
    expect((await storage.getGHII(`idpmover@${NODE_ID}`))?.magicLinkEnabled).toBeFalsy();
  });
});

describe('sign-in mail per recipient (F-41c0b50763, F-8e53b7f33a)', () => {
  it('one address gets at most five reset mails an hour, however many addresses ask', async () => {
    const email = await person('floodreset');
    for (let i = 0; i < 8; i++) expect((await post('/v1/ghii/password/reset-request', { username: 'floodreset' })).status).toBe(200);
    const resets = mails.filter(m => m.to === email && m.kind === 'reset');
    expect(resets).toHaveLength(5);
    // The code mailed last still works.
    const code = resets[resets.length - 1].code;
    expect((await post('/v1/ghii/password/reset', { username: 'floodreset', code, newPassword: 'Flood-Str0ng-Pw' })).status).toBe(200);
  });

  it('one address gets at most five username reminders an hour', async () => {
    const email = await person('floodname');
    for (let i = 0; i < 8; i++) expect((await post('/v1/ghii/account/recover', { email })).status).toBe(200);
    expect(mails.filter(m => m.to === email && m.kind === 'username')).toHaveLength(5);
  });

  it('attach-email takes at most five codes an hour from one account, before anything is written', async () => {
    await person('floodattach', { level: 0, email: 'floodattach@example.test' });
    const answers = [];
    for (let i = 0; i < 6; i++) {
      answers.push(await post('/v1/ghii/login/attach-email', { username: 'floodattach', password: PASSWORD, email: `target${i}@example.test` }));
    }
    expect(answers.slice(0, 5).every(a => a.status === 200)).toBe(true);
    expect(answers[5].status).toBe(429);
    expect(answers[5].body.error?.code).toBe('RATE_LIMITED');
    expect(mails.filter(m => m.kind === 'code')).toHaveLength(5);
    expect((await storage.getGHII(`floodattach@${NODE_ID}`))?.notificationEmail).toBe('target4@example.test');
  });
});

describe('the reset request answers after the same time either way (F-bc4892b134)', () => {
  it('an account with an address and a name nobody has answer alike while the mail is slow', async () => {
    const email = await person('timed');
    let release!: () => void;
    mailGate = new Promise<void>(r => { release = r; });
    const ask = async (username: string) => {
      const before = evenCalls.length;
      const r = await post('/v1/ghii/password/reset-request', { username });
      expect(r.status).toBe(200);
      return evenCalls.slice(before);
    };
    // The mail is held until both have answered: a route that waits for the mail never answers here.
    const existing = await ask('timed');
    const nobody = await ask('nobody-has-this-name');
    // Each answer came after one even wait of the same length, which had ended when it answered.
    for (const calls of [existing, nobody]) {
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ what: 'password reset request', done: true });
    }
    expect(existing[0].ms).toBe(nobody[0].ms);
    expect(mails.filter(m => m.to === email && m.kind === 'reset')).toHaveLength(0);
    // The code still goes out, after the answer.
    release();
    await vi.waitFor(() => expect(mails.filter(m => m.to === email && m.kind === 'reset')).toHaveLength(1));
  });
});
