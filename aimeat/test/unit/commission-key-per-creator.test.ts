/**
 * @file test/unit/commission-key-per-creator.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An `idempotency_key` on a new task belongs to the caller that sent it: two agents of one
 *   owner that both send `daily-1` to the same agent order two jobs. The uses kept: a caller that sends
 *   its own key again gets the task it has, and the same title and description without a key is one
 *   job whoever sends it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/commission-key-per-creator.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { createTask } from '../../src/services/task/task-write.js';

requirePostgresWhenAsked('commission-key-per-creator');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
beforeAll(() => setThisNodeId(NODE));

describe.each(names)('%s', (which) => {
  async function setup() {
    const storage = storageOf(which);
    const p = await people(storage);
    const order = async (by: string, body: Record<string, unknown>) => {
      const made = await createTask({ storage, config }, {
        agent: { owner: p.alice, mode: 'interactive' }, agentGaii: p.star, agentName: 'star',
        creator: { gaii: by, sub: by, owner: p.alice }, actor: by, body,
      } as unknown as Parameters<typeof createTask>[1]);
      if (!made.ok) throw new Error(`${made.code}: ${made.message}`);
      return { again: made.deduplicated, task: (await storage.getAgentTask(made.task.id))! };
    };
    return { p, order };
  }

  it('two callers that send the same key to one agent order two jobs', async () => {
    const { p, order } = await setup();
    const report = await order(p.scout, { title: 'Morning report', description: 'Numbers of the day', idempotency_key: 'daily-1' });
    const cleaning = await order(p.aliceGhii, { title: 'Clean the list', description: 'Old rows out', idempotency_key: 'daily-1' });
    expect(cleaning).toMatchObject({ again: false, task: { title: 'Clean the list', createdBy: p.aliceGhii } });
    expect(cleaning.task.id).not.toBe(report.task.id);
  });

  it('use kept: a caller that sends its key again gets the task it has, also with other words', async () => {
    const { p, order } = await setup();
    const first = await order(p.scout, { title: 'Order 1', description: 'first wording', idempotency_key: 'order-4711' });
    const second = await order(p.scout, { title: 'Order 1 again', description: 'other wording', idempotency_key: ' order-4711 ' });
    expect(second).toMatchObject({ again: true, task: { id: first.task.id, title: 'Order 1' } });
  });

  it('use kept: the same words without a key are one job, whoever sends them', async () => {
    const { p, order } = await setup();
    const first = await order(p.scout, { title: 'Summarise the week', description: 'All of it' });
    const second = await order(p.aliceGhii, { title: 'summarise  the week', description: 'all of it' });
    expect(second).toMatchObject({ again: true, task: { id: first.task.id } });
  });
});
