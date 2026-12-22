/**
 * @file test/unit/ai-app-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of the owner's app allowlist and app caps on POST /v1/ai/settings (security
 *   review portion 31, F-205c85a6da). The real route on a real SQLite store.
 *   - DENIAL: a value the call checks would not read is refused with 400 INVALID_BODY naming the
 *     entry, and the stored record is unchanged. Before, it answered `saved: true`, and an allowlist
 *     that is not a list was no allowlist at all;
 *   - KEPT: every value the AI models page, the budget panel, the app sweep and the existing tests
 *     write is accepted, and a wrong value stored earlier is read as before and named in the answer.
 *   The same for the daily budget and for a field name the route does not know: both were ignored under
 *   `saved: true`. A budget that is null or absent leaves the budget, as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-app-limits.test.ts
 * @version-history
 *   v1.3.0 — 2026-12-22 — `if_version` refuses a save made from settings that changed meanwhile.
 *   v1.2.0 — 2026-12-22 — `repair` corrects the value as stored, and leaves a valid one.
 *   v1.1.0 — 2026-12-22 — The daily budget and unknown field names.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const { providerNet } = await import('../helpers/ai-unit-node.js');
    return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiRouter } from '../../src/routes/ai.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => { node = await aiUnitNode({ nodeId: `aimeat-app-limits-${n++}`, routers: (config, storage) => [aiRouter(config, storage)] }); });
afterEach(async () => { await node.close(); });

type Answer = { status: number; body: { error?: { code: string; message: string }; data?: Record<string, unknown> } };
/** `body` is JSON text, so a name such as `__proto__` is sent as a caller sends it. */
async function post(body: string): Promise<Answer> {
    const r = await fetch(`${node.base}/v1/ai/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return { status: r.status, body: await r.json() as Answer['body'] };
}
async function settings(): Promise<Record<string, unknown>> {
    const r = await fetch(`${node.base}/v1/ai/settings`);
    return (await r.json() as Answer['body']).data!;
}
const stored = async () => (await node.storage.getMemory(node.owner, 'openrouter.settings'))!.value as Record<string, unknown>;

const WRONG: Array<[string, unknown, RegExp]> = [
    ['an allowlist that is one name', { app_allowlist: 'notes.html' }, /app_allowlist/],
    ['an allowlist that is an object', { app_allowlist: { notes: true } }, /app_allowlist/],
    ['an allowlist entry that is not text', { app_allowlist: ['notes.html', 7] }, /app_allowlist.*2/],
    ['an allowlist entry that is empty', { app_allowlist: [' '] }, /app_allowlist.*1/],
    ['an allowlist of 1001 names', { app_allowlist: Array.from({ length: 1001 }, (_, i) => `app-${i}`) }, /1000/],
    ['an allowlist name of 301 characters', { app_allowlist: ['x'.repeat(301)] }, /300/],
    ['caps that are a list', { app_quotas: [{ daily_usd: 1 }] }, /app_quotas/],
    ['a cap that is text', { app_quotas: { notes: { daily_usd: '1' } } }, /"notes"/],
    ['a cap below zero', { app_quotas: { notes: { daily_usd: -1 } } }, /"notes"/],
    ['a bare number for a cap', { app_quotas: { notes: 1 } }, /"notes"/],
    ['a cap under a misspelt name', { app_quotas: { notes: { daily_usd: 1 }, maps: { dailyUsd: 1 } } }, /"maps".*dailyUsd/],
    ['1001 caps', { app_quotas: Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`app-${i}`, { daily_usd: 1 }])) }, /1000/],
];

describe('F-205c85a6da: the app allowlist and the app caps are checked before they are saved', () => {
    it.each(WRONG)('DENIAL: %s is refused, and nothing is saved', async (_name, body, words) => {
        const before = await stored();
        const r = await post(JSON.stringify({ daily_budget_usd: 9, ...body as object }));
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(r.body.error!.message).toMatch(words);
        expect(await stored()).toEqual(before);
    });

    it('DENIAL: a wrong cap under the name __proto__ is refused like any other', async () => {
        const r = await post('{"app_quotas":{"__proto__":{"daily_usd":"free"}}}');
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(r.body.error!.message).toContain('"__proto__"');
    });

    it.each<[string, Record<string, unknown>]>([
        ['the caps the AI models page sends', { app_quotas: { drop: { daily_usd: 0.5 }, 'bob/notes.html': { daily_usd: 0 }, 'ai-image': { daily_usd: 1000 } } }],
        ['no caps', { app_quotas: {} }],
        ['a cap entry with no number', { app_quotas: { drop: {}, maps: { daily_usd: null } } }],
        ['a list of apps', { app_allowlist: ['notes.html', 'bob/maps.html', 'eco:drum-news'] }],
        ['an empty list', { app_allowlist: [] }],
        ['no list', { app_allowlist: null }],
        ['1000 caps', { app_quotas: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`app-${i}`, { daily_usd: 1 }])) }],
        ['a budget alone', { daily_budget_usd: 7 }],
    ])('KEPT: %s is saved and read back', async (_name, body) => {
        const r = await post(JSON.stringify(body));
        expect(r).toMatchObject({ status: 200, body: { data: { saved: true } } });
        expect(await settings()).toMatchObject(body);
        expect(await settings()).not.toHaveProperty('problems');
    });

    it.each<[string, string]>([
        ['text', '"5"'], ['words', '"five"'], ['empty text', '""'], ['a switch', 'true'], ['a list', '[5]'], ['an object', '{"usd":5}'],
        ['below zero', '-1'], ['over 1000', '1000.5'], ['past every number', '1e999'],
    ])('DENIAL: a daily budget that is %s is refused, and nothing is saved', async (_name, value) => {
        const before = await stored();
        const r = await post(`{"daily_budget_usd":${value},"app_quotas":{"drop":{"daily_usd":0.5}}}`);
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BUDGET' });
        expect(r.body.error!.message).toContain('daily_budget_usd');
        expect(await stored()).toEqual(before);
    });

    it.each<[string, string, string]>([
        ['a budget under another name', '{"dailyBudgetUsd":2}', '"dailyBudgetUsd"'],
        ['caps under another name beside a budget', '{"daily_budget_usd":2,"quotas":{"drop":{"daily_usd":0}}}', '"quotas"'],
        ['a model, which this route does not set', '{"model":"openai/gpt-4o"}', '/v1/ai/config'],
        ['a body that is a list', '[{"daily_budget_usd":2}]', 'object'],
    ])('DENIAL: %s is refused and named, and nothing is saved', async (_name, body, words) => {
        const before = await stored();
        const r = await post(body);
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(r.body.error!.message).toContain(words);
        expect(await stored()).toEqual(before);
    });

    it('KEPT: a budget that is null or absent leaves the budget, and 0 and 1000 are budgets', async () => {
        for (const usd of [0, 1000, 4]) {
            expect((await post(`{"daily_budget_usd":${usd}}`)).status).toBe(200);
            expect((await settings()).daily_budget_usd).toBe(usd);
        }
        for (const body of ['{"daily_budget_usd":null}', '{}', '{"daily_budget_usd":null,"app_allowlist":["notes.html"]}']) {
            expect((await post(body)).status).toBe(200);
            expect((await settings()).daily_budget_usd).toBe(4);
        }
        expect((await settings()).app_allowlist).toEqual(['notes.html']);
    });

    it('KEPT: the whole answer of GET, one value changed, is saved; so is a body with owner_scope', async () => {
        const read = await settings();
        expect((await post(JSON.stringify({ ...read, daily_budget_usd: 6 }))).status).toBe(200);
        expect((await settings()).daily_budget_usd).toBe(6);
        expect((await post('{"daily_budget_usd":7,"owner_scope":true}')).status).toBe(200);
        expect((await settings()).daily_budget_usd).toBe(7);
    });

    it('DENIAL: a budget stored earlier that is not a number is read as the default, and the answer names it', async () => {
        await node.record('openrouter.settings', { ...await stored(), daily_budget_usd: '5' });
        const d = await settings();
        expect(d.daily_budget_usd).toBe(1);
        expect((d.problems as Array<{ field: string }>).map(p => p.field)).toEqual(['daily_budget_usd']);
    });

    it('KEPT: a wrong value stored earlier is read as before, and the answer names it', async () => {
        await node.record('openrouter.settings', {
            ...await stored(), app_quotas: { drop: { daily_usd: 0.5 }, maps: { daily_usd: '2' } }, app_allowlist: 'notes.html',
        });
        const d = await settings();
        expect(d.app_quotas).toEqual({ drop: { daily_usd: 0.5 }, maps: { daily_usd: '2' } });
        expect(d.app_allowlist).toBeNull();
        const problems = d.problems as Array<{ field: string; message: string }>;
        expect(problems.map(p => p.field)).toEqual(['app_quotas', 'app_allowlist']);
        expect(problems[0].message).toContain('"maps"');
        // Another setting is saved beside it, and the stored value stays as it was.
        expect((await post('{"daily_budget_usd":3}')).status).toBe(200);
        expect((await stored()).app_quotas).toEqual({ drop: { daily_usd: 0.5 }, maps: { daily_usd: '2' } });
    });
});

describe('if_version: a save made from settings that changed meanwhile is refused', () => {
    const versionNow = async () => (await settings()).version as string;
    const events = async () => (await node.storage.listAccountEvents({ ownerGhii: node.owner, limit: 50 })).filter(e => e.kind === 'ai_settings_changed');

    it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
        ['caps', { app_quotas: { maps: { daily_usd: 1 } } }, { app_quotas: { notes: { daily_usd: 3 } } }],
        ['the budget', { daily_budget_usd: 2 }, { daily_budget_usd: 7 }],
        ['the allowlist', { app_allowlist: ['maps'] }, { app_allowlist: null }],
    ])('DENIAL: %s changed after the read: 409, nothing saved, no event; the version as it is now applies', async (_name, theirs, mine) => {
        const read = await versionNow();
        expect((await post(JSON.stringify(theirs))).status).toBe(200);
        const [before, said] = [await stored(), (await events()).length];
        const r = await post(JSON.stringify({ ...mine, if_version: read }));
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
        expect(await stored()).toEqual(before);
        expect(await events()).toHaveLength(said);
        expect((await post(JSON.stringify({ ...mine, if_version: await versionNow() }))).status).toBe(200);
        expect(await stored()).toMatchObject(mine);
    });

    it('DENIAL: of two saves from one read, sent together, one applies and the other is refused', async () => {
        for (let i = 0; i < 10; i++) {
            const read = await versionNow();
            const answers = await Promise.all([i + 10, i + 100].map(usd => post(JSON.stringify({ daily_budget_usd: usd, if_version: read }))));
            expect(answers.map(a => a.status).sort()).toEqual([200, 409]);
            expect((await stored()).daily_budget_usd).toBe(answers[0]!.status === 200 ? i + 10 : i + 100);
        }
    });

    it('KEPT: a save with no version applies after any change, and so does the whole answer of an old GET', async () => {
        const read = await settings();
        await post('{"app_quotas":{"maps":{"daily_usd":1}}}');
        expect((await post('{"app_quotas":{"notes":{"daily_usd":3}}}')).status).toBe(200);
        expect((await post(JSON.stringify({ ...read, daily_budget_usd: 6 }))).status).toBe(200);
        expect((await stored()).daily_budget_usd).toBe(6);
    });

    it('KEPT: the version stays when another part of the record changes, or the order of the names in it', async () => {
        await post('{"app_quotas":{"maps":{"daily_usd":1},"notes":{"daily_usd":3}}}');
        const read = await versionNow();
        await node.record('openrouter.settings', { ...await stored(), model: 'openai/gpt-4o', app_quotas: { notes: { daily_usd: 3 }, maps: { daily_usd: 1 } } });
        expect((await post(JSON.stringify({ daily_budget_usd: 8, if_version: read }))).status).toBe(200);
        expect(await stored()).toMatchObject({ model: 'openai/gpt-4o', daily_budget_usd: 8 });
    });

    it('KEPT: an account with no settings has a version, and its first save applies', async () => {
        await node.storage.deleteMemory(node.owner, 'openrouter.settings');
        const read = await versionNow();
        expect(read).toMatch(/^\S+$/);
        expect((await post(JSON.stringify({ daily_budget_usd: 3, if_version: read }))).status).toBe(200);
        const late = await post(JSON.stringify({ daily_budget_usd: 4, if_version: read }));
        expect({ status: late.status, code: late.body.error?.code }).toEqual({ status: 409, code: 'VERSION_CONFLICT' });
    });

    it.each(['7', 'null', 'true', '""', '["x"]'])('DENIAL: if_version %s is no version, and nothing is saved', async (value) => {
        const before = await stored();
        const r = await post(`{"daily_budget_usd":9,"if_version":${value}}`);
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(r.body.error!.message).toMatch(/if_version must be/);
        expect(await stored()).toEqual(before);
    });
});

describe('repair: the server removes only what is not valid in the value as stored', () => {
    const keep = async (over: Record<string, unknown>) => node.record('openrouter.settings', { ...await stored(), ...over });
    const events = async () => (await node.storage.listAccountEvents({ ownerGhii: node.owner, limit: 50 })).filter(e => e.kind === 'ai_settings_changed');

    it('corrects both settings, keeps the valid part of each, and names what it changed', async () => {
        await keep({
            daily_budget_usd: 4, app_allowlist: ['notes', 7, ' ', 'mail'],
            app_quotas: { notes: { daily_usd: 1 }, maps: { daily_usd: 'two' }, minus: { daily_usd: -1 }, extra: { daily_usd: 2, weekly_usd: 9 }, bare: 3, none: null, ' ': { daily_usd: 1 } },
        });
        const r = await post('{"repair":["app_allowlist","app_quotas"]}');
        expect(r).toMatchObject({ status: 200, body: { data: { saved: true, repaired: ['app_quotas', 'app_allowlist'] } } });
        // A negative cap stops the app at any use, and 0 does the same.
        expect(await stored()).toMatchObject({ daily_budget_usd: 4, app_allowlist: ['notes', 'mail'] });
        expect((await stored()).app_quotas).toEqual({ notes: { daily_usd: 1 }, minus: { daily_usd: 0 }, extra: { daily_usd: 2 }, none: null });
        expect((await settings()).problems).toBeUndefined();
    });

    it('a value that is not a list, or not an object of caps, becomes none', async () => {
        await keep({ app_allowlist: 'notes', app_quotas: [{ daily_usd: 1 }] });
        expect((await post('{"repair":["app_allowlist"]}')).body.data).toMatchObject({ repaired: ['app_allowlist'] });
        // Only the setting that is named is corrected.
        expect(await stored()).toMatchObject({ app_allowlist: null, app_quotas: [{ daily_usd: 1 }] });
        await post('{"repair":["app_quotas"]}');
        expect((await stored()).app_quotas).toBeNull();
    });

    it('KEPT: valid settings are not written, nothing is answered as repaired, and no event says that they changed', async () => {
        await post('{"app_allowlist":["notes"],"app_quotas":{"notes":{"daily_usd":1}}}');
        const before = await node.storage.getMemory(node.owner, 'openrouter.settings');
        const said = (await events()).length;
        expect((await post('{"repair":["app_allowlist","app_quotas"]}')).body.data).toEqual({ saved: true, repaired: [] });
        expect(await node.storage.getMemory(node.owner, 'openrouter.settings')).toEqual(before);
        expect(await events()).toHaveLength(said);
    });

    it('KEPT: a valid list saved at the same moment stays, whichever write is first', async () => {
        for (let i = 0; i < 10; i++) {
            await keep({ app_allowlist: 'notes' });
            const [a, b] = await Promise.all([post('{"repair":["app_allowlist"]}'), post('{"app_allowlist":["maps"]}')]);
            expect([a.status, b.status]).toEqual([200, 200]);
            expect((await stored()).app_allowlist).toEqual(['maps']);
        }
    });

    it.each<[string, string, RegExp]>([
        ['true in place of the names', '{"repair":true}', /repair/],
        ['no names', '{"repair":[]}', /repair/],
        ['a setting it does not repair', '{"repair":["daily_budget_usd"]}', /repair.*app_quotas/],
        ['a setting that the same body sets', '{"repair":["app_allowlist"],"app_allowlist":null}', /app_allowlist/],
    ])('DENIAL: %s is refused, and nothing is saved', async (_name, body, words) => {
        await keep({ app_allowlist: 'notes' });
        const r = await post(body);
        expect({ status: r.status, code: r.body.error?.code }).toEqual({ status: 400, code: 'INVALID_BODY' });
        expect(r.body.error?.message).toMatch(words);
        expect((await stored()).app_allowlist).toBe('notes');
    });
});
