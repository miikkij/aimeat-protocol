/**
 * @file test/unit/schedule-edit-input.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A new input given to a stored schedule is checked and translated as the input of a new
 *   one (services/schedule/internal/kind-input.ts; security review portion 40, C1), and a paused schedule has no
 *   next run (remark 1).
 *   - the names of the create call are stored under the names the run reads, for ai, function and
 *     agent_task schedules, and the names the schedule is stored with are taken as they are;
 *   - an input the create refuses is refused, and the stored one stays;
 *   - an edit that names no input is asked nothing, also on a row stored before a check;
 *   - a row an earlier edit stored with the names of the create call runs as its editor wrote it.
 *   The model is a stand-in.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-edit-input.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 40, second round).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : () => quiet) });
    return { ...real, logger: quiet };
});

const model = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock('../../src/services/ai/completion.js', async (original) => ({
    ...await original<Record<string, unknown>>(),
    completeForOwner: vi.fn(async (...args: unknown[]) => {
        model.asked.push(JSON.stringify(args.slice(2)));
        return { content: '{"upper":"HI"}', model: 'stub/model', usage: { costUsd: 0, totalTokens: 1 } };
    }),
}));

import { functionNode, defOf, NODE, type FunctionNode } from './ai-functions/function-node.js';
import { runFunctionScheduleJob } from '../../src/services/ai-functions/schedule-job.js';
import { runAiJob } from '../../src/services/schedule/ai-job.js';
import { runAgentTaskJob } from '../../src/services/schedule/agent-task.js';
import { schedulePromptOf } from '../../src/services/schedule/prompt.js';
import { createScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';

const ALICE = `alice@${NODE}`;
const person: ScheduleWriteCaller = { owner: 'alice', identity: ALICE, isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
let n: FunctionNode;

beforeEach(async () => {
    model.asked = [];
    n = functionNode();
    await n.account('alice');
    await n.agent('bot', 'alice', ['task:write', 'memory:write']);
});
afterEach(() => { n.close(); });

const deps = () => ({ storage: n.storage, config: n.config, scheduler: null });
async function made(body: Record<string, unknown>): Promise<string> {
    const out = await createScheduleRecord(deps(), person, { cron: '0 5 * * *', ...body });
    if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
    return out.schedule.id;
}
const row = async (id: string): Promise<ScheduledJobRecord> => (await n.storage.getScheduledJob(id))!;
const edit = (id: string, patch: Record<string, unknown>) => updateScheduleRecord(deps(), person, id, patch);
const remember = (key: string, value: unknown) => n.storage.setMemory({
    key, value, ownerGaii: ALICE, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
} as never);

const AI = { kind: 'ai', display_name: 'Digest', prompt: 'Sum it up.', input_keys: ['mail.today'], output_key: 'digest.old', output_visibility: 'owner' };
const TASK = { kind: 'agent_task', display_name: 'Report', agent_name: 'bot', deliver: 'owner', task_template: {
    title: 'Weekly report', description: 'Write it.', scope: [], rules: ['Two pages at most'],
    verification: { user_expects: 'a report', technical_checks: ['spelling'] }, resources: { memoryKeys: ['sales.week'] },
} };

describe('an ai schedule', () => {
    it('an edit with the names of the create call reads the new records and answers at the new key', async () => {
        await remember('sales.week', 'SALES-FIGURES');
        const id = await made(AI);
        const out = await edit(id, { input: { prompt: 'Read the sales.', input_keys: ['sales.week'], output_key: 'digest.new', system_prompt: 'Be short.' } });
        expect(out).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ prompt: 'Read the sales.', inputKeys: ['sales.week'], outputKey: 'digest.new', systemPrompt: 'Be short.', outputVisibility: 'private' });

        const run = await runAiJob(n.storage, n.config, await row(id));
        expect(run.writes).toEqual(['digest.new']);
        expect(model.asked[0]).toContain('SALES-FIGURES');
    });

    it('an input without a prompt is refused, and the stored one stays', async () => {
        const id = await made(AI);
        const before = (await row(id)).input;
        const out = await edit(id, { input: { input_keys: ['sales.week'] } });
        expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_AI_JOB' });
        expect((out as { message: string }).message).toContain('replaces the whole stored one');
        expect((await row(id)).input).toEqual(before);
    });

    it('USE KEPT: what a read answered is sent back with one field changed, and a prompt beside the input fills it', async () => {
        const id = await made(AI);
        const read = (await row(id)).input as Record<string, unknown>;
        expect(await edit(id, { input: { ...read, outputKey: 'digest.moved' } })).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ prompt: 'Sum it up.', inputKeys: ['mail.today'], outputKey: 'digest.moved', outputVisibility: 'owner' });
        expect(await edit(id, { input: { inputKeys: ['mail.today'] }, prompt: 'New words.' })).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ prompt: 'New words.', inputKeys: ['mail.today'] });
    });

    it('a row an earlier edit stored with the names of the create call runs as its editor wrote it', async () => {
        await remember('sales.week', 'SALES-FIGURES');
        const id = await made(AI);
        await n.storage.updateScheduledJob(id, { input: { prompt: 'Read the sales.', input_keys: ['sales.week'], output_key: 'digest.new', system_prompt: 'Be short.' } });
        const run = await runAiJob(n.storage, n.config, await row(id));
        expect(run).toMatchObject({ reads: ['sales.week'], writes: ['digest.new'] });
        expect(schedulePromptOf(await row(id))).toMatchObject({ prompt: 'Read the sales.', system_prompt: 'Be short.' });
    });

    it('USE KEPT: a row no check would take today is renamed, re-timed and paused', async () => {
        const id = await made(AI);
        await n.storage.updateScheduledJob(id, { input: { outputKey: 'openrouter.settings' } });
        for (const patch of [{ display_name: 'New name' }, { cron: '0 6 * * *' }, { timezone: 'Europe/Helsinki' }, { enabled: false }, { enabled: true }]) {
            expect(await edit(id, patch), JSON.stringify(patch)).toMatchObject({ ok: true });
        }
        expect((await row(id)).input).toEqual({ outputKey: 'openrouter.settings' });
    });
});

describe('a function schedule', () => {
    const plant = async () => {
        await n.plant('alice', defOf({ name: 'one', prompt: 'FIRST: say it.' }));
        await n.plant('alice', defOf({ name: 'two', prompt: 'SECOND: say it.' }));
        return made({ kind: 'function', display_name: 'Daily', function: n.ref('alice', 'one'), input: { text: 'hi' }, output_key: 'daily.out' });
    };

    it('a function that does not exist, one that is not named and a kept output key are refused, and the stored input stays', async () => {
        const id = await plant();
        const before = (await row(id)).input;
        for (const [input, code] of [
            [{ function: n.ref('alice', 'missing'), input: { text: 'hi' } }, 'NOT_FOUND'],
            [{ text: 'hi' }, 'INVALID_FUNCTION_JOB'],
            [{ function: n.ref('alice', 'two'), input: { text: 'hi' }, output_key: 'openrouter.settings' }, 'RESERVED_KEY'],
            [{ function: n.ref('alice', 'two'), input: { text: 5 } }, 'INPUT_SHAPE'],
        ] as const) {
            expect(await edit(id, { input }), code).toMatchObject({ ok: false, code });
            expect((await row(id)).input).toEqual(before);
        }
    });

    it('an edit with the names of the create call runs the new function and answers at the new key', async () => {
        const id = await plant();
        expect(await edit(id, { input: { function: n.ref('alice', 'two'), function_version: '1.0.0', input: { text: 'hi' }, output_key: 'daily.new' } })).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ function: n.ref('alice', 'two'), version: '1.0.0', outputKey: 'daily.new' });
        expect(await runFunctionScheduleJob(n.storage, n.config, await row(id))).toMatchObject({ writes: ['daily.new'] });
        expect(model.asked[0]).toContain('SECOND');
    });

    it('USE KEPT: the stored names are taken as they are', async () => {
        const id = await plant();
        const read = (await row(id)).input as Record<string, unknown>;
        expect(await edit(id, { input: { ...read, input: { text: 'other' } } })).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ function: n.ref('alice', 'one'), input: { text: 'other' }, outputKey: 'daily.out' });
    });
});

describe('an agent_task schedule', () => {
    it('a task without a title is refused, and the stored task stays', async () => {
        const id = await made(TASK);
        const before = (await row(id)).input;
        expect(await edit(id, { input: { task_description: 'No title here.' } })).toMatchObject({ ok: false, status: 400, code: 'INVALID_TASK_TEMPLATE' });
        expect((await row(id)).input).toEqual(before);
    });

    it('the names of the create call are stored as the task the run queues, and the delivery stays until it is taken off', async () => {
        const id = await made(TASK);
        expect(await edit(id, { input: { task_title: 'Monthly report', task_description: 'Write the month.' } })).toMatchObject({ ok: true });
        expect((await row(id)).input).toMatchObject({ taskTemplate: { title: 'Monthly report', description: 'Write the month.', deliver: 'owner' } });
        expect(await edit(id, { input: { task_title: 'Monthly report' }, deliver: 'none' })).toMatchObject({ ok: true });
        expect((await row(id)).input).not.toHaveProperty('taskTemplate.deliver');
    });

    it('USE KEPT: the task a read answered is sent back with a new title, and every other field stays', async () => {
        const id = await made(TASK);
        const read = (await row(id)).input as { taskTemplate: Record<string, unknown> };
        expect(await edit(id, { input: { ...read, taskTemplate: { ...read.taskTemplate, title: 'New title' } } })).toMatchObject({ ok: true });
        expect((await row(id)).input).toEqual({ taskTemplate: { ...read.taskTemplate, title: 'New title' } });
    });

    it('a row an earlier edit stored with the names of the create call puts its task in the queue', async () => {
        const id = await made(TASK);
        await n.storage.updateScheduledJob(id, { input: { task_title: 'Monthly report', task_description: 'Write the month.' } });
        await runAgentTaskJob(n.storage, { config: n.config, emitResourceUpdated: () => undefined }, await row(id), 'cron');
        const { tasks } = await n.storage.listAgentTasks(`bot#${ALICE}`);
        expect(tasks.map(t => [t.title, t.description])).toEqual([['Monthly report', 'Write the month.']]);
    });
});

describe('a pause clears the next run (remark 1)', () => {
    it('a paused schedule has no next run, and other edits leave it as it is', async () => {
        const id = await made(AI);
        await n.storage.updateScheduledJob(id, { nextRunAt: '2027-01-01T05:00:00.000Z' });
        expect(await edit(id, { display_name: 'Renamed' })).toMatchObject({ ok: true });
        expect((await row(id)).nextRunAt).toBe('2027-01-01T05:00:00.000Z');
        expect(await edit(id, { enabled: false })).toMatchObject({ ok: true });
        expect((await row(id)).nextRunAt ?? null).toBeNull();
    });
});
