/**
 * @file test/unit/readiness-gate-basic.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent whose onboarding ended at level "basic" reaches the task routes and the MCP
 *   task tools as an agent that never onboarded does.
 *
 *   WHY. Onboarding is optional, so finishing it may only add. Until 2026-12-15 the readiness gate let
 *   an agent with no onboarding record through and refused one that completed onboarding at "basic"
 *   (READINESS_INSUFFICIENT on task events, completion, patch and delete; finding F-f4bd769af8). The
 *   developer decided that "basic" does not block. The other rules stay: a level above "basic" that is
 *   below the requirement is still refused, and the owner's active override still decides.
 *
 *   With the real SQLite store, both surfaces' rule: readinessRefusal (the MCP task tools) and
 *   requireReadiness (the REST task routes).
 * @usage cd aimeat && pnpm exec vitest run test/unit/readiness-gate-basic.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-15 -- Initial (finding F-f4bd769af8, the developer's decision of 2026-12-15).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';
import type { Request, Response } from 'express';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { readinessRefusal, requireReadiness } from '../../src/middleware/readiness-gate.js';
import type { Storage, AgentOnboardingRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.readiness-basic-${process.pid}.db`;
const NODE = 'aimeat-readiness-basic';
const config = { nodeId: NODE } as AimeatConfig;
let storage: Storage;

const agent = (name: string) => `${name}#alice@${NODE}`;

async function onboard(gaii: string, extra: Partial<AgentOnboardingRecord>): Promise<void> {
    await storage.createOnboarding({
        agentGaii: gaii,
        status: 'completed',
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        steps: [],
        ...extra,
    });
}

/** Runs the REST middleware for an agent token and says whether the route handler was reached. */
async function middlewarePasses(gaii: string, minLevel: 'standard' | 'full'): Promise<{ passed: boolean; status?: number; code?: string }> {
    const req = { auth: { sub: gaii, owner: 'alice', roles: ['agent'], scopes: [] } } as unknown as Request;
    let status: number | undefined;
    let body: { error?: { code?: string } } | undefined;
    const res = {
        status(s: number) { status = s; return this; },
        json(b: unknown) { body = b as typeof body; return this; },
    } as unknown as Response;
    let passed = false;
    await requireReadiness(minLevel, config, storage)(req, res, () => { passed = true; });
    return { passed, status, code: body?.error?.code };
}

beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
}, 60_000);

afterAll(async () => {
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

describe('readiness gate: onboarding only adds', () => {
    it('an agent whose onboarding ended at basic reaches the task routes (REST) and the task tools (MCP)', async () => {
        const gaii = agent('basicbot');
        await onboard(gaii, { readinessLevel: 'basic', readinessScore: 10 });
        expect(await readinessRefusal(storage, gaii, 'standard')).toBeNull();
        const r = await middlewarePasses(gaii, 'standard');
        expect(r).toEqual({ passed: true, status: undefined, code: undefined });
    });

    it('a completed onboarding with no stored level reads as basic and passes', async () => {
        const gaii = agent('nolevelbot');
        await onboard(gaii, {});
        expect(await readinessRefusal(storage, gaii, 'standard')).toBeNull();
        expect((await middlewarePasses(gaii, 'standard')).passed).toBe(true);
    });

    it('use kept: an agent that never onboarded passes, and so does one still onboarding', async () => {
        const never = agent('neverbot');
        expect(await readinessRefusal(storage, never, 'standard')).toBeNull();
        expect((await middlewarePasses(never, 'standard')).passed).toBe(true);

        const busy = agent('busybot');
        await onboard(busy, { status: 'in_progress', readinessLevel: 'basic' });
        expect(await readinessRefusal(storage, busy, 'standard')).toBeNull();
        expect((await middlewarePasses(busy, 'standard')).passed).toBe(true);
    });

    it('use kept: every level the gate admitted still passes', async () => {
        for (const level of ['standard', 'full', 'expert'] as const) {
            const gaii = agent(`${level}bot`);
            await onboard(gaii, { readinessLevel: level });
            expect(await readinessRefusal(storage, gaii, 'standard')).toBeNull();
            expect((await middlewarePasses(gaii, 'standard')).passed).toBe(true);
        }
    });

    it('use kept: an owner override at or above the requirement passes', async () => {
        const gaii = agent('raisedbot');
        const now = Date.now();
        await onboard(gaii, {
            readinessLevel: 'full',
            readinessOverride: { level: 'full', setBy: `alice@${NODE}`, setAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString() },
        });
        expect(await readinessRefusal(storage, gaii, 'full')).toBeNull();
        expect((await middlewarePasses(gaii, 'full')).passed).toBe(true);
    });

    it('the other rules stay: a level above basic but below the requirement is refused on both surfaces', async () => {
        const gaii = agent('midbot');
        await onboard(gaii, { readinessLevel: 'standard' });
        expect(await readinessRefusal(storage, gaii, 'full')).toMatch(/'full' required, current level is 'standard'/);
        const r = await middlewarePasses(gaii, 'full');
        expect(r).toEqual({ passed: false, status: 403, code: 'READINESS_INSUFFICIENT' });
    });

    it('the other rules stay: the owner\'s active override below the requirement still refuses', async () => {
        const gaii = agent('heldbot');
        const now = Date.now();
        await onboard(gaii, {
            readinessLevel: 'basic',
            readinessOverride: { level: 'basic', setBy: `alice@${NODE}`, setAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(), reason: 'hold' },
        });
        expect(await readinessRefusal(storage, gaii, 'standard')).toMatch(/current level is 'basic'/);
        expect((await middlewarePasses(gaii, 'standard')).status).toBe(403);
    });

    it('an expired owner override leaves the agent at its onboarding level, and basic passes', async () => {
        const gaii = agent('expiredbot');
        const past = Date.now() - 7_200_000;
        await onboard(gaii, {
            readinessLevel: 'basic',
            readinessOverride: { level: 'basic', setBy: `alice@${NODE}`, setAt: new Date(past).toISOString(), expiresAt: new Date(past + 3_600_000).toISOString() },
        });
        expect(await readinessRefusal(storage, gaii, 'standard')).toBeNull();
        expect((await middlewarePasses(gaii, 'standard')).passed).toBe(true);
    });

    it('a person is never gated', async () => {
        const req = { auth: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } } as unknown as Request;
        let passed = false;
        await requireReadiness('expert', config, storage)(req, {} as Response, () => { passed = true; });
        expect(passed).toBe(true);
    });
});
