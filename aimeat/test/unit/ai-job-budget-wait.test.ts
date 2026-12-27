/**
 * @file test/unit/ai-job-budget-wait.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A background job whose model call must wait for the account's calls in flight
 *   (src/services/ai/budget-hold.ts) is queued again and holds no slot, so another account's job starts
 *   (src/services/ai-jobs/service.ts run; security review portion 31, round 5). Proven before the fix:
 *   with two slots, two waiting jobs of alice kept bob's job from starting. The count of the slots is
 *   read after each way a job can end: done, cancelled, erased, failed.
 * @structure slots and state while a job waits · how a waiting job ends · an AI function's job
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-job-budget-wait.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial, with the fix.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
import { jsonAnswer, providerNet, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { addBob, answered, busyNode, longCall, pause, sentWith, until, LONG, type BusyNode } from '../helpers/budget-busy.js';
import { checkDefinition, functionRef } from '../../src/services/ai-functions-record/definition.js';
import { quotaUsed } from '../../src/services/ai-functions/internal/quota.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { AiJobService } from '../../src/services/ai-jobs/service.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';

let up: BusyNode;
let node: AiUnitNode;
let jobs: AiJobService;
let n = 0;
async function start(over: Parameters<typeof busyNode>[1] = {}): Promise<void> {
    up = await busyNode(`aimeat-job-wait-${n++}`, over);
    node = up.node;
    jobs = new AiJobService({ ...node.config, aiJobSlots: 2 }, node.storage);
}
afterEach(async () => { up.open(); await up.first; await pause(50); await node.close(); });

const go = async (i: number, owner = node.owner, over: Record<string, unknown> = {}): Promise<string> =>
    (await jobs.startJob({ prompt: `Item ${owner.split('@')[0]} ${i}`, result_key: `out.${i}`, ...over } as never, { ownerGhii: owner, createdBy: owner })).job_id;
const job = async (id: string, owner = node.owner) => (await jobs.getJob(owner, id)) as Record<string, unknown> | null;
const isNow = (id: string, state: string, owner = node.owner) => until(async () => (await job(id, owner))?.state === state);
/** The job as storage has it: what another process and a restart read. */
const kept = async (id: string) => (await node.storage.getMemory(node.owner, `ai.jobs.${id}`))?.value as Record<string, unknown> | undefined;
const waits = (id: string) => until(async () => typeof (await job(id))?.waiting === 'string');
const noneRuns = () => expect(jobs.stats()).toMatchObject({ running: 0, waiting: 0, live: 0 });

describe('a job whose call waits for the budget', () => {
    it('DENIAL: it holds no slot, so another account\'s job starts', async () => {
        await start();
        const bob = await addBob(node);
        await go(1);
        await go(2);
        await pause(150);
        const his = await go(1, bob);
        expect(await isNow(his, 'done', bob)).toBe(true);
        expect(sentWith('Item alice')).toBe(0);
        expect(jobs.stats()).toMatchObject({ running: 0, live: 2 });
    });

    it('DENIAL: it does not say it runs: it is queued, with the reason, here and in storage', async () => {
        await start();
        const id = await go(1);
        expect(await waits(id)).toBe(true);
        for (const seen of [await job(id), await kept(id)]) {
            expect(seen).toMatchObject({ state: 'queued', waiting: expect.stringMatching(/hold the rest of today's AI budget/) });
            expect(seen).not.toHaveProperty('started_at');
        }
    });

    it('KEPT: the waiting jobs all run when there is room, and no reason stays on them', async () => {
        await start();
        const ids = [await go(1), await go(2), await go(3), await go(4), await go(5)];
        await pause(150);
        up.open();
        for (const id of ids) expect(await isNow(id, 'done')).toBe(true);
        expect(sentWith('Item alice')).toBe(5);
        for (const id of ids) expect(await job(id)).not.toHaveProperty('waiting');
        expect((await node.storage.getMemory(node.owner, 'out.3'))?.value).toBe('Hei');
        noneRuns();
    });

    it('KEPT: a job of an app under its own cap waits for that app\'s calls, and says so', async () => {
        await start({ settings: { daily_budget_usd: 50, app_quotas: { 'notes.html': { daily_usd: 0.02 } } }, appId: 'notes.html' });
        const same = await go(1, node.owner, { app_id: 'notes.html' });
        const other = await go(2, node.owner, { app_id: 'maps.html' });
        expect(await isNow(other, 'done')).toBe(true);
        expect(await job(same)).toMatchObject({ state: 'queued', waiting: expect.stringMatching(/AI budget of this app/) });
        up.open();
        expect(await isNow(same, 'done')).toBe(true);
    });

    it('KEPT: a transcription waits and runs too', async () => {
        await start();
        const others = providerNet.answer;
        const heard = () => providerNet.sent.filter(c => /transcri/.test(c.url)).length;
        providerNet.answer = c => (/transcri/.test(c.url) ? jsonAnswer({ text: 'Hello', usage: { seconds: 1, cost: 0.0005 } }) : others(c));
        await node.storage.createStorageFile({
            key: 'a.mp3', ownerGaii: node.owner, visibility: 'private', mimeType: 'audio/mpeg', size: 64, data: Buffer.alloc(64), tags: [], createdAt: new Date().toISOString(),
        } as never);
        const id = await go(1, node.owner, { op: 'transcribe', prompt: undefined, audio_key: 'a.mp3', model: 'stub/hear' });
        expect(await waits(id)).toBe(true);
        expect(heard()).toBe(0);
        up.open();
        expect(await isNow(id, 'done'), JSON.stringify(await job(id))).toBe(true);
        expect(heard()).toBe(1);
    });
});

describe('how a waiting job ends', () => {
    it('KEPT: a cancel ends it at once, nothing is sent, and its slot count is right', async () => {
        await start();
        const id = await go(1);
        await waits(id);
        expect(await Promise.race([jobs.cancelJob(node.owner, id), pause(1000).then(() => 'still waiting')])).toMatchObject({ state: 'cancelled' });
        noneRuns();
        up.open();
        await up.first;
        await pause(200);
        expect(sentWith('Item')).toBe(0);
        expect((await job(id))?.state).toBe('cancelled');
        // Two slots are still two: two jobs run side by side, and a third waits its turn.
        await start({ idle: true, settings: { daily_budget_usd: 50 }, provider: async () => { await pause(200); return answered(); } });
        await Promise.all([go(1), go(2), go(3)]);
        await until(() => sentWith('Item') === 2);
        expect(jobs.stats()).toMatchObject({ running: 2, waiting: 1 });
        await until(() => jobs.stats().live === 0);
        noneRuns();
    });

    it('DENIAL: its account erased meanwhile, nothing is sent and nothing is written under the name', async () => {
        await start();
        await go(1);
        await go(2);
        await pause(150);
        await eraseOwner(node.storage, node.config.nodeId, 'alice', node.config);
        up.open();
        await up.first;
        expect(await until(() => jobs.stats().live === 0)).toBe(true);
        expect(sentWith('Item')).toBe(0);
        expect((await node.storage.listMemory(node.owner)).map(r => r.key).filter(k => k.startsWith('ai.jobs') || k.startsWith('out.'))).toEqual([]);
        noneRuns();
    });

    it('KEPT: a budget that is really spent by then ends it failed with the refusal', async () => {
        await start({ settings: { daily_budget_usd: 0.02 } });
        const id = await go(1);
        await waits(id);
        const day = `ai-usage.${node.owner}.${new Date().toISOString().slice(0, 10)}`;
        const usage = (await node.storage.getMemory(node.owner, day))!;
        await node.storage.setMemory({ ...usage, value: { ...(usage.value as object), total_cost_usd: 5 } });
        up.open();
        expect(await isNow(id, 'failed')).toBe(true);
        expect(await job(id)).toMatchObject({ error: { code: 'QUOTA_EXHAUSTED', status: 402 } });
        expect(sentWith('Item')).toBe(0);
        noneRuns();
    });

    it('KEPT: a provider that fails ends it failed, and the next job runs', async () => {
        let fail = true;
        await start({ provider: () => (fail ? jsonAnswer({ error: { message: 'down' } }, 400) : answered()) });
        const id = await go(1);
        await waits(id);
        up.open();
        expect(await isNow(id, 'failed')).toBe(true);
        noneRuns();
        fail = false;
        expect(await isNow(await go(2), 'done')).toBe(true);
    });

    it('DENIAL: a stopping node sends nothing for it and leaves it queued for the next start', async () => {
        await start();
        const id = await go(1);
        await waits(id);
        await jobs.markStoppingJobs();
        up.open();
        await up.first;
        await pause(200);
        expect(sentWith('Item')).toBe(0);
        expect(await kept(id)).toMatchObject({ state: 'queued' });
        // The next start takes it back and runs it.
        jobs = new AiJobService({ ...node.config, aiJobSlots: 2 }, node.storage);
        await jobs.reconcileAfterRestart();
        expect(await isNow(id, 'done')).toBe(true);
    });
});

describe('a waiting job of an AI function', () => {
    /** alice's function `shout`, paid by its caller, or by alice with two runs a day for each caller. */
    async function plantShout(paidByAlice: boolean): Promise<string> {
        const r = checkDefinition({
            title: 'T', summary: 'S', name: 'shout', version: '1.0.0', prompt: 'Say it louder.',
            input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } }, required: ['upper'] },
            ...(paidByAlice ? { payers: { allowed: ['owner'] }, quota: { perCaller: 2, period: 'day' } } : {}),
        });
        if (!r.ok) throw new Error(r.message);
        const at = new Date().toISOString();
        await functionRecords(node.storage).put(node.owner, 'shout', {
            spec: 'aimeat.ai-function/v1', name: 'shout', ownerGhii: node.owner, current: '1.0.0', createdAt: at, updatedAt: at,
            versions: [{ version: '1.0.0', def: r.value, publishedAt: at, publishedBy: node.owner }],
        });
        await upsertRow(node.storage, rowFor('alice', node.owner, r.value, { visibility: paidByAlice ? 'public' : 'private', status: 'active', now: at }));
        return functionRef('alice', 'shout');
    }
    const LOUD = '{"upper":"HEI"}';

    it('DENIAL: it holds no slot either, and runs when there is room', async () => {
        await start({ provider: b => (b.includes('louder') ? answered(0.0005, LOUD) : answered()) });
        const id = await plantShout(false);
        const bob = await addBob(node);
        const ids = [1, 2].map(i => go(i, node.owner, { prompt: undefined, function: { id, input: { text: 'hei' } } }));
        const mine = await Promise.all(ids);
        await pause(150);
        expect(await isNow(await go(1, bob), 'done', bob)).toBe(true);
        expect(sentWith('louder')).toBe(0);
        up.open();
        for (const one of mine) expect(await isNow(one, 'done')).toBe(true);
        expect((await node.storage.getMemory(node.owner, 'out.1'))?.value).toMatchObject({ upper: 'HEI' });
        noneRuns();
    });

    it('DENIAL: its waits use up none of the caller\'s runs of a function somebody else pays for', async () => {
        await start({ provider: b => (b.includes('louder') ? answered(0.0005, LOUD) : answered()) });
        const id = await plantShout(true);
        const bob = await addBob(node);
        const quota = { perCaller: 2, period: 'day' as const, overflow: 'refuse' as const };
        const one = await go(1, bob, { prompt: undefined, function: { id, input: { text: 'hei' } } });
        await pause(200);
        expect(await quotaUsed(node.storage, node.owner, 'shout', quota, bob)).toBe(0);
        // Woken, and refused again by another call of alice that was sent first.
        providerNet.sent.length = 0;
        const again = longCall(node);
        up.open();
        expect(await again).toBe('QUOTA_EXHAUSTED');
        expect(sentWith(LONG)).toBe(0);
        expect(await isNow(one, 'done', bob)).toBe(true);
        expect(await quotaUsed(node.storage, node.owner, 'shout', quota, bob)).toBe(1);
        expect(await isNow(await go(2, bob, { prompt: undefined, function: { id, input: { text: 'hei' } } }), 'done', bob)).toBe(true);
    });
});
