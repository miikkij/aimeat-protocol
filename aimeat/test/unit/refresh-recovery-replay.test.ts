/**
 * @file test/unit/refresh-recovery-replay.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proof for F-52ee9b52d7, an open question for the owner: the same-browser recovery
 *   (services/owner/session.ts sameBrowserMayRecover) accepts a refresh token rotated away an hour ago
 *   from anyone who copies the browser's User-Agent text, from another address, and hands them the
 *   session. The first test states the refusal a fix would give and is marked `fails`, because the
 *   code accepts the replay today; when a fix lands, it turns red and the mark comes off. The second is
 *   the designed use a fix must keep: the browser that lost the answer of its last refresh recovers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refresh-recovery-replay.test.ts
 * @version-history
 *   2026-12-15 — The first test is a plain `it`: the recovery window closes the replay (F-52ee9b52d7).
 *     The second test's session ended its grace 2 minutes ago, inside the window.
 *   2026-12-15 — Initial (F-52ee9b52d7).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type { Request, Response } from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

vi.mock('../../src/auth/jwt.js', async (orig) => ({ ...(await orig<object>()), issueJWT: async () => 'jwt' }));
vi.mock('../../src/services/account/events.js', () => ({ recordAccountEvent: async () => undefined }));

const { refreshOwnerSession, hashToken } = await import('../../src/services/owner/session.js');

const SQLITE_PATH = `./test/.refresh-recovery-replay-${process.pid}.db`;
const UA = 'Mozilla/5.0 (Macintosh) Safari/605.1.15';
const DAY = 86_400_000;
const config = {
  nodeId: 'aimeat-unit-rreplay-001', refreshGraceMs: 60_000, refreshIdleDays: 30, refreshAbsoluteDays: 30,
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

async function refresh(rawToken: string, ip: string): Promise<{ status: number; code: string }> {
  const req = { headers: { cookie: `aimeat_rt=${rawToken}`, 'x-aimeat-refresh': '1', 'user-agent': UA }, ip, secure: false } as unknown as Request;
  const res = { cookie() { /* no jar */ }, clearCookie() { /* no jar */ } } as unknown as Response;
  const out = await refreshOwnerSession(storage, config, req, res);
  return { status: out.ok ? 200 : out.status, code: out.ok ? 'ok' : out.code };
}

/** A session signed in from UA whose grace for rt0 ended `pastGraceMs` ago (59 minutes unless given). */
async function rotatedSession(pastGraceMs = 3_540_000): Promise<{ rt0: string; rt1: string }> {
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

describe('a refresh token rotated away an hour ago, presented with the copied User-Agent (F-52ee9b52d7)', () => {
  // The recovery holds only inside SAME_BROWSER_RECOVERY_MS after the grace window (2026-12-15), so a
  // token rotated away an hour ago is reuse.
  it('is refused as reuse when it comes from another address', async () => {
    const { rt0 } = await rotatedSession();
    expect(await refresh(rt0, '203.0.113.9')).toEqual({ status: 401, code: 'SESSION_REVOKED' });
  });

  it('the browser that lost its last refresh answer recovers (the designed use)', async () => {
    // Fixture moved inside the recovery window on the developer's decision of 2026-12-15 (F-52ee9b52d7): recovery holds only minutes after the grace window
    const { rt0 } = await rotatedSession(120_000);
    expect(await refresh(rt0, '127.0.0.1')).toEqual({ status: 200, code: 'ok' });
  });
});
