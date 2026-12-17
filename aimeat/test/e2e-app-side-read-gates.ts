/**
 * @file test/e2e-app-side-read-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The routes that describe one app answer what the app's own read answers for the same
 *   caller (security review portion 22: C1, C5, F-8436852617, F-b0e022052a, F-8ab61269ac, remark 1).
 *   The roadmap and feedback of a gated app (C3, F-8d1113c7f4) wait for the developer's decision; the
 *   usage tests below hold what they do today.
 *     - Attack: an app the operator hid keeps its screenshot, its icon, its forks list and its lineage
 *       (REST and aimeat_app_manage action lineage) from anyone but its owner and the operator; an app
 *       that needs a sign-in keeps its forks list and lineage from a caller with no account; the
 *       raw-download protection and the config read's access code are passed by a caller
 *       who could set them, not by another author's app acting in the owner's name or the owner's
 *       agent without app:write; a filename that does not decode answers 400, not 500.
 *     - Usage kept: the owner and the operator see the hidden app's screenshot, icon, forks and lineage;
 *       the owner's listing hands a screenshot grant that opens the hidden app's screenshot with no
 *       session; a public app's screenshot and icon stay public; a signed-in account reads the lineage
 *       and roadmap of an app that opens for signed-in people; anyone reads a public app's roadmap and
 *       a signed-in account leaves a wish on it; the owner in person and the owner's agent holding
 *       app:write download protected source and read the coded app's workspace ids; a caller with the
 *       code reads them too; POST .../open answers as before.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-side-read-gates
 * @version-history
 *   2026-12-16 — Initial (security review portion 22).
 */
import { createHash, randomBytes } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json as harnessJson, test, type JsonResponse } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';

/** The harness request, with the caller's bearer token when one is given. */
function json(path: string, opts: RequestInit & { token?: string } = {}): Promise<JsonResponse> {
    const { token, ...rest } = opts;
    return harnessJson(path, { ...rest, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(rest.headers as Record<string, string> | undefined) } });
}

const short = (v: unknown) => String(JSON.stringify(v)).slice(0, 300);
const stamp = Date.now().toString(36).slice(-5);
const HIDDEN = `side-hidden-${stamp}.html`;
const OPEN = `side-open-${stamp}.html`;
const SIGNED = `side-signed-${stamp}.html`;
const CODED = `side-coded-${stamp}.html`;
const PROTECTED = `side-prot-${stamp}.html`;
const GADGET = `side-gadget-${stamp}.html`;
const CODE = `code-${stamp}`;
const CONTRACT = `side.orders${stamp}/1`;
const DONE_LINE = `Shipped the ${stamp} change`;
const SOURCE_MARK = `source-mark-${stamp}`;
// A 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let gadgetToken = '';
let aliceReader: McpSession;
let aliceWriter: McpSession;
let bobAgent: McpSession;

const appPath = (file: string, sub = '') => `/v1/apps/${alice.name}/${file}${sub ? `/${sub}` : ''}`;
const block = (id: string, v: unknown) => `<script type="application/json" id="${id}">${JSON.stringify(v)}</script>`;
const WORKSPACE = {
    workspaces: [{
        contract: CONTRACT, name: 'Orders',
        manifest: { objectTypes: [{ name: 'order', schemaRef: 'schema:order@1', namespace: 'orders', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] },
        schemas: { orders: { type: 'object', properties: { item: { type: 'string' } } } },
    }],
};

async function publish(owner: RegisteredOwner, file: string, extra: Record<string, unknown> = {}, head = ''): Promise<void> {
    const html = `<!DOCTYPE html><html><head><title>${file}</title>${head}</head><body><h1>${file} ${SOURCE_MARK}</h1></body></html>`;
    const r = await json('/v1/apps', {
        method: 'POST', token: owner.token,
        body: JSON.stringify({ filename: file, content: Buffer.from(html).toString('base64'), name: file, description: 'A side-read fixture.', category: 'utility', tags: [], ...extra }),
    });
    assert(r.status === 201, `publish ${file}: ${r.status} ${short(r.body?.error)}`);
}

const patch = (file: string, body: Record<string, unknown>) => json(`/v1/apps/${file}`, { method: 'PATCH', token: alice.token, body: JSON.stringify(body) });

async function pictures(file: string): Promise<void> {
    const s = await json(appPath(file, 'screenshot'), { method: 'POST', token: alice.token, body: JSON.stringify({ screenshot: PNG, screenshot_mime_type: 'image/png' }) });
    assert(s.status === 200, `screenshot ${file}: ${s.status} ${short(s.body?.error)}`);
    const i = await json(appPath(file, 'icon'), { method: 'POST', token: alice.token, body: JSON.stringify({ icon: PNG }) });
    assert(i.status === 200, `icon ${file}: ${i.status} ${short(i.body?.error)}`);
}

/** alice signs into bob's app: a role-'app' token in alice's name, minted for bob's app. */
async function signInto(app: string): Promise<string> {
    const redirect = 'http://localhost:9911/callback';
    const verifier = randomBytes(32).toString('base64url');
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${new URLSearchParams({
        app, response_type: 'code', scope: 'memory:read', redirect_uri: redirect,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`, { redirect: 'manual' });
    const requestId = decodeURIComponent(/req=([^&]+)/.exec(authz.headers.get('location') ?? '')?.[1] ?? '');
    const consent = await json('/v1/app-grants/authorize-consent', { method: 'POST', token: alice.token, body: JSON.stringify({ request_id: requestId }) });
    assert(consent.status === 200, `consent: ${consent.status} ${short(consent.body?.error)}`);
    const code = new URL(consent.body.data.redirect_url).searchParams.get('code') ?? '';
    const tok = await json('/v1/app-grants/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect }) });
    assert(tok.body.ok === true, `grant token: ${short(tok.body?.error)}`);
    return tok.body.data.access_token as string;
}

const roadmapLines = (body: any): string[] => ((body?.data?.roadmap?.entries ?? []) as any[]).map(e => String(e.what));

console.log('\n=== APP SIDE READ GATES E2E ===\n');

await test('fixture: an operator, alice with six apps, bob with one app alice signed into, three agents', async () => {
    operator = await registerOwner(BASE, `sideop${stamp}`);
    assert(operator.roles.includes('operator'), `the first owner on the node is its operator: ${short(operator.roles)}`);
    alice = await registerOwner(BASE, `sideal${stamp}`);
    bob = await registerOwner(BASE, `sidebo${stamp}`);
    for (const f of [HIDDEN, OPEN, SIGNED, PROTECTED]) await publish(alice, f);
    await publish(alice, CODED, { access_code: CODE }, block('aimeat-workspace', WORKSPACE));
    await pictures(HIDDEN);
    await pictures(OPEN);
    for (const f of [OPEN, SIGNED, CODED]) {
        const d = await json(appPath(f, 'roadmap'), { method: 'POST', token: alice.token, body: JSON.stringify({ what: DONE_LINE, state: 'done' }) });
        assert(d.status === 201, `done line on ${f}: ${d.status} ${short(d.body?.error)}`);
    }
    for (const f of [CODED, OPEN]) {
        const fb = await patch(f, { marks: { feedback: 'on' } });
        assert(fb.status === 200, `feedback on ${f}: ${fb.status} ${short(fb.body?.error)}`);
    }
    const links = await json('/v1/memory', {
        method: 'POST', token: alice.token,
        body: JSON.stringify({ key: `apps.${CODED}.workspaces`, value: { spec: 'aimeat.app-workspaces/1', links: { [CONTRACT]: { organism_id: 'org-side', workspace_id: `ws-side-${stamp}` } } } }),
    });
    assert(links.status === 201, `workspace links: ${links.status} ${short(links.body?.error)}`);
    const s = await patch(SIGNED, { open_to: 'signed-in' });
    assert(s.status === 200, `signed-in: ${s.status} ${short(s.body?.error)}`);
    const p = await patch(PROTECTED, { protection: { noRawDownload: true } });
    assert(p.status === 200, `protection: ${p.status} ${short(p.body?.error)}`);
    const hide = await json(`/v1/admin/apps/${alice.name}/${HIDDEN}/moderate`, { method: 'POST', token: operator.token, body: JSON.stringify({ hidden: true, reason: 'side-read suite' }) });
    assert(hide.status === 200 && hide.body.data?.operator_hidden === true, `hide: ${hide.status} ${short(hide.body)}`);
    await publish(bob, GADGET);
    gadgetToken = await signInto(`${bob.name}/${GADGET}`);
    aliceReader = await openSession(BASE, (await makeAgent(BASE, alice, ['app:read'])).token, 'e2e-side-read-alice-reader');
    aliceWriter = await openSession(BASE, (await makeAgent(BASE, alice, ['app:read', 'app:write'])).token, 'e2e-side-read-alice-writer');
    bobAgent = await openSession(BASE, (await makeAgent(BASE, bob, ['app:read'])).token, 'e2e-side-read-bob');
});

console.log('\nUsage kept');

await test('usage: the owner and the operator see the hidden app\'s screenshot and icon', async () => {
    for (const [who, token] of [['owner', alice.token], ['operator', operator.token]] as const) {
        for (const sub of ['screenshot', 'icon']) {
            const r = await fetch(`${BASE}${appPath(HIDDEN, sub)}`, { headers: { Authorization: `Bearer ${token}` } });
            assert(r.status === 200 && (r.headers.get('content-type') ?? '').startsWith('image/png'), `${who} ${sub}: ${r.status} ${r.headers.get('content-type')}`);
            assert((r.headers.get('cache-control') ?? '').startsWith('private'), `${who} ${sub} is cached private: ${r.headers.get('cache-control')}`);
        }
    }
});

await test('usage: the owner\'s listing hands a screenshot grant that opens the hidden app\'s screenshot with no session', async () => {
    const list = await json('/v1/apps?own=true&limit=200', { token: alice.token });
    assert(list.status === 200, `own listing: ${list.status} ${short(list.body?.error)}`);
    const row = (list.body.data?.apps as any[] ?? []).find(a => a.filename === HIDDEN);
    assert(row && typeof row.screenshot_url === 'string' && row.screenshot_url.includes('shot='), `the hidden app's card: ${short(row)}`);
    const r = await fetch(`${BASE}${row.screenshot_url}`);
    assert(r.status === 200 && (r.headers.get('content-type') ?? '').startsWith('image/png'), `the granted screenshot: ${r.status}`);
});

await test('usage: a public app\'s screenshot and icon stay public', async () => {
    for (const sub of ['screenshot', 'icon']) {
        const r = await fetch(`${BASE}${appPath(OPEN, sub)}`);
        assert(r.status === 200, `anonymous ${sub}: ${r.status}`);
        assert((r.headers.get('cache-control') ?? '').startsWith('public'), `${sub} is cached public: ${r.headers.get('cache-control')}`);
    }
});

await test('usage: the owner and the operator read the hidden app\'s forks and lineage; the owner\'s agent too over MCP', async () => {
    for (const [who, token] of [['owner', alice.token], ['operator', operator.token]] as const) {
        const f = await json(appPath(HIDDEN, 'forks'), { token });
        assert(f.status === 200 && f.body.data?.count === 0 && f.body.data?.truncated === false, `${who} forks: ${f.status} ${short(f.body)}`);
        const l = await json(appPath(HIDDEN, 'lineage'), { token });
        assert(l.status === 200 && l.body.data?.nodes?.[0]?.status === 'hidden', `${who} lineage: ${l.status} ${short(l.body)}`);
    }
    const m = await callTool(aliceReader, 'aimeat_app_manage', { action: 'lineage', filename: HIDDEN });
    assert(!m.isError && m.data?.self === `${alice.name}/${HIDDEN}`, `owner's agent: ${m.text.slice(0, 300)}`);
});

await test('usage: a signed-in account reads the lineage and the roadmap of an app that opens for signed-in people', async () => {
    const l = await json(appPath(SIGNED, 'lineage'), { token: bob.token });
    assert(l.status === 200 && l.body.data?.self === `${alice.name}/${SIGNED}`, `lineage: ${l.status} ${short(l.body)}`);
    const r = await json(appPath(SIGNED, 'roadmap'), { token: bob.token });
    assert(r.status === 200 && roadmapLines(r.body).includes(DONE_LINE), `roadmap: ${r.status} ${short(r.body)}`);
});

await test('usage: anyone reads a public app\'s changelog, and a signed-in account leaves a wish the owner reads', async () => {
    const r = await json(appPath(OPEN, 'roadmap'));
    assert(r.status === 200 && roadmapLines(r.body).includes(DONE_LINE), `anonymous roadmap: ${r.status} ${short(r.body)}`);
    const wish = `Bob wishes ${stamp}`;
    const w = await json(appPath(OPEN, 'roadmap'), { method: 'POST', token: bob.token, body: JSON.stringify({ what: wish }) });
    assert(w.status === 201, `wish: ${w.status} ${short(w.body?.error)}`);
    const own = await json(appPath(OPEN, 'roadmap'), { token: alice.token });
    assert(own.status === 200 && roadmapLines(own.body).includes(wish), `the owner reads the wish: ${short(own.body)}`);
    const text = `Bob's feedback on the public app ${stamp}`;
    const fb = await json(appPath(OPEN, 'feedback'), { method: 'POST', token: bob.token, body: JSON.stringify({ kind: 'bug', text }) });
    assert(fb.status === 201, `feedback: ${fb.status} ${short(fb.body?.error)}`);
    const items = await json(appPath(OPEN, 'feedback'), { token: alice.token });
    assert(items.status === 200 && JSON.stringify(items.body).includes(text), `the owner reads the feedback: ${short(items.body)}`);
});

await test('usage: the owner in person and the owner\'s agent holding app:write download protected source', async () => {
    const own = await json(appPath(PROTECTED), { token: alice.token });
    assert(own.status === 200 && String(own.body?._raw ?? '').includes(SOURCE_MARK), `owner: ${own.status}`);
    const writer = await makeAgent(BASE, alice, ['app:read', 'app:write']);
    const ag = await json(appPath(PROTECTED), { token: writer.token });
    assert(ag.status === 200 && String(ag.body?._raw ?? '').includes(SOURCE_MARK), `agent with app:write: ${ag.status} ${short(ag.body?.error)}`);
});

await test('usage: the coded app\'s workspace ids reach the owner, the owner\'s agent with app:write, and a caller with the code', async () => {
    const own = await json(appPath(CODED, 'config'), { token: alice.token });
    assert(own.status === 200 && own.body.data?.workspaces?.[CONTRACT]?.workspace_id === `ws-side-${stamp}`, `owner: ${own.status} ${short(own.body)}`);
    const withCode = await json(`${appPath(CODED, 'config')}?code=${encodeURIComponent(CODE)}`, { token: bob.token });
    assert(withCode.status === 200 && !!withCode.body.data?.workspaces?.[CONTRACT], `bob with the code: ${short(withCode.body)}`);
    const m = await callTool(aliceWriter, 'aimeat_app_manage', { action: 'config_get', filename: CODED });
    assert(!m.isError && m.data?.workspaces?.[CONTRACT]?.workspace_id === `ws-side-${stamp}`, `agent with app:write: ${m.text.slice(0, 300)}`);
});

await test('usage: POST .../open answers as before: the owner opens the hidden app, a signed-in account the signed-in app', async () => {
    const own = await json(appPath(HIDDEN, 'open'), { method: 'POST', token: alice.token, body: '{}' });
    assert(own.status === 200 && typeof own.body.data?.url === 'string', `owner: ${own.status} ${short(own.body)}`);
    const signed = await json(appPath(SIGNED, 'open'), { method: 'POST', token: bob.token, body: '{}' });
    assert(signed.status === 200 && typeof signed.body.data?.url === 'string', `bob: ${signed.status} ${short(signed.body)}`);
    const hidden = await json(appPath(HIDDEN, 'open'), { method: 'POST', token: bob.token, body: '{}' });
    assert(hidden.status === 404 && hidden.body.error?.code === 'NOT_FOUND', `bob on the hidden app: ${hidden.status} ${short(hidden.body)}`);
});

console.log('\nThe attack: a caller the app\'s read refuses');

await test('C1: the hidden app\'s screenshot answers no account and another account the app read\'s 404', async () => {
    const read = await json(appPath(HIDDEN));
    assert(read.status === 404, `the app read hides it: ${read.status}`);
    for (const [who, token] of [['no account', undefined], ['bob', bob.token]] as const) {
        const r = await json(appPath(HIDDEN, 'screenshot'), token ? { token } : {});
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `${who}: ${r.status} ${short(r.body)}`);
        assert(r.body.error?.message === read.body.error?.message, `${who} message: ${short(r.body.error?.message)}`);
    }
});

await test('C1: the hidden app\'s icon answers no account and another account 404', async () => {
    for (const [who, token] of [['no account', undefined], ['bob', bob.token]] as const) {
        const r = await json(appPath(HIDDEN, 'icon'), token ? { token } : {});
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `${who}: ${r.status} ${short(r.body)}`);
    }
});

await test('C1: another owner\'s agent asking aimeat_app_manage action lineage of the hidden app gets NOT_FOUND', async () => {
    const r = await callTool(bobAgent, 'aimeat_app_manage', { action: 'lineage', filename: HIDDEN, owner: alice.name });
    assert(r.isError && /NOT_FOUND/.test(r.text) && !r.text.includes('"status":"hidden"'), `bob's agent: ${r.text.slice(0, 300)}`);
    // The owner still reads the same lineage: the refusal is bob's alone.
    const own = await json(appPath(HIDDEN, 'lineage'), { token: alice.token });
    assert(own.status === 200 && own.body.data?.nodes?.[0]?.status === 'hidden', `owner after: ${own.status} ${short(own.body)}`);
});

await test('F-8436852617: forks and lineage answer the hidden app 404 and the signed-in app 401 to no account', async () => {
    for (const sub of ['forks', 'lineage']) {
        expectRefusal(await json(appPath(HIDDEN, sub)), 404, 'NOT_FOUND');
        expectRefusal(await json(appPath(HIDDEN, sub), { token: bob.token }), 404, 'NOT_FOUND');
        expectRefusal(await json(appPath(SIGNED, sub)), 401, 'SIGN_IN_REQUIRED');
    }
});

await test('C5: another author\'s app acting in the owner\'s name and the owner\'s agent without app:write get the protected source refused', async () => {
    const app = await json(appPath(PROTECTED), { token: gadgetToken });
    assert(app.status === 403 && app.body.error?.code === 'FORBIDDEN', `bob's app in alice's name: ${app.status} ${short(app.body?.error ?? app.body._raw?.slice(0, 80))}`);
    const reader = await makeAgent(BASE, alice, ['app:read']);
    const ag = await json(appPath(PROTECTED), { token: reader.token });
    assert(ag.status === 403 && ag.body.error?.code === 'FORBIDDEN', `agent without app:write: ${ag.status} ${short(ag.body?.error ?? ag.body._raw?.slice(0, 80))}`);
});

await test('C5: the coded app\'s workspace ids stay with a caller who could set the code', async () => {
    const app = await json(appPath(CODED, 'config'), { token: gadgetToken });
    assert(app.status === 200 && app.body.data?.workspaces === undefined, `bob's app in alice's name: ${app.status} ${short(app.body)}`);
    const m = await callTool(aliceReader, 'aimeat_app_manage', { action: 'config_get', filename: CODED });
    assert(!m.isError && m.data?.workspaces === undefined, `agent without app:write: ${m.text.slice(0, 300)}`);
    const own = await json(appPath(CODED, 'config'), { token: alice.token });
    assert(own.body.data?.workspaces?.[CONTRACT], `the owner still reads them: ${short(own.body)}`);
});

await test('remark 1: a filename that does not decode answers 400 INVALID_FILENAME, not 500', async () => {
    for (const sub of ['screenshot', 'icon']) {
        expectRefusal(await json(`/v1/apps/${alice.name}/%25E0.html/${sub}`), 400, 'INVALID_FILENAME');
    }
});

finish();
