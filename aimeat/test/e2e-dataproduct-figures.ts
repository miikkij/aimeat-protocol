/**
 * @file test/e2e-dataproduct-figures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product that publishes figures counted from its rows (`aggregate`), end to end:
 *   the reader gets the summary tables and never the rows behind them; the same figures make no new
 *   version; a source column no figure reads may go and one a figure reads may not; the audience stays
 *   the source's own; a product that published rows does not turn into figures without the owner's
 *   yes; and an agent without the write words can neither publish nor accept.
 * @structure F1 the reader's tables · F2 another account · F3 same figures · F4 source columns ·
 *   F5 rows into figures · F6 audience · F7 refusals · F8 over MCP · F9 an agent's words
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-dataproduct-figures
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const stamp = Date.now().toString(36).slice(-6);

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); passed++; console.log(`  ✅ ${name}`); }
    catch (err) { failed++; console.error(`  ❌ ${name}: ${(err as Error).message}`); }
}
function assert(cond: unknown, msg: string): asserts cond { if (!cond) throw new Error(msg); }

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(method: 'GET' | 'POST' | 'PUT', path: string, token?: string, body?: unknown): Promise<Answer> {
    const res = await fetch(path.startsWith('http') ? path : BASE + path, {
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

const A: RegisteredOwner = await registerOwner(BASE, `dpfa${stamp}`);
const B: RegisteredOwner = await registerOwner(BASE, `dpfb${stamp}`);
const N = (s: string) => `dpf-${s}-${stamp}`;
type Rows = Array<Record<string, unknown>>;
const FINDINGS: Rows = [
    { id: 'secret-one', component: 'node', severity: 5, status: 'open', found: '2026-12-21T22:30:00Z' },
    { id: 'secret-two', component: 'node', severity: 3, status: 'fixed', found: '2026-12-20T08:00:00Z' },
    { id: 'secret-three', component: 'sdk', severity: 4, status: 'open', found: '2026-12-22T08:00:00Z' },
];
const put = async (key: string, rows: Rows, visibility = 'private') => {
    const r = await call('POST', '/v1/memory', A.token, { key, value: { rows }, visibility });
    assert(r.body.ok === true, `write ${key}: ${show(r)}`);
};
const src = (key: string) => ({ kind: 'memory', key, rows_at: 'rows' });
const define = (name: string, body: Body, token = A.token) => call('PUT', `/v1/dataproducts/${name}`, token, body);
const run = (name: string, body: Body = {}, token = A.token) => call('POST', `/v1/dataproducts/${name}/run`, token, body);
const rowsOf = (name: string, table: string, token = A.token) => call('GET', `/v1/datapackages/${A.name}/${name}/rows/${table}?limit=100`, token);
const OPEN = { name: 'open', fn: 'count', where: { column: 'status', op: 'eq', value: 'open' } };
const BY_COMPONENT = { resource: 'by-component', by: ['component'], measures: [OPEN, { name: 'worst', fn: 'max', column: 'severity' }] };
const BY_DAY = { resource: 'by-day', by: [{ column: 'found', part: 'day' }], timezone: 'Europe/Helsinki', measures: [{ name: 'found', fn: 'count' }] };

/** Write the findings, define the figures over them and publish the first version. */
async function first(name: string, aggregate: unknown): Promise<string> {
    const key = `dpf.${name}`;
    await put(key, FINDINGS);
    const d = await define(name, { sources: [src(key)], aggregate });
    assert(d.status === 201, `define ${name}: ${show(d)}`);
    const r = await run(name);
    assert(r.status === 201, `first run ${name}: ${show(r)}`);
    return key;
}

console.log('\n=== A data product of figures: its readers get the counts, never the rows ===\n');

await test('F1. The reader gets the figures by component and by day, and no table, file or description holds a row', async () => {
    await first(N('open'), [BY_COMPONENT, BY_DAY]);
    const c = await rowsOf(N('open'), 'by-component');
    assert(c.status === 200, `rows: ${show(c)}`);
    assert(JSON.stringify(c.body.data.rows) === JSON.stringify([{ component: 'node', open: 1, worst: 5 }, { component: 'sdk', open: 1, worst: 4 }]), `by component: ${JSON.stringify(c.body.data.rows)}`);
    const day = await rowsOf(N('open'), 'by-day');
    assert(JSON.stringify(day.body.data.rows) === JSON.stringify([{ found_day: '2026-12-20', found: 1 }, { found_day: '2026-12-22', found: 2 }]), `by day: ${JSON.stringify(day.body.data.rows)}`);
    const pkg = await call('GET', `/v1/datapackages/${A.name}/${N('open')}`, A.token);
    const resources = pkg.body.data.descriptor.resources as Body[];
    assert(resources.map(r => r.name).join() === 'by-component,by-day', `tables: ${resources.map(r => r.name).join()}`);
    assert(!pkg.text.includes('secret-'), 'the description names a row');
    assert(pkg.text.includes('open is the count of rows where status eq'), `it says what was counted: ${JSON.stringify(pkg.body.data.descriptor.aimeat?.transformations)}`);
    assert((await rowsOf(N('open'), 'rows')).status === 404, 'the rows are no table of it');
});

await test('F2. Another account reads neither the private figures nor their definition', async () => {
    assert((await rowsOf(N('open'), 'by-component', B.token)).status === 404, 'the figures');
    assert((await call('GET', `/v1/dataproducts/${N('open')}`, B.token)).status === 404, 'the definition');
});

await test('F3. New rows that change no figure make no new version, and one that does makes one', async () => {
    const key = await first(N('same'), BY_COMPONENT);
    await put(key, FINDINGS.map(f => ({ ...f, id: `${String(f.id)}-again` })).reverse());
    const same = await run(N('same'));
    assert(same.body.data?.unchanged === true, `the same figures: ${show(same)}`);
    await put(key, FINDINGS.map(f => ({ ...f, status: 'fixed' })));
    const next = await run(N('same'));
    assert(next.status === 201 && next.body.data.unchanged === false, `new figures: ${show(next)}`);
    const t = await rowsOf(N('same'), 'by-component');
    assert((t.body.data.rows as Rows).every(r => r.open === 0), `open now: ${JSON.stringify(t.body.data.rows)}`);
});

await test('F4. A source column no figure reads may go; one a figure reads stops the run, and names who reads the figures', async () => {
    const key = await first(N('cols'), BY_COMPONENT);
    const next = await define(N('cols-next'), { sources: [{ kind: 'datapackage', name: N('cols'), columns: ['component', 'open'] }] });
    assert(next.status === 201, `reader: ${show(next)}`);
    const without = (c: string) => FINDINGS.map(f => Object.fromEntries(Object.entries(f).filter(([k]) => k !== c)));
    await put(key, without('found'));
    const free = await run(N('cols'));
    assert(free.body.ok === true, `an unread column: ${show(free)}`);
    await put(key, without('severity'));
    const held = await run(N('cols'));
    assert(held.status === 409 && held.body.error?.code === 'SHAPE_CHANGED', `a read column: ${show(held)}`);
    const d = held.body.error.details as Body;
    assert((d.changes as Body[]).some(c => c.kind === 'source_column_missing' && c.column === 'severity'), `the change: ${JSON.stringify(d.changes)}`);
    assert((d.consumers as Body[]).some(c => c.ref === N('cols-next')), `the reader: ${JSON.stringify(d.consumers)}`);
    assert((await rowsOf(N('cols'), 'by-component')).body.data.rows[0].worst === 5, 'the earlier figures stay');
});

await test('F5. A product that published its rows turns into figures only when the owner accepts it', async () => {
    const key = `dpf.${N('turn')}`;
    await put(key, FINDINGS);
    await define(N('turn'), { sources: [src(key)] });
    assert((await run(N('turn'))).status === 201, 'the rows');
    const d = await define(N('turn'), { sources: [src(key)], aggregate: BY_COMPONENT });
    assert(d.status === 200, `define: ${show(d)}`);
    const no = await run(N('turn'));
    assert(no.status === 409 && (no.body.error.details.changes as Body[]).some(c => c.kind === 'table_removed'), `refused: ${show(no)}`);
    assert((await run(N('turn'), { accept_shape_change: true })).status === 201, 'accepted');
    assert((await rowsOf(N('turn'), 'by-component')).status === 200, 'the figures are out');
});

await test('F6. Figures of a private record are no wider than the record: public is refused, and of a public one it is not', async () => {
    await put(`dpf.${N('aud')}`, FINDINGS);
    const no = await define(N('aud'), { sources: [src(`dpf.${N('aud')}`)], aggregate: BY_COMPONENT, visibility: 'public' });
    const ran = no.body.ok ? await run(N('aud')) : no;
    assert(ran.status === 409 && ran.body.error?.code === 'AUDIENCE_WIDER_THAN_SOURCE', `refused: ${show(ran)}`);
    await put(`dpf.${N('pub')}`, FINDINGS, 'public');
    await define(N('pub'), { sources: [src(`dpf.${N('pub')}`)], aggregate: BY_COMPONENT, visibility: 'public' });
    assert((await run(N('pub'))).status === 201, 'published');
    assert((await rowsOf(N('pub'), 'by-component', B.token)).body.data?.rows?.length === 2, 'another account reads the public figures');
});

await test('F7. A figure that cannot be counted is refused with its reason, and nothing is published', async () => {
    const key = `dpf.${N('bad')}`;
    await put(key, FINDINGS);
    const at = async (aggregate: unknown) => { const d = await define(N('bad'), { sources: [src(key)], aggregate }); return d.body.ok ? run(N('bad')) : d; };
    const cases: Array<[unknown, string]> = [
        [{ measures: [{ name: 's', fn: 'sum', column: 'status' }] }, 'NOT_A_NUMBER'],
        [{ by: ['nothere'], measures: [OPEN] }, 'UNKNOWN_COLUMN'],
        [{ by: [{ column: 'component', part: 'week' }], measures: [OPEN] }, 'NOT_A_DATE'],
        [{ by: ['component'], measures: [{ name: 'worst', fn: 'max' }] }, 'INVALID_INPUT'],
    ];
    const median = await at({ measures: [{ name: 'm', fn: 'median', column: 'severity' }] });
    assert(median.status === 400 && median.body.error?.details?.[0]?.path === 'aggregate.measures.0.fn', `it names the field: ${show(median)}`);
    for (const [aggregate, code] of cases) {
        const r = await at(aggregate);
        assert(r.status === 400 && r.body.error?.code === code, `${code}: ${show(r)}`);
    }
    assert((await call('GET', `/v1/datapackages/${A.name}/${N('bad')}`, A.token)).status === 404, 'no version');
});

await test('F8. An agent with the words defines, previews and publishes the figures over MCP, and its owner reads them', async () => {
    await put(`dpf.${N('mcp')}`, FINDINGS, 'public');
    const agent = await makeAgent(BASE, A, ['storage:read', 'storage:write', 'memory:read', 'memory:write']);
    const s = await openSession(BASE, agent.token);
    const def = await callTool(s, 'aimeat_dataproduct', { action: 'define', name: N('mcp'), sources: [{ ...src(`dpf.${N('mcp')}`), owner: A.name }], aggregate: BY_COMPONENT });
    assert(!def.isError, `define: ${def.text.slice(0, 400)}`);
    const pv = await callTool(s, 'aimeat_dataproduct', { action: 'preview', name: N('mcp') });
    assert(!pv.isError && pv.text.includes('by-component') && !pv.text.includes('secret-'), `preview: ${pv.text.slice(0, 600)}`);
    const ran = await callTool(s, 'aimeat_dataproduct', { action: 'run', name: N('mcp') });
    assert(!ran.isError, `run: ${ran.text.slice(0, 400)}`);
    const t = await rowsOf(N('mcp'), 'by-component');
    assert(t.body.data?.rows?.length === 2, `the owner reads them: ${show(t)}`);
});

await test('F9. An agent that may only read neither publishes nor accepts a changed shape', async () => {
    await put(`dpf.${N('cols')}`, FINDINGS.map(f => ({ id: f.id, component: f.component, status: f.status })));
    const reader = await makeAgent(BASE, A, ['storage:read', 'memory:read']);
    const no = await run(N('cols'), { accept_shape_change: true }, reader.token);
    assert(no.status === 403, `REST: ${show(no)}`);
    const s = await openSession(BASE, reader.token);
    const tool = await callTool(s, 'aimeat_dataproduct', { action: 'run', name: N('cols'), accept_shape_change: true });
    assert(tool.isError && /SCOPE_DENIED/.test(tool.text), `MCP: ${tool.text.slice(0, 300)}`);
    assert((await rowsOf(N('cols'), 'by-component')).body.data.rows[0].worst === 5, 'the figures did not change');
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
