/**
 * @file test/unit/workplace-place-stop.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A completed task shares its result into the agent's workplace only while the agents'
 *   work in that shared place is not stopped (security review portion 19, F-fa772c5099). With the real
 *   SQLite store and services/agent/workplace.ts shareFinishedWork, the step a completion runs: while a
 *   lead's place stop holds, the result record stays private to the owner and nothing is shared, as
 *   every other write into a stopped place is refused (stop-rules.ts point 10). The usage case: with
 *   no stop, the result is shared with the workspace.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workplace-place-stop.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentTaskRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { shareFinishedWork } from '../../src/services/agent/workplace.js';
import { workplaceKey, WORKPLACE_SPEC } from '../../src/services/agent/ties.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';

const NODE = 'aimeat-workplace-stop';
const OWNER = `alice@${NODE}`;
const AGENT = `writer#alice@${NODE}`;
const ORG = 'org-weekly';
let storage: Storage;
const now = new Date().toISOString();
const task = { id: 'task-1', agentGaii: AGENT, ownerGaii: OWNER } as AgentTaskRecord;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await storage.createMembership({ id: 'm-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as OrganismMembershipRecord);
    await storage.setMemory({ key: workplaceKey('writer'), ownerGaii: OWNER, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
        value: { type: 'aimeat.agent.workplace', spec: WORKPLACE_SPEC, agentName: 'writer', organismId: ORG, workspaceId: 'ws-news', since: now, setBy: OWNER } } as never);
    await storage.setMemory({ key: 'reports.week-50', ownerGaii: AGENT, visibility: 'private', tags: ['task:task-1'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
        value: { title: 'Week 50 report' } } as never);
});

afterEach(() => { bindStopState(NO_STOPS); setThisNodeId(null); });

const deps = () => ({ storage, config: { nodeId: NODE } as AimeatConfig });

describe('a completed task shares its result into the workplace only while the place is not stopped', () => {
    it('while a lead\'s stop of the place holds, the result stays private and nothing is shared', async () => {
        bindStopState({ node: null, owners: {}, places: { [ORG]: { at: now, by: `bob@${NODE}`, incident: 'inc-1' } } });
        expect(await shareFinishedWork(deps(), task, undefined)).toBe(0);
        const rec = await storage.getMemory(AGENT, 'reports.week-50');
        expect(rec?.visibility).toBe('private');
        expect(rec?.workspaceRef ?? null).toBeNull();
    });

    it('usage: with no stop, the result is shared with the workspace', async () => {
        expect(await shareFinishedWork(deps(), task, undefined)).toBe(1);
        const rec = await storage.getMemory(AGENT, 'reports.week-50');
        expect(rec?.visibility).toBe('workspace');
        expect(rec?.workspaceRef).toBe(`${ORG}/ws-news`);
    });
});
