/**
 * @file test/unit/register-taken-address.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description F-fb2e87eb74 and F-a06623db56, through the real GHII router on in-memory SQLite with a
 *   mail service that records what it sends. Registration (POST /v1/ghii and POST
 *   /v1/ghii/register-web) with an address another account proved answers as a fresh registration
 *   does and mails the address holder a sign-in link; it answered 409 EMAIL_TAKEN, which told anyone
 *   whether the address has an account. The account keeps the typed address unconfirmed, as it keeps a
 *   free one, so its own profile does not tell either, and the address step of the sign-in
 *   (POST /v1/ghii/login/attach-email) answers the same way (security review, item 37.4). Use kept: a
 *   fresh address registers and its code confirms it; the holder's link signs the holder in; the
 *   registration limit still refuses the same way; the holder's mails stop at the sign-in link limit.
 * @usage cd aimeat && pnpm exec vitest run test/unit/register-taken-address.test.ts
 * @version-history
 *   2026-12-24 — The account keeps the typed address unconfirmed, so its own profile reads as one with
 *     a free address; attach-email with a taken address answers as with a free one; the holder's
 *     sign-in link and password reset stay the holder's (item 37.4; Jouni, 2026-12-24).
 *   2026-12-15 — Initial (F-fb2e87eb74, F-a06623db56).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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

const NODE_ID = 'aimeat-register-taken';
const PASSWORD = 'Str0ng-Register-Pw';
let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let client = 0;

type Mail = { to: string; kind: 'code' | 'html' | 'link'; text: string };
const mails: Mail[] = [];
const mailer = {
  enabled: true,
  sendVerificationCode: async (to: string, code: string) => { mails.push({ to, kind: 'code', text: code }); return true; },
  sendRaw: async (to: string, _subject: string, _html: string, text: string) => { mails.push({ to, kind: 'html', text }); return true; },
  sendMagicLink: async (to: string, url: string) => { mails.push({ to, kind: 'link', text: url }); return true; },
  sendNotification: async () => true,
} as unknown as EmailService;

/** A request from its own client address, unless `from` names one. */
const call = async (method: string, path: string, body?: unknown, from?: string) => {
  client += 1;
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': from ?? `198.51.100.${client % 250}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  let answer: { ok: boolean; data?: Record<string, unknown>; error?: { code: string } };
  try { answer = JSON.parse(text); } catch { throw new Error(`${method} ${path} answered ${r.status} without JSON: ${text.slice(0, 600)}`); }
  return { status: r.status, body: answer };
};

let seq = 0;
const name = (prefix: string) => `${prefix}${++seq}`;
const registerApi = (username: string, email: string, from?: string) =>
  call('POST', '/v1/ghii', { username, display_name: username, password: PASSWORD, email }, from);
const registerWeb = (username: string, email: string) =>
  call('POST', '/v1/ghii/register-web', { username, display_name: username, email });

/** What the account's own profile says, with the values that are its own name or moment left out. */
async function ownView(username: string): Promise<Record<string, unknown>> {
  const login = await call('POST', '/v1/ghii/login', { username, password: PASSWORD });
  expect(login.status, JSON.stringify(login.body.error)).toBe(200);
  client += 1;
  const r = await fetch(`${base}/v1/ghii/me`, { headers: { Authorization: `Bearer ${login.body.data?.token as string}`, 'X-Forwarded-For': `198.51.100.${client % 250}` } });
  expect(r.status).toBe(200);
  return ((await r.json()) as { data: Record<string, unknown> }).data;
}

/** The keys of an answer's data and of its nested objects, so two answers can be compared by shape. */
function shape(data: Record<string, unknown> | undefined): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(data ?? {})) {
    out.push(k);
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const kk of Object.keys(v)) out.push(`${k}.${kk}`);
  }
  return out.sort();
}

async function holder(username: string): Promise<string> {
  const email = `${username}@example.test`;
  const { ghii } = await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username, displayName: username, verifiedEmail: email });
  await storage.updateGHII(ghii.ghii, { notificationEmail: email, magicLinkEnabled: true });
  return email;
}

beforeAll(async () => {
  const kp = await generateKeyPair();
  await initNodeKeys(kp.publicKey, kp.privateKey);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE_ID, registrationMode: 'open', emailConfirmationRequired: false, registrationRateLimitMax: 1000 } as AimeatConfig;
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(ghiiRouter(config, storage as never, mailer));
  app.use((err: Error, _q: express.Request, res: express.Response, _n: express.NextFunction) => {
    res.status(500).json({ ok: false, error: { code: 'INTERNAL', message: String(err?.stack ?? err) } });
  });
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  config.baseUrl = base;
  // The first account becomes the operator; made here so the accounts below are ordinary.
  await provisionOwner(storage as never, config, { via: 'direct', fromLoopback: true, username: 'takenop', displayName: 'takenop', verifiedEmail: 'takenop@example.test' });
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('registration does not tell whether an address has an account (F-fb2e87eb74, F-a06623db56)', () => {
  it('POST /v1/ghii answers a taken address as it answers a fresh one, and keeps it unconfirmed as a fresh one', async () => {
    const taken = await holder(name('apiholder'));
    const fresh = await registerApi(name('apifresh'), `${name('fresh')}@example.test`);
    expect(fresh.status).toBe(201);

    mails.length = 0;
    const newName = name('apidup');
    const reg = await registerApi(newName, taken.toUpperCase());
    expect(reg.status).toBe(201);
    expect(shape(reg.body.data)).toEqual(shape(fresh.body.data));
    expect(typeof reg.body.data?.verification_id).toBe('string');
    expect(reg.body.data?.email_sent).toBe(fresh.body.data?.email_sent);

    // The new account exists, with the typed address unconfirmed and not bound to it. It asserted a
    // null address until 2026-12-24, which the account's own profile showed (item 37.4).
    const made = await storage.getGHII(`${newName}@${NODE_ID}`);
    expect(made).toBeTruthy();
    expect(made?.notificationEmail).toBe(taken);
    expect(made?.emailHash ?? null).toBeNull();
    expect(made?.emailVerifiedAt ?? null).toBeNull();
    // No code went to the address; the holder got the notice with a sign-in link.
    expect(mails.filter(m => m.kind === 'code')).toHaveLength(0);
    const notice = mails.find(m => m.to === taken && m.kind === 'html');
    expect(notice?.text).toMatch(/\/v1\/ghii\/magic-link\/open\?token=[0-9a-f]{64}/);
  });

  it('POST /v1/ghii/register-web answers a taken address as it answers a fresh one, and keeps it unconfirmed as a fresh one', async () => {
    const taken = await holder(name('webholder'));
    const fresh = await registerWeb(name('webfresh'), `${name('fresh')}@example.test`);
    expect(fresh.status).toBe(201);

    mails.length = 0;
    const newName = name('webdup');
    const reg = await registerWeb(newName, taken);
    expect(reg.status).toBe(201);
    expect(shape(reg.body.data)).toEqual(shape(fresh.body.data));
    expect(typeof reg.body.data?.verification_id).toBe('string');
    const made = await storage.getGHII(`${newName}@${NODE_ID}`);
    // It asserted a null address until 2026-12-24 (item 37.4).
    expect(made?.notificationEmail).toBe(taken);
    expect(made?.emailHash ?? null).toBeNull();
    expect(made?.emailVerifiedAt ?? null).toBeNull();
    expect(mails.filter(m => m.kind === 'code')).toHaveLength(0);
    expect(mails.find(m => m.to === taken && m.kind === 'html')?.text).toMatch(/magic-link\/open\?token=/);
  });

  it('the new account\'s own profile says the same of a taken address as of a free one (item 37.4)', async () => {
    const taken = await holder(name('viewholder'));
    const free = `${name('fresh')}@example.test`;
    const [withTaken, withFree] = [name('viewdup'), name('viewfresh')];
    expect((await registerApi(withTaken, taken)).status).toBe(201);
    expect((await registerApi(withFree, free)).status).toBe(201);
    const a = await ownView(withTaken);
    const b = await ownView(withFree);
    expect(a.notification_email).toBe(taken);
    expect(b.notification_email).toBe(free);
    expect(a.verification_level).toBe(b.verification_level);
    expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
    // Every plain answer about the account is the same, apart from its own names and moments.
    const plain = (v: Record<string, unknown>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x === null || typeof x === 'boolean' || typeof x === 'number'));
    expect(plain(a)).toEqual(plain(b));
  });

  it('attach-email answers a taken address as it answers a free one, and only the holder is mailed (item 37.4)', async () => {
    const holderName = name('attholder');
    const taken = await holder(holderName);
    const [withTaken, withFree] = [name('attdup'), name('attfresh')];
    expect((await call('POST', '/v1/ghii', { username: withTaken, display_name: withTaken, password: PASSWORD })).status).toBe(201);
    expect((await call('POST', '/v1/ghii', { username: withFree, display_name: withFree, password: PASSWORD })).status).toBe(201);

    mails.length = 0;
    const attach = (username: string, email: string) => call('POST', '/v1/ghii/login/attach-email', { username, password: PASSWORD, email });
    const free = await attach(withFree, `${name('fresh')}@example.test`);
    expect(free.status).toBe(200);
    expect(mails.filter(m => m.kind === 'code')).toHaveLength(1);
    mails.length = 0;
    const got = await attach(withTaken, taken.toUpperCase());
    expect(got.status, JSON.stringify(got.body.error)).toBe(200);
    expect(shape(got.body.data)).toEqual(shape(free.body.data));
    expect(got.body.data?.email_sent).toBe(free.body.data?.email_sent);
    expect(got.body.data?.message).toBe(free.body.data?.message);

    // No code went out, so nothing can confirm it; a guess is refused as for a free address.
    expect(mails.filter(m => m.kind === 'code')).toHaveLength(0);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(taken);
    const guess = await call('POST', '/v1/ghii/verify-email', { verification_id: got.body.data?.verification_id, code: '123456' });
    const freeGuess = await call('POST', '/v1/ghii/verify-email', { verification_id: free.body.data?.verification_id, code: '000000' });
    expect([guess.status, guess.body.error?.code]).toEqual([freeGuess.status, freeGuess.body.error?.code]);
    const made = await storage.getGHII(`${withTaken}@${NODE_ID}`);
    expect(made?.emailHash ?? null).toBeNull();
    expect(made?.verificationLevel).toBe(0);
    expect((await storage.getGHII(`${holderName}@${NODE_ID}`))?.emailVerifiedAt).toBeTruthy();
  });

  it('a sign-in link and a password reset asked with the address stay the holder\'s (item 37.4)', async () => {
    const holderName = name('keepholder');
    const taken = await holder(holderName);
    const dup = name('keepdup');
    expect((await registerApi(dup, taken)).status).toBe(201);

    mails.length = 0;
    expect((await call('POST', '/v1/ghii/magic-link', { email: taken })).status).toBe(200);
    await vi.waitFor(() => expect(mails.filter(m => m.to === taken).length).toBeGreaterThan(0));
    const url = /https?:\/\/\S+magic-link\/open\?token=[0-9a-f]+/.exec(mails.find(m => m.to === taken)!.text)?.[0];
    const opened = await call('GET', `/v1/ghii/magic-link/verify?token=${new URL(url!).searchParams.get('token')}`);
    expect(opened.body.data?.ghii).toBe(`${holderName}@${NODE_ID}`);

    // Asked with the new account's name, no link is mailed: it has proved no address.
    mails.length = 0;
    const byName = await call('POST', '/v1/ghii/magic-link', { username: dup });
    const byUnknown = await call('POST', '/v1/ghii/magic-link', { username: name('nobody') });
    expect([byName.status, byName.body.error?.code]).toEqual([byUnknown.status, byUnknown.body.error?.code]);
    // Nor a reset code, for the account that typed the address without proving it.
    expect((await call('POST', '/v1/ghii/password/reset-request', { username: dup })).status).toBe(200);
    await new Promise(r => setTimeout(r, 200));
    expect(mails).toHaveLength(0);
  });

  it('a code given for the taken address is refused as a wrong code is, and binds nothing', async () => {
    const taken = await holder(name('codeholder'));
    const newName = name('codedup');
    const reg = await registerApi(newName, taken);
    const freshReg = await registerApi(name('codefresh'), `${name('fresh')}@example.test`);
    const guess = await call('POST', '/v1/ghii/verify-email', { verification_id: reg.body.data?.verification_id, code: '123456' });
    const freshGuess = await call('POST', '/v1/ghii/verify-email', { verification_id: freshReg.body.data?.verification_id, code: '000000' });
    expect(guess.status).toBe(freshGuess.status);
    expect(guess.body.error?.code).toBe('INVALID_CODE');
    expect(freshGuess.body.error?.code).toBe('INVALID_CODE');
    expect((await storage.getGHII(`${newName}@${NODE_ID}`))?.emailHash ?? null).toBeNull();
  });
});

describe('what registration keeps (use kept)', () => {
  it('a fresh address registers, gets its code, and the code confirms it', async () => {
    const email = `${name('own')}@example.test`;
    const newName = name('ownreg');
    mails.length = 0;
    const reg = await registerApi(newName, email);
    expect(reg.status).toBe(201);
    const code = mails.find(m => m.to === email && m.kind === 'code')?.text;
    expect(code).toMatch(/^\d{6}$/);
    const ok = await call('POST', '/v1/ghii/verify-email', { verification_id: reg.body.data?.verification_id, code });
    expect(ok.status, JSON.stringify(ok.body.error)).toBe(200);
    expect((await storage.getGHII(`${newName}@${NODE_ID}`))?.emailVerifiedAt).toBeTruthy();
  });

  it('the sign-in link in the holder\'s mail signs the holder in', async () => {
    const holderName = name('linkholder');
    const taken = await holder(holderName);
    mails.length = 0;
    await registerApi(name('linkdup'), taken);
    const url = /https?:\/\/\S+magic-link\/open\?token=[0-9a-f]+/.exec(mails.find(m => m.to === taken)?.text ?? '')?.[0];
    expect(url).toBeTruthy();
    const token = new URL(url!).searchParams.get('token');
    const opened = await call('GET', `/v1/ghii/magic-link/verify?token=${token}`);
    expect(opened.status).toBe(200);
    expect(opened.body.data?.ghii).toBe(`${holderName}@${NODE_ID}`);
  });

  it('the registration limit refuses a taken address as it refuses a fresh one', async () => {
    const taken = await holder(name('limitholder'));
    config.registrationRateLimitMax = 2;
    try {
      const from = '192.0.2.77';
      expect((await registerApi(name('lim'), `${name('fresh')}@example.test`, from)).status).toBe(201);
      expect((await registerApi(name('lim'), taken, from)).status).toBe(201);
      const overTaken = await registerApi(name('lim'), taken, from);
      const overFresh = await registerApi(name('lim'), `${name('fresh')}@example.test`, from);
      expect(overTaken.status).toBe(429);
      expect(overFresh.status).toBe(429);
    } finally {
      config.registrationRateLimitMax = 1000;
    }
  });

  it('the holder gets at most the sign-in link limit of notices an hour, and the answer stays the same', async () => {
    const taken = await holder(name('floodholder'));
    mails.length = 0;
    for (let i = 0; i < 12; i++) expect((await registerApi(name('flood'), taken)).status).toBe(201);
    expect(mails.filter(m => m.to === taken)).toHaveLength(10);
  });
});
