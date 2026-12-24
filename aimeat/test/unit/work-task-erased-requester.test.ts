/**
 * @file test/unit/work-task-erased-requester.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The task a server makes from a work request names the requester. When that person's account
 *   is erased, the task takes the pseudonym the work row takes, open or finished, and stays as it was
 *   otherwise; so does the notice that waits for a personal node (Jouni, 2026-12-24). A person who was not
 *   erased keeps their name, and so does what the provider wrote in the description. The real accept makes
 *   the task and the real erasure removes the account. Runs on SQLite in memory, and on PostgreSQL too when
 *   DATABASE_URL is set.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/work-task-erased-requester.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, eraseDuring, holdFirst, now, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { acceptWork } from '../../src/services/work/lifecycle.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('work-task-erased-requester');

const config = { nodeId: NODE } as AimeatConfig;
const PSEUDONYM = /erased:[0-9a-f]{24}/;
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

describe.each(names)('%s: the task made from the work of a requester who is erased', name => {
  let s: TestStorage;
  let p: People;
  let worker: string;

  beforeEach(async () => {
    s = storageOf(name);
    p = await people(s);
    worker = `worker#${p.bobGhii}`;
    await s.createAgent({
      name: 'worker', owner: p.bob, gaii: worker, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: now(), lastSeen: now(),
    } as never);
    await s.upsertAgentDirectives({ agentGaii: worker, purpose: 'work', rules: [], memoryAreas: [], resources: [], updatedAt: now() });
  });

  /** Work `requester` asked of bob's agent, as the request stores it. */
  const work = async (requester: string, input: Record<string, unknown> = { text: 'hello' }): Promise<string> => {
    const tc = `tc-${randomUUID().slice(0, 13)}`;
    await s.createWork({
      trackingCode: tc, status: 'pending', actionId: 'a', providerGaii: worker, requesterGaii: requester, input,
      cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 }, ttlExpiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now(), updatedAt: now(),
    } as never);
    return tc;
  };
  const accepted = async (requester: string, input?: Record<string, unknown>): Promise<string> => {
    const tc = await work(requester, input);
    expect((await acceptWork({ storage: s, config }, worker, tc)).ok).toBe(true);
    return tc;
  };
  const taskOf = async (tc: string) => (await s.listAgentTasks(worker)).tasks.find(t => t.workTrackingCode === tc)!;
  const described = (tc: string, who: string) => `Auto-created from work request ${tc}. Requester: ${who}.`;
  const erase = () => eraseOwner(s, NODE, p.alice, config);

  it('names the pseudonym of the work row in an open and in a finished task, whoever of the account asked', async () => {
    const open = await accepted(p.star);
    const finished = await accepted(p.aliceGhii);
    await s.transitionWorkStatus(finished, ['accepted'], 'delivered', now());
    await s.updateAgentTask((await taskOf(finished)).id, { status: 'done' });
    const before = await taskOf(open);
    expect(before.description).toBe(described(open, p.star));

    await erase();
    const [openWork, finishedWork] = [await s.getWork(open), await s.getWork(finished)];
    expect(openWork!.requesterGaii).toMatch(PSEUDONYM);
    expect([openWork!.status, finishedWork!.status]).toEqual(['cancelled', 'delivered']);
    // Nothing but the name changed: not the status, the title, the todos or the times of the task.
    expect(await taskOf(open)).toEqual({ ...before, description: described(open, openWork!.requesterGaii) });
    expect((await taskOf(finished)).description).toBe(described(finished, finishedWork!.requesterGaii));
    expect((await taskOf(finished)).status).toBe('done');
    expect(JSON.stringify(await s.listAgentTasks(worker))).not.toContain(p.aliceGhii);
  });

  it('leaves the task of a requester who was not erased, and the task of an agent its owner deleted', async () => {
    const carol = `carol#carol-${randomUUID().slice(0, 6)}@${NODE}`;
    const kept = await accepted(carol);
    const scouts = await accepted(p.scout);
    await s.deleteAgent(p.scout);
    expect((await taskOf(scouts)).description).toBe(described(scouts, p.scout));
    await erase();
    expect((await taskOf(kept)).description).toBe(described(kept, carol));
  });

  it('keeps what a person wrote: the text the provider added, and the words of the request', async () => {
    const tc = await accepted(p.aliceGhii, { text: `Write to ${p.aliceGhii}.` });
    const other = await accepted(p.aliceGhii);
    await s.updateAgentTask((await taskOf(tc)).id, { description: `${described(tc, p.aliceGhii)}\nCall ${p.aliceGhii} first.` });
    await s.updateAgentTask((await taskOf(other)).id, { description: `My own words about ${p.aliceGhii}.` });
    await erase();
    const { requesterGaii } = (await s.getWork(tc))!;
    expect((await taskOf(tc)).description).toBe(`${described(tc, requesterGaii)}\nCall ${p.aliceGhii} first.`);
    expect((await taskOf(tc)).scope).toEqual([{ name: 'text', value: `Write to ${p.aliceGhii}.`, type: 'text' }]);
    expect((await taskOf(other)).description).toBe(`My own words about ${p.aliceGhii}.`);
  });

  it('finds the name an older version wrote, the bare account name', async () => {
    const tc = await accepted(p.aliceGhii);
    await s.updateAgentTask((await taskOf(tc)).id, { description: described(tc, p.alice) });
    await erase();
    expect((await taskOf(tc)).description).toBe(described(tc, (await s.getWork(tc))!.requesterGaii));
  });

  it('covers a task whose creation the erasure overtakes', async () => {
    const tc = await work(p.aliceGhii);
    const held = holdFirst(s, 'createAgentTask', 'before');
    try {
      await eraseDuring(s, p, held, acceptWork({ storage: s, config }, worker, tc));
    } finally { held.restore(); }
    const { requesterGaii } = (await s.getWork(tc))!;
    expect(requesterGaii).toMatch(PSEUDONYM);
    expect((await taskOf(tc)).description).toBe(described(tc, requesterGaii));
  });

  it('covers the notice of the work that waits for a personal node, and no other notice', async () => {
    const [hers, other] = [await work(p.aliceGhii), await work(`carol@${NODE}`)];
    const node = `pn-${randomUUID().slice(0, 8)}`;
    const notice = (id: string, tc: string, fromGaii: string, type = 'work_assignment') => s.createMailboxItem({
      id, personalNodeId: node, type, fromGaii, toGaii: worker, payload: JSON.stringify({ event: 'work.assigned', tracking_code: tc }),
      sizeBytes: 1, retentionDays: 7, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now(),
    } as never);
    const ids = [`mb-${node}-1`, `mb-${node}-2`];
    await notice(ids[0]!, hers, p.aliceGhii);
    await notice(ids[1]!, other, `carol@${NODE}`);
    await erase();
    expect((await s.getMailboxItem(ids[0]!))!.fromGaii).toBe((await s.getWork(hers))!.requesterGaii);
    expect((await s.getMailboxItem(ids[1]!))!.fromGaii).toBe(`carol@${NODE}`);
  });
});

describe.runIf(names.includes('postgres-kysely'))('postgres-kysely: migration 0183 on a database whose requester was erased before this version', () => {
  it('puts the pseudonym in the composed sentence, keeps what follows it, and changes no other task', async () => {
    const s = storageOf('postgres-kysely');
    const { pool } = s as unknown as { pool: { query(text: string): Promise<unknown> } };
    const pseudonym = `erased:${'cd34'.repeat(6)}`;
    const [gone, here] = [`tc-${randomUUID()}`, `tc-${randomUUID()}`];
    const [mine, theirs] = [`t-${gone}`, `t-${here}`];
    const agent = `worker#bob-${randomUUID().slice(0, 6)}@${NODE}`;
    const said = (tc: string, who: string) => `Auto-created from work request ${tc}. Requester: ${who}.\nCall alice@my.node. first.`;
    for (const [tc, who, id] of [[gone, pseudonym, mine], [here, 'alice@my.node', theirs]] as const) {
      await s.createWork({
        trackingCode: tc, status: 'delivered', actionId: 'a', providerGaii: agent, requesterGaii: who, input: {},
        cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 }, ttlExpiresAt: now(), createdAt: now(), updatedAt: now(),
      } as never);
      await s.createAgentTask({
        id, agentGaii: agent, ownerGaii: `bob@${NODE}`, title: 'Work', description: said(tc, 'alice@my.node'), scope: [], rules: [],
        verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'done', workTrackingCode: tc, createdAt: now(), updatedAt: now(),
      } as never);
    }
    const file = readFileSync(new URL('../../src/storage/providers/postgres-kysely/migrations/0183_work_task_requester.sql', import.meta.url), 'utf8');
    for (let again = 0; again < 2; again++) {
      await pool.query(file);
      expect((await s.getAgentTask(mine))!.description).toBe(said(gone, pseudonym));
      expect((await s.getAgentTask(theirs))!.description).toBe(said(here, 'alice@my.node'));
    }
  });
});

describe('sqlite: a database whose requester was erased before this version', () => {
  it('gets the pseudonym in the task at the next start, and only there', async () => {
    const file = join(tmpdir(), `work-task-erased-${randomUUID()}.db`);
    const row = (tc: string, requesterGaii: string) => ({
      trackingCode: tc, status: 'delivered', actionId: 'a', providerGaii: 'worker#bob@n', requesterGaii, input: {},
      cost: { toll: 0, networkFee: 0, total: 0, inEscrow: 0 }, ttlExpiresAt: now(), createdAt: now(), updatedAt: now(),
    });
    const task = (tc: string) => ({
      id: `t-${tc}`, agentGaii: 'worker#bob@n', ownerGaii: 'bob@n', title: 'Work', description: `Auto-created from work request ${tc}. Requester: alice@my.node.`,
      scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'done', workTrackingCode: tc, createdAt: now(), updatedAt: now(),
    });
    const pseudonym = `erased:${'ab12'.repeat(6)}`;
    try {
      const first = new SqliteStorage(file);
      for (const [tc, who] of [['tc-gone', pseudonym], ['tc-here', 'alice@my.node']] as const) {
        await first.createWork(row(tc, who) as never);
        await first.createAgentTask(task(tc) as never);
      }
      first.close();
      const second = new SqliteStorage(file);
      const [gone, here] = [await second.getAgentTask('t-tc-gone'), await second.getAgentTask('t-tc-here')];
      second.close();
      expect(gone!.description).toBe(`Auto-created from work request tc-gone. Requester: ${pseudonym}.`);
      expect(here!.description).toBe('Auto-created from work request tc-here. Requester: alice@my.node.');
    } finally {
      for (const end of ['', '-wal', '-shm']) rmSync(`${file}${end}`, { force: true });
    }
  });
});
