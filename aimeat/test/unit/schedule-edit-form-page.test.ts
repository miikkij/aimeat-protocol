/**
 * @file test/unit/schedule-edit-form-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Scheduler page's edit form sends when a person saves a schedule
 *   (public/views/profile/scheduler/edit-form.js; security review portion 40, C1), through the real
 *   service: the task's other fields (the delivery to the owner, scope, rules, checks, resources) stay,
 *   and a save that changed no field of the input leaves an instruction that waits for the owner waiting.
 *
 *   The form's one hook runs on a small stand-in for preact/hooks, and the fields and the button are
 *   found in what the component answers, so the handlers under test are the ones the page calls.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schedule-edit-form-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, with the fix.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => {
    let cells: { v: unknown }[] = [];
    let at = 0;
    return {
        reset: () => { cells = []; },
        begin: () => { at = 0; },
        useState: (init: unknown) => {
            const i = at++;
            const c = (cells[i] ??= { v: typeof init === 'function' ? (init as () => unknown)() : init });
            return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as (was: unknown) => unknown)(c.v) : v; }];
        },
    };
});
const sent = vi.hoisted(() => ({ save: (async () => undefined) as (id: string, patch: Record<string, unknown>) => Promise<unknown> }));
vi.mock('preact/hooks', () => ({ useState: hooks.useState }));
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k }));
vi.mock('/js/refusal-words.js', () => ({ refusalText: (e: Error) => e.message }));
vi.mock('/js/services/schedules.js', () => ({ updateSchedule: (id: string, patch: Record<string, unknown>) => sent.save(id, patch) }));
vi.mock('/components/Field.js', () => ({ Fields: 'fields', FormActions: 'actions' }));
vi.mock('/components/TextField.js', () => ({ TextField: 'text', TextArea: 'area' }));
vi.mock('/components/Action.js', () => ({ Action: 'action', Loud: 'loud' }));

import { functionNode, NODE, type FunctionNode } from './ai-functions/function-node.js';
import type { ScheduledJobRecord } from '../../src/storage/interface.js';
import { readInstructionHold } from '../../src/services/schedule/instruction-hold.js';
import { createScheduleRecord, updateScheduleRecord, type ScheduleWriteCaller } from '../../src/services/schedule/write.js';

// @ts-expect-error a browser module under public/ with no declaration file
const { ScheduleEditForm } = await import('../../public/views/profile/scheduler/edit-form.js');

const ALICE = `alice@${NODE}`;
const person: ScheduleWriteCaller = { owner: 'alice', identity: ALICE, isOwnerSession: true, scopes: ['*'], roles: ['owner'] };
const SCOPES = ['ai:use', 'memory:read', 'memory:write', 'task:write'];
interface Node { type?: unknown; props?: { label?: string; onInput?: (v: string) => void; onClick?: () => Promise<void>; children?: unknown } }

let n: FunctionNode;
const deps = () => ({ storage: n.storage, config: n.config, scheduler: null });
/** What the page read, as JSON over HTTP gives it. */
const row = async (id: string) => JSON.parse(JSON.stringify(await n.storage.getScheduledJob(id))) as ScheduledJobRecord;

beforeEach(async () => {
    n = functionNode();
    await n.account('alice');
});
afterEach(() => { n.close(); });

/** Open the form on the schedule, type `fields` (by label), and press Save. */
async function save(id: string, fields: Record<string, string>): Promise<void> {
    const schedule = await row(id);
    const told: string[] = [];
    sent.save = async (at, patch) => {
        const out = await updateScheduleRecord(deps(), person, at, JSON.parse(JSON.stringify(patch)) as Record<string, unknown>);
        if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
        return out;
    };
    const parts = (): Node[] => {
        hooks.begin();
        const out: Node[] = [];
        const walk = (v: unknown): void => {
            if (Array.isArray(v)) { v.forEach(walk); return; }
            if (!v || typeof v !== 'object') return;
            out.push(v as Node);
            walk((v as Node).props?.children);
        };
        walk(ScheduleEditForm({ schedule, showToast: (m: string) => { told.push(m); }, onSaved: () => undefined, onClose: () => undefined }));
        return out;
    };
    hooks.reset();
    for (const [label, value] of Object.entries(fields)) {
        const field = parts().find(p => p.props?.label === label);
        if (!field) throw new Error(`no field ${label}`);
        field.props!.onInput!(value);
    }
    await parts().find(p => p.type === 'loud')!.props!.onClick!();
    expect(told).toEqual(['profile.scheduler.saved']);
}
const CRON = 'profile.scheduler.field.schedule (cron)';

async function task(): Promise<string> {
    await n.agent('bot', 'alice', SCOPES);
    const made = await createScheduleRecord(deps(), person, {
        kind: 'agent_task', agent_name: 'bot', cron: '0 7 * * *', display_name: 'Morning', deliver: 'owner',
        task_template: { title: 'Brief', description: 'Write it.', scope: [{ name: 'area', value: 'news' }], rules: ['Be short.'], verification: { user_expects: 'One page.', technical_checks: ['Has a date.'] }, resources: [{ url: 'https://example.com/a' }] },
    });
    if (!made.ok) throw new Error(`${made.code}: ${made.message}`);
    return made.schedule.id;
}

describe('the Scheduler page saves a schedule', () => {
    it('a new time leaves the whole task as it was, the delivery to the owner included', async () => {
        const id = await task();
        const before = await row(id);
        await save(id, { [CRON]: '0 8 * * *' });
        expect((await row(id)).cron).toBe('0 8 * * *');
        expect((await row(id)).input).toEqual(before.input);
        for (const kept of ['news', 'Be short.', 'One page.', 'Has a date.', 'example.com', '"deliver":"owner"']) expect(JSON.stringify(before.input)).toContain(kept);
    });

    it('a new title changes the title, and every other field of the task stays', async () => {
        const id = await task();
        const before = (await row(id)).input as { taskTemplate: Record<string, unknown> };
        await save(id, { 'profile.scheduler.field.taskTitle': 'Evening brief' });
        expect((await row(id)).input).toEqual({ ...before, taskTemplate: { ...before.taskTemplate, title: 'Evening brief' } });
    });

    it('a new time on an ai schedule leaves an instruction that waits for the owner waiting; a new prompt from the owner ends the wait', async () => {
        const maker = await n.agent('maker', 'alice', [...SCOPES, 'memory:read-as-owner']);
        const editor = await n.agent('editor', 'alice', SCOPES);
        const as = (identity: string, scopes: string[]): ScheduleWriteCaller => ({ owner: 'alice', identity, isOwnerSession: false, scopes, roles: ['agent'] });
        const made = await createScheduleRecord(deps(), as(maker, [...SCOPES, 'memory:read-as-owner']), { kind: 'ai', cron: '0 7 * * *', display_name: 'Digest', prompt: 'First.', input_keys: ['news.raw'], output_key: 'digest.out' });
        if (!made.ok) throw new Error(`${made.code}: ${made.message}`);
        const id = made.schedule.id;
        expect(await updateScheduleRecord(deps(), as(editor, SCOPES), id, { prompt: 'Second.' })).toHaveProperty('approval_request');
        await save(id, { [CRON]: '0 8 * * *' });
        expect(await readInstructionHold(n.storage, NODE, id)).toMatchObject({ previous_input: { prompt: 'First.' } });
        await save(id, { 'profile.scheduler.field.prompt': 'Third.', 'profile.scheduler.field.inputKeys': 'news.raw, mail.today' });
        expect(await readInstructionHold(n.storage, NODE, id)).toBeNull();
        expect((await row(id)).input).toMatchObject({ prompt: 'Third.', inputKeys: ['news.raw', 'mail.today'], outputKey: 'digest.out' });
    });
});
