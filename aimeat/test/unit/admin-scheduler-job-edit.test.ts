/**
 * @file test/unit/admin-scheduler-job-edit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's edit and delete of a scheduled job (routes/admin/scheduler.ts; security
 *   review portion 40, C5 and C7), on the route itself with no body check before it, as on a node whose
 *   `security.request_body_check` only observes:
 *   - refused: an `enabled` that is no boolean and a cron the scheduler cannot read; the job stays;
 *   - a deleted job takes the instruction the node kept for it along;
 *   - kept: a stored cron no check would take today is sent back unchanged with a pause; a new time.
 *   Over HTTP on a whole node: test/e2e-core-jobs.ts, phase 8.
 * @usage cd aimeat && pnpm exec vitest run test/unit/admin-scheduler-job-edit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Router } from 'express';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import { adminSchedulerRouter } from '../../src/routes/admin/scheduler.js';
import { HOLD_PREFIX } from '../../src/services/schedule/instruction-hold.js';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';

const ID = 'job-1';
const NODE = 'aimeat-job-edit-001';
let node: AiUnitNode;
let armed: string[];

beforeEach(async () => {
    armed = [];
    const scheduler = { reschedule: async (id: string) => { armed.push(id); }, removeJob: () => undefined } as unknown as Scheduler;
    // The helper signs alice in as an owner; the operator's session carries the operator role.
    const asOperator = Router();
    asOperator.use((req, _res, next) => { req.auth = { ...req.auth!, roles: ['owner', 'operator'] }; next(); });
    node = await aiUnitNode({ nodeId: NODE, settings: null, routers: (config, storage) => [asOperator, adminSchedulerRouter(config, storage, scheduler)] });
});
afterEach(() => node.close());

async function job(over: Partial<ScheduledJobRecord> = {}): Promise<void> {
    const at = new Date().toISOString();
    await node.storage.createScheduledJob({
        id: ID, name: 'Digest', type: 'ai', cron: '0 5 * * *', enabled: true, createdBy: node.owner, ownerScope: node.owner,
        createdAt: at, updatedAt: at, nextRunAt: at, input: { prompt: 'Read.' }, ...over,
    });
}
const send = async (method: string, body?: unknown) => {
    const res = await fetch(`${node.base}/v1/admin/scheduler/jobs/${ID}`, {
        method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await res.json() as { error?: { code?: string; message?: string } };
    return { status: res.status, code: json.error?.code, message: json.error?.message };
};
const row = async () => (await node.storage.getScheduledJob(ID))!;

describe('the operator edits and deletes a job', () => {
    it.each(['false', 'true', 0, 1, null, {}])('enabled %j is refused, and the job stays on', async (enabled) => {
        await job();
        expect(await send('PATCH', { enabled })).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
        expect(await row()).toMatchObject({ enabled: true, cron: '0 5 * * *' });
        expect(armed).toEqual([]);
    });

    it.each(['not a cron', '61 * * * *', '0 0 30 2 *', '', 5, null])('cron %j is refused with the reason, and the job keeps its time', async (cron) => {
        await job();
        const out = await send('PATCH', { cron, enabled: false });
        expect(out).toMatchObject({ status: 400, code: 'INVALID_CRON' });
        expect(out.message).toContain('0 5 * * *');
        expect(await row()).toMatchObject({ enabled: true, cron: '0 5 * * *' });
    });

    it('the deleted job\'s kept instruction goes with it', async () => {
        await job();
        await node.record(HOLD_PREFIX + ID, { request_id: '', by: 'x', at: 'now', input: 'f', previous_input: { prompt: 'EARLIER' } }, `system@${NODE}`);
        expect(await send('DELETE')).toMatchObject({ status: 200 });
        expect((await node.storage.listAllMemory({ prefix: HOLD_PREFIX, archived: 'include' })).items).toEqual([]);
        expect(await node.storage.listDeletedMemory(`system@${NODE}`)).toEqual([]);
    });

    it('USE KEPT: a new time is stored and armed; a pause clears the next run', async () => {
        await job();
        expect(await send('PATCH', { cron: '0 6 * * *' })).toMatchObject({ status: 200 });
        expect(await row()).toMatchObject({ enabled: true, cron: '0 6 * * *' });
        expect(armed).toEqual([ID]);
        expect(await send('PATCH', { enabled: false })).toMatchObject({ status: 200 });
        expect((await row()).enabled).toBe(false);
        expect((await row()).nextRunAt ?? null).toBeNull();
    });

    it('USE KEPT: a job stored with a time no check takes today is paused, also when its time is sent back with it', async () => {
        await job({ cron: 'not a cron' });
        expect(await send('PATCH', { cron: 'not a cron', enabled: false })).toMatchObject({ status: 200 });
        expect(await row()).toMatchObject({ enabled: false, cron: 'not a cron' });
    });
});
