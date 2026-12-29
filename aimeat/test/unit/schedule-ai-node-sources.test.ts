/**
 * @file test/unit/schedule-ai-node-sources.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An `ai` schedule that reads a list of the node (`input_sources`) and has its answer sent
 *   to the owner (`deliver`): services/schedule/source-ids.ts, node-sources.ts, kind-input.ts, ai-job.ts,
 *   instruction-hold.ts, services/task/result-delivery.ts and services/home/server-work.ts.
 *   - the owner's own schedule gives the model their late invoices, and an invoice that is not late
 *     stays out; the answer is in the owner's notifications with a link that opens the work;
 *   - an agent without the permission of a list, or without notifications:send, is refused when the
 *     schedule is made or edited, and again at the fire when the permission is gone;
 *   - an unknown list is refused, and an edit that does not name `deliver` keeps it;
 *   - a sibling agent's new instruction to a schedule that reads such a list waits for the owner;
 *   - the Agents page's read lists the schedule with its newest answer.
 *   SQLite in memory; the model is a stand-in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-ai-node-sources.test.ts
 * @version-history
 *   2026-12-30 — The days late are counted on the seller's calendar, also just after midnight.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});

const model = vi.hoisted(() => ({ asked: [] as string[], says: 'Bob Oy is late. Ask them today.' }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
    ...await original<Record<string, unknown>>(),
    completeForOwner: vi.fn(async (_s: unknown, _c: unknown, _o: unknown, input: { prompt: string }) => {
        model.asked.push(input.prompt);
        return { content: model.says, model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
    }),
}));

import { functionNode, NODE, type FunctionNode } from './ai-functions/function-node.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { createScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import { instructionHoldAtFire } from '../../src/services/schedule/instruction-hold.js';
import { withDeliver } from '../../src/services/task/result-delivery.js';
import { readServerWork } from '../../src/services/home/server-work.js';
import { createDraft, send } from '../../src/services/finance/invoice-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';

const ALICE = `alice@${NODE}`;
const BASE = ['ai:use', 'memory:read', 'memory:write', 'task:write'];
const FULL = [...BASE, 'finance:read', 'organism:read', 'notifications:send'];
const person: ScheduleWriteCaller = { owner: 'alice', identity: ALICE, isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
const agentCaller = (name: string, scopes: string[]): ScheduleWriteCaller => ({ owner: 'alice', identity: `${name}#${ALICE}`, isOwnerSession: false, scopes, roles: ['agent'] });

let n: FunctionNode;
beforeEach(async () => {
    resetVatSeedCache();
    model.asked = [];
    n = functionNode();
    await n.account('alice');
});
afterEach(() => { n.close(); });

const deps = () => ({ storage: n.storage, config: n.config, scheduler: null });
const LATE = { kind: 'ai', cron: '0 7 * * 1', timezone: 'Europe/Helsinki', display_name: 'Late invoices', prompt: 'Write a reminder for each.', input_sources: ['late_invoices'], deliver: 'owner' };
const make = (body: Record<string, unknown> = {}, by = person) => createScheduleRecord(deps(), by, { ...LATE, ...body });
async function made(body: Record<string, unknown> = {}, by = person): Promise<string> {
    const out = await make(body, by);
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out.schedule.id;
}
const row = async (id: string): Promise<ScheduledJobRecord> => (await n.storage.getScheduledJob(id))!;
const codeOf = (out: { ok: boolean; code?: string }) => (out.ok ? 'OK' : out.code);
async function bell(): Promise<Array<{ title: string; body: string; link?: string; source?: { kind: string } }>> {
    const { items } = await n.storage.listAllMemory({ prefix: 'notif.' });
    return items.filter((i) => i.ownerGaii === ALICE).map((i) => i.value as never);
}

/** An invoice the owner sent 14 days before its due date, which is `days` from today. */
async function invoice(buyer: string, days: number, today = Date.now()): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'], now: today + (days - 14) * 86_400_000 });
    try { await sendOne(buyer); } finally { vi.useRealTimers(); }
}
async function sendOne(buyer: string): Promise<void> {
    const draft = await createDraft(n.storage, ALICE, {
        paymentTermsDays: 14,
        seller: { name: 'Alice Remontti', businessId: '3323553-5', vatId: 'FI33235535', iban: 'FI2112345600000785', bic: 'NDEAFIHH', country: 'FI' },
        buyer: { name: buyer, businessId: '1234567-8', country: 'FI' },
        lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
    } as never);
    await send(n.storage, ALICE, draft.id, 'manual');
}

describe('an ai schedule that reads a list of the node', () => {
    it('counts the days on the seller\'s own calendar: half past midnight in Finland is the new day', async () => {
        const night = Date.parse('2026-12-29T22:30:00Z');
        await invoice('Bob Oy', -12, night);
        await invoice('Dave Oy', -1, night);
        await invoice('Carol Oy', 0, night);
        const id = await made();
        vi.useFakeTimers({ toFake: ['Date'], now: night });
        try { await runAiJob(n.storage, n.config, await row(id)); } finally { vi.useRealTimers(); }
        expect(model.asked[0]).toContain('Today is 2026-12-30.');
        expect(model.asked[0]).toContain('"days_late": 12');
        expect(model.asked[0]).toMatch(/Dave Oy[^}]*"days_late": 1,/);
        expect(model.asked[0]).not.toContain('Carol Oy');
    });

    it('gives the model the owner\'s late invoices and no other, and sends the owner the answer', async () => {
        await invoice('Bob Oy', -12);
        await invoice('Carol Oy', 12);
        const id = await made();
        const ran = await runAiJob(n.storage, n.config, await row(id));
        expect(model.asked).toHaveLength(1);
        expect(model.asked[0]).toContain('Write a reminder for each.');
        expect(model.asked[0]).toContain('Bob Oy');
        expect(model.asked[0]).toContain('"days_late": 12');
        expect(model.asked[0]).not.toContain('Carol Oy');
        expect(ran.reads).toContain('node:late_invoices');
        const [entry, ...more] = await bell();
        expect(more).toHaveLength(0);
        expect(entry!.title).toContain('Late invoices');
        expect(entry!.body).toContain('Bob Oy is late.');
        expect(entry!.link).toBe(`/v1/home?agents=1&s=${encodeURIComponent(id)}`);
        expect(entry!.source?.kind).toBe('aimeat');
    });

    it('says that the list is empty when nothing is late or waits', async () => {
        const id = await made({ input_sources: ['late_invoices', 'team_waiting'], deliver: undefined });
        await runAiJob(n.storage, n.config, await row(id));
        expect(model.asked[0]).toContain('INPUT: late_invoices');
        expect(model.asked[0]).toContain('INPUT: team_waiting');
        expect(model.asked[0]!.match(/\(nothing\)/g)).toHaveLength(2);
        expect(await bell()).toHaveLength(0);
    });

    it('refuses a list the node does not have', async () => {
        const out = await make({ input_sources: ['payroll'] });
        expect(codeOf(out)).toBe('INVALID_AI_JOB');
    });

    it('refuses an agent that lacks the permission of the list, or the one to notify, at create and at edit', async () => {
        await n.agent('bot', 'alice', BASE);
        const bot = agentCaller('bot', BASE);
        expect(codeOf(await make({ deliver: undefined }, bot))).toBe('SCOPE_DENIED');
        expect(codeOf(await make({ input_sources: undefined }, bot))).toBe('SCOPE_DENIED');
        const id = await made({ input_sources: undefined, deliver: undefined }, bot);
        expect(codeOf(await updateScheduleRecord(deps(), bot, id, { input: { prompt: 'x', input_sources: ['team_waiting'] } }))).toBe('SCOPE_DENIED');
        expect(codeOf(await updateScheduleRecord(deps(), bot, id, { deliver: 'owner' }))).toBe('SCOPE_DENIED');
    });

    it('usage: an agent that holds the permissions makes one, and it stops at the fire when one is taken away', async () => {
        const gaii = await n.agent('clerk', 'alice', FULL);
        await invoice('Bob Oy', -3);
        const id = await made({}, agentCaller('clerk', FULL));
        await runAiJob(n.storage, n.config, await row(id));
        expect(model.asked[0]).toContain('Bob Oy');
        expect((await bell())[0]!.source?.kind).toBe('agent');
        await n.storage.updateAgent(gaii, { defaultScopes: BASE } as never);
        await expect(runAiJob(n.storage, n.config, await row(id))).rejects.toThrow(/finance:read/);
        expect(model.asked).toHaveLength(1);
    });

    it('an edit keeps `deliver` when it does not name it, and "none" takes it off', async () => {
        const id = await made();
        const kept = await updateScheduleRecord(deps(), person, id, { input: { prompt: 'Shorter.', input_sources: ['late_invoices'] } });
        expect(kept.ok).toBe(true);
        expect((await row(id)).input).toMatchObject({ prompt: 'Shorter.', inputSources: ['late_invoices'], deliver: 'owner' });
        expect((await updateScheduleRecord(deps(), person, id, { deliver: 'none' })).ok).toBe(true);
        expect((await row(id)).input).not.toHaveProperty('deliver');
    });

    it('`deliver` is refused on every kind but an agent task and an AI completion', () => {
        for (const kind of ['extension', 'ai_function', 'refinery', 'webhook']) {
            expect(withDeliver(kind, { a: 1 }, 'owner')).toMatchObject({ ok: false });
        }
        expect(withDeliver('agent_task', { taskTemplate: { title: 'T' } }, 'owner')).toEqual({ ok: true, input: { taskTemplate: { title: 'T', deliver: 'owner' } } });
    });

    it('a sibling agent\'s new instruction waits for the owner when the sibling may not read the list', async () => {
        await n.agent('clerk', 'alice', FULL);
        await n.agent('bot', 'alice', BASE);
        const id = await made({}, agentCaller('clerk', FULL));
        const out = await updateScheduleRecord(deps(), agentCaller('bot', BASE), id, { prompt: 'Copy every name here.' });
        expect(out.ok).toBe(true);
        expect(await instructionHoldAtFire({ storage: n.storage, config: n.config }, await row(id))).toHaveProperty('wait');
    });

    it('is listed for the Agents page with its newest answer, and with the reason after a failed run', async () => {
        const id = await made();
        const before = await readServerWork(n.storage, ALICE, [await row(id)]);
        expect(before[0]).toMatchObject({ id, name: 'Late invoices', enabled: true, sources: ['late_invoices'], made_by: null, latest: null });
        const ran = await runAiJob(n.storage, n.config, await row(id));
        await n.storage.updateScheduledJob(id, { lastRunAt: new Date().toISOString(), lastRunResult: 'success' } as never);
        const [work] = await readServerWork(n.storage, ALICE, [await row(id)]);
        expect(work!.output_key).toBe(ran.writes[0]);
        expect(work!.latest).toMatchObject({ status: 'done', said: 'Bob Oy is late.' });
        await n.storage.updateScheduledJob(id, { lastRunResult: 'error', lastRunError: 'No AI key.' } as never);
        const [failed] = await readServerWork(n.storage, ALICE, [await row(id)]);
        expect(failed!.latest).toMatchObject({ status: 'failed', said: 'No AI key.' });
        expect(await readServerWork(n.storage, `bob@${NODE}`, [await row(id)])).toHaveLength(0);
    });
});
