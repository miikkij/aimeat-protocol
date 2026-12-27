/**
 * @file test/unit/second-factor-spent-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A TOTP code and a backup code each sign a person in once (services/sign-in/password-check.ts
 *   checkSecondFactor, which every sign-in that asks a second factor calls), and the wrong codes after
 *   an emailed link are counted before they are compared (routes/ghii/login-link-second-factor.ts).
 *   - One TOTP code given in several requests at once passes in one of them; the others answer TOTP_REPLAY.
 *   - A code used before the last one is refused for as long as the window would still accept it.
 *   - One backup code given twice at once passes once; two different ones at once are both spent.
 *   - Backup codes that were replaced while a sign-in was in progress stay replaced.
 *   - Ten wrong codes sent at once with one link ticket: at most five are compared, and the ticket ends.
 *   The uses that stay: the next code passes, a factor armed again with a new key takes its own code at
 *   once, and the code that switched the factor on signs the person in right after.
 *   Real in-memory SQLite, and the clock is set so that a busy machine does not cross a code's period.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/second-factor-spent-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 53).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { GHIIRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { generateBackupCodes } from '../../src/services/sign-in/totp.js';
import { checkSecondFactor, checkEnrolmentCode } from '../../src/services/sign-in/password-check.js';
import { registerLoginLinkSecondFactorRoute, startLinkSecondFactor, LINK_SECOND_FACTOR_COOKIE } from '../../src/routes/ghii/login-link-second-factor.js';

const NODE = 'aimeat-second-factor-once';
const GHII = `alice@${NODE}`;
// The middle of a 30-second period, so no code changes while a test runs.
const NOW = Math.floor(Date.parse('2026-12-25T12:00:00Z') / 30_000) * 30_000 + 15_000;

let storage: SqliteStorage;
let config: AimeatConfig;
let secret = '';
let backup: { plain: string[]; hashed: string[] };

const codeOf = (base32: string, offsetPeriods = 0) =>
  new TOTP({ secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 })
    .generate({ timestamp: Date.now() + offsetPeriods * 30_000 });

/** Wrong codes, each different, none of them in the window around now. */
function wrongCodes(base32: string, count: number): string[] {
  const near = new Set([-2, -1, 0, 1, 2].map(o => codeOf(base32, o)));
  const out: string[] = [];
  for (let n = 0; out.length < count; n++) {
    const c = String(n).padStart(6, '0');
    if (!near.has(c)) out.push(c);
  }
  return out;
}

const account = async (): Promise<GHIIRecord> => (await storage.getGHII(GHII))!;
const answers = (rs: Array<{ ok: boolean; code?: string }>) => rs.map(r => (r.ok ? 'ok' : r.code)).sort();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, encryptionKey: null, totpSecretEncryptionKey: null, totpPeriod: 30, totpWindow: 1, signInLockout: 'off' } as AimeatConfig;
  initSessionAuth(storage as never, config);
  secret = new Secret({ size: 20 }).base32;
  backup = generateBackupCodes(4);
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'x', roles: ['owner'], createdAt: at });
  await storage.createGHII({
    username: 'alice', nodeId: NODE, ghii: GHII, displayName: 'Alice', ownerName: 'alice', verificationLevel: 1,
    totpEnabled: true, totpSecret: secret, totpBackupCodes: backup.hashed, createdAt: at, updatedAt: at,
  } as GHIIRecord);
});
afterEach(() => { storage.close(); vi.useRealTimers(); });

describe('a TOTP code signs a person in once', () => {
  it('one code in five requests at once passes in one of them', async () => {
    const recs = await Promise.all(Array.from({ length: 5 }, () => account()));
    const code = codeOf(secret);
    const rs = await Promise.all(recs.map(rec => checkSecondFactor(storage, config, rec, { totp_code: code })));
    expect(answers(rs)).toEqual(['TOTP_REPLAY', 'TOTP_REPLAY', 'TOTP_REPLAY', 'TOTP_REPLAY', 'ok']);
  });

  it('a code used before the last one is not accepted again', async () => {
    const first = codeOf(secret, -1);
    const second = codeOf(secret);
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: first })).ok).toBe(true);
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: second })).ok).toBe(true);
    const again = await checkSecondFactor(storage, config, await account(), { totp_code: first });
    expect(again.ok).toBe(false);
    expect(again.ok ? '' : again.code).toBe('TOTP_REPLAY');
  });

  it('the code that finished a required enrolment does not sign in again, also after a later code', async () => {
    const code = codeOf(secret);
    await storage.updateGHII(GHII, { totpEnabled: false });
    expect((await checkEnrolmentCode(storage, config, await account(), secret, code)).ok).toBe(true);
    await storage.updateGHII(GHII, { totpEnabled: true });
    const next = codeOf(secret, 1);
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: next })).ok).toBe(true);
    const again = await checkSecondFactor(storage, config, await account(), { totp_code: code });
    expect(again.ok ? 'ok' : again.code).toBe('TOTP_REPLAY');
  });

  it('use kept: the next code passes, and a factor armed again takes its own code at once', async () => {
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: codeOf(secret) })).ok).toBe(true);
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: codeOf(secret, 1) })).ok).toBe(true);
    const fresh = new Secret({ size: 20 }).base32;
    await storage.updateGHII(GHII, { totpSecret: fresh, totpLastUsedCode: null });
    expect((await checkSecondFactor(storage, config, await account(), { totp_code: codeOf(fresh) })).ok).toBe(true);
  });
});

describe('a backup code signs a person in once', () => {
  it('one code in two requests at once passes in one of them', async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const rs = await Promise.all([a, b].map(rec => checkSecondFactor(storage, config, rec, { backup_code: backup.plain[0] })));
    expect(answers(rs)).toEqual(['INVALID_TOTP', 'ok']);
    expect((await account()).totpBackupCodes).toEqual(backup.hashed.slice(1));
  });

  it('two different codes at once are both spent, and neither comes back', async () => {
    const [a, b] = await Promise.all([account(), account()]);
    const rs = await Promise.all([
      checkSecondFactor(storage, config, a, { backup_code: backup.plain[0] }),
      checkSecondFactor(storage, config, b, { backup_code: backup.plain[1] }),
    ]);
    expect(answers(rs)).toEqual(['ok', 'ok']);
    expect((await account()).totpBackupCodes).toEqual(backup.hashed.slice(2));
  });

  it('a code replaced while the sign-in was in progress is refused, and the new codes stay', async () => {
    const early = await account();
    const fresh = generateBackupCodes(4);
    await storage.updateGHII(GHII, { totpBackupCodes: fresh.hashed });
    const r = await checkSecondFactor(storage, config, early, { backup_code: backup.plain[0] });
    expect(r.ok ? 'ok' : r.code).toBe('INVALID_TOTP');
    expect((await account()).totpBackupCodes).toEqual(fresh.hashed);
  });

  it('a sign-in with a code from the app does not bring a spent backup code back', async () => {
    const early = await account();
    expect((await checkSecondFactor(storage, config, await account(), { backup_code: backup.plain[0] })).ok).toBe(true);
    expect((await checkSecondFactor(storage, config, early, { totp_code: codeOf(secret) })).ok).toBe(true);
    expect((await account()).totpBackupCodes).toEqual(backup.hashed.slice(1));
  });
});

describe('wrong codes after an emailed link', () => {
  let server: http.Server;
  let base = '';

  beforeEach(async () => {
    const app = express();
    app.use(express.json());
    const router = Router();
    registerLoginLinkSecondFactorRoute(router, { ...config, usageLimits: undefined } as AimeatConfig, storage as never);
    app.get('/start', async (req, res) => { await startLinkSecondFactor(storage as never, config, req, res, await account(), null); });
    app.use(router);
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); });

  const ticket = async (): Promise<string> => {
    const r = await fetch(`${base}/start`, { redirect: 'manual' });
    return r.headers.getSetCookie().find(c => c.startsWith(`${LINK_SECOND_FACTOR_COOKIE}=`))!.split(';')[0];
  };
  const send = async (cookie: string, body: unknown): Promise<string> => {
    const r = await fetch(`${base}/v1/ghii/magic-link/second-factor`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body),
    });
    const text = await r.text();
    if (!r.headers.get('content-type')?.includes('json')) return `HTTP ${r.status}`;
    const j = JSON.parse(text) as { ok: boolean; error?: { code: string } };
    return j.ok ? 'ok' : j.error!.code;
  };

  it('ten at once: at most five are compared, and the right code after them finds no ticket', async () => {
    const cookie = await ticket();
    // Every request has read the ticket before the first of them goes on, as on a busy node.
    const read = storage.getVerificationNonce.bind(storage);
    let waiting = 0;
    let open: () => void = () => undefined;
    const all = new Promise<void>(r => { open = r; });
    storage.getVerificationNonce = async (key: string) => {
      const row = await read(key);
      waiting += 1;
      if (waiting === 10) open();
      await all;
      return row;
    };
    const got = await Promise.all(wrongCodes(secret, 10).map(c => send(cookie, { totp_code: c })));
    storage.getVerificationNonce = read;
    expect(await storage.getVerificationNonce(createHash('sha256').update(cookie.split('=')[1]).digest('hex')), 'the ticket has ended').toBeNull();
    expect(got.filter(c => c === 'INVALID_TOTP').length).toBeLessThanOrEqual(5);
    expect(new Set(got)).toEqual(new Set(['INVALID_TOTP', 'SECOND_FACTOR_EXPIRED']));
    expect(await send(cookie, { totp_code: codeOf(secret) })).toBe('SECOND_FACTOR_EXPIRED');
  });

  it('use kept: a request with no code counts nothing, and the right code passes as the fifth', async () => {
    const cookie = await ticket();
    for (let n = 0; n < 6; n++) expect(await send(cookie, {})).toBe('TOTP_REQUIRED');
    for (const c of wrongCodes(secret, 4)) expect(await send(cookie, { totp_code: c })).toBe('INVALID_TOTP');
    // Past the code itself the route opens a session, which this small server has no keys for.
    expect(['ok', 'LOGIN_LINK_FAILED']).toContain(await send(cookie, { totp_code: codeOf(secret) }));
    expect(await send(cookie, { totp_code: codeOf(secret, 1) })).toBe('SECOND_FACTOR_EXPIRED');
  });
});
