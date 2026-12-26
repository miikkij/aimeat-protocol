/**
 * @file test/unit/goals-sweep-pages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The minute goal sweep reads every goal on the node, page by page (security review
 *   portion 71, F-adeeedabc0). It read the first 5000 goal keys in key order, settled goals included,
 *   so a goal whose id sorted after them was never expired, returned or started. With the real SQLite
 *   store: 5000 settled goals sort before one active goal past its end date, and the sweep expires it.
 *   The use kept: a goal on the first page is swept as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/goals-sweep-pages.test.ts
 * @version-history
 *   2026-12-26 -- Initial (security review portion 71, F-adeeedabc0).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { rmSync, existsSync } from 'node:fs';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { createStorage } from '../../src/storage/storage-factory.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { buildGoal } from '../../src/services/goals/internal/goals-create.js';
import { createGoalRecord, readGoal, type GoalAccess } from '../../src/services/goals/goals-store.js';
import { sweepGoals } from '../../src/services/goals/goals-sweep.js';
import { GOAL_TAG, goalKey } from '../../src/services/goals/goals-types.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const SQLITE_PATH = `./test/.goalsweeppages-${process.pid}.db`;
const NODE = 'aimeat-goal-sweep-pages';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH });
    await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    deps = { storage, config: { nodeId: NODE, baseUrl: 'http://localhost' } as AimeatConfig };
}, 60_000);

afterAll(async () => {
    setThisNodeId(null);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch */ } }
    }
});

const person: GoalAccess = { ownerGhii: GHII, ownerName: OWNER, person: true, agent: null, who: 'owner' };

/** An active goal under `id` whose end date passed: the sweep expires it. */
async function pastItsEnd(id: string): Promise<void> {
    const goal = buildGoal(person, { statement: 'Report the status.', ends_at: '2026-01-01T00:00:00.000Z', works: [{ title: 'Report' }] } as never);
    await createGoalRecord(deps, GHII, { ...goal, id });
}

describe('the goal sweep reads every goal on the node', () => {
    it('a goal whose key sorts after 5000 settled goals is expired, and so is one on the first page', async () => {
        await pastItsEnd('g-0000first');
        const now = new Date().toISOString();
        for (let i = 0; i < 5000; i++) {
            const key = goalKey(`g-0001${String(i).padStart(5, '0')}`);
            await storage.createMemoryIfAbsent({ key, ownerGaii: GHII, value: { type: GOAL_TAG, status: 'done' }, visibility: 'owner', tags: [GOAL_TAG], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
        }
        await pastItsEnd('g-zzzzlast');
        await sweepGoals(deps);
        expect((await readGoal(deps, GHII, 'g-0000first'))?.status).toBe('expired');
        expect((await readGoal(deps, GHII, 'g-zzzzlast'))?.status).toBe('expired');
    }, 120_000);
});
