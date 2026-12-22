/**
 * @file test/e2e-dataproduct-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the links between apps and data products (services/dataproduct/data-links.ts):
 *   which app a product's data comes from and who reads it, worked out from the definitions and the
 *   data maps, and told to each reader as far as it may know.
 *     L1  A product built from a workspace comes from every app whose map names that workspace; one built
 *         from a memory key comes from the app whose map holds that key family; no other app is named.
 *     L2  The owner's read of the app's map lists its products with their readers, by the app's name.
 *     L3  Nobody signed in and another account get the public product alone, with no reader, and the
 *         app's reads without the packages that are not public, which are counted. No private name is
 *         anywhere in the answer.
 *     L4  An agent with memory:read alone gets what a stranger gets of the products; with storage:read
 *         it gets the owner's answer.
 *     L5  aimeat_datamap_get and aimeat_dataproduct answer the same over MCP.
 *     L6  A product that is withdrawn or made private leaves a stranger's answer at once.
 *     L7  A product built from another product names it, and the list names origins and readers.
 *     L8  An agent with memory:read and memory:write alone is not told the private packages an app reads,
 *         by the read, by the answer of its own write or by the stored record; what it was not shown
 *         stays in the map it sends back.
 *     L9  A stranger gets the published title of a public product, never one the owner has not published.
 *     L10 A map row whose `what` is a number is stored as text and breaks no read; one that is no object
 *         is refused.
 *     L11 A deleted app and a deleted product leave the origins and the readers.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-dataproduct-links
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { assert, BASE, expectHiddenFromOther, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36).slice(-6);

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token?: string, body?: unknown): Promise<Answer> {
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

const A: RegisteredOwner = await registerOwner(BASE, `dpla${stamp}`);
const B: RegisteredOwner = await registerOwner(BASE, `dplb${stamp}`);
const N = (s: string) => `dpl-${s}-${stamp}`;
/** The apps: WORK and TWIN keep data in the same workspace, OPEN in a public record, VIEW only reads. */
const [WORK, TWIN, OPEN, VIEW] = ['work', 'twin', 'open', 'view'].map(s => `dpl-${s}-${stamp}`) as [string, string, string, string];
const refOf = (app: string) => `${A.name}/${app}`;
let orgId = ''; let ws = '';

const mapOf = (more: Body) => ({ spec: 'aimeat.datamap/2', what: 'A test app.', usedFor: 'Looking.', form: 'private', arrangement: 'As its rows say.', machinery: [], leaves: [], held: [], elsewhere: [], ...more });
const held = (what: string, where: string, whereExactly?: string) => ({
    what, holds: 'Rows.', kind: 'user-written', usedFor: 'user-returns-to-read', where, ...(whereExactly ? { whereExactly } : {}),
    owner: 'person', readers: 'owner-only', writers: ['the-app-for-the-person'], shape: 'one-record', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData: 'no', why: 'A test.',
});
async function app(o: RegisteredOwner, id: string, name: string, map: Body): Promise<void> {
    const a = await call('POST', '/v1/apps', o.token, { filename: `${id}.html`, name, description: 'links e2e', content: Buffer.from('<!doctype html><title>v</title><p>v', 'utf8').toString('base64') });
    assert(a.body.ok === true, `app ${id}: ${show(a)}`);
    const m = await call('PUT', `/v1/datamap/apps/${o.name}/${id}.html`, o.token, mapOf(map));
    assert(m.status === 200, `map ${id}: ${show(m)}`);
}
async function product(name: string, body: Body): Promise<void> {
    const d = await call('PUT', `/v1/dataproducts/${name}`, A.token, body);
    assert(d.status === 201, `define ${name}: ${show(d)}`);
    const r = await call('POST', `/v1/dataproducts/${name}/run`, A.token, {});
    assert(r.status === 201, `run ${name}: ${show(r)}`);
}
const mapRead = (id: string, token?: string) => call('GET', `/v1/datamap/apps/${A.name}/${id}.html`, token);
const names = (list: Body[] | undefined) => (list ?? []).map(p => p.name as string).sort();
const refs = (list: Body[] | undefined) => (list ?? []).map(p => `${p.kind}:${p.ref}`).sort();

console.log('\n=== An app and the data products made from it know each other, and each reader is told what it may know ===\n');

await test('Setup: two apps on one workspace, one on a public record, one that reads; three products', async () => {
    const org = await call('POST', '/v1/organisms', A.token, { name: `Dpl Org ${stamp}`, type: 'project', join_policy: 'approval_required', visibility: 'private' });
    assert(org.status === 201, `organism: ${show(org)}`);
    orgId = org.body.data.organism.id as string;
    const w = await call('POST', `/v1/organisms/${orgId}/workspaces`, A.token, { name: 'Findings', manifest: {
        manifestVersion: '1', name: 'Findings', kind: 'project',
        objectTypes: [{ name: 'finding', namespace: 'shared.findings', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:finding@1' }],
    }, schemas: { 'shared.findings': { type: 'object', additionalProperties: true, properties: { id: { type: 'string' }, severity: { type: 'integer' } } } } });
    assert(w.status === 201 || w.status === 200, `workspace: ${show(w)}`);
    ws = w.body.data.ws as string;
    const d = await call('POST', `/v1/organisms/${orgId}/workspace/drafts`, A.token, { ws, space: 'finding', id: 'f1', value: { severity: 3 } });
    assert(d.status === 200, `draft: ${show(d)}`);
    const p = await call('POST', `/v1/organisms/${orgId}/publish`, A.token, { ws, namespace: 'shared.findings', id: 'f1' });
    assert(p.status === 200, `publish: ${show(p)}`);
    const m = await call('POST', '/v1/memory', A.token, { key: `dplopen${stamp}.rows`, value: [{ id: 'a', n: 1 }], visibility: 'public' });
    assert(m.body.ok === true, `record: ${show(m)}`);

    await product(N('sec'), { title: 'Security status', sources: [{ kind: 'records', organism_id: orgId, ws, space: 'finding' }] });
    await product(N('pub'), { title: 'Open figures', visibility: 'public', sources: [{ kind: 'memory', key: `dplopen${stamp}.rows` }] });
    await product(N('mix'), { sources: [{ kind: 'datapackage', name: N('pub') }] });

    await app(A, WORK, 'Work Board', { held: [held('finding', 'organism-workspace', `${orgId} / ${ws}`)] });
    await app(A, TWIN, 'Twin Board', { held: [held('finding', 'organism-workspace', `workspace ${ws} in ${orgId}`)] });
    await app(A, OPEN, 'Open Board', {
        held: [held(`dplopen${stamp}.*`, 'owner-memory-public')],
        reads: [{ package: N('sec'), fields: ['severity'], what: 'private words' }, { package: N('pub'), resource: 'rows' }],
    });
    await app(A, VIEW, 'Whole View', { reads: [{ package: N('sec'), resource: 'finding', fields: ['severity'], what: 'open findings' }, { package: N('pub') }] });
    // Another account's app that reads A's package is A's share to see, never a reader by name.
    await app(B, VIEW, 'Other View', { reads: [{ package: N('pub'), owner: A.name }] });
});

await test('L1. A product names every app that keeps the data it is built from, by source, and no other', async () => {
    const sec = (await call('GET', `/v1/dataproducts/${N('sec')}`, A.token)).body.data as Body;
    assert(refs(sec.origins).join() === [`app:${refOf(TWIN)}`, `app:${refOf(WORK)}`].join(), `both apps of the workspace: ${JSON.stringify(sec.origins)}`);
    const work = (sec.origins as Body[]).find(o => o.ref === refOf(WORK))!;
    assert(work.title === 'Work Board' && work.sources?.join() === 'A', `its name and the source: ${JSON.stringify(work)}`);
    const pub = (await call('GET', `/v1/dataproducts/${N('pub')}`, A.token)).body.data as Body;
    assert(refs(pub.origins).join() === `app:${refOf(OPEN)}`, `the app of the record: ${JSON.stringify(pub.origins)}`);
});

await test('L2. The owner reads an app\'s products and who reads each, by name', async () => {
    const r = (await mapRead(WORK, A.token)).body.data as Body;
    assert(names(r.data_products).join() === N('sec'), `its product: ${JSON.stringify(r.data_products)}`);
    const sec = r.data_products[0] as Body;
    assert(sec.title === 'Security status' && sec.visibility === 'private', `title and audience: ${JSON.stringify(sec)}`);
    assert(refs(sec.consumers).join() === [`app:${refOf(OPEN)}`, `app:${refOf(VIEW)}`].join(), `the readers: ${JSON.stringify(sec.consumers)}`);
    assert((sec.consumers as Body[]).some(c => c.title === 'Whole View' && c.resource === 'finding' && c.fields?.join() === 'severity'), `what one reads: ${JSON.stringify(sec.consumers)}`);
    const v = (await mapRead(VIEW, A.token)).body.data as Body;
    assert(v.data_products?.length === 0 && v.data_map.reads.length === 2 && v.reads_not_public === undefined, `a reader makes none and its reads are whole: ${JSON.stringify(v)}`);
});

await test('L3. A stranger gets public products with no reader, and no private name, but the count', async () => {
    for (const [who, token] of [['no token', undefined], ['another account', B.token]] as const) {
        const work = await mapRead(WORK, token);
        assert(work.status === 200 && work.body.data.data_products?.length === 0, `${who}, a private product: ${show(work)}`);
        const open = await mapRead(OPEN, token);
        const data = open.body.data as Body;
        assert(names(data.data_products).join() === N('pub') && !('consumers' in data.data_products[0]), `${who}, the public one alone: ${JSON.stringify(data.data_products)}`);
        assert(data.data_map.reads.length === 1 && data.data_map.reads[0].package === N('pub') && data.reads_not_public === 1, `${who}, its reads: ${JSON.stringify(data.data_map.reads)}`);
        for (const secret of [N('sec'), N('mix'), 'private words', VIEW]) assert(!open.text.includes(secret) && !work.text.includes(secret), `${who} is told "${secret}"`);
    }
});

const poor = await makeAgent(BASE, A, ['memory:read']);
const rich = await makeAgent(BASE, A, ['memory:read', 'storage:read']);

await test('L4. An agent needs storage:read for the owner\'s products and their readers', async () => {
    const no = (await mapRead(WORK, poor.token)).body.data as Body;
    assert(no.data_products?.length === 0, `memory:read alone: ${JSON.stringify(no.data_products)}`);
    const pub = (await mapRead(OPEN, poor.token)).body.data as Body;
    assert(names(pub.data_products).join() === N('pub') && !('consumers' in pub.data_products[0]), `the public one, with no reader: ${JSON.stringify(pub.data_products)}`);
    assert((await call('GET', '/v1/dataproducts', poor.token)).status === 403, 'the list asks the same word');
    const yes = (await mapRead(WORK, rich.token)).body.data as Body;
    assert(yes.data_products?.[0]?.consumers?.length === 2, `with storage:read: ${JSON.stringify(yes.data_products)}`);
});

await test('L5. The MCP tools answer what the routes answer', async () => {
    for (const agent of [poor, rich]) {
        const s = await openSession(BASE, agent.token);
        const t = await callTool(s, 'aimeat_datamap_get', { app: refOf(OPEN) });
        const r = (await mapRead(OPEN, agent.token)).body.data as Body;
        assert(!t.isError && r.data_products.length === 1 && sameJson(t.data.data_products, r.data_products), `the map: ${t.text.slice(0, 400)}`);
    }
    const s = await openSession(BASE, rich.token);
    const got = await callTool(s, 'aimeat_dataproduct', { action: 'get', name: N('sec') });
    assert(!got.isError && refs(got.data.origins).length === 2, `the product: ${got.text.slice(0, 400)}`);
});

await test('L7. A product built from another names it, and the list names origins and readers', async () => {
    const list = (await call('GET', '/v1/dataproducts', A.token)).body.data.products as Body[];
    const of = (n: string) => list.find(p => p.name === n)!;
    assert(refs(of(N('mix')).origins).join() === `product:${N('pub')}`, `built from: ${JSON.stringify(of(N('mix')))}`);
    assert(refs(of(N('pub')).consumer_refs).join() === [`app:${refOf(OPEN)}`, `app:${refOf(VIEW)}`, `product:${N('mix')}`].join() && of(N('pub')).consumers === 3, `read by: ${JSON.stringify(of(N('pub')))}`);
    assert((await call('GET', '/v1/dataproducts', B.token)).body.data.products.length === 0, 'another account has its own list');
});

await test('L8. An agent without storage:read is not told a private package, and does not delete its row', async () => {
    const scribe = await makeAgent(BASE, A, ['memory:read', 'memory:write']);
    const told = (r: Answer, who: string) => {
        const d = r.body.data as Body;
        assert(r.status === 200 && d.data_map.reads.map((x: Body) => x.package).join() === N('pub'), `${who}, the public one alone: ${show(r)}`);
        assert(!r.text.includes(N('sec')) && !r.text.includes('private words'), `${who} is told the private one`);
        return d;
    };
    const read = told(await mapRead(OPEN, scribe.token), 'the read');
    assert(read.reads_not_public === 1, `and how many more: ${JSON.stringify(read.reads_not_public)}`);
    const s = await openSession(BASE, scribe.token);
    const viaMcp = await callTool(s, 'aimeat_datamap_get', { app: refOf(OPEN) });
    assert(!viaMcp.isError && !viaMcp.text.includes(N('sec')) && viaMcp.data.reads_not_public === 1, `over MCP: ${viaMcp.text.slice(0, 400)}`);
    // It sends back what it read, with one sentence changed, twice: nothing it was not shown is lost or doubled.
    for (let i = 0; i < 2; i++) told(await call('PUT', `/v1/datamap/apps/${A.name}/${OPEN}.html`, scribe.token, { ...read.data_map, usedFor: 'Looking again.' }), 'the answer of its write');
    const whole = (await mapRead(OPEN, A.token)).body.data.data_map as Body;
    assert(whole.usedFor === 'Looking again.' && whole.reads.length === 2 && whole.reads.some((r: Body) => r.package === N('sec') && r.what === 'private words'), `the owner's map is whole: ${JSON.stringify(whole.reads)}`);
    const recordOf = (app: string) => `/v1/memory/${encodeURIComponent(A.ghii)}/apps.${app}.datamap`;
    assert((await call('GET', recordOf(WORK))).status === 200, 'a map that reads no package is a public record at this address');
    const record = recordOf(OPEN);
    for (const [who, token] of [['no token', undefined], ['another account', B.token], ['the agent', scribe.token]] as const) {
        const raw = await call('GET', record, token);
        expectHiddenFromOther(raw, `the stored record, ${who}`);
        assert(!raw.text.includes(N('sec')), `the stored record, ${who}: ${show(raw)}`);
    }
    // An account of the same name on another node is somebody else: its row is not the owner's row.
    const twin = `dpl-twin-${stamp}`;
    await app(A, twin, 'Twin Board', { reads: [{ package: N('sec'), owner: `${A.name}@another-node` }] });
    const seen = (await mapRead(twin, scribe.token)).body.data.data_map as Body;
    const w = await call('PUT', `/v1/datamap/apps/${A.name}/${twin}.html`, scribe.token, { ...seen, reads: [{ package: N('sec'), owner: A.name }] });
    assert(w.status === 200, `the agent states its own row: ${show(w)}`);
    const both = (await mapRead(twin, A.token)).body.data.data_map.reads as Body[];
    assert(both.map(r => String(r.owner)).sort().join() === [A.name, `${A.name}@another-node`].sort().join(), `both rows are kept: ${JSON.stringify(both)}`);
});

await test('L9. A stranger gets the published title, not one the owner has not published', async () => {
    const before = (await mapRead(OPEN)).body.data.data_products[0] as Body;
    assert(before.title === 'Open figures', `the published title: ${JSON.stringify(before)}`);
    const d = await call('PUT', `/v1/dataproducts/${N('pub')}`, A.token, { title: 'Not out yet', visibility: 'private', sources: [{ kind: 'memory', key: `dplopen${stamp}.rows` }] });
    assert(d.status === 200, `redefine without a run: ${show(d)}`);
    const after = await mapRead(OPEN);
    assert(after.body.data.data_products[0]?.title === 'Open figures' && !after.text.includes('Not out yet'), `still the published one: ${show(after)}`);
    assert((await mapRead(OPEN, A.token)).body.data.data_products[0].title === 'Not out yet', 'the owner sees the definition');
});

await test('L10. A map row with a number for its name breaks no read, and a row that is no object is refused', async () => {
    const odd = `dpl-odd-${stamp}`;
    await app(A, odd, 'Odd Board', { held: [{ ...held('x', 'owner-memory-private'), what: 123, why: 7 }] });
    const row = (await mapRead(odd, A.token)).body.data.data_map.held[0] as Body;
    assert(row.what === '123' && row.why === '7', `kept as text: ${JSON.stringify(row)}`);
    assert((await call('GET', '/v1/dataproducts', A.token)).status === 200, 'the list of data products');
    const bad = await call('PUT', `/v1/datamap/apps/${A.name}/${odd}.html`, A.token, mapOf({ held: [null] }));
    assert(bad.status === 400 && bad.text.includes('row that is not an object'), `no object: ${show(bad)}`);
    assert((await mapRead(odd, A.token)).body.data.data_map.held.length === 1, 'and the stored map is as it was');
});

await test('L11. A deleted app and a deleted product leave the origins and the readers', async () => {
    const [src, gone] = [`dpl-src-${stamp}`, N('gone')];
    await call('POST', '/v1/memory', A.token, { key: `dplsrc${stamp}.rows`, value: [{ id: 'a', n: 1 }], visibility: 'private' });
    await app(A, src, 'Source Board', { held: [{ ...held(`dplsrc${stamp}.*`, 'owner-memory-private'), publishable: true }], reads: [{ package: N('sec') }] });
    await product(gone, { sources: [{ kind: 'memory', key: `dplsrc${stamp}.rows` }] });
    await product(N('fromapp'), { sources: [{ kind: 'app', app: `${A.name}/${src}.html`, key_prefix: `dplsrc${stamp}.` }] });
    await product(N('fromgone'), { sources: [{ kind: 'datapackage', name: gone }] });
    const of = async (name: string) => (await call('GET', `/v1/dataproducts/${name}`, A.token)).body.data as Body;
    assert(refs((await of(N('fromapp'))).origins).join() === `app:${refOf(src)}` && refs((await of(N('fromgone'))).origins).join() === `product:${gone}`, 'both named while they are there');
    assert(refs((await of(N('sec'))).consumers).includes(`app:${refOf(src)}`), 'and the app as a reader');

    // The definition goes and the package stays: it is still what the other one is built from.
    assert((await call('DELETE', `/v1/dataproducts/${gone}`, A.token)).status === 200, 'delete the product');
    assert(refs((await of(N('fromgone'))).origins).join() === `product:${gone}`, 'the package is still published');
    assert((await call('DELETE', `/v1/datapackages/${A.name}/${gone}`, A.token)).status === 200, 'withdraw its package');
    assert(!refs((await of(N('fromgone'))).origins).length, 'gone from the origins');

    const d = await call('DELETE', `/v1/apps/${src}.html`, A.token);
    assert(d.status === 200, `delete the app: ${show(d)}`);
    // A map left behind by a removal that did not take it: written again as the record it was.
    const left = await call('POST', '/v1/memory', A.token, { key: `apps.${src}.datamap`, value: { ...mapOf({ reads: [{ package: N('sec') }] }), source: 'declared' }, tags: ['datamap', `app:${src}`], visibility: 'private' });
    assert(left.body.ok === true, `the left-over map: ${show(left)}`);
    assert(!refs((await of(N('fromapp'))).origins).length, 'the app is no origin any more');
    assert(!refs((await of(N('sec'))).consumers).includes(`app:${refOf(src)}`), 'nor a reader');
});

await test('L6. A withdrawn product leaves a stranger\'s answer at once, and its reads row with it', async () => {
    const w = await call('DELETE', `/v1/datapackages/${A.name}/${N('pub')}`, A.token);
    assert(w.status === 200, `withdraw: ${show(w)}`);
    const open = (await mapRead(OPEN)).body.data as Body;
    assert(open.data_products?.length === 0 && open.data_map.reads.length === 0 && open.reads_not_public === 2, `the stranger: ${JSON.stringify(open)}`);
    const own = (await mapRead(OPEN, A.token)).body.data as Body;
    assert(names(own.data_products).join() === N('pub') && own.data_products[0].visibility === null, `the owner still sees it, not published: ${JSON.stringify(own.data_products)}`);
});

finish();
