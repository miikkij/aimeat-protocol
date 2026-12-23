/**
 * @file test/unit/admin-schedule-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's change of a scheduled job (PATCH /v1/admin/scheduler/jobs/:id): a time
 *   the scheduler cannot read, or a value of another type, is refused before anything is written, so
 *   the job keeps its time and goes on. A readable time, on and off are written as before
 *   (security review portion 45, F-469ef9da83).
 * @usage pnpm exec vitest run test/unit/admin-schedule-change.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { adminSchedulerRouter } from '../../src/routes/admin/scheduler.js';
import { Scheduler } from '../../src/services/scheduler.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

let node: AdminNode;
let scheduler: Scheduler;
const JOB = 'core:nightly-check';
const PATH = `/v1/admin/scheduler/jobs/${encodeURIComponent(JOB)}`;
const TIME = '0 3 * * *';

beforeAll(async () => {
  node = await startAdminNode('schedule-change', (config, storage) => {
    scheduler = new Scheduler(config, storage);
    return [adminSchedulerRouter(config, storage, scheduler)];
  });
}, 60_000);

afterAll(async () => {
  scheduler.stop();
  await node.stop();
});

beforeEach(async () => {
  await node.storage.deleteScheduledJob(JOB);
  const now = new Date().toISOString();
  await node.storage.createScheduledJob({
    id: JOB, name: JOB, type: 'core', coreHandler: 'nightly-check', cron: TIME, enabled: true, createdBy: 'system', createdAt: now, updatedAt: now,
  } as never);
  await scheduler.reschedule(JOB);
});

const stored = async () => {
  const job = (await node.storage.getScheduledJob(JOB))!;
  return { cron: job.cron, enabled: job.enabled };
};

describe('a change the scheduler cannot carry out is refused before the write', () => {
  const wrong: Array<[string, Record<string, unknown>, string]> = [
    ['a time that is no cron expression', { cron: 'every night' }, 'INVALID_CRON'],
    ['an hour that does not exist', { cron: '0 27 * * *' }, 'INVALID_CRON'],
    ['an empty time', { cron: '' }, 'INVALID_CRON'],
    ['a time that is a number', { cron: 5 }, 'INVALID_CRON'],
    ['a time that is null', { cron: null }, 'INVALID_CRON'],
    ['on as a word', { enabled: 'yes' }, 'VALIDATION_ERROR'],
    ['on as null', { enabled: null }, 'VALIDATION_ERROR'],
    ['a right switch beside a wrong time', { enabled: false, cron: 'every night' }, 'INVALID_CRON'],
  ];
  it.each(wrong)('%s', async (_name, body, code) => {
    const answer = await node.call('PATCH', PATH, node.opToken, body);
    expect([answer.status, answer.body.error?.code]).toEqual([400, code]);
    expect(await stored()).toEqual({ cron: TIME, enabled: true });
  });
});

describe('use kept', () => {
  it('a readable time is written and the job runs on it', async () => {
    const answer = await node.call('PATCH', PATH, node.opToken, { cron: '30 4 * * 1' });
    expect(answer.status).toBe(200);
    expect(answer.body.data.job.cron).toBe('30 4 * * 1');
    expect(await stored()).toEqual({ cron: '30 4 * * 1', enabled: true });
  });

  it('the special time of an extension\'s start is written', async () => {
    expect((await node.call('PATCH', PATH, node.agentToken, { cron: '@activate' })).status).toBe(200);
    expect(await stored()).toEqual({ cron: '@activate', enabled: true });
  });

  it('off and on are written, and the time stays', async () => {
    expect((await node.call('PATCH', PATH, node.opToken, { enabled: false })).status).toBe(200);
    expect(await stored()).toEqual({ cron: TIME, enabled: false });
    expect((await node.call('PATCH', PATH, node.opToken, { enabled: true })).status).toBe(200);
    expect(await stored()).toEqual({ cron: TIME, enabled: true });
  });

  it('a person who is no operator is refused, and nothing changes', async () => {
    expect((await node.call('PATCH', PATH, node.aliceToken, { enabled: false })).status).toBe(403);
    expect(await stored()).toEqual({ cron: TIME, enabled: true });
  });
});
