/**
 * @file test/unit/home-feed-results.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sentence a finished task's row says on the home (services/home/feed-results.ts):
 *   from the deliverable, else from the closing message; never another owner's task, never markup or
 *   a data object, and only as many rows as the home shows.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-feed-results.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { RESULT_ROWS, resultSentence, withTaskResults } from '../../src/services/home/feed-results.js';
import { taskHomePath } from '../../src/services/home-record/task-address.js';

const ALICE = 'alice@node-a';
const AGENT = 'reporter#alice@node-a';
const NOW = '2026-12-26T08:00:00.000Z';

async function task(s: Storage, id: string, over: Record<string, unknown> = {}) {
  await s.createAgentTask({
    id, agentGaii: AGENT, ownerGaii: ALICE, title: 'Weekly report', description: 'd', scope: [], rules: [],
    verification: { userExpects: '', technicalChecks: [] }, todos: [], status: 'done', createdAt: NOW, updatedAt: NOW, completedAt: NOW, ...over,
  } as never);
}
const say = (s: Storage, taskId: string, type: string, message: string, n = 0) =>
  s.appendTaskEvent({ id: `${taskId}-${n}`, taskId, type, message, timestamp: new Date(Date.parse(NOW) + n * 1000).toISOString() } as never);
const row = (id: string, kind = 'agent_task_done') => ({ kind, at: NOW, link: taskHomePath(AGENT, id), data: { agent: 'reporter', title: 'Weekly report' } });

describe('the first sentence of a result', () => {
  it('leaves the heading, the marks and the rest of the text out', () => {
    expect(resultSentence('## Weekly report\n\n**14 orders** were entered, 2 wait for a check. The rest follows.')).toBe('14 orders were entered, 2 wait for a check.');
    expect(resultSentence('- Toimitus 4417 siirtyy klo 7.30:een, esim. maanantaille. Muut pysyvät.')).toBe('Toimitus 4417 siirtyy klo 7.30:een, esim. maanantaille.');
  });
  it('says nothing for markup or a data object, and cuts a long line', () => {
    expect(resultSentence('<html><body>hi</body></html>')).toBe('');
    expect(resultSentence('{"rows": 3}')).toBe('');
    expect(resultSentence('')).toBe('');
    expect(resultSentence('word '.repeat(80)).length).toBeLessThanOrEqual(181);
  });
});

describe('the rows of the home', () => {
  it('say what the deliverable says, else the closing message, else nothing', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await task(s, 't1', { deliverableKey: 'reports.week' });
    await s.setMemory({ key: 'reports.week', ownerGaii: AGENT, value: { text: '# Report\nSales grew 4 %. More below.' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW } as never);
    await task(s, 't2');
    await say(s, 't2', 'completed', 'All invoices are in order.');
    await task(s, 't3', { status: 'failed' });
    for (let n = 0; n < 60; n++) await say(s, 't3', 'progress', `step ${n}`, n);
    await say(s, 't3', 'failed', 'The bank refused the sign-in.', 60);
    await task(s, 't4');
    const other = { kind: 'app_published', at: NOW, link: '/v1/appcat', data: { name: 'Notes' } };
    const out = await withTaskResults(s, ALICE, [row('t1'), row('t2'), row('t3', 'agent_task_failed'), row('t4'), other]);
    expect(out.map((r) => (r.data as Record<string, string>).result)).toEqual(['Sales grew 4 %.', 'All invoices are in order.', 'The bank refused the sign-in.', undefined, undefined]);
    expect(out[4]).toBe(other);
  });

  it('never say another owner\'s result, and read no more rows than the home shows', async () => {
    const s = new SqliteStorage(':memory:') as unknown as Storage;
    await task(s, 'theirs', { ownerGaii: 'bob@node-a', agentGaii: 'reporter#bob@node-a' });
    await say(s, 'theirs', 'completed', 'Bob\'s own matter.');
    expect((await withTaskResults(s, ALICE, [row('theirs')]))[0].data).not.toHaveProperty('result');
    for (let i = 0; i < RESULT_ROWS + 3; i++) { await task(s, `n${i}`); await say(s, `n${i}`, 'completed', `Result ${i}.`); }
    const out = await withTaskResults(s, ALICE, Array.from({ length: RESULT_ROWS + 3 }, (_, i) => row(`n${i}`)));
    expect(out.filter((r) => 'result' in r.data)).toHaveLength(RESULT_ROWS);
  });
});
