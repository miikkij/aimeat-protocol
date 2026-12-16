/**
 * @file test/unit/v2-task-sibling-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A v2 task read asks the classic task rule (decision-a2a-task-reads-ask-the-same-rule-as-rest):
 *   another AGENT of the owner holding task:read and agent:write reads the tasks a sibling agent works
 *   on. A v2 task can be assigned to the account holder in person (`alice@node`), who is no sibling
 *   agent, so an agent that neither created nor works on such a task is refused it, by id and in the
 *   list. On the real SQLite store. Found by the change-prover in security review portion 20.
 * @usage cd aimeat && pnpm exec vitest run test/unit/v2-task-sibling-read.test.ts
 * @version-history
 *   2026-12-16 — Initial: the target of task-rules.ts mayManageSiblingTasks is an agent.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createTask, readV2Task, listReadableV2Tasks, mayReadV2Task } from '../../src/services/agent/v2-tasks-ops.js';

const NODE = 'aimeat-test-node';
const config = { nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
let storage: Storage;

const aliceInPerson = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] as string[] };
const helper = { sub: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['task:read', 'agent:write'] };

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

describe('v2 task read: the sibling rule reaches the tasks of another agent, not of the person', () => {
    it('use kept: the sibling rule admits a task another AGENT of the owner works on', async () => {
        expect(mayReadV2Task(helper, NODE, { createdBy: `alice@${NODE}`, assignedTo: `worker#alice@${NODE}` })).toBe(true);

        const now = new Date().toISOString();
        await storage.createAgent({ name: 'worker', owner: 'alice', gaii: `worker#alice@${NODE}`, publicKey: 'pk', trustScore: 50,
            morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
        const made = await createTask(storage, config, aliceInPerson, {
            assigned_to: `worker#alice@${NODE}`,
            input: [{ kind: 'text', text: 'summarise the week' }],
        });
        expect(made.ok).toBe(true);
        const taskId = (made as { value: { taskId: string } }).value.taskId;
        const read = await readV2Task(storage, NODE, helper, taskId);
        expect(read.ok).toBe(true);
        const listed = await listReadableV2Tasks(storage, NODE, helper, {});
        expect((listed as { value: Array<{ taskId: string }> }).value.map(t => t.taskId)).toContain(taskId);
    });

    it('a task alice filed for herself is refused to her helper agent, which neither created nor works on it', async () => {
        const made = await createTask(storage, config, aliceInPerson, {
            assigned_to: `alice@${NODE}`,
            input: [{ kind: 'text', text: 'private note to self' }],
        });
        expect(made.ok).toBe(true);
        const taskId = (made as { value: { taskId: string } }).value.taskId;

        const read = await readV2Task(storage, NODE, helper, taskId);
        expect(read.ok, 'GET /v1/agents/v2/tasks/:taskId and aimeat_v2_task_get read through readV2Task').toBe(false);
        expect((read as { status?: number; code?: string }).status).toBe(403);
        expect((read as { status?: number; code?: string }).code).toBe('ACCESS_DENIED');

        const listed = await listReadableV2Tasks(storage, NODE, helper, {});
        expect(listed.ok).toBe(true);
        expect((listed as { value: Array<{ taskId: string }> }).value.map(t => t.taskId)).not.toContain(taskId);

        // The account holder still reads her own task.
        const own = await readV2Task(storage, NODE, aliceInPerson, taskId);
        expect(own.ok).toBe(true);
    });
});
