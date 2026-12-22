/**
 * @file test/e2e-dataproduct-contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the shape a data product promises its readers: a run may add a column, and a run
 *   that would take one away or change its type publishes nothing until somebody accepts it by hand.
 *     C1  An added field publishes. C2 A field that every row had and no row has now: 409 SHAPE_CHANGED
 *         naming it, although the source's `columns` list still names it; the earlier version stays.
 *     C3  A column whose type changes is refused. C4 The same run with accept_shape_change publishes,
 *         and the next run has nothing to accept.
 *     C5  A field only some rows have keeps its column when no row has it. C6 An emptied list publishes
 *         an empty table with the same columns. C7 A column with no value this time keeps its type.
 *     C8  define says what a new mapping changes; the run refuses it; preview says it too.
 *     C9  Who reads it: the owner's apps whose data map names the package and the owner's products
 *         built from it, on get, list and the refusal. Another account's map is not told.
 *     C10 A failed run after a source change tells the owner once, in the bell.
 *     C11 An agent without the write words cannot accept a change, and another account finds no product.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-dataproduct-contract
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { assert, BASE, expectHiddenFromOther, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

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
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const A: RegisteredOwner = await registerOwner(BASE, `dpca${stamp}`);
const B: RegisteredOwner = await registerOwner(BASE, `dpcb${stamp}`);
const N = (s: string) => `dpc-${s}-${stamp}`;
type Rows = Array<Record<string, unknown>>;
const put = async (key: string, rows: Rows) => {
    const r = await call('POST', '/v1/memory', A.token, { key, value: { rows }, visibility: 'private' });
    assert(r.body.ok === true, `write ${key}: ${show(r)}`);
};
const src = (key: string, more: Body = {}) => ({ kind: 'memory', key, rows_at: 'rows', ...more });
const define = (name: string, body: Body, token = A.token) => call('PUT', `/v1/dataproducts/${name}`, token, body);
const run = (name: string, body: Body = {}, token = A.token) => call('POST', `/v1/dataproducts/${name}/run`, token, body);
const get = (name: string, token = A.token) => call('GET', `/v1/dataproducts/${name}`, token);
const table = async (name: string) => {
    const r = await call('GET', `/v1/datapackages/${A.name}/${name}/rows/rows?limit=100`, A.token);
    assert(r.status === 200, `rows of ${name}: ${show(r)}`);
    return { rows: r.body.data.rows as Rows, fields: Object.fromEntries((r.body.data.schema.fields as Array<{ name: string; type: string }>).map(f => [f.name, f.type])) };
};
/** Define over `rows` and publish the first version. */
async function first(name: string, rows: Rows, more: Body = {}): Promise<string> {
    const key = `dpc.${name}`;
    await put(key, rows);
    const d = await define(name, { sources: [src(key, more)] });
    assert(d.status === 201, `define ${name}: ${show(d)}`);
    const r = await run(name);
    assert(r.status === 201, `first run ${name}: ${show(r)}`);
    return key;
}
/** The run is refused for its shape, and says exactly this change. */
function refusedFor(r: Answer, change: Body): void {
    assert(r.status === 409 && r.body.error?.code === 'SHAPE_CHANGED', `a refused run: ${show(r)}`);
    const changes = r.body.error.details?.changes as Body[];
    assert(Array.isArray(changes) && changes.length === 1, `one change: ${JSON.stringify(changes)}`);
    for (const [k, v] of Object.entries(change)) assert(changes[0]![k] === v, `${k} is "${String(v)}": ${JSON.stringify(changes[0])}`);
}

console.log('\n=== What a data product promises its readers stays until somebody accepts a change ===\n');

const two: Rows = [{ id: 'a', severity: 3 }, { id: 'b', severity: 5 }];

await test('C1. A new field in the source publishes as a new column', async () => {
    const key = await first(N('add'), two);
    await put(key, two.map(r => ({ ...r, owner: 'alice' })));
    const r = await run(N('add'));
    assert(r.status === 201, `run: ${show(r)}`);
    assert((await table(N('add'))).fields.owner === 'string', 'the new column is there');
});

await test('C2. A field every row had and none has now: refused, although the source still lists it', async () => {
    for (const [name, more] of [[N('gone'), {}], [N('gonelist'), { columns: ['id', 'severity'] }], [N('gonepath'), { columns: { id: 'id', severity: 'severity' } }]] as const) {
        const key = await first(name, two, more);
        await put(key, [{ id: 'a', level: 3 }, { id: 'b', level: 5 }]);
        refusedFor(await run(name), { kind: 'source_column_missing', source: 'A', column: 'severity' });
        const t = await table(name);
        assert(t.rows.every(r => r.severity !== null && r.severity !== undefined), `the earlier version stays: ${JSON.stringify(t.rows)}`);
        const last = (await get(name)).body.data.definition.lastRun as Body;
        assert(last.ok === false && last.code === 'SHAPE_CHANGED' && last.shape_changes?.length === 1, `last run: ${JSON.stringify(last)}`);
    }
});

await test('C3. A column whose type changes is refused, and says from what to what', async () => {
    const key = await first(N('type'), two);
    await put(key, [{ id: 'a', severity: 'high' }, { id: 'b', severity: 'low' }]);
    refusedFor(await run(N('type')), { kind: 'type_changed', table: 'rows', column: 'severity', from: 'integer', to: 'string' });
});

await test('C3b. Whole numbers that become decimals are still numbers: published', async () => {
    const key = await first(N('wider'), two);
    await put(key, [{ id: 'a', severity: 3.5 }, { id: 'b', severity: 5 }]);
    const r = await run(N('wider'));
    assert(r.status === 201, `run: ${show(r)}`);
});

await test('C4. The same run accepted by hand publishes, and the next run has nothing to accept', async () => {
    const r = await run(N('type'), { accept_shape_change: true });
    assert(r.status === 201 && r.body.data.shape_changes?.length === 1, `accepted: ${show(r)}`);
    assert((await table(N('type'))).fields.severity === 'string', 'the new type is published');
    const again = await run(N('type'));
    assert(again.status === 200 && again.body.data.unchanged === true, `the next run: ${show(again)}`);
    const g = await run(N('gone'), { accept_shape_change: true });
    assert(g.status === 201, `accepted removal: ${show(g)}`);
    const t = await table(N('gone'));
    assert(!('severity' in t.fields) && t.fields.level === 'integer', `the new columns: ${JSON.stringify(t.fields)}`);
    assert((await run(N('gone'))).status === 200, 'the next run is unchanged');
});

await test('C5. A field only some rows have keeps its column when no row has it', async () => {
    const key = await first(N('some'), [{ id: 'a', closed: '2026-01-01' }, { id: 'b' }]);
    await put(key, [{ id: 'b' }, { id: 'c' }]);
    const r = await run(N('some'));
    assert(r.status === 201, `run: ${show(r)}`);
    const t = await table(N('some'));
    assert(t.fields.closed === 'date' && t.rows.length === 2 && t.rows.every(x => x.closed === null || x.closed === undefined || x.closed === ''), `the column stays, empty: ${JSON.stringify(t)}`);
});

await test('C6. An emptied list publishes an empty table with the same columns, and fills again', async () => {
    const key = await first(N('empty'), two);
    await put(key, []);
    const r = await run(N('empty'));
    assert(r.status === 201 && r.body.data.rows === 0, `run: ${show(r)}`);
    const t = await table(N('empty'));
    assert(t.rows.length === 0 && t.fields.id === 'string' && t.fields.severity === 'integer', `the same columns: ${JSON.stringify(t)}`);
    await put(key, [{ id: 'c', severity: 1 }]);
    const back = await run(N('empty'));
    assert(back.status === 201, `filled again: ${show(back)}`);
});

await test('C7. A column with no value this time keeps its type; one that never had a value takes the first', async () => {
    const key = await first(N('null'), [{ id: 'a', n: 4, later: null }]);
    await put(key, [{ id: 'a', n: null, later: 7 }]);
    const r = await run(N('null'));
    assert(r.status === 201, `run: ${show(r)}`);
    const t = await table(N('null'));
    assert(t.fields.n === 'integer' && t.fields.later === 'integer', `types: ${JSON.stringify(t.fields)}`);
});

await test('C8. define and preview say what a new mapping takes away; the run refuses it until accepted', async () => {
    const name = N('map');
    const key = await first(name, two);
    const def = { sources: [src(key)], columns: [{ source: 'A', from: 'id' }] };
    const p = await call('POST', `/v1/dataproducts/${name}/preview`, A.token, def);
    assert(p.status === 200 && p.body.data.publish_check?.code === 'SHAPE_CHANGED' && p.body.data.shape_changes?.length === 1, `preview: ${show(p)}`);
    const d = await define(name, def);
    assert(d.status === 200 && d.body.data.shape_changes?.[0]?.column === 'severity', `define: ${show(d)}`);
    refusedFor(await run(name), { kind: 'column_removed', table: 'rows', column: 'severity' });
    assert((await run(name, { accept_shape_change: true })).status === 201, 'accepted');
});

const APP = `dpc-view-${stamp}`;
const mapOf = (reads: Body[]) => ({ spec: 'aimeat.datamap/2', what: 'A test view.', usedFor: 'Looking.', form: 'private', arrangement: 'It reads a data product.', machinery: [], leaves: [], held: [], elsewhere: [], reads });
async function appWithMap(o: RegisteredOwner, reads: Body[]): Promise<void> {
    const app = await call('POST', '/v1/apps', o.token, { filename: `${APP}.html`, name: 'View', description: 'contract e2e', content: Buffer.from('<!doctype html><title>v</title><p>v', 'utf8').toString('base64') });
    assert(app.body.ok === true, `app: ${show(app)}`);
    const m = await call('PUT', `/v1/datamap/apps/${o.name}/${APP}.html`, o.token, mapOf(reads));
    assert(m.status === 200, `map: ${show(m)}`);
}

await test('C9. The apps and products that read it are named on get, list and the refusal; another account\'s are not', async () => {
    const name = N('read');
    const key = await first(name, [{ id: 'a', severity: 3, note: 'x' }]);
    await appWithMap(A, [{ package: name, resource: 'rows', fields: ['severity'], what: 'open findings' }]);
    await appWithMap(B, [{ package: name, owner: A.name }]);
    const d = await define(N('chain'), { sources: [{ kind: 'datapackage', name, columns: ['id', 'note'] }] });
    assert(d.status === 201, `chain: ${show(d)}`);
    const got = (await get(name)).body.data.consumers as Body[];
    assert(got?.length === 2, `two readers: ${JSON.stringify(got)}`);
    assert(got.some(c => c.kind === 'app' && c.ref === `${A.name}/${APP}` && c.fields?.[0] === 'severity' && c.what === 'open findings'), `the app: ${JSON.stringify(got)}`);
    assert(got.some(c => c.kind === 'product' && c.ref === N('chain') && c.fields?.join() === 'id,note'), `the product: ${JSON.stringify(got)}`);
    const listed = ((await call('GET', '/v1/dataproducts', A.token)).body.data.products as Body[]).find(p => p.name === name);
    assert(listed?.consumers === 2, `the list's count: ${JSON.stringify(listed)}`);
    await put(key, [{ id: 'a', note: 'x' }]);
    const r = await run(name);
    refusedFor(r, { kind: 'source_column_missing', column: 'severity' });
    const hit = r.body.error.details.consumers as Body[];
    assert(hit?.length === 1 && hit[0]!.ref === `${A.name}/${APP}`, `only the reader of that column: ${JSON.stringify(hit)}`);
    assert(!r.body.error.message.includes(APP), 'the sentence, which readers of the package see, names no app');
    const last = (await get(name)).body.data.definition.lastRun as Body;
    assert(last.ok === false && last.code === 'SHAPE_CHANGED' && !JSON.stringify(last).includes(APP), `the stored run: ${JSON.stringify(last)}`);
    assert((await table(name)).rows[0]?.severity !== undefined, 'the readers keep the earlier version');
});

await test('C9b. A data map\'s `reads` entry with no package is a finding, and a `reads` that is no list is refused', async () => {
    const path = `/v1/datamap/apps/${A.name}/${APP}.html`;
    const bad = await call('PUT', path, A.token, mapOf([{ what: 'something' }]));
    assert(bad.status === 200 && bad.text.includes('DATAMAP_READS_INCOMPLETE'), `finding: ${show(bad)}`);
    const no = await call('PUT', path, A.token, { ...mapOf([]), reads: 'security' });
    assert(no.status === 400, `refused: ${show(no)}`);
});

await test('C10. A run after a source change that fails tells the owner in the bell, once, and says why', async () => {
    const name = N('live');
    const key = await first(name, two);
    const d = await define(name, { sources: [src(key)], schedule: { on: 'change' } });
    assert(d.status === 200, `on change: ${show(d)}`);
    await put(key, [{ id: 'a' }, { id: 'b' }]);
    const notices = async () => ((await call('GET', '/v1/notifications?limit=200', A.token)).body.data?.notifications as Body[] ?? [])
        .filter(n => n.type === 'dataproduct_failed' && JSON.stringify(n).includes(name));
    let seen: Body[] = [];
    for (let i = 0; i < 30 && !seen.length; i++) { await sleep(1000); seen = await notices(); }
    assert(seen.length === 1, `one notice: ${JSON.stringify(seen)}`);
    assert(JSON.stringify(seen[0]).includes('severity'), `it says why: ${JSON.stringify(seen[0])}`);
    assert(JSON.stringify(seen[0]).includes(`product=${name}`), `it opens the product: ${JSON.stringify(seen[0])}`);
});

await test('C11. Another account finds no product to accept a change of, and an unknown run field is refused', async () => {
    const other = await run(N('gonelist'), { accept_shape_change: true }, B.token);
    expectHiddenFromOther(other, 'another account accepts a change');
    expectHiddenFromOther(await get(N('gonelist'), B.token), 'another account reads the definition');
    assert((await run(N('gonelist'), { accept: true })).status === 400, 'an unknown field');
    assert((await run(N('gonelist'))).status === 409, 'still refused after both');
    const t = await table(N('gonelist'));
    assert(t.fields.severity === 'integer' && !('level' in t.fields), `the readers keep the earlier version: ${JSON.stringify(t.fields)}`);
});

finish();
