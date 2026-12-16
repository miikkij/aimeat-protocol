/**
 * @file test/unit/agent-statistics-bounded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The recompute of an agent's quality statistics asks the store a number of times that
 *   does not grow with each task (security review portion 19, F-32f1824195). With the real SQLite
 *   store and computeAgentStatistics, which GET /v1/agents/:name/statistics, the Quality view and
 *   every task rating run: the event total is one counted query, not one event read per task, and
 *   recomputes asked at the same moment for one agent share one run. The usage case: the rollup counts
 *   the same tasks, outcomes and events as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-statistics-bounded.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { computeAgentStatistics, recomputeAndCacheStatistics } from '../../src/services/agent/statistics.js';

const NODE = 'aimeat-stats';
const AGENT = `worker#alice@${NODE}`;
const TASKS = 450;
let storage: Storage;

beforeAll(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = Date.now();
    await storage.createAgent({ name: 'worker', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50, morselBalance: 0,
        capabilities: [], createdAt: new Date(now).toISOString(), lastSeen: new Date(now).toISOString() } as never);
    for (let i = 0; i < TASKS; i++) {
        const at = new Date(now - (TASKS - i) * 60_000).toISOString();
        const status = i % 3 === 0 ? 'failed' : 'done';
        await storage.createAgentTask({ id: `t-${i}`, agentGaii: AGENT, ownerGaii: `alice@${NODE}`, title: 'Report', description: 'd',
            scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [], status,
            createdAt: at, updatedAt: at, completedAt: at, ...(i % 5 === 0 ? { rating: { stars: 4, context: 'factual', raterType: 'owner', ratedAt: at } } : {}) } as never);
        for (let e = 0; e < 2; e++) {
            await storage.appendTaskEvent({ id: `e-${i}-${e}`, taskId: `t-${i}`, type: 'progress', message: 'step', timestamp: at });
        }
    }
}, 120_000);

afterEach(() => { vi.restoreAllMocks(); });

describe('the statistics recompute is bounded', () => {
    it('reads no event list per task: the event total is counted, whatever the number of tasks', async () => {
        const perTask = vi.spyOn(storage, 'listTaskEvents');
        await computeAgentStatistics(storage, AGENT);
        expect(perTask).toHaveBeenCalledTimes(0);
    });

    it('recomputes asked at the same moment for one agent share one run', async () => {
        const pages = vi.spyOn(storage, 'listAgentTasks');
        await Promise.all([1, 2, 3, 4].map(() => recomputeAndCacheStatistics(storage, AGENT, NODE)));
        expect(pages.mock.calls.length).toBe(Math.ceil(TASKS / 200));
    });

    it('usage: the rollup counts the tasks, outcomes, events and ratings as before', async () => {
        const s = await computeAgentStatistics(storage, AGENT);
        expect(s.performance.tasks.total).toBe(TASKS);
        expect(s.performance.tasks.failed).toBe(150);
        expect(s.performance.tasks.completed).toBe(300);
        expect(s.performance.events.total).toBe(TASKS * 2);
        expect(s.reviews.overall.n).toBe(90);
    });
});
