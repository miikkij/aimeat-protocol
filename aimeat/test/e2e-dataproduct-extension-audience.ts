/**
 * @file test/e2e-dataproduct-extension-audience.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the audience a data product's extension source allows: what the action read
 *   decides it, as a record's or a file's visibility decides it for the other sources. Owner A has an
 *   extension with one action per kind of read; B is a member of A's organism; X is in no organism of A.
 *     R1  The action answers rows from its own private key: a public product is 409
 *         AUDIENCE_WIDER_THAN_SOURCE naming the key, and X reads no row.
 *     R2  The same for A's private stored file, R3 for A's private data package, R4 for a workspace's
 *         row space, where the organism is the widest audience: B reads the organism's product.
 *     R3b A pinned earlier version keeps its own audience: private then, private now, although the
 *         package has opened to members since. The newest version builds at members.
 *     R5  A key that was public at the definition and is private at the run: the run is refused and the
 *         earlier version stays. The public description says that a run failed and does not name the key.
 *     U1  An action that answers literal rows, a public key of its own, or somebody's public record
 *         builds a public product, which X reads. A private product over every private read builds.
 *   R1 to R5 fail on the code before 2026-12-22, where every extension source was public material.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-dataproduct-extension-audience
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
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 500)}`;

let A!: RegisteredOwner, B!: RegisteredOwner, X!: RegisteredOwner;
let node = '', orgId = '', ws = '';
const EXT = `dxaext${stamp}`;
const SECRET = `PRIVATE-${stamp}`;
const OPEN = `OPEN-${stamp}`;
const N = (s: string) => `dxa${s}${stamp}`;
const FILE_KEY = `dxa/${stamp}.txt`;
const source = (action: string) => ({ kind: 'extension', ext: EXT, action, input: { org: orgId, ws, pkg: `pkg:${A.name}/${N('src')}`, ns: `${A.name}@${node}` }, rows_at: 'rows' });
const define = (name: string, action: string, visibility: string) =>
    call('PUT', `/v1/dataproducts/${name}`, A.token, { visibility, sources: [source(action)] });
const run = (name: string) => call('POST', `/v1/dataproducts/${name}/run`, A.token, {});
const rowsOf = (token: string, name: string) => call('GET', `/v1/datapackages/${A.name}/${name}/rows/rows?limit=100`, token);

const SCRIPTS = {
    // Sets the action's two own keys: one private, one public.
    seed: `export default async function(ctx, input){
        await ctx.memory.set('own.private', { note: '${SECRET}' }, { visibility: 'private' });
        await ctx.memory.set('own.public', { note: '${OPEN}' });
        await ctx.memory.set('own.turns', { note: '${OPEN}' }, { visibility: input.turns || 'public' });
        return { ok: true };
    }`,
    ingest: `export default async function(ctx, input){
        return ctx.workspace.appendRows(input.org, input.ws, 'alert', [{ rowId: 'r1', body: { severity: 'high', note: '${SECRET}' } }]);
    }`,
    literal: `export default async function(ctx, input){ return { rows: [{ note: '${OPEN}' }] }; }`,
    ownpublic: `export default async function(ctx, input){ return { rows: [await ctx.memory.get('own.public')] }; }`,
    ownprivate: `export default async function(ctx, input){ return { rows: [await ctx.memory.get('own.private')] }; }`,
    versioned: `export default async function(ctx, input){ return { rows: [(await ctx.memory.getVersioned('own.private')).value] }; }`,
    search: `export default async function(ctx, input){ return { rows: (await ctx.memory.search('own.')).map(function(r){ return r.value; }) }; }`,
    turns: `export default async function(ctx, input){ return { rows: [await ctx.memory.get('own.turns')] }; }`,
    getpublic: `export default async function(ctx, input){ return { rows: [await ctx.memory.getPublic(input.ns, 'dxa.open')] }; }`,
    file: `export default async function(ctx, input){ var f = await ctx.files.read('${FILE_KEY}'); return { rows: [{ note: f.base64, mime: f.mime }] }; }`,
    pkg: `export default async function(ctx, input){ return { rows: (await ctx.datapackage.rows(input.pkg, 'rows', {})).rows }; }`,
    pkgopen: `export default async function(ctx, input){ return { rows: [{ note: (await ctx.datapackage.open(input.pkg)).title }] }; }`,
    rows: `export default async function(ctx, input){ return { rows: (await ctx.workspace.readRows(input.org, input.ws, 'alert', {})).rows.map(function(r){ return r.body; }) }; }`,
    row: `export default async function(ctx, input){ return { rows: [(await ctx.workspace.readRow(input.org, input.ws, 'alert', 'r1')).body] }; }`,
};

/** A public product over `action` is refused, says what the action read, and X reads no row of it. */
async function refusedPublic(action: string, allowed: string, names: string): Promise<void> {
    const name = N(action);
    const d = await define(name, action, 'public');
    if (d.status === 201) {
        const r = await run(name);
        throw new Error(`the public product was defined, run answered ${r.status}, and an outsider reads: ${show(await rowsOf(X.token, name))}`);
    }
    assert(d.status === 409 && d.body.error?.code === 'AUDIENCE_WIDER_THAN_SOURCE', `define: ${show(d)}`);
    assert(d.body.error?.details?.allowed === allowed, `allowed "${allowed}": ${show(d)}`);
    assert(d.text.includes(names), `the refusal names what the action read ("${names}"): ${show(d)}`);
    expectHiddenFromOther(await rowsOf(X.token, name), 'an outsider reads the package');
}
/** The same action builds a private product, which A reads. */
async function buildsPrivate(action: string): Promise<void> {
    const name = N(`${action}p`);
    const d = await define(name, action, 'private');
    assert(d.status === 201, `define private: ${show(d)}`);
    const r = await run(name);
    assert(r.status === 201 && r.body.data.rows >= 1, `run private: ${show(r)}`);
    assert((await rowsOf(A.token, name)).status === 200, 'A reads the private product');
}
/** A public product over `action` builds, and X reads it. */
async function buildsPublic(action: string): Promise<void> {
    const name = N(action);
    const d = await define(name, action, 'public');
    assert(d.status === 201, `define: ${show(d)}`);
    const r = await run(name);
    assert(r.status === 201, `run: ${show(r)}`);
    const x = await rowsOf(X.token, name);
    assert(x.status === 200 && x.text.includes(OPEN), `an outsider's read: ${show(x)}`);
}

console.log('\n=== What an extension action read decides the audience of a product built from it ===\n');

await test('Setup: A has an extension, a private file, a private package and a workspace with a row space', async () => {
    A = await registerOwner(BASE, `dxaa${stamp}`);
    B = await registerOwner(BASE, `dxab${stamp}`);
    X = await registerOwner(BASE, `dxax${stamp}`);
    node = (await call('GET', '/v1/dataproducts', A.token)).body.node as string;
    const org = await call('POST', '/v1/organisms', A.token, { name: `Dxa Org ${stamp}`, type: 'project', join_policy: 'open', visibility: 'public' });
    assert(org.status === 201, `organism: ${show(org)}`);
    orgId = org.body.data.organism.id;
    const j = await call('POST', `/v1/organisms/${orgId}/join`, B.token, {});
    assert(j.status === 200 || j.status === 201, `join: ${show(j)}`);
    const w = await call('POST', `/v1/organisms/${orgId}/workspaces`, A.token, { name: 'Alerts', manifest: {
        manifestVersion: '1', name: 'Alerts', kind: 'project',
        objectTypes: [{ name: 'alert', namespace: 'shared.alert', mode: 'records', backing: 'rows', writeRole: 'member', schemaRef: 'schema:alert@1',
            indexOn: ['severity'], extensions: [`${A.name}/${EXT}`] }],
    } });
    assert(w.status === 201 || w.status === 200, `workspace: ${show(w)}`);
    ws = w.body.data.ws;
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'extension audience e2e', author: 'e2e' },
        actions: Object.keys(SCRIPTS).map(id => ({ id, method: 'POST', path: `/${id}`, script: id })),
        workspace: { read: true, rows: true },
    });
    const inst = await call('POST', '/v1/extensions', A.token, { manifest, scripts: SCRIPTS });
    assert(inst.status === 201, `install: ${show(inst)}`);
    const act = await call('POST', `/v1/extensions/${EXT}/activate`, A.token, {});
    assert(act.status === 200, `activate: ${show(act)}`);
    for (const action of ['seed', 'ingest']) {
        const r = await call('POST', `/v1/ext/${EXT}/${action}`, A.token, { org: orgId, ws });
        assert(r.status === 200, `${action}: ${show(r)}`);
    }
    const up = await call('POST', '/v1/storage', A.token, { key: FILE_KEY, data: Buffer.from(SECRET).toString('base64'), mime_type: 'text/plain', visibility: 'private' });
    assert(up.status === 200 || up.status === 201, `file: ${show(up)}`);
    const pk = await call('POST', '/v1/datapackages', A.token, { name: N('src'), title: SECRET, changes: 'first', visibility: 'private', resources: [{ name: 'rows', rows: [{ note: SECRET }], schema: 'infer' }] });
    assert(pk.status === 200 || pk.status === 201, `package: ${show(pk)}`);
    const m = await call('POST', '/v1/memory', A.token, { key: 'dxa.open', value: { note: OPEN }, visibility: 'public' });
    assert(m.status === 200 || m.status === 201, `public record: ${show(m)}`);
});

await test('R1. Rows from the extension\'s own private key: public is refused by get, getVersioned and search', async () => {
    await refusedPublic('ownprivate', 'private', 'own.private');
    await refusedPublic('versioned', 'private', 'own.private');
    await refusedPublic('search', 'private', 'own.private');
    await buildsPrivate('ownprivate');
});

await test('R2. Rows from A\'s private stored file: public is refused', async () => {
    await refusedPublic('file', 'private', FILE_KEY);
    await buildsPrivate('file');
});

await test('R3. Rows, or the title, of A\'s private data package: public is refused', async () => {
    await refusedPublic('pkg', 'private', N('src'));
    await refusedPublic('pkgopen', 'private', N('src'));
    await buildsPrivate('pkg');
});

await test('R3b. A pinned version that was published private caps a product after the package opened to members', async () => {
    const publish = (note: string, visibility: string) => call('POST', '/v1/datapackages', A.token,
        { name: N('vers'), changes: note, visibility, resources: [{ name: 'rows', rows: [{ note }], schema: 'infer' }] });
    const v1 = await publish(SECRET, 'private');
    assert(v1.body.ok === true, `version 1: ${show(v1)}`);
    const v2 = await publish(OPEN, 'members');
    assert(v2.body.ok === true, `version 2: ${show(v2)}`);
    const list = await call('GET', `/v1/datapackages/${A.name}/${N('vers')}/versions`, A.token);
    const hash = (list.body.data.versions as Body[]).map(v => String(v.contentHash ?? v.content_hash)).find(h => h !== String(v2.body.data.contentHash ?? v2.body.data.content_hash));
    assert(hash, `the first version's hash: ${show(list)}`);
    const over = (ref: string) => [{ ...source('pkg'), input: { ...source('pkg').input, pkg: ref } }];
    const pinned = await call('PUT', `/v1/dataproducts/${N('pinned')}`, A.token, { visibility: 'members', sources: over(`pkg:${A.name}/${N('vers')}@${hash}`) });
    assert(pinned.status === 409 && pinned.body.error?.code === 'AUDIENCE_WIDER_THAN_SOURCE' && pinned.body.error.details?.allowed === 'private', `the pinned private version: ${show(pinned)}`);
    const newest = await call('PUT', `/v1/dataproducts/${N('newest')}`, A.token, { visibility: 'members', sources: over(`pkg:${A.name}/${N('vers')}`) });
    assert(newest.status === 201, `the newest version, open to members: ${show(newest)}`);
    assert((await run(N('newest'))).status === 201, 'it builds');
    const x = await rowsOf(X.token, N('newest'));
    assert(x.status === 200 && x.text.includes(OPEN) && !x.text.includes(SECRET), `another account reads the members' rows: ${show(x)}`);
});

await test('R4. Rows of a workspace\'s row space: public is refused, the organism is allowed and B reads it', async () => {
    await refusedPublic('rows', `organism:${orgId}`, ws);
    await refusedPublic('row', `organism:${orgId}`, ws);
    const d = await define(N('orgrows'), 'rows', `organism:${orgId}`);
    assert(d.status === 201, `define at the organism: ${show(d)}`);
    assert((await run(N('orgrows'))).status === 201, 'run at the organism');
    const b = await rowsOf(B.token, N('orgrows'));
    assert(b.status === 200 && b.text.includes(SECRET), `B, a member, reads it: ${show(b)}`);
    expectHiddenFromOther(await rowsOf(X.token, N('orgrows')), 'X, not a member, reads the organism\'s product');
});

await test('R5. A key that turned private after the definition: the run is refused and the earlier version stays', async () => {
    await buildsPublic('turns');
    const s = await call('POST', `/v1/ext/${EXT}/seed`, A.token, { turns: 'private' });
    assert(s.status === 200, `turn private: ${show(s)}`);
    const r = await run(N('turns'));
    assert(r.status === 409 && r.body.error?.code === 'AUDIENCE_WIDER_THAN_SOURCE', `run: ${show(r)}`);
    const v = await call('GET', `/v1/datapackages/${A.name}/${N('turns')}/versions`, A.token);
    assert(v.body.data?.total === 1, `versions: ${show(v)}`);
    // The package is public, so its description is read with no sign-in: it says that a run failed, not over what.
    assert(r.text.includes('own.turns'), `the owner is told what narrowed: ${show(r)}`);
    const open = await call('GET', `/v1/datapackages/${A.name}/${N('turns')}`);
    assert(open.status === 200 && open.text.includes('AUDIENCE_WIDER_THAN_SOURCE'), `a reader hears of the failure: ${show(open)}`);
    assert(!open.text.includes('own.turns'), 'a reader with no sign-in learns the private key\'s name');
});

await test('U1. Literal rows, the extension\'s own public key and a public record build a public product an outsider reads', async () => {
    await buildsPublic('literal');
    await buildsPublic('ownpublic');
    await buildsPublic('getpublic');
});

finish();
