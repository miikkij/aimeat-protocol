/**
 * @file test/unit/erasure-schedule-run-log.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The run log of an erased person's schedules goes with the schedules (security review
 *   portion 61a, coherence Q2). The erasure deleted the person's schedules and kept every run-log row of
 *   them, with the schedule's name, the memory keys each run read and wrote and its error, until the
 *   30-day prune. And a run that ended while the erasure ran wrote its row after it. Now the step
 *   `scheduled_jobs` deletes each schedule's run log by its id, and a run's row is stored only while the
 *   account it ran for stands (services/account/late-write.ts). The use kept: another person's run log
 *   stays, and a run of a standing account is logged. On SQLite and, when DATABASE_URL is set, on
 *   PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/erasure-schedule-run-log.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-29 — The run log of a schedule deleted before the erasure goes too, and an ordinary
 *     delete of a schedule keeps its log (security review portion 92, I-3).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 61a, coherence Q2).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});
vi.mock('../../src/services/message/send.js', () => ({ sendDirectMessage: vi.fn(async () => ({})) }));
vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => ({ stored: true })) }));

import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, type TestStorage } from './erasure-test-kit.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('erasure-schedule-run-log');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE } as AimeatConfig;

describe.each(names)('%s', (which) => {
  beforeEach(() => setThisNodeId(NODE));

  /** A schedule of `ownerGhii`, made by `madeBy`, and a scheduler that runs it. */
  async function schedule(s: TestStorage, ownerGhii: string, madeBy = ownerGhii) {
    const at = new Date().toISOString();
    const record: ScheduledJobRecord = {
      id: `sched-${randomUUID()}`, name: 'morning summary', type: 'refinery', cron: '0 7 * * *', enabled: true,
      createdBy: madeBy, ownerScope: ownerGhii, createdAt: at, updatedAt: at,
    } as ScheduledJobRecord;
    await s.createScheduledJob(record);
    const scheduler = new Scheduler({ nodeId: NODE } as never, s);
    scheduler.registerKindExecutor('refinery', async () => ({ reads: ['notes.daily'], writes: ['summary.today'] }));
    return { scheduler, id: record.id };
  }
  const logOf = async (s: TestStorage, jobId: string) => s.listExecutionLogs({ jobId, limit: 50 });

  it('the erasure deletes the run log of the person\'s schedules, and another person\'s stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const alice = await schedule(s, p.aliceGhii);
    const bob = await schedule(s, p.bobGhii);
    expect((await alice.scheduler.triggerNow(alice.id)).code).toBe('ran');
    expect((await bob.scheduler.triggerNow(bob.id)).code).toBe('ran');
    expect(await logOf(s, alice.id)).toHaveLength(1);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await s.getScheduledJob(alice.id)).toBeNull();
    expect(await logOf(s, alice.id), 'the run log of the erased schedule').toHaveLength(0);
    expect(await logOf(s, bob.id), 'bob\'s run log').toHaveLength(1);
  }, 60_000);

  it('a run that ends while the erasure runs writes no row for the schedule that is gone', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const alice = await schedule(s, p.aliceGhii);
    // The run has found the account standing and now writes its result; the erasure runs meanwhile.
    const held = holdFirst(s, 'updateScheduledJob', 'before', a => a[0] === alice.id);
    const running = alice.scheduler.triggerNow(alice.id);
    await held.began;
    const erasing = eraseOwner(s, NODE, p.alice, config);
    await settledOrWaiting(erasing);
    held.release();
    await Promise.all([running, erasing]);
    held.restore();
    expect(await s.getScheduledJob(alice.id)).toBeNull();
    expect(await logOf(s, alice.id), 'a run-log row after the erasure').toHaveLength(0);
  }, 60_000);

  it('the run log of a schedule deleted before the erasure goes too, also one an agent made', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const alice = await schedule(s, p.aliceGhii);
    const agents = await schedule(s, p.aliceGhii, p.star);
    const standing = await schedule(s, p.aliceGhii);
    const bob = await schedule(s, p.bobGhii);
    for (const j of [alice, agents, standing, bob]) expect((await j.scheduler.triggerNow(j.id)).code).toBe('ran');
    for (const j of [alice, agents, bob]) await s.deleteScheduledJob(j.id);
    expect(await logOf(s, alice.id), 'use kept: a deleted schedule keeps its log for the operator').toHaveLength(1);
    expect(await logOf(s, agents.id)).toHaveLength(1);

    await eraseOwner(s, NODE, p.alice, config);
    expect(await logOf(s, alice.id), 'the deleted schedule\'s run log').toHaveLength(0);
    expect(await logOf(s, agents.id), 'the run log of the agent\'s deleted schedule').toHaveLength(0);
    expect(await logOf(s, standing.id)).toHaveLength(0);
    expect(await logOf(s, bob.id), 'another person\'s deleted schedule').toHaveLength(1);
  }, 60_000);

  it('use kept: the run log of the node\'s own job names no account and stays', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const id = `core-${randomUUID()}`, at = new Date().toISOString();
    await s.createScheduledJob({ id, name: 'own job', type: 'core', cron: '0 3 * * *', enabled: true, createdBy: 'system', createdAt: at, updatedAt: at } as ScheduledJobRecord);
    await s.createExecutionLog({ id: randomUUID(), jobId: id, jobName: 'own job', type: 'core', trigger: 'cron', result: 'success', durationMs: 1, memoryReads: [], memoryWrites: [], createdAt: at });
    expect(await s.deleteExecutionLogsOfAccount([])).toBe(0);
    await eraseOwner(s, NODE, p.alice, config);
    expect(await logOf(s, id)).toHaveLength(1);
  }, 60_000);

  it('use kept: a run of a standing account is logged with what it read and wrote', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const bob = await schedule(s, p.bobGhii);
    await bob.scheduler.triggerNow(bob.id);
    const [row] = await logOf(s, bob.id);
    expect(row).toMatchObject({ jobId: bob.id, result: 'success', memoryReads: ['notes.daily'], memoryWrites: ['summary.today'] });
  });
});
