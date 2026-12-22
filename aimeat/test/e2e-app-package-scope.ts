/**
 * @file test/e2e-app-package-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app that asks for `datapackage:read:<name>` reads that one data package of the
 *   person, private versions included, and nothing else: not the person's other private packages, not
 *   the list of packages, not a file, and not a package of the same name in another account. An app
 *   that moves to the word from storage:read keeps reading with nobody asked again.
 * @structure S1 vocabulary and consent · S2 what the word opens · S3 what it does not · S4 another
 *   account · S5 the live stream · S6 from storage:read to the word · S7 refused words
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-package-scope
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { createHash, randomBytes } from 'node:crypto';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36).slice(-6);
const REDIRECT = 'http://localhost:9911/callback';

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
const show = (r: Answer) => `${r.status} ${r.text.slice(0, 500)}`;

const A: RegisteredOwner = await registerOwner(BASE, `apsa${stamp}`);
const B: RegisteredOwner = await registerOwner(BASE, `apsb${stamp}`);
const OPEN = `aps-open-${stamp}`;
const OTHER = `aps-other-${stamp}`;
const WORD = `datapackage:read:${OPEN}`;
const FILE = 'overview.html';

const publishPackage = async (owner: RegisteredOwner, name: string, rows: Array<Record<string, unknown>>) => {
    const r = await call('POST', '/v1/datapackages', owner.token, {
        name, visibility: 'private', changes: `Rows ${rows.length}.`, resources: [{ name: 'rows', rows }],
    });
    assert(r.body.ok === true, `publish ${name}: ${show(r)}`);
};
const publishApp = async (scopes: string) => {
    const html = `<!DOCTYPE html><html><head><title>Overview</title><meta name="aimeat-scopes" content="${scopes}"></head><body>overview</body></html>`;
    const r = await call('POST', '/v1/apps', A.token, {
        filename: FILE, content: Buffer.from(html, 'utf8').toString('base64'), name: 'Overview',
        description: 'Shows one data package.', category: 'utility', roadmap: `Asks for ${scopes}.`,
    });
    assert(r.body.ok === true, `publish app: ${show(r)}`);
};

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
async function authorize(scope: string): Promise<Response> {
    const q = new URLSearchParams({
        app: `${A.name}/${FILE}`, response_type: 'code', scope, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    });
    return fetch(`${BASE}/v1/app-grants/authorize?${q}`, { redirect: 'manual' });
}
const requestIdOf = (res: Response) => decodeURIComponent(/req=([^&]+)/.exec(res.headers.get('location') ?? '')?.[1] ?? '');

/** The app's sign-in by `person`, approved on the consent page: the token answer. */
async function signIn(person: RegisteredOwner, scope: string): Promise<Body> {
    const id = requestIdOf(await authorize(scope));
    assert(id !== '', `no request id for ${scope}`);
    const con = await call('POST', '/v1/app-grants/authorize-consent', person.token, { request_id: id });
    assert(con.status === 200, `consent: ${show(con)}`);
    const code = new URL(con.body.data.redirect_url as string).searchParams.get('code');
    const tok = await call('POST', '/v1/app-grants/token', undefined, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT });
    assert(tok.status === 200, `token: ${show(tok)}`);
    return tok.body.data as Body;
}

/** Every address that serves one package's content. */
const readsOf = (owner: string, name: string) => ({
    descriptor: `/v1/datapackages/${owner}/${name}`,
    odps: `/v1/datapackages/${owner}/${name}/odps`,
    versions: `/v1/datapackages/${owner}/${name}/versions`,
    rows: `/v1/datapackages/${owner}/${name}/rows/rows?limit=10`,
    odata: `/v1/odata/${owner}/${name}`,
    odataRows: `/v1/odata/${owner}/${name}/rows`,
});

console.log('\n=== An app\'s permission for one data package ===\n');

await publishPackage(A, OPEN, [{ component: 'node', open: 3 }, { component: 'sdk', open: 1 }]);
await publishPackage(A, OTHER, [{ note: 'aps-secret-other' }]);
await publishPackage(B, OPEN, [{ component: 'aps-secret-of-b', open: 9 }]);
await publishApp(WORD);
let app: Body = {};

await test('S1. The vocabulary names the pattern, and the consent page is told which package the app asks for', async () => {
    const v = await call('GET', '/v1/app-grants/scopes');
    const p = (v.body.data.patterns as Body[] | undefined)?.[0];
    assert(p?.pattern === 'datapackage:read:<name>' && p.description && Array.isArray(p.description_keys), `patterns: ${JSON.stringify(v.body.data.patterns)}`);
    const id = requestIdOf(await authorize(WORD));
    const r = await call('GET', `/v1/app-grants/request/${encodeURIComponent(id)}`, A.token);
    const s = (r.body.data?.scopes as Body[] | undefined)?.[0];
    assert(s?.scope === WORD && String(s.description).includes(OPEN), `asked: ${show(r)}`);
    app = await signIn(A, WORD);
    assert(app.scope === WORD, `granted: ${app.scope}`);
});

await test('S2. The app reads the private package it names: description, sheet, versions, rows, OData and the stored file', async () => {
    for (const [what, path] of Object.entries(readsOf(A.name, OPEN))) {
        const r = await call('GET', path, app.access_token);
        assert(r.status === 200, `${what}: ${show(r)}`);
    }
    const rows = await call('GET', readsOf(A.name, OPEN).rows, app.access_token);
    assert(rows.body.data.rows.length === 2, `rows: ${show(rows)}`);
    const d = await call('GET', readsOf(A.name, OPEN).descriptor, app.access_token);
    const file = await call('GET', d.body.data.descriptor_url as string, app.access_token);
    assert(file.status === 200, `the stored description: ${show(file)}`);
});

await test('S3. It reads no other private package, no list, no file and no record, and writes nothing', async () => {
    for (const [what, path] of Object.entries(readsOf(A.name, OTHER))) {
        const r = await call('GET', path, app.access_token);
        assert(r.status === 403 && !r.text.includes('aps-secret-other'), `other package, ${what}: ${show(r)}`);
    }
    const other = await call('GET', readsOf(A.name, OTHER).descriptor, A.token);
    const file = await call('GET', other.body.data.descriptor_url as string, app.access_token);
    assert(file.status === 403, `the other package's stored file: ${show(file)}`);
    for (const path of ['/v1/datapackages', '/v1/storage', '/v1/memory']) {
        const r = await call('GET', path, app.access_token);
        assert(r.status === 403, `${path}: ${show(r)}`);
    }
    const w = await call('POST', '/v1/datapackages', app.access_token, { name: OPEN, changes: 'x', resources: [{ name: 'rows', rows: [{ a: 1 }] }] });
    assert(w.status === 403, `publish: ${show(w)}`);
});

await test('S4. The word opens the package of the person who signed in, never the same name in another account', async () => {
    for (const [what, path] of Object.entries(readsOf(B.name, OPEN))) {
        const r = await call('GET', path, app.access_token);
        assert(r.status === 404 && !r.text.includes('aps-secret-of-b'), `A's sign-in, B's package, ${what}: ${show(r)}`);
    }
    const forB = await signIn(B, WORD);
    const own = await call('GET', readsOf(B.name, OPEN).rows, forB.access_token);
    assert(own.status === 200 && own.text.includes('aps-secret-of-b'), `B's sign-in reads B's own: ${show(own)}`);
    assert((await call('GET', readsOf(A.name, OPEN).rows, forB.access_token)).status === 404, 'B\'s sign-in reads A\'s package');
});

await test('S5. The live stream tells the app of its own package and of no other', async () => {
    const t = await call('POST', '/v1/events/ticket', app.access_token);
    assert(t.status === 200, `ticket: ${show(t)}`);
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/v1/events?ticket=${t.body.data.ticket}`, { signal: ctrl.signal });
    let heard = '';
    const reading = (async () => {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        try { for (;;) { const { value, done } = await reader.read(); if (done) break; heard += dec.decode(value, { stream: true }); } }
        catch { /* aborted below */ }
    })();
    try {
        // The other package first: once the app's own arrives, the other one had its chance.
        await publishPackage(A, OTHER, [{ note: 'aps-secret-other' }, { note: 'two' }]);
        await new Promise(r => setTimeout(r, 1500));
        await publishPackage(A, OPEN, [{ component: 'node', open: 4 }]);
        const until = Date.now() + 8000;
        while (!heard.includes(`datapackage:${OPEN}`) && Date.now() < until) await new Promise(r => setTimeout(r, 50));
    } finally { ctrl.abort(); await reading; }
    assert(heard.includes(`datapackage:${OPEN}`), `its own package: ${heard.slice(0, 400)}`);
    assert(!heard.includes(OTHER) && !heard.includes('"datapackages"') && !heard.includes('"files"'), `more than its own: ${heard.slice(0, 400)}`);
});

await test('S6. An app that moves from storage:read to the word keeps reading, and loses the rest, with nobody asked', async () => {
    await publishApp('storage:read');
    const wide = await signIn(A, 'storage:read');
    assert((await call('GET', readsOf(A.name, OTHER).rows, wide.access_token)).status === 200, 'storage:read reads both packages');
    await publishApp(WORD);
    const r = await call('POST', '/v1/app-grants/token', undefined, { grant_type: 'refresh_token', refresh_token: wide.refresh_token });
    assert(r.status === 200 && r.body.data.scope === WORD, `refreshed: ${show(r)}`);
    const now = r.body.data.access_token as string;
    assert((await call('GET', readsOf(A.name, OPEN).rows, now)).status === 200, 'it reads its package');
    assert((await call('GET', readsOf(A.name, OTHER).rows, now)).status === 403, 'and not the other');
    const listed = (await call('GET', '/v1/app-grants', A.token)).body.data.grants.filter((g: Body) => g.app === `${A.name}/${FILE}`);
    assert(listed.length === 1 && listed[0].scopes.join() === WORD, `the grant: ${JSON.stringify(listed)}`);
});

await test('S7. A word for every package, for no package or for writing one is refused at the sign-in', async () => {
    for (const w of ['datapackage:read:*', 'datapackage:read:', 'datapackage:read', 'datapackage:write:x1', `datapackage:read:${OPEN}@${NODE_ID}`, 'datapackage:*']) {
        const r = await authorize(w);
        assert(r.status === 400 && (await r.text()).includes('INVALID_SCOPE'), `${w}: ${r.status}`);
    }
});

console.log(`\n  ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
