/**
 * @file test/unit/refresh-recovery-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description F-52ee9b52d7: the same-browser recovery (services/owner/session.ts sameBrowserMayRecover)
 *   holds only inside SAME_BROWSER_RECOVERY_MS after the grace window ends. Inside it, the browser that
 *   lost the answer of its last refresh recovers; after it, the previous token is reuse: the session
 *   ends and the account event session_token_reused is written, as without the recovery.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refresh-recovery-window.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-52ee9b52d7).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type { Request, Response } from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const events: Array<{ kind: string }> = [];
vi.mock('../../src/auth/jwt.js', async (orig) => ({ ...(await orig<object>()), issueJWT: async () => 'jwt' }));
vi.mock('../../src/services/account/events.js', () => ({ recordAccountEvent: async (_s: unknown, e: { kind: string }) => { events.push(e); } }));

const { refreshOwnerSession, hashToken, SAME_BROWSER_RECOVERY_MS } = await import('../../src/services/owner/session.js');

const SQLITE_PATH = `./test/.refresh-recovery-window-${process.pid}.db`;
const UA = 'Mozilla/5.0 (Macintosh) Safari/605.1.15';
const DAY = 86_400_000;
const config = {
  nodeId: 'aimeat-unit-rwindow-001', refreshGraceMs: 60_000, refreshIdleDays: 30, refreshAbsoluteDays: 30,
  accessTtlSeconds: 900, twoStepRequired: 'off', passwordSignIn: 'on', refreshCookieLegacyUntil: null,
} as unknown as AimeatConfig;

let storage: Storage;

beforeAll(async () => {
  const real = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
  const account = { name: 'x', roles: ['owner'], createdAt: new Date(Date.now() - 10 * DAY).toISOString() };
  storage = new Proxy(real, {
    get(target, prop, recv) {
      if (prop === 'getOwner') return async () => account;
      if (prop === 'getGHIIByOwner') return async () => null;
      const v = Reflect.get(target, prop, recv);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}, 60_000);

afterAll(async () => {
  await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* scratch */ } }
  }
});

async function refresh(rawToken: string): Promise<{ status: number; code: string }> {
  const req = { headers: { cookie: `aimeat_rt=${rawToken}`, 'x-aimeat-refresh': '1', 'user-agent': UA }, ip: '127.0.0.1', secure: false } as unknown as Request;
  const res = { cookie() { /* no jar */ }, clearCookie() { /* no jar */ } } as unknown as Response;
  const out = await refreshOwnerSession(storage, config, req, res);
  return { status: out.ok ? 200 : out.status, code: out.ok ? 'ok' : out.code };
}

/** A session signed in from UA whose grace window for rt0 ended `pastGraceMs` ago; rt1 is current. */
async function rotatedSession(pastGraceMs: number): Promise<{ rt0: string; rt1: string }> {
  const rt0 = randomBytes(32).toString('hex');
  const rt1 = randomBytes(32).toString('hex');
  const sessionId = randomUUID();
  const now = Date.now();
  const owner = `alice${sessionId.slice(0, 6)}`;
  await storage.createOwnerSession({
    sessionId, gaii: owner, owner, issuedAt: new Date(now - DAY).toISOString(), refreshTokenHash: hashToken(rt0),
    idleExpiresAt: new Date(now + DAY).toISOString(), absoluteExpiresAt: new Date(now + 10 * DAY).toISOString(),
    lastUsedAt: new Date(now - DAY).toISOString(), deviceLabel: null, userAgent: UA,
  });
  await storage.rotateSessionRefresh(sessionId, {
    refreshTokenHash: hashToken(rt1), prevTokenHash: hashToken(rt0),
    prevValidUntil: new Date(now - pastGraceMs).toISOString(),
    idleExpiresAt: new Date(now + DAY).toISOString(), expiresAt: new Date(now + DAY).toISOString(),
    lastUsedAt: new Date(now - pastGraceMs - 60_000).toISOString(),
  });
  return { rt0, rt1 };
}

describe('the same-browser recovery window (F-52ee9b52d7)', () => {
  it('is five minutes after the grace window', () => {
    expect(SAME_BROWSER_RECOVERY_MS).toBe(5 * 60_000);
  });

  it('inside it, the browser that lost its last refresh answer recovers, and the session renews on', async () => {
    const { rt0 } = await rotatedSession(2 * 60_000);
    expect(await refresh(rt0)).toEqual({ status: 200, code: 'ok' });
  });

  it('after it, the previous token is reuse: the session ends and session_token_reused is written', async () => {
    events.length = 0;
    const { rt0, rt1 } = await rotatedSession(SAME_BROWSER_RECOVERY_MS + 60_000);
    expect(await refresh(rt0)).toEqual({ status: 401, code: 'SESSION_REVOKED' });
    expect(events.map(e => e.kind)).toContain('session_token_reused');
    // The session is over for the current token too.
    expect((await refresh(rt1)).status).toBe(401);
  });
});
