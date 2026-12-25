/**
 * @file test/unit/task-field-write-keeps-a-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write of one field of a task (the owner's triage, the rating, the work requester's
 *   name in the description) keeps a move another writer made between its read and its write: the
 *   agent's completion or start stays (security review portion 61a, F-a68f42a8de). The use kept: the
 *   one field is written, a null triage clears it, and every other field stays as stored. On SQLite
 *   and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/task-field-write-keeps-a-move.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, F-a68f42a8de).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, now, type TestStorage } from './erasure-test-kit.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { AgentTaskRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('task-field-write-keeps-a-move');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
beforeAll(() => setThisNodeId(NODE));

describe.each(names)('%s', (which) => {
  async function task(status: AgentTaskRecord['status']) {
    const s: TestStorage = storageOf(which);
    const p = await people(s);
    const id = `t-${crypto.randomUUID()}`;
    const at = now();
    await s.createAgentTask({
      id, agentGaii: p.star, ownerGaii: p.aliceGhii, title: 'T', description: 'd', scope: [], rules: [],
      verification: { userExpects: '', technicalChecks: [] }, todos: [], status, createdAt: at, updatedAt: at,
    } as AgentTaskRecord);
    return { s, id, read: async () => (await s.getAgentTask(id))! };
  }

  // SQLite reads and writes the task in one synchronous call (repos/agent-task.ts), so no other write
  // can come between them and there is no read to hold: the two races run on PostgreSQL.
  const race = which === 'sqlite' ? it.skip : it;

  race('the owner files a task as kept while its agent completes it: the completion stays', async () => {
    const { s, id, read } = await task('active');
    const held = holdFirst(s, 'getAgentTask', 'after');
    const filing = s.updateAgentTask(id, { triage: 'kept', updatedAt: now() });
    await held.began;
    const doneAt = now();
    const completed = await s.updateAgentTaskIf(id, { status: ['active'] }, { status: 'done', completedAt: doneAt, deliverableKey: 'out.md', updatedAt: doneAt });
    held.release();
    await filing;
    held.restore();
    expect(completed?.status).toBe('done');
    const after = await read();
    expect(after.status, 'the completion made in between').toBe('done');
    expect(after.deliverableKey).toBe('out.md');
    expect(after.completedAt).toBeTruthy();
    expect(after.triage).toBe('kept');
  });

  race('the work bridge names the requester while the agent starts the task: the start and its steps stay', async () => {
    const { s, id, read } = await task('queued');
    const held = holdFirst(s, 'getAgentTask', 'after');
    const naming = s.updateAgentTask(id, { description: 'd (for carol)' });
    await held.began;
    await s.updateAgentTaskIf(id, { status: ['queued'] }, { status: 'active', todos: [{ id: 's1', title: 'Step', status: 'pending' }] as never, updatedAt: now() });
    held.release();
    await naming;
    held.restore();
    const after = await read();
    expect(after.status, 'the start made in between').toBe('active');
    expect(after.todos.map(t => t.id)).toEqual(['s1']);
    expect(after.description).toBe('d (for carol)');
  });

  it('use kept: one field is written, a null triage clears it, and the rest stays', async () => {
    const { s, id, read } = await task('done');
    const before = await read();
    await s.updateAgentTask(id, { triage: 'archived', updatedAt: now() });
    expect((await read()).triage).toBe('archived');
    const cleared = await s.updateAgentTask(id, { triage: undefined, updatedAt: now() });
    expect(cleared?.triage ?? null).toBeNull();
    const after = await read();
    expect(after.triage ?? null).toBeNull();
    expect({ ...after, updatedAt: '', triage: null }).toEqual({ ...before, updatedAt: '', triage: null });
    expect(after.updatedAt > before.updatedAt, 'the write still moves the version').toBe(true);
    expect(await s.updateAgentTask('t-none', { triage: 'kept' })).toBeNull();
  });
});
