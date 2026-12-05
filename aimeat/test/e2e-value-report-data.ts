/**
 * @file test/e2e-value-report-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data the Reports and Usage pages read for the value report's time saved (GET
 *   /v1/usage/summary?report=value, GET /v1/usage/reports, and aimeat_usage_report report=value), past
 *   what e2e-value-owner-report.ts proves: key families of one record each are grouped in
 *   `without_default` (notes.meeting-0, -1, -2 are one kind `notes.meeting-*` with an example); a
 *   default whose kind ends in `*` covers every family it starts, carries the person's label, and the
 *   longest kind that fits counts; `*` alone covers what is left; the reports' own settings records
 *   (the defaults record, a report subscription) are counted neither as results nor as kinds, and an
 *   entry that names their family is not read. Failure modes: a default with no minutes and a
 *   settings family are named in `problems`; an agent without memory:write-as-owner cannot write the
 *   defaults record into the person's namespace; another person sees none of it; an agent without
 *   wallet:read is refused the report on the tool.
 * @structure t01..t08 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-value-report-data
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #1, the value report's data routes and the `*` kind).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const today = new Date().toISOString().slice(0, 10);
const DEFAULTS_KEY = 'value.baseline.kinds';

console.log('\n=== Value report data E2E (grouped kinds, the * default, settings records count nothing) ===\n');

let alice!: RegisteredOwner, bob!: RegisteredOwner;
let writerAi!: McpSession, secretary!: McpSession;

const report = async (): Promise<any> => {
    const r = await callTool(writerAi, 'aimeat_usage_report', { report: 'value' });
    assert(!r.isError, `report: ${r.text.slice(0, 200)}`);
    return r.data;
};
const saveDefaults = async (kinds: Record<string, unknown>) => {
    const saved = await callTool(secretary, 'aimeat_memory_write', { key: DEFAULTS_KEY, owner_scope: true, value: { kinds } });
    assert(!saved.isError, `the AI saves the defaults: ${saved.text.slice(0, 200)}`);
};

await test('t01 an agent makes three meeting notes and one trip note', async () => {
    alice = await registerOwner(BASE, `valice${stamp}`);
    bob = await registerOwner(BASE, `vbob${stamp}`);
    const writer = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'wallet:read']);
    writerAi = await openSession(BASE, writer.token, 'notes-ai');
    for (const key of ['notes.meeting-0', 'notes.meeting-1', 'notes.meeting-2', 'trips.holiday']) {
        const made = await callTool(writerAi, 'aimeat_memory_write', { key, value: { text: `A note: ${key}.` } });
        assert(!made.isError, `the agent writes ${key}: ${made.text.slice(0, 200)}`);
    }
});

await test('t02 results without a default are grouped: one kind per group, with how many families and an example', async () => {
    const t = (await report()).time_saved;
    assert(t.basis === 'none' && t.minutes === null, `nothing to count from yet: ${JSON.stringify({ b: t.basis, m: t.minutes })}`);
    const meetings = t.without_default.find((k: any) => k.kind === 'notes.meeting-*');
    assert(meetings?.standing === 3 && meetings.families === 3 && /^notes\.meeting-\d$/.test(meetings.example),
        `three records are one kind: ${JSON.stringify(t.without_default)}`);
    const trips = t.without_default.find((k: any) => k.kind === 'trips.*');
    assert(trips?.standing === 1 && trips.families === 1 && trips.example === 'trips.holiday', `a lone record is grouped under its start: ${JSON.stringify(trips)}`);
    assert(!t.without_default.some((k: any) => /^notes\.meeting-\d$/.test(k.kind)), 'no kind per record');
});

await test('t03 the reports\' own settings records are neither results nor kinds', async () => {
    secretary = await openSession(BASE, (await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:write-as-owner', 'wallet:read'])).token, 'alice-secretary');
    const before = (await report()).signals.produced;
    await saveDefaults({ 'notes.*': { minutes: 10, label: 'Notes', set_by: 'ai', set_at: today } });
    const sub = await callTool(secretary, 'aimeat_memory_write', { key: 'reports.sub.weekly-e2e', owner_scope: true, value: { report: 'value', cadence: 'weekly', paused: true } });
    assert(!sub.isError, `the AI saves a subscription: ${sub.text.slice(0, 200)}`);
    const v = await report();
    assert(v.signals.produced === before, `the two settings records are not counted as made: ${before} then ${v.signals.produced}`);
    const kinds = [...v.time_saved.kinds, ...v.time_saved.without_default].map((k: any) => k.kind);
    assert(!kinds.some((k: string) => k.startsWith('value.') || k.startsWith('reports.')), `no settings family is a kind: ${JSON.stringify(kinds)}`);
});

await test('t04 a default ending in * covers every family it starts, with the person\'s label', async () => {
    const t = (await report()).time_saved;
    const row = t.kinds.find((k: any) => k.kind === 'notes.*');
    assert(row?.label === 'Notes' && row.families === 3 && row.counted === 3 && row.minutes_each === 10 && row.minutes === 30,
        `notes.* counts the three meeting notes: ${JSON.stringify(row)}`);
    assert(t.basis === 'kinds-only' && t.minutes === 30 && t.from_kind_defaults === 30, `30 min in all: ${JSON.stringify({ b: t.basis, m: t.minutes })}`);
    assert(t.without_default.length === 1 && t.without_default[0].kind === 'trips.*', `only the trip is left: ${JSON.stringify(t.without_default)}`);
});

await test('t05 the longest kind that fits counts, and a default with nothing to count is still listed', async () => {
    await saveDefaults({
        'notes.*': { minutes: 10, label: 'Notes', set_by: 'ai', set_at: today },
        'notes.meeting-*': { minutes: 15, label: 'Meeting notes', set_by: 'owner', set_at: today },
    });
    const t = (await report()).time_saved;
    const meeting = t.kinds.find((k: any) => k.kind === 'notes.meeting-*');
    const notes = t.kinds.find((k: any) => k.kind === 'notes.*');
    assert(meeting?.families === 3 && meeting.minutes === 45 && meeting.label === 'Meeting notes' && meeting.set_by === 'owner', `the longer kind takes the meetings: ${JSON.stringify(meeting)}`);
    assert(notes && notes.families === 0 && notes.minutes === 0, `the shorter kind is shown with nothing counted: ${JSON.stringify(notes)}`);
    assert(t.minutes === 45 && t.defaults.by_ai === 1 && t.defaults.by_owner === 1, `45 min, one default of each source: ${JSON.stringify({ m: t.minutes, d: t.defaults })}`);
});

await test('t06 * alone covers what is left; a default with no minutes and a settings family are named and not read', async () => {
    await saveDefaults({
        'notes.meeting-*': { minutes: 15, set_by: 'owner', set_at: today },
        '*': { minutes: 5, label: 'Everything else', set_by: 'ai', set_at: today },
        'drafts.*': { set_by: 'ai' },
        'value.baseline.*': { minutes: 99, set_by: 'ai', set_at: today },
    });
    const t = (await report()).time_saved;
    const rest = t.kinds.find((k: any) => k.kind === '*');
    assert(rest?.families === 1 && rest.minutes === 5, `* takes the trip: ${JSON.stringify(rest)}`);
    assert(t.minutes === 50 && t.without_default.length === 0, `45 + 5 min and nothing waiting: ${JSON.stringify({ m: t.minutes, w: t.without_default })}`);
    const problems: string[] = t.defaults.problems ?? [];
    assert(problems.some(p => p.startsWith('drafts.*')), `the entry with no minutes is named: ${JSON.stringify(problems)}`);
    assert(problems.some(p => p.startsWith('value.baseline.*') && /settings/.test(p)), `the settings family is named: ${JSON.stringify(problems)}`);
    assert(!t.kinds.some((k: any) => k.kind === 'value.baseline.*'), 'and it is not a row');
});

await test('t07 the routes the pages read: REST says what the tool says, and the menu describes the * kind', async () => {
    const r = await json('/v1/usage/summary?report=value', { headers: auth(alice.token) });
    assert(r.status === 200 && r.body.data.time_saved.minutes === 50, `REST: ${r.status} ${JSON.stringify(r.body.data?.time_saved).slice(0, 200)}`);
    const menu = await json('/v1/usage/reports', { headers: auth(alice.token) });
    const shape = String(menu.body?.data?.time_defaults?.shape ?? '');
    assert(menu.status === 200 && menu.body.data.time_defaults.key === DEFAULTS_KEY && /ending in \*/.test(shape) && /label/.test(shape), `the menu: ${menu.status} ${shape}`);
});

await test('t08 refusals: no write into the person\'s namespace without the scope, nothing for another person, no report without wallet:read', async () => {
    const plain = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'wallet:read']);
    const plainAi = await openSession(BASE, plain.token, 'no-owner-write');
    const w = await callTool(plainAi, 'aimeat_memory_write', { key: DEFAULTS_KEY, owner_scope: true, value: { kinds: { '*': { minutes: 1 } } } });
    assert(w.isError, `the agent cannot write the person's defaults: ${w.text.slice(0, 200)}`);
    assert((await report()).time_saved.minutes === 50, 'the defaults did not change');

    const theirs = await json('/v1/usage/summary?report=value', { headers: auth(bob.token) });
    const t = theirs.body.data.time_saved;
    assert(theirs.status === 200 && t.minutes === null && t.kinds.length === 0 && t.without_default.length === 0, `bob sees nothing of alice: ${JSON.stringify(t).slice(0, 200)}`);
    assert(!JSON.stringify(theirs.body).includes('Meeting notes'), 'not even a label');

    const noWallet = await makeAgent(BASE, alice, ['memory:read']);
    const viaTool = await callTool(await openSession(BASE, noWallet.token, 'no-wallet'), 'aimeat_usage_report', { report: 'value' });
    assert(viaTool.isError && !/time_saved/.test(viaTool.text), `the tool refuses: ${viaTool.text.slice(0, 200)}`);
    expectRefusal(await json('/v1/usage/summary?report=value', { headers: auth(noWallet.token) }), 403);
});

finish();
