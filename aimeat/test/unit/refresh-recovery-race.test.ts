/**
 * @file test/unit/refresh-recovery-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two refreshes of one owner session at the same moment, when one of them is the
 *   same-browser recovery (services/owner/session.ts, sameBrowserMayRecover): a copied previous token
 *   past its grace and the owner's current token, or two copies of the previous token. Both backends;
 *   a plain local run without DATABASE_URL checks SQLite only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refresh-recovery-race.test.ts
 * @version-history
 *   2026-12-25 — With a grace of 0 both refreshes read the session before either renews it (readsTogether).
 *   2026-12-12 — Two tabs renewing the current token at once, also with a grace of 0.
 *   2026-12-12 — Two copies at once: at most one rotates; the other gets the grace answer, an access
 *     token and no new refresh token, as any holder of the previous token does inside its grace.
 *   v1.0.0 — 2026-12-12 — Initial (change-prover).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID, randomBytes } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type { Request, Response } from 'express';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

vi.mock('../../src/auth/jwt.js', async (orig) => ({ ...(await orig<object>()), issueJWT: async () => 'jwt' }));
vi.mock('../../src/services/account/events.js', () => ({ recordAccountEvent: async () => undefined }));

const { refreshOwnerSession, hashToken } = await import('../../src/services/owner/session.js');

requirePostgresWhenAsked('refresh-recovery-race');

const SQLITE_PATH = `./test/.refresh-recovery-race-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const UA = 'Mozilla/5.0 (Macintosh) Safari/605.1.15';
const DAY = 86_400_000;

const config = {
    nodeId: 'aimeat-unit-rrace-001', refreshGraceMs: 60_000, refreshIdleDays: 30, refreshAbsoluteDays: 30,
    accessTtlSeconds: 900, twoStepRequired: 'off', passwordSignIn: 'on', refreshCookieLegacyUntil: null,
} as unknown as AimeatConfig;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

/** The real storage, with an account record for every owner name (no account table setup needed). */
function withAccount(real: Storage): Storage {
    const account = { name: 'x', roles: ['owner'], createdAt: new Date(Date.now() - 10 * DAY).toISOString() };
    return new Proxy(real, {
        get(target, prop, recv) {
            if (prop === 'getOwner') return async () => account;
            if (prop === 'getGHIIByOwner') return async () => null;
            const v = Reflect.get(target, prop, recv);
            return typeof v === 'function' ? v.bind(target) : v;
        },
    });
}

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: withAccount(await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH })) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: withAccount(await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL })) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

interface Answer { status: number; code: string; rt: string | null }

async function refresh(storage: Storage, rawToken: string, cfg: AimeatConfig = config): Promise<Answer> {
    let rt: string | null = null;
    const req = { headers: { cookie: `aimeat_rt=${rawToken}`, 'x-aimeat-refresh': '1', 'user-agent': UA }, ip: '127.0.0.1', secure: false } as unknown as Request;
    const res = {
        cookie(name: string, value: string) { if (name === 'aimeat_rt') rt = value; },
        clearCookie() { /* no cookie jar */ },
    } as unknown as Response;
    const out = await refreshOwnerSession(storage, cfg, req, res);
    return { status: out.ok ? 200 : out.status, code: out.ok ? 'ok' : out.code, rt };
}

/**
 * The storage where the first two session reads wait for each other, so both refreshes have read the
 * session before either renews it. Without it, a refresh that read after the other had finished was a
 * recovery as designed (two rotations), and the test took it for a lost race on a busy machine.
 */
function readsTogether(storage: Storage): Storage {
    let reads = 0;
    let open: () => void = () => undefined;
    const second = new Promise<void>((resolve) => { open = resolve; });
    return new Proxy(storage, {
        get(target, prop, recv) {
            if (prop !== 'getSessionByRefreshHash') return Reflect.get(target, prop, recv);
            return async (hash: string) => {
                const session = await target.getSessionByRefreshHash(hash);
                if (++reads === 2) open();
                if (reads <= 2) await second;
                return session;
            };
        },
    });
}

/** A session signed in from UA and renewed once more than the grace ago: rt0 is previous, rt1 current. */
async function rotatedSession(storage: Storage): Promise<{ rt0: string; rt1: string; sessionId: string }> {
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
        prevValidUntil: new Date(now - 3_540_000).toISOString(),
        idleExpiresAt: new Date(now + DAY).toISOString(), expiresAt: new Date(now + DAY).toISOString(),
        lastUsedAt: new Date(now - 3_600_000).toISOString(),
    });
    return { rt0, rt1, sessionId };
}

describe('the same-browser recovery racing another refresh of the same session', () => {
    it.each(['sqlite', 'postgres-kysely'])('%s: a copied rt0 recovering while the owner renews rt1 leaves no live session undetected', async (name) => {
        const p = provs.find((x) => x.name === name);
        if (!p) return;
        const { rt0, rt1 } = await rotatedSession(p.storage);
        // The copy (rt0, the owner's User-Agent) and the owner's browser (rt1) renew at the same moment.
        const [copy, ownerAnswer] = await Promise.all([refresh(p.storage, rt0), refresh(p.storage, rt1)]);
        const copyNext = copy.rt ? await refresh(p.storage, copy.rt) : null;
        const ownerNext = ownerAnswer.rt ? await refresh(p.storage, ownerAnswer.rt) : null;
        // At origin/main, rt0 past its grace ended the session; after the change, a copy never keeps a
        // session while the owner is signed out without reuse detection.
        const copyKeeps = copyNext?.status === 200;
        const ownerSilentlyOut = ownerNext !== null && ownerNext.status === 401 && ownerNext.code === 'INVALID_GRANT';
        expect({ copy: copy.code, owner: ownerAnswer.code, copyNext: copyNext?.code, ownerNext: ownerNext?.code, copyKeeps, ownerSilentlyOut })
            .toMatchObject({ copyKeeps: false });
    });
    it.each(['sqlite', 'postgres-kysely'])('%s: two copies of rt0 recovering at once are not two recoveries', async (name) => {
        const p = provs.find((x) => x.name === name);
        if (!p) return;
        const { rt0 } = await rotatedSession(p.storage);
        const [a, b] = await Promise.all([refresh(p.storage, rt0), refresh(p.storage, rt0)]);
        const aNext = a.rt ? await refresh(p.storage, a.rt) : null;
        const bNext = b.rt ? await refresh(p.storage, b.rt) : null;
        // "A recovery happens once per session" (commit 528c82e8c): at most one of the two rotates. The
        // other gets what any holder of the previous token gets inside its grace: an access token and no
        // new refresh token.
        expect({ a: a.code, b: b.code, aNext: aNext?.code, bNext: bNext?.code, bothRotated: !!a.rt && !!b.rt })
            .toMatchObject({ bothRotated: false });
    });

    it.each(['sqlite', 'postgres-kysely'])('%s: two tabs renewing the current token at once rotate it once, and both stay signed in', async (name) => {
        const p = provs.find((x) => x.name === name);
        if (!p) return;
        const { rt1 } = await rotatedSession(p.storage);
        const [a, b] = await Promise.all([refresh(p.storage, rt1), refresh(p.storage, rt1)]);
        const winner = a.rt ?? b.rt;
        const next = winner ? await refresh(p.storage, winner) : null;
        expect({ a: a.code, b: b.code, rotations: [a.rt, b.rt].filter(Boolean).length, next: next?.code })
            .toEqual({ a: 'ok', b: 'ok', rotations: 1, next: 'ok' });
    });

    it.each(['sqlite', 'postgres-kysely'])('%s: with a grace of 0, the tab that loses the race is not taken as a recovery', async (name) => {
        const p = provs.find((x) => x.name === name);
        if (!p) return;
        const noGrace = { ...config, refreshGraceMs: 0 } as AimeatConfig;
        const { rt1 } = await rotatedSession(p.storage);
        const both = readsTogether(p.storage);
        const [a, b] = await Promise.all([refresh(both, rt1, noGrace), refresh(both, rt1, noGrace)]);
        // At most one rotation; a second rotation could only be a recovery that skipped the winner's token.
        expect({ a: a.code, b: b.code, rotations: [a.rt, b.rt].filter(Boolean).length })
            .toMatchObject({ rotations: 1 });
    });

    it.each(['sqlite', 'postgres-kysely'])('%s: the owner renewing rt1 while a copied rt0 recovers (owner first) leaves no live session undetected', async (name) => {
        const p = provs.find((x) => x.name === name);
        if (!p) return;
        const { rt0, rt1 } = await rotatedSession(p.storage);
        const [ownerAnswer, copy] = await Promise.all([refresh(p.storage, rt1), refresh(p.storage, rt0)]);
        const copyNext = copy.rt ? await refresh(p.storage, copy.rt) : null;
        const ownerNext = ownerAnswer.rt ? await refresh(p.storage, ownerAnswer.rt) : null;
        expect({ copy: copy.code, owner: ownerAnswer.code, copyNext: copyNext?.code, ownerNext: ownerNext?.code, copyKeeps: copyNext?.status === 200 })
            .toMatchObject({ copyKeeps: false });
    });
});
