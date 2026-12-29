/**
 * @file test/e2e-dataproduct-history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the rows of a data product are, the history it collects and the search its readers
 *   make, end to end: a state per day arrives as a time series, a reader gets a period of it over REST,
 *   node MCP and the CLI handler, a condition or option the node does not know is refused with no row,
 *   and personal data is collected only when the owner said so, never when an app says it.
 *
 *   TWO DAYS IN ONE RUN. A test cannot move the server's clock. Pago Pago is 25 hours behind Kiritimati,
 *   so the calendar days of the two are never the same, and a product whose schedule moves from the
 *   first zone to the second has two days. More days, and runs at once, are in
 *   test/unit/dataproduct-history.test.ts.
 * @structure H1 two days · H2 search over REST · H3 refused searches · H4 readers · H5 MCP and CLI ·
 *   H6 events · H7 a direct publish · H8 the daily run · H9 personal data · H10 an app · H11 turned off ·
 *   H12 a column marked personal later
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-dataproduct-history
 * @version-history
 *   v1.1.0 — 2026-12-29 — H12: a run warns about personal data nobody confirmed and never stops for it.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { assert, BASE, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { appConsent } from './helpers/purpose-kit.js';
import { sameJson } from './helpers/same-json.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { CONNECT_CLI_TOOLS } from '../src/tool-dispatch/index.js';

const stamp = Date.now().toString(36).slice(-6);

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(method: 'GET' | 'POST' | 'PUT', path: string, token?: string, body?: unknown): Promise<Answer> {
    const res = await fetch(BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let parsed: Body = { _raw: text };
    try { parsed = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body: parsed, text };
}
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 600)}`;

const A: RegisteredOwner = await registerOwner(BASE, `dpha${stamp}`);
const B: RegisteredOwner = await registerOwner(BASE, `dphb${stamp}`);
const N = (s: string) => `dph-${s}-${stamp}`;
const EARLY = 'Pacific/Pago_Pago';
const LATE = 'Pacific/Kiritimati';
// eslint-disable-next-line aimeat/no-raw-locale-format -- the day key the node writes, in a zone of the test
const dayOf = (timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const put = async (key: string, rows: Body[], visibility = 'private') => {
    const r = await call('POST', '/v1/memory', A.token, { key, value: { rows }, visibility });
    assert(r.body.ok === true, `write ${key}: ${show(r)}`);
};
const src = (key: string) => ({ kind: 'memory', key, rows_at: 'rows' });
const define = (name: string, body: Body, token = A.token) => call('PUT', `/v1/dataproducts/${name}`, token, body);
const run = (name: string, body: Body = {}, token = A.token) => call('POST', `/v1/dataproducts/${name}/run`, token, body);
const rowsOf = (name: string, search: Record<string, string> = {}, token: string | undefined = A.token, table = 'rows') =>
    call('GET', `/v1/datapackages/${A.name}/${name}/rows/${table}?${new URLSearchParams(search)}`, token);
const STATE = [{ component: 'node', severity: 'high', open: 12 }, { component: 'sdk', severity: 'low', open: 3 }];
const LATER = [{ component: 'node', severity: 'high', open: 9 }, { component: 'sdk', severity: 'low', open: 4 }];

/** A product with a history that has a state on each of two days. Answers the days. */
async function twoDays(name: string, over: Body = {}, visibility = 'private'): Promise<[string, string]> {
    const key = `dph.${name}`;
    const at = (timezone: string) => ({ sources: [src(key)], history: {}, visibility, schedule: { cron: '0 6 1 1 *', timezone }, ...over });
    await put(key, STATE, visibility);
    const d = await define(name, at(EARLY));
    assert(d.status === 201, `define ${name}: ${show(d)}`);
    const early = dayOf(EARLY);
    const first = await run(name);
    assert(first.status === 201, `first day: ${show(first)}`);
    await put(key, LATER, visibility);
    const moved = await define(name, at(LATE));
    assert(moved.status === 200, `redefine ${name}: ${show(moved)}`);
    const late = dayOf(LATE);
    const second = await run(name);
    assert(second.status === 201, `second day: ${show(second)}`);
    return [early, late];
}

console.log('\n=== Data products: content, search and collected history ===\n');

let days: [string, string] = ['', ''];
await test('H1. Each day adds its state, and the package says it is a time series and which days it covers', async () => {
    days = await twoDays(N('hist'));
    const r = await rowsOf(N('hist'));
    assert(r.status === 200, `rows: ${show(r)}`);
    const seen = (r.body.data.rows as Body[]).map(x => `${x.snapshot_date} ${x.component} ${x.open}`);
    assert(seen.join() === [`${days[0]} node 12`, `${days[0]} sdk 3`, `${days[1]} node 9`, `${days[1]} sdk 4`].join(), `rows: ${seen.join()}`);
    const pkg = await call('GET', `/v1/datapackages/${A.name}/${N('hist')}`, A.token);
    const d = pkg.body.data.descriptor as Body;
    assert(d.aimeat.content?.kind === 'time_series' && d.aimeat.content.timeColumn === 'snapshot_date' && d.aimeat.content.history?.keepMonths === 12, `content: ${JSON.stringify(d.aimeat.content)}`);
    assert(d.resources[0].period?.from === days[0] && d.resources[0].period.to === days[1] && d.resources[0].period.days === 2, `period: ${JSON.stringify(d.resources[0].period)}`);
    const again = await run(N('hist'));
    assert(again.body.data?.unchanged === true, `the same state on the same day: ${show(again)}`);
});

await test('H2. A period, a condition and an order over REST, and total counts what passes', async () => {
    const late = await rowsOf(N('hist'), { from: days[1] });
    assert(late.body.data.total === 2 && (late.body.data.rows as Body[]).every(x => x.snapshot_date === days[1]), `from: ${show(late)}`);
    const early = await rowsOf(N('hist'), { to: days[0], filter: 'open gt 5' });
    assert(early.body.data.total === 1 && early.body.data.rows[0].open === 12, `to and filter: ${show(early)}`);
    const word = await rowsOf(N('hist'), { filter: "contains(tolower(component),'nod')", orderby: 'open', limit: '1' });
    assert(word.body.data.total === 2 && word.body.data.rows.length === 1 && word.body.data.rows[0].open === 9, `contains, order, window: ${show(word)}`);
    const some = await rowsOf(N('hist'), { select: 'open', orderby: 'snapshot_date desc, open desc' });
    assert(some.body.data.rows.map((x: Body) => JSON.stringify(x)).join() === '{"open":9},{"open":4},{"open":12},{"open":3}', `select: ${show(some)}`);
});

await test('H3. A search the node cannot run is 400 with no row: an unknown option, column, value and period', async () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
        [{ severity: 'high' }, /Unknown search option: severity/],
        [{ filter: "nothere eq 'x'" }, /nothere/],
        [{ filter: "open eq 'many'" }, /open/],
        [{ filter: 'open gt' }, /filter/],
        [{ orderby: 'nothere' }, /nothere/],
        [{ select: 'component,nothere' }, /nothere/],
        [{ from: '2026-13-45' }, /YYYY-MM-DD/],
        [{ from: days[1], to: days[0] }, /after/],
        [{ format: 'csv', filter: 'open gt 5' }, /format=csv/],
    ];
    for (const [search, words] of cases) {
        const r = await rowsOf(N('hist'), search);
        assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT' && words.test(String(r.body.error.message)), `${JSON.stringify(search)}: ${show(r)}`);
        assert(!r.body.data, `${JSON.stringify(search)} answered rows`);
    }
    await put(`dph.${N('plain')}`, STATE);
    await define(N('plain'), { sources: [src(`dph.${N('plain')}`)] });
    await run(N('plain'));
    const none = await rowsOf(N('plain'), { from: days[0] });
    assert(none.status === 400 && /time column/.test(String(none.body.error?.message)), `a period without a time column: ${show(none)}`);
});

await test('H4. Another account finds a private history no more than before, and anyone searches a public one', async () => {
    assert((await rowsOf(N('hist'), { from: days[1] }, B.token)).status === 404, 'another account, a search');
    assert((await rowsOf(N('hist'), { nothere: '1' }, B.token)).status === 400, 'an unknown option says nothing about the package');
    await twoDays(N('open'), {}, 'public');
    const r = await rowsOf(N('open'), { from: days[1], filter: "severity eq 'high'" }, undefined);
    assert(r.status === 200 && r.body.data.total === 1 && r.body.data.rows[0].open === 9, `no sign-in: ${show(r)}`);
});

await test('H5. An agent defines a history and searches it over node MCP and the CLI handler', async () => {
    const agent = await makeAgent(BASE, A, ['storage:read', 'storage:write', 'memory:read', 'memory:write']);
    const s = await openSession(BASE, agent.token);
    await put(`dph.${N('mcp')}`, STATE, 'public');
    const def = await callTool(s, 'aimeat_dataproduct', { action: 'define', name: N('mcp'), sources: [{ ...src(`dph.${N('mcp')}`), owner: A.name }], history: { keep_months: 3, column: 'day' } });
    assert(!def.isError, `define: ${def.text.slice(0, 400)}`);
    const ran = await callTool(s, 'aimeat_dataproduct', { action: 'run', name: N('mcp') });
    assert(!ran.isError, `run: ${ran.text.slice(0, 400)}`);
    const mine = await rowsOf(N('mcp'));
    assert(/^\d{4}-\d{2}-\d{2}$/.test(String(mine.body.data?.rows?.[0]?.day)), `the owner reads the day: ${show(mine)}`);

    const ref = `pkg:${A.name}/${N('hist')}`;
    const got = await callTool(s, 'aimeat_datapackage_export', { ref, resource: 'rows', format: 'json', from: days[1], filter: 'open gt 5', orderby: 'open desc' });
    assert(!got.isError && got.text.includes('"open":9') && !got.text.includes('"open":12') && !got.text.includes('"open":4'), `export: ${got.text.slice(0, 600)}`);
    const url = await callTool(s, 'aimeat_datapackage_export', { ref, resource: 'rows', format: 'url' });
    assert(url.text.includes('time_series') && url.text.includes(days[0]), `the address answer says what it is: ${url.text.slice(0, 800)}`);
    const bad = await callTool(s, 'aimeat_datapackage_export', { ref, resource: 'rows', format: 'json', filter: 'nothere gt 5' });
    assert(bad.isError && /nothere/.test(bad.text), `a refused search: ${bad.text.slice(0, 300)}`);

    const client = new AimeatClient(BASE, agent.token);
    const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_datapackage_export');
    assert(!!tool, 'the CLI has the tool');
    const cli = await tool!.handler({ client } as never, { ref, resource: 'rows', format: 'json', to: days[0], filter: "severity eq 'low'" }) as Body;
    const rows = (cli.data?.rows ?? cli.rows) as Body[];
    assert(rows?.length === 1 && rows[0]!.open === 3, `CLI: ${JSON.stringify(cli).slice(0, 400)}`);
});

await test('H6. Rows with dates of their own are events, and a definition that names no date column is refused', async () => {
    const key = `dph.${N('ev')}`;
    await put(key, [{ at: '2026-12-01T10:00:00Z', what: 'a' }, { at: '2026-12-05T23:30:00Z', what: 'b' }]);
    const no = await define(N('ev'), { sources: [src(key)], content: { kind: 'events' } });
    assert(no.status === 400 && /time_column/.test(show(no)), `no column: ${show(no)}`);
    const yes = await define(N('ev'), { sources: [src(key)], content: { kind: 'events', time_column: 'at' } });
    assert(yes.status === 201, `define: ${show(yes)}`);
    assert((await run(N('ev'))).status === 201, 'run');
    const r = await rowsOf(N('ev'), { from: '2026-12-05', to: '2026-12-05' });
    assert(r.body.data?.total === 1 && r.body.data.rows[0].what === 'b', `the last day is included: ${show(r)}`);
    const wrong = await define(N('ev2'), { sources: [src(key)], content: { kind: 'events', time_column: 'what' } });
    const ran = wrong.body.ok ? await run(N('ev2')) : wrong;
    assert(ran.status === 400 && /what/.test(String(ran.body.error?.message)), `a column that is no date: ${show(ran)}`);
});

await test('H7. A package published directly says what its rows are, and cannot claim a collected history', async () => {
    const r = await call('POST', '/v1/datapackages', A.token, {
        name: N('hand'), changes: 'first', visibility: 'private', resources: [{ name: 'rows', rows: [{ day: '2026-12-01', n: 1 }, { day: '2026-12-02', n: 2 }] }],
        content: { kind: 'time_series', time_column: 'day', history: { keepMonths: 1, since: '2020-01-01T00:00:00Z' } },
    });
    assert(r.status === 201, `publish: ${show(r)}`);
    const pkg = await call('GET', `/v1/datapackages/${A.name}/${N('hand')}`, A.token);
    const c = pkg.body.data.descriptor.aimeat.content as Body;
    assert(c.kind === 'time_series' && c.history === undefined, `content: ${JSON.stringify(c)}`);
    assert((await rowsOf(N('hand'), { from: '2026-12-02' })).body.data.total === 1, 'a period');
});

await test('H8. A history with no clock of its own gets a daily run, and it goes with the history', async () => {
    const key = `dph.${N('daily')}`;
    await put(key, STATE);
    for (const schedule of [null, { on: 'change' }]) {
        const on = await define(N('daily'), { sources: [src(key)], history: {}, schedule });
        assert(/^\d+ 23 \* \* \*$/.test(String(on.body.data?.schedule?.cron)), `${JSON.stringify(schedule)}: ${show(on)}`);
    }
    const fired = await call('GET', '/v1/dataproducts', A.token);
    assert((fired.body.data.products as Body[]).find(p => p.name === N('daily'))?.next_run_at, 'the list says when it runs next');
    // The daily run is a promise, so a reader is told when the collecting stops.
    await define(N('daily'), { sources: [src(key)], history: {}, schedule: null });
    const ran = await call('POST', `/v1/dataproducts/${N('daily')}/run`, A.token, {});
    assert(ran.status === 201, `run: ${show(ran)}`);
    const pkg = await call('GET', `/v1/datapackages/${A.name}/${N('daily')}`, A.token);
    assert(pkg.body.data?.freshness?.state === 'fresh', `the daily run is promised: ${JSON.stringify(pkg.body.data?.freshness)}`);
    const off = await define(N('daily'), { sources: [src(key)], history: null, schedule: null });
    assert(off.status === 200 && off.body.data.schedule === null, `without: ${show(off)}`);
});

const APP = `dphapp${stamp}.html`;
const APP_ID = APP.replace(/\.html$/, '');
const PEOPLE = { sources: [{ kind: 'app', app: APP, key_prefix: `${APP_ID}.people` }], columns: [{ source: 'A', from: 'name', include: true }, { source: 'A', from: 'open' }] };
/** The app's data map, saying whether its people are personal data. */
async function mapSays(personalData: 'yes' | 'no'): Promise<void> {
    const held = { holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
        writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', why: 'test' };
    const m = await call('PUT', `/v1/datamap/apps/${A.name}/${APP}`, A.token, {
        spec: 'aimeat.datamap/2', what: 'A test app.', usedFor: 'Testing.', form: 'one-person', arrangement: 'Memory.', machinery: [], leaves: [], elsewhere: [],
        held: [{ ...held, what: `${APP_ID}.people.*`, personalData, domains: [], publishable: true }],
    });
    assert(m.status === 200, `map: ${show(m)}`);
}
await test('H9. Personal data is collected only when the owner said so, and the definition says who and when', async () => {
    const app = await call('POST', '/v1/apps', A.token, { filename: APP, name: 'Dph', description: 'dph e2e', content: Buffer.from('<!doctype html><title>d</title><meta name="aimeat-scopes" content="storage:read storage:write memory:read memory:write"><p>d', 'utf8').toString('base64') });
    assert(app.status === 201, `app: ${show(app)}`);
    await mapSays('yes');
    await call('POST', '/v1/memory', A.token, { key: `${APP_ID}.people.1`, value: { name: 'alice', open: 2 }, visibility: 'private' });
    const no = await define(N('people'), { ...PEOPLE, history: {} });
    assert(no.status === 409 && no.body.error?.code === 'HISTORY_PERSONAL_DATA' && /name/.test(String(no.body.error.message)), `refused: ${show(no)}`);
    assert((await call('GET', `/v1/dataproducts/${N('people')}`, A.token)).status === 404, 'nothing was stored');
    const draft = await call('POST', `/v1/dataproducts/${N('people')}/preview`, A.token, { ...PEOPLE, history: {} });
    assert(draft.body.data?.publish_check?.code === 'HISTORY_PERSONAL_DATA', `the preview says it: ${show(draft)}`);
    const yes = await define(N('people'), { ...PEOPLE, history: { confirm_personal: true } });
    assert(yes.status === 201 && yes.body.data.definition.history.confirmed?.columns?.join() === 'name', `confirmed: ${show(yes)}`);
    assert((await run(N('people'))).status === 201, 'the run publishes');
    const r = await rowsOf(N('people'));
    assert(r.body.data?.rows?.[0]?.name === 'alice' && r.body.data.rows[0].snapshot_date, `the owner reads it: ${show(r)}`);
});

await test('H10. An app does not confirm its own history, and keeps no confirmation it was not given', async () => {
    const got = await appConsent(`${A.name}/${APP}`, A.token, 'storage:read storage:write memory:read memory:write');
    assert(got.status === 200 && !!got.token, `app token: ${got.status} ${JSON.stringify(got.error)}`);
    const no = await define(N('byapp'), { ...PEOPLE, history: { confirm_personal: true } }, got.token);
    assert(!no.body.ok && no.status >= 400, `refused: ${show(no)}`);
    assert(no.body.error?.code === 'HISTORY_PERSONAL_DATA', `for the reason of the personal data: ${show(no)}`);
    const forged = await define(N('byapp'), { ...PEOPLE, history: { confirm_personal: true, confirmed: { by: A.name, at: new Date().toISOString(), columns: ['name'] } } }, got.token);
    assert(forged.body.error?.code === 'HISTORY_PERSONAL_DATA', `a forged confirmation: ${show(forged)}`);
    assert((await call('GET', `/v1/dataproducts/${N('byapp')}`, A.token)).status === 404, 'nothing was stored');
});

await test('H12. A column marked personal after the product was made does not stop it: it warns until the owner confirms', async () => {
    const name = N('later');
    await mapSays('no');
    const made = await define(name, { ...PEOPLE, title: 'Later', history: {}, retention: { keep: 5, unit: 'versions' } });
    assert(made.status === 201, `define: ${show(made)}`);
    assert((await run(name)).body.data?.warnings === undefined, 'no warning before the column is personal');
    await mapSays('yes');
    await call('POST', '/v1/memory', A.token, { key: `${APP_ID}.people.1`, value: { name: 'bob', open: 5 }, visibility: 'private' });

    const agent = await makeAgent(BASE, A, ['storage:read', 'storage:write', 'memory:read', 'memory:write', 'memory:read-as-owner']);
    const s = await openSession(BASE, agent.token);
    const byAgent = await callTool(s, 'aimeat_dataproduct', { action: 'run', name });
    assert(!byAgent.isError && byAgent.text.includes('HISTORY_PERSONAL_UNCONFIRMED'), `an agent's run goes on and warns: ${byAgent.text.slice(0, 600)}`);
    const read = await rowsOf(name);
    // `open` is personal now too and nobody chose to include it, so only the name is published.
    assert(read.body.data?.rows?.[0]?.name === 'bob', `the readers have the new state: ${show(read)}`);
    const again = await run(name);
    assert(again.body.ok === true && again.body.data.warnings?.[0]?.columns?.join() === 'name', `the next run warns too: ${show(again)}`);
    const said = async () => ((await call('GET', '/v1/notifications', A.token)).text.match(/"type":"dataproduct_personal_unconfirmed"/g) ?? []).length;
    assert(await said() === 1, `the owner is told once, got ${await said()}`);

    // What the product's page does with its Confirm button (js/services/dataproducts.js confirmHistoryPersonal):
    // the definition it was given, without what the node itself writes on it, and the owner's word.
    const got = (await call('GET', `/v1/dataproducts/${name}`, A.token)).body.data.definition as Body;
    assert(got.lastRun?.ok === true && got.lastRun.personal_unconfirmed?.join() === 'name', `the definition names the column: ${JSON.stringify(got.lastRun)}`);
    const own = ['spec', 'name', 'definedBy', 'createdAt', 'updatedAt', 'lastRun'];
    const yes = await define(name, { ...Object.fromEntries(Object.entries(got).filter(([f]) => !own.includes(f))), history: { ...got.history, confirm_personal: true } });
    assert(yes.status === 200, `confirmed: ${show(yes)}`);
    // Read again and not taken from the PUT's answer: PostgreSQL gives a stored object's fields in its own order.
    const now = (await call('GET', `/v1/dataproducts/${name}`, A.token)).body.data.definition as Body;
    for (const f of ['title', 'sources', 'columns', 'retention', 'visibility'] as const) assert(sameJson(now[f], got[f]), `${f} is as it was`);
    assert(now.history.confirmed?.columns?.join() === 'name' && !now.lastRun.personal_unconfirmed, `the note is gone: ${JSON.stringify(now)}`);
    const quiet = await run(name);
    assert(quiet.body.ok === true && quiet.body.data.warnings === undefined, `no warning after: ${show(quiet)}`);
});

await test('H11. Turning the history off takes the earlier days from the readers only when the owner accepts it', async () => {
    const [, late] = await twoDays(N('off'));
    const d = await define(N('off'), { sources: [src(`dph.${N('off')}`)], history: null });
    assert(d.status === 200, `define: ${show(d)}`);
    const no = await run(N('off'));
    assert(no.status === 409 && no.body.error?.code === 'SHAPE_CHANGED', `refused: ${show(no)}`);
    assert((await rowsOf(N('off'), { from: late })).body.data.total === 2, 'readers still have the history');
    assert((await run(N('off'), { accept_shape_change: true })).status === 201, 'accepted');
    const now = await rowsOf(N('off'));
    assert(now.body.data.total === 2 && now.body.data.rows[0].snapshot_date === undefined, `the current state only: ${show(now)}`);
});

finish();
