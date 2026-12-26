/**
 * @file test/unit/task-outcome-many-events.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outcome of a finished task names its completion message also when the task holds
 *   more than one page of events (security review portion 70, note of unit u013): the read took the
 *   first 50 events oldest-first, so a task with more said that no completion message was recorded.
 *   Real storage: SQLite in memory; the function GET /v1/agents/:name/tasks/:id and aimeat_task_get call.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, u013 note).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentTaskRecord } from '../../src/storage/interface.js';
import { taskOutcome } from '../../src/services/task/outcome.js';

const NODE = 'aimeat-outcome-events';
const AGENT = `worker#alice@${NODE}`;
let storage: Storage;
let seq = 0;

beforeAll(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

/** A done task with `progress` progress events, then its completion, then `after` progress events. */
async function doneTask(progress: number, after = 0): Promise<AgentTaskRecord> {
  const id = `out-${++seq}`;
  const t0 = Date.parse('2026-12-26T08:00:00.000Z');
  const at = (i: number) => new Date(t0 + i * 1000).toISOString();
  await storage.createAgentTask({
    id, agentGaii: AGENT, ownerGaii: `alice@${NODE}`, createdBy: `alice@${NODE}`, title: 'Weekly report', description: 'test',
    scope: [], rules: [], verification: { userExpects: 'a report', technicalChecks: [] }, todos: [], status: 'done',
    createdAt: at(0), updatedAt: at(0), lastEventAt: at(0),
  } as unknown as AgentTaskRecord);
  let i = 0;
  for (; i < progress; i++) await storage.appendTaskEvent({ id: `${id}-p${i}`, taskId: id, type: 'progress', message: `step ${i}`, timestamp: at(i + 1) });
  await storage.appendTaskEvent({ id: `${id}-done`, taskId: id, type: 'completed', message: 'The report is in your memory.', timestamp: at(++i) });
  for (let j = 0; j < after; j++) await storage.appendTaskEvent({ id: `${id}-a${j}`, taskId: id, type: 'progress', message: `after ${j}`, timestamp: at(++i + 1) });
  return (await storage.getAgentTask(id))!;
}

describe('the outcome of a finished task', () => {
  it('use kept: a task with a few events names its completion message', async () => {
    const out = await taskOutcome(storage, await doneTask(3));
    expect(out?.message).toBe('The report is in your memory.');
  });

  it('a task with more than 50 events names its completion message', async () => {
    const out = await taskOutcome(storage, await doneTask(120));
    expect(out?.message).toBe('The report is in your memory.');
  });

  it('a completion followed by a page of later events is still found', async () => {
    const out = await taskOutcome(storage, await doneTask(70, 60));
    expect(out?.message).toBe('The report is in your memory.');
  });
});
