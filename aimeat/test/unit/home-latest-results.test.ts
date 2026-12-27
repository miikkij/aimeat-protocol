/**
 * @file test/unit/home-latest-results.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The latest result on an agent's row (services/home/latest-results.ts): its newest ended
 *   task, not a queued one; also an agent whose work is older than the page's list; never another
 *   owner's task.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-latest-results.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { WorkItem } from '../../src/services/home/internal/agent-work-feed.js';
import { readLatestResults } from '../../src/services/home/latest-results.js';

const ALICE = 'alice@node-a';
const agent = (name: string, owner = 'alice') => ({ name, gaii: `${name}#${owner}@node-a` });
const at = (min: number) => new Date(Date.parse('2026-12-26T08:00:00.000Z') + min * 60_000).toISOString();

async function task(s: Storage, id: string, name: string, status: string, min: number, said = '', owner = 'alice') {
  await s.createAgentTask({
    id, agentGaii: agent(name, owner).gaii, ownerGaii: `${owner}@node-a`, title: `Work ${id}`, description: 'd', scope: [], rules: [],
    verification: { userExpects: '', technicalChecks: [] }, todos: [], status, createdAt: at(min), updatedAt: at(min),
    completedAt: status === 'done' ? at(min) : null,
  } as never);
  if (said) await s.appendTaskEvent({ id: `${id}-e`, taskId: id, type: status === 'done' ? 'completed' : 'failed', message: said, timestamp: at(min) } as never);
}
const item = (id: string, name: string, status: string): WorkItem =>
  ({ id, agent: name, display_name: name, title: id, status, origin: 'person', created_at: at(0), updated_at: at(0) } as WorkItem);

describe('the latest result of each agent', () => {
  it('is its newest ended task, with what it said and the page that shows it', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await task(s, 'q', 'orders', 'queued', 30);
    await task(s, 'new', 'orders', 'done', 20, '14 orders were entered. More follows.');
    await task(s, 'old', 'orders', 'failed', 10, 'The register did not answer.');
    await task(s, 'bad', 'mail', 'failed', 15, 'The mailbox refused the sign-in.');
    const recent = [item('q', 'orders', 'queued'), item('new', 'orders', 'done'), item('bad', 'mail', 'failed'), item('old', 'orders', 'failed')];
    const out = await readLatestResults(s, ALICE, [agent('orders'), agent('mail'), agent('idle')], recent, true);
    expect(out.get('orders')).toEqual({
      task_id: 'new', status: 'done', title: 'Work new', said: '14 orders were entered.', at: at(20), href: '/v1/home?agent=orders&work=new',
    });
    expect(out.get('mail')).toMatchObject({ status: 'failed', said: 'The mailbox refused the sign-in.' });
    expect(out.has('idle')).toBe(false);
  });

  it('is found for an agent whose work is older than the list, and only then asked for', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await task(s, 'a1', 'yearly', 'done', 1, 'The year is closed.');
    await task(s, 'a2', 'yearly', 'failed', 2, 'One voucher was missing.');
    expect((await readLatestResults(s, ALICE, [agent('yearly')], [], false)).get('yearly')).toMatchObject({ task_id: 'a2', said: 'One voucher was missing.' });
    expect((await readLatestResults(s, ALICE, [agent('yearly')], [], true)).size).toBe(0);
  });

  it('is never another owner\'s task', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await task(s, 'theirs', 'orders', 'done', 5, 'Bob\'s own matter.', 'bob');
    expect((await readLatestResults(s, ALICE, [agent('orders')], [item('theirs', 'orders', 'done')], true)).size).toBe(0);
    expect((await readLatestResults(s, ALICE, [agent('orders', 'bob')], [], false)).size).toBe(0);
  });
});
