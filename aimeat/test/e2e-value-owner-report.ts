/**
 * @file test/e2e-value-owner-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's own value report with the time it counts as saved, driven the way a
 *   person's AI drives it (aimeat_usage_report report=value, GET /v1/usage/summary): an agent makes
 *   results and the report shows them; with no goal baseline and no default minutes the time is left
 *   out and the report says so; the AI proposes default minutes per kind of result in the person's
 *   record `value.baseline.kinds` and the time appears with its source; a result deleted inside the
 *   rejection window saves no time; the person changes a default and the split shows who set it; a
 *   result delivered to a goal with a baseline is counted by the baseline and not by the default as
 *   well; another person reads none of it; an agent without wallet:read is refused; the monthly
 *   subscription preset (`reports.sub.<id>` { preset: "monthly-benefit" }) sends a notification with
 *   the time line; the operator's report hides a time sum with fewer than five people behind it.
 * @structure t01..t10 in order; each later test reads what the earlier ones made.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=value-owner-report
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista).
 */
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const stamp = Date.now().toString(36).slice(-5);
const today = new Date().toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const KIND = 'drafts.offers.*';
const DEFAULTS_KEY = 'value.baseline.kinds';

console.log('\n=== Value owner report E2E (time saved: goal baselines, default minutes per kind, the monthly report) ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let writer!: McpAgent, writerAi!: McpSession, secretary!: McpSession;

const ownReport = async () => {
    const r = await callTool(writerAi, 'aimeat_usage_report', { report: 'value' });
    assert(!r.isError, `report: ${r.text.slice(0, 200)}`);
    return r.data;
};
const kindRow = (v: any) => (v.time_saved.kinds as any[]).find(k => k.kind === KIND);

await test('t01 an agent makes three results of one kind', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `top${stamp}`);
    alice = await registerOwner(BASE, `talice${stamp}`);
    bob = await registerOwner(BASE, `tbob${stamp}`);
    writer = await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:delete', 'wallet:read', 'task:read', 'task:write']);
    writerAi = await openSession(BASE, writer.token, 'writer-ai');
    for (const name of ['acme', 'birch', 'cedar']) {
        const made = await callTool(writerAi, 'aimeat_memory_write', { key: `drafts.offers.${name}`, value: { text: `An offer for ${name}.` } });
        assert(!made.isError, `the agent writes ${name}: ${made.text.slice(0, 200)}`);
    }
});

await test('t02 with no baseline and no default the report shows the results and leaves the time out, in words', async () => {
    const v = await ownReport();
    assert(v.signals.produced >= 3, `the results are counted: ${JSON.stringify(v.signals)}`);
    const t = v.time_saved;
    assert(t && t.minutes === null && t.basis === 'none', `no time, and not zero: ${JSON.stringify(t).slice(0, 300)}`);
    assert(/not counted/.test(t.says) && t.defaults.set === false && t.defaults.key === DEFAULTS_KEY, `it says why and where the defaults go: ${t.says}`);
    assert(t.without_default.some((k: any) => k.kind === KIND && k.standing === 3), `the kind waits for a number: ${JSON.stringify(t.without_default)}`);
    assert(typeof v.rules.time === 'string', 'the rules say how time is counted');
    const rest = await json('/v1/usage/summary?report=value', { headers: auth(alice.token) });
    assert(rest.status === 200 && rest.body.data.time_saved.basis === 'none', `REST says the same: ${rest.status}`);
});

await test('t03 the AI proposes default minutes in the person\'s record, and the report counts with them at once', async () => {
    secretary = await openSession(BASE, (await makeAgent(BASE, alice, ['memory:read', 'memory:write', 'memory:write-as-owner', 'wallet:read'])).token, 'alice-secretary');
    const saved = await callTool(secretary, 'aimeat_memory_write', {
        key: DEFAULTS_KEY, owner_scope: true,
        value: { kinds: { [KIND]: { minutes: 20, set_by: 'ai', set_at: today, note: 'an offer draft by hand' } } },
    });
    assert(!saved.isError, `the AI saves the defaults: ${saved.text.slice(0, 200)}`);
    const t = (await ownReport()).time_saved;
    assert(t.minutes === 60 && t.from_kind_defaults === 60 && t.from_goal_baselines === 0 && t.basis === 'kinds-only', `3 x 20 min from the defaults: ${JSON.stringify({ m: t.minutes, k: t.from_kind_defaults, g: t.from_goal_baselines, b: t.basis })}`);
    assert(t.defaults.set === true && t.defaults.by_ai === 1 && t.defaults.by_owner === 0 && t.defaults.last_set_at === today, `the source and the date: ${JSON.stringify(t.defaults)}`);
    const row = t.kinds.find((k: any) => k.kind === KIND);
    assert(row?.counted === 3 && row.set_by === 'ai' && row.minutes === 60, `the kind's row: ${JSON.stringify(row)}`);
    assert(!t.without_default.some((k: any) => k.kind === KIND), 'the kind no longer waits for a number');
});

await test('t04 a result deleted inside the rejection window saves no time', async () => {
    const gone = await callTool(writerAi, 'aimeat_memory_delete', { key: 'drafts.offers.cedar' });
    assert(!gone.isError, `the agent deletes one: ${gone.text.slice(0, 200)}`);
    const v = await ownReport();
    assert(v.signals.rejected >= 1, `the deletion is counted: ${JSON.stringify(v.signals)}`);
    const row = kindRow(v);
    assert(v.time_saved.minutes === 40 && row.rejected === 1 && row.counted === 2, `2 x 20 min: ${JSON.stringify({ m: v.time_saved.minutes, row })}`);
});

await test('t05 the person changes a default, and the split shows who set it; a bad entry is named', async () => {
    const w = await json('/v1/memory', {
        method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ key: DEFAULTS_KEY, value: { kinds: { [KIND]: { minutes: 30, set_by: 'owner', set_at: today }, 'notes.daily.*': { minutes: -5 } } } }),
    });
    assert(w.status === 200, `the person writes over the record: ${w.status} ${JSON.stringify(w.body).slice(0, 200)}`);
    const t = (await ownReport()).time_saved;
    assert(t.minutes === 60 && t.defaults.by_owner === 1 && t.defaults.by_ai === 0, `2 x 30 min, set by the person: ${JSON.stringify({ m: t.minutes, d: t.defaults })}`);
    assert(t.kinds.find((k: any) => k.kind === KIND)?.set_by === 'owner', 'the row names the person');
    assert((t.defaults.problems ?? []).some((p: string) => p.startsWith('notes.daily.*')), `the bad entry is named and skipped: ${JSON.stringify(t.defaults.problems)}`);
});

await test('t06 a result delivered to a goal with a baseline is counted by the baseline, not by the default as well', async () => {
    const c = await json('/v1/goals', {
        method: 'POST', headers: auth(alice.token),
        body: JSON.stringify({ statement: 'An offer for every new customer.', baseline: { minutes: 45, per: 'result', note: 'three quarters of an hour by hand' }, works: [{ title: 'Write the offer for Dune', agent: writer.name }], reason: 'test' }),
    });
    assert(c.status === 201, `the goal: ${c.status} ${JSON.stringify(c.body.error)}`);
    const id = c.body.data.goal.id;
    let taskId = '';
    for (let i = 0; i < 60 && !taskId; i++) {
        taskId = (await json(`/v1/goals/${id}`, { headers: auth(alice.token) })).body.data.goal.works[0].task_id ?? '';
        if (!taskId) await sleep(150);
    }
    assert(taskId.length > 0, 'the work became a task of the agent');
    const key = 'drafts.offers.dune';
    const made = await json('/v1/memory', { method: 'POST', headers: auth(writer.token), body: JSON.stringify({ key, value: { text: 'An offer for Dune.' }, visibility: 'owner' }) });
    assert(made.status === 201, `the agent writes its deliverable: ${made.status} ${JSON.stringify(made.body.error)}`);
    const s = await json(`/v1/agents/${writer.name}/tasks/${taskId}/start`, { method: 'POST', headers: auth(alice.token), body: '{}' });
    assert(s.status === 200, `start: ${s.status} ${JSON.stringify(s.body.error)}`);
    const done = await json(`/v1/agents/${writer.name}/tasks/${taskId}/complete`, { method: 'POST', headers: auth(writer.token), body: JSON.stringify({ message: 'The offer is written.', deliverable_key: key }) });
    assert(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.body.error)}`);
    let t: any;
    for (let i = 0; i < 40; i++) {
        t = (await ownReport()).time_saved;
        if (t.from_goal_baselines > 0) break;
        await sleep(150);
    }
    assert(t.basis === 'goals-and-kinds' && t.from_goal_baselines === 45 && t.from_kind_defaults === 60 && t.minutes === 105,
        `45 min from the goal and 2 x 30 min from the default: ${JSON.stringify({ b: t.basis, g: t.from_goal_baselines, k: t.from_kind_defaults, m: t.minutes })}`);
    const row = t.kinds.find((k: any) => k.kind === KIND);
    assert(row.under_goal === 1 && row.counted === 2, `the goal's result is not counted twice: ${JSON.stringify(row)}`);
    assert(t.goals.some((g: any) => g.goal_id === id && g.counted === 1 && g.minutes === 45), `the goal's row: ${JSON.stringify(t.goals)}`);
});

await test('t07 another person reads none of it: not the numbers, not the defaults', async () => {
    const r = await json('/v1/usage/summary?report=value', { headers: auth(bob.token) });
    assert(r.status === 200, `bob reads his own: ${r.status}`);
    const t = r.body.data.time_saved;
    assert(t.minutes === null && t.basis === 'none' && t.kinds.length === 0 && t.goals.length === 0, `bob sees nothing of alice: ${JSON.stringify(t).slice(0, 300)}`);
    const peek = await json(`/v1/memory/${encodeURIComponent(DEFAULTS_KEY)}?agent=${encodeURIComponent(alice.ghii)}`, { headers: auth(bob.token) });
    assert(peek.status === 403, `bob does not open alice's defaults: ${peek.status} ${JSON.stringify(peek.body).slice(0, 200)}`);
    assert(!JSON.stringify(peek.body).includes('"minutes":30'), 'and no default leaks in the refusal');
});

await test('t08 an agent without wallet:read is refused the report on both surfaces', async () => {
    const plain = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
    const viaTool = await callTool(await openSession(BASE, plain.token, 'no-wallet'), 'aimeat_usage_report', { report: 'value' });
    assert(viaTool.isError, `the tool refuses: ${viaTool.text.slice(0, 200)}`);
    assert(!/time_saved/.test(viaTool.text), 'and gives no report in the refusal');
    expectRefusal(await json('/v1/usage/summary?report=value', { headers: auth(plain.token) }), 403);
    expectRefusal(await json('/v1/usage/reports', { headers: auth(plain.token) }), 403);
});

const runSubscriptions = () => json('/v1/admin/scheduler/jobs/core:report-subscriptions/trigger', { method: 'POST', headers: auth(operator.token) });
const reportsTo = async (who: RegisteredOwner) =>
    (((await json('/v1/notifications', { headers: auth(who.token) })).body?.data?.notifications ?? []) as any[])
        .filter(n => String(n.i18n?.key ?? '').startsWith('report_subscription'));

await test('t09 the monthly preset is listed, and its report arrives as a notification with the time line', async () => {
    const menu = await json('/v1/usage/reports', { headers: auth(alice.token) });
    assert(menu.status === 200, `the menu: ${menu.status}`);
    const names = Object.fromEntries((menu.body.data.reports as any[]).map(r => [r.name, r.describes]));
    assert(names.value && names.data, `value and data are described: ${JSON.stringify({ value: names.value, data: names.data })}`);
    const preset = (menu.body.data.subscriptions?.presets as any[] | undefined)?.find(p => p.id === 'monthly-benefit');
    assert(preset?.key === 'reports.sub.monthly-benefit' && preset.value.preset === 'monthly-benefit', `the preset: ${JSON.stringify(menu.body.data.subscriptions).slice(0, 300)}`);

    // The preset is monthly; the day and hour are set to now so the run in this test is its due run.
    const d = new Date().getUTCDate();
    const due = d <= 28 ? { monthDay: d, hour: 0 } : { cadence: 'cron', cron: '* * * * *' };
    const saved = await callTool(secretary, 'aimeat_memory_write', { key: preset.key, owner_scope: true, value: { ...preset.value, ...due } });
    assert(!saved.isError, `the AI saves the subscription: ${saved.text.slice(0, 200)}`);
    const run = await runSubscriptions();
    assert(run.status === 200, `the job runs: ${run.status} ${JSON.stringify(run.body).slice(0, 200)}`);
    const got = await reportsTo(alice);
    assert(got.length === 1, `one report: ${JSON.stringify(got).slice(0, 300)}`);
    const n = got[0];
    assert(n.i18n.key === 'report_subscription_time_both' && n.i18n.vars.time === '1 h 45 min' && n.i18n.vars.goal_time === '45 min' && n.i18n.vars.kind_time === '1 h',
        `the time and its split, as a person reads them: ${JSON.stringify(n.i18n)}`);
    assert(/Time saved: about 1 h 45 min/.test(n.body) && Number(n.i18n.vars.made) >= 4, `the plain sentence: ${n.body}`);
    const rec = (await json(`/v1/memory/${encodeURIComponent(preset.key)}`, { headers: auth(alice.token) })).body?.data?.value ?? {};
    assert(typeof rec.lastSentAt === 'string', 'the record says when it went out');
    await runSubscriptions();
    assert((await reportsTo(alice)).length === 1, 'the same day sends it once');
    assert((await reportsTo(bob)).length === 0, 'and nobody else receives it');
});

await test('t10 the operator\'s report gives the node\'s time only with five people behind it', async () => {
    const r = await json('/v1/admin/usage/summary?report=value', { headers: auth(operator.token) });
    assert(r.status === 200 && r.body.data.scope === 'node', `node value: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const t = r.body.data.time_saved;
    assert(t && t.hidden === true && t.minutes === null && t.from_goal_baselines === null && t.from_kind_defaults === null && t.owners === null && t.min_owners === 5,
        `one person's time is not shown as the node's: ${JSON.stringify(t)}`);
    assert(!JSON.stringify(r.body.data).includes(alice.name), 'and the report names nobody');
    expectRefusal(await json('/v1/admin/usage/summary?report=value', { headers: auth(alice.token) }), 403);
});

finish();
