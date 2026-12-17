/**
 * @file test/e2e-app-audience-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four decisions of 2026-12-17 on what an app shows to whom, beyond the app itself.
 *     1. An app's roadmap and feedback follow the operator's hide and the app's audience, and do not
 *        ask the access code (decision-an-app-s-roadmap-and-feedback-follow-the-hide-and-the-audien).
 *     2. An app's token is inside the build only on its own app
 *        (decision-an-app-token-reads-developer-feedback-only-of-its-own-app).
 *     3. The workspace links `apps.<file>.workspaces` of an app behind an access code answer as absent
 *        to anyone but its owner and an operator, on the REST memory read, aimeat_memory_read_public,
 *        the memory copy, GET /v1/memory/discover and aimeat_discover
 *        (decision-a-coded-app-s-workspace-links-answer-only-its-owner-and-an-o).
 *     4. The public app listing (GET /v1/apps, aimeat_app_list, aimeat_discover), the WebMCP listing,
 *        the use-with-ai page head and the bundled-agent routes follow the app's audience
 *        (decision-the-app-listing-follows-the-app-s-audience).
 *   Each attack is followed by a read that shows nothing was written or shown; each use the decisions
 *   keep has its own test: a member of the organism, a signed-in account on a signed-in app, the owner,
 *   the operator, a caller with the code, an app's token on its own app.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-audience-gates
 * @version-history
 *   2026-12-16 — Initial (security review portion 23, the decisions of 2026-12-17).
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
const OPEN = `aud-open-${stamp}.html`;
const SIGNED = `aud-signed-${stamp}.html`;
const ORG = `aud-org-${stamp}.html`;
const CODED = `aud-coded-${stamp}.html`;
const GADGET = `aud-gadget-${stamp}.html`;
const CODE = `code-${stamp}`;
const CONTRACT = `aud.orders${stamp}/1`;
const WS_ID = `ws-aud-${stamp}`;
const DONE_LINE = `Shipped the ${stamp} change`;
const WISH = `A private wish ${stamp}`;
const AGENT = 'aud-helper';

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let carol: RegisteredOwner;
let orgId = '';
let gadgetToken = '';
let ownAppToken = '';
let bobSession: McpSession;
let carolSession: McpSession;
let bobWriterToken = '';

const appPath = (file: string, sub = '') => `/v1/apps/${alice.name}/${file}${sub ? `/${sub}` : ''}`;
const linksKey = (file: string) => `apps.${file}.workspaces`;
const publicRead = (file: string, token?: string) =>
    json(`/v1/memory/${encodeURIComponent(alice.ghii)}/${encodeURIComponent(linksKey(file))}`, token ? { token } : {});
const roadmapLines = (body: any): string[] => ((body?.data?.roadmap?.entries ?? []) as any[]).map(e => String(e.what));
const listed = (body: any): string[] => ((body?.data?.apps ?? []) as any[]).map(a => String(a.filename));
const catalogue = (token?: string) => json(`/v1/apps?q=${encodeURIComponent(`aud-`)}&limit=200`, token ? { token } : {});

const crewDef = {
    agent_name: AGENT,
    readme_md: 'A helper the organism app ships.',
    llm_profile: 'content',
    scopes: ['memory:read'],
    agents: [{ role: 'Helper', goal: 'Help the team', backstory: 'A team helper.', tools: ['memory'], allow_delegation: false }],
    tasks: [{ id: 't1', description: 'Help with: {{ctx.prompt}}', expected_output: 'A short answer', agent: 'Helper' }],
    process: 'sequential',
};
const WORKSPACE = {
    workspaces: [{
        contract: CONTRACT, name: 'Orders',
        manifest: { objectTypes: [{ name: 'order', schemaRef: 'schema:order@1', namespace: 'orders', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: 'records' }] },
        schemas: { orders: { type: 'object', properties: { item: { type: 'string' } } } },
    }],
};

async function publish(owner: RegisteredOwner, file: string, extra: Record<string, unknown> = {}, head = ''): Promise<void> {
    const html = `<!DOCTYPE html><html><head><title>${file}</title>${head}</head><body><h1>${file}</h1></body></html>`;
    const r = await json('/v1/apps', {
        method: 'POST', token: owner.token,
        body: JSON.stringify({ filename: file, content: Buffer.from(html).toString('base64'), name: `Audience ${file}`, description: 'An audience fixture.', category: 'utility', tags: [], ...extra }),
    });
    assert(r.status === 201, `publish ${file}: ${r.status} ${short(r.body?.error)}`);
}

const patch = (file: string, body: Record<string, unknown>) => json(`/v1/apps/${file}`, { method: 'PATCH', token: alice.token, body: JSON.stringify(body) });

/** alice signs into an app: a role-'app' token in alice's name, minted for that app. */
async function signInto(app: string, scope: string): Promise<string> {
    const redirect = 'http://localhost:9911/callback';
    const verifier = randomBytes(32).toString('base64url');
    const authz = await fetch(`${BASE}/v1/app-grants/authorize?${new URLSearchParams({
        app, response_type: 'code', scope, redirect_uri: redirect,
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

console.log('\n=== APP AUDIENCE GATES E2E ===\n');

await test('fixture: an operator; alice with an organism carol joined; four apps; bob outside; app tokens', async () => {
    operator = await registerOwner(BASE, `audop${stamp}`);
    assert(operator.roles.includes('operator'), `the first owner on the node is its operator: ${short(operator.roles)}`);
    alice = await registerOwner(BASE, `audal${stamp}`);
    bob = await registerOwner(BASE, `audbo${stamp}`);
    carol = await registerOwner(BASE, `audca${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', token: alice.token, body: JSON.stringify({ name: `Audience team ${stamp}`, type: 'team', join_policy: 'open', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${short(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', token: carol.token, body: '{}' });
    assert(j.status === 201 && j.body.data?.status === 'joined', `carol joins: ${j.status} ${short(j.body?.error)}`);
    await publish(alice, OPEN);
    await publish(alice, SIGNED);
    await publish(alice, ORG, { cortex: { agents: [crewDef] } });
    await publish(alice, CODED, { access_code: CODE }, `<script type="application/json" id="aimeat-workspace">${JSON.stringify(WORKSPACE)}</script>`);
    for (const [f, body] of [[SIGNED, { open_to: 'signed-in', listing: 'listed' }], [ORG, { open_to: `organism:${orgId}`, listing: 'listed' }], [OPEN, { listing: 'listed' }]] as const) {
        const s = await patch(f, body);
        assert(s.status === 200, `settings ${f}: ${s.status} ${short(s.body?.error)}`);
    }
    for (const f of [OPEN, SIGNED, ORG, CODED]) {
        const d = await json(appPath(f, 'roadmap'), { method: 'POST', token: alice.token, body: JSON.stringify({ what: DONE_LINE, state: 'done' }) });
        assert(d.status === 201, `done line on ${f}: ${d.status} ${short(d.body?.error)}`);
        const fb = await patch(f, { marks: { feedback: 'on' } });
        assert(fb.status === 200, `feedback on ${f}: ${fb.status} ${short(fb.body?.error)}`);
    }
    const w = await json(appPath(OPEN, 'roadmap'), { method: 'POST', token: carol.token, body: JSON.stringify({ what: WISH }) });
    assert(w.status === 201, `carol's wish: ${w.status} ${short(w.body?.error)}`);
    for (const f of [CODED, OPEN]) {
        const links = await json('/v1/memory', {
            method: 'POST', token: alice.token,
            body: JSON.stringify({ key: linksKey(f), visibility: 'public', value: { spec: 'aimeat.app-workspaces/1', links: { [CONTRACT]: { organism_id: orgId, workspace_id: WS_ID } } } }),
        });
        assert(links.status === 201, `workspace links ${f}: ${links.status} ${short(links.body?.error)}`);
        const back = await json(`/v1/memory/${encodeURIComponent(linksKey(f))}`, { token: alice.token });
        assert(back.status === 200 && JSON.stringify(back.body).includes(WS_ID), `the links read back ${f}: ${back.status}`);
    }
    await publish(bob, GADGET);
    // social:write, so a done line from bob's app reaches the build test and not the scope check.
    gadgetToken = await signInto(`${bob.name}/${GADGET}`, 'memory:read social:write');
    ownAppToken = await signInto(`${alice.name}/${OPEN}`, 'memory:read');
    bobSession = await openSession(BASE, (await makeAgent(BASE, bob, ['memory:read', 'app:read', 'task:write'])).token, 'e2e-aud-bob');
    carolSession = await openSession(BASE, (await makeAgent(BASE, carol, ['memory:read', 'app:read', 'task:write'])).token, 'e2e-aud-carol');
    bobWriterToken = (await makeAgent(BASE, bob, ['memory:read', 'memory:write'])).token;
});

console.log('\n1. Roadmap and feedback follow the hide and the audience, not the code');

await test('1 attack: the signed-in app\'s roadmap answers no account the missing app\'s 404', async () => {
    const r = await json(appPath(SIGNED, 'roadmap'));
    expectRefusal(r, 404, 'NOT_FOUND');
    assert(!JSON.stringify(r.body).includes(DONE_LINE), 'the done line leaked');
});

await test('1 attack: an account outside the organism neither reads the organism app\'s roadmap nor leaves it feedback', async () => {
    const r = await json(appPath(ORG, 'roadmap'), { token: bob.token });
    expectRefusal(r, 404, 'NOT_FOUND');
    const text = `Bob's feedback on the organism app ${stamp}`;
    const fb = await json(appPath(ORG, 'feedback'), { method: 'POST', token: bob.token, body: JSON.stringify({ kind: 'bug', text }) });
    expectRefusal(fb, 404, 'NOT_FOUND');
    const items = await json(appPath(ORG, 'feedback'), { token: alice.token });
    assert(items.status === 200 && !JSON.stringify(items.body).includes(text), `the feedback was written: ${short(items.body)}`);
});

await test('1 use kept: a member of the organism reads the roadmap and leaves feedback the owner reads', async () => {
    const r = await json(appPath(ORG, 'roadmap'), { token: carol.token });
    assert(r.status === 200 && roadmapLines(r.body).includes(DONE_LINE), `carol: ${r.status} ${short(r.body)}`);
    const text = `Carol's feedback on the organism app ${stamp}`;
    const fb = await json(appPath(ORG, 'feedback'), { method: 'POST', token: carol.token, body: JSON.stringify({ kind: 'wish', text }) });
    assert(fb.status === 201, `carol's feedback: ${fb.status} ${short(fb.body?.error)}`);
    const items = await json(appPath(ORG, 'feedback'), { token: alice.token });
    assert(items.status === 200 && JSON.stringify(items.body).includes(text), `the owner reads it: ${short(items.body)}`);
});

await test('1 use kept: the access code is not asked: another account reads the coded app\'s changelog and leaves feedback', async () => {
    const r = await json(appPath(CODED, 'roadmap'), { token: bob.token });
    assert(r.status === 200 && roadmapLines(r.body).includes(DONE_LINE), `bob on the coded app: ${r.status} ${short(r.body)}`);
    const text = `Bob's feedback on the coded app ${stamp}`;
    const fb = await json(appPath(CODED, 'feedback'), { method: 'POST', token: bob.token, body: JSON.stringify({ kind: 'bug', text }) });
    assert(fb.status === 201, `bob's feedback: ${fb.status} ${short(fb.body?.error)}`);
    const items = await json(appPath(CODED, 'feedback'), { token: alice.token });
    assert(items.status === 200 && JSON.stringify(items.body).includes(text), `the owner reads it: ${short(items.body)}`);
});

await test('1 use kept: a signed-in account reads the signed-in app\'s roadmap; anyone reads the open app\'s', async () => {
    const s = await json(appPath(SIGNED, 'roadmap'), { token: bob.token });
    assert(s.status === 200 && roadmapLines(s.body).includes(DONE_LINE), `bob on the signed-in app: ${s.status} ${short(s.body)}`);
    const o = await json(appPath(OPEN, 'roadmap'));
    assert(o.status === 200 && roadmapLines(o.body).includes(DONE_LINE) && !roadmapLines(o.body).includes(WISH), `anonymous on the open app: ${short(o.body)}`);
});

console.log('\n2. An app\'s token builds only its own app');

await test('2 attack: another author\'s app acting in alice\'s name is not inside the build of her app', async () => {
    const r = await json(appPath(OPEN, 'roadmap'), { token: gadgetToken });
    assert(r.status === 200 && r.body.data?.inside_the_build === false, `inside the build: ${short(r.body?.data?.inside_the_build)}`);
    assert(!roadmapLines(r.body).includes(WISH), `bob's app read the private wish: ${short(r.body)}`);
    const done = await json(appPath(OPEN, 'roadmap'), { method: 'POST', token: gadgetToken, body: JSON.stringify({ what: `Gadget claims done ${stamp}`, state: 'done' }) });
    expectRefusal(done, 403, 'FORBIDDEN');
    const own = await json(appPath(OPEN, 'roadmap'), { token: alice.token });
    assert(!roadmapLines(own.body).includes(`Gadget claims done ${stamp}`), 'the done line was written');
    const fb = await json(appPath(OPEN, 'feedback'), { token: gadgetToken });
    assert(fb.status === 200 && fb.body.data?.inside_the_build === false, `feedback: ${fb.status} ${short(fb.body?.data)}`);
});

await test('2 use kept: alice\'s token for her own app is inside its build and reads the private wish', async () => {
    const r = await json(appPath(OPEN, 'roadmap'), { token: ownAppToken });
    assert(r.status === 200 && r.body.data?.inside_the_build === true && roadmapLines(r.body).includes(WISH), `own app token: ${short(r.body)}`);
    const owner = await json(appPath(OPEN, 'roadmap'), { token: alice.token });
    assert(owner.body.data?.inside_the_build === true && roadmapLines(owner.body).includes(WISH), `the owner: ${short(owner.body)}`);
});

console.log('\n3. A coded app\'s workspace links answer only its owner and an operator');

await test('3 attack: the coded app\'s links answer no account and another account as a missing key on REST', async () => {
    const anon = await publicRead(CODED);
    expectRefusal(anon, 404);
    const other = await publicRead(CODED, bob.token);
    expectRefusal(other, 404);
    assert(!JSON.stringify([anon.body, other.body]).includes(WS_ID), 'the workspace id leaked');
});

await test('3 attack: aimeat_memory_read_public and the memory copy answer another account\'s agent as for a missing key', async () => {
    const m = await callTool(bobSession, 'aimeat_memory_read_public', { gaii: alice.ghii, key: linksKey(CODED) });
    assert(m.isError && /not found/i.test(m.text) && !m.text.includes(WS_ID), `MCP read: ${m.text.slice(0, 300)}`);
    const c = await json('/v1/memory/copy', { method: 'POST', token: bobWriterToken, body: JSON.stringify({ source_gaii: alice.ghii, key: linksKey(CODED) }) });
    expectRefusal(c, 404, 'NOT_FOUND');
    const mine = await json(`/v1/memory/${encodeURIComponent(linksKey(CODED))}`, { token: bobWriterToken });
    expectRefusal(mine, 404);
});

await test('3 attack: GET /v1/memory/discover and aimeat_discover name no coded app\'s links to another account', async () => {
    const d = await json(`/v1/memory/discover?prefix=${encodeURIComponent(`apps.aud-`)}&limit=200`, { token: bob.token });
    assert(d.status === 200, `discover: ${d.status} ${short(d.body?.error)}`);
    const keys = (d.body.data.items as any[]).map(i => i.key);
    assert(!keys.includes(linksKey(CODED)) && keys.includes(linksKey(OPEN)), `discover keys: ${short(keys)}`);
    const a = await callTool(bobSession, 'aimeat_discover', { scope: 'public', type: 'memory', q: WS_ID, limit: 100 });
    assert(!a.isError, `aimeat_discover: ${a.text.slice(0, 300)}`);
    const ids = ((a.data.entries ?? []) as any[]).map(e => e.id);
    assert(!ids.includes(linksKey(CODED)), `aimeat_discover ids: ${short(ids)}`);
});

await test('3 use kept: the owner, the operator and a caller with the code read the links; an app without a code keeps them public', async () => {
    const own = await json(`/v1/memory/${encodeURIComponent(linksKey(CODED))}`, { token: alice.token });
    assert(own.status === 200 && JSON.stringify(own.body).includes(WS_ID), `owner: ${own.status}`);
    const op = await publicRead(CODED, operator.token);
    assert(op.status === 200 && JSON.stringify(op.body).includes(WS_ID), `operator: ${op.status} ${short(op.body?.error)}`);
    const withCode = await json(`${appPath(CODED, 'config')}?code=${encodeURIComponent(CODE)}`, { token: bob.token });
    assert(withCode.status === 200 && withCode.body.data?.workspaces?.[CONTRACT]?.workspace_id === WS_ID, `bob with the code: ${short(withCode.body)}`);
    const open = await publicRead(OPEN);
    assert(open.status === 200 && JSON.stringify(open.body).includes(WS_ID), `the open app's links: ${open.status}`);
    const m = await callTool(bobSession, 'aimeat_memory_read_public', { gaii: alice.ghii, key: linksKey(OPEN) });
    assert(!m.isError && m.text.includes(WS_ID), `MCP read of the open app's links: ${m.text.slice(0, 200)}`);
});

console.log('\n4. The listing follows the app\'s audience');

await test('4 attack: GET /v1/apps shows no account neither audience app, and another account not the organism app', async () => {
    const anon = await catalogue();
    assert(anon.status === 200, `anonymous: ${anon.status}`);
    assert(listed(anon.body).includes(OPEN) && !listed(anon.body).includes(SIGNED) && !listed(anon.body).includes(ORG), `anonymous: ${short(listed(anon.body))}`);
    const other = await catalogue(bob.token);
    assert(listed(other.body).includes(SIGNED) && !listed(other.body).includes(ORG), `bob: ${short(listed(other.body))}`);
    assert(other.body.data.total === listed(other.body).length, `the total counts what bob sees: ${other.body.data.total}`);
});

await test('4 attack: aimeat_app_list and aimeat_discover give another account\'s agent no organism app', async () => {
    const l = await callTool(bobSession, 'aimeat_app_list', { search: 'aud-', limit: 200 });
    assert(!l.isError, `app list: ${l.text.slice(0, 300)}`);
    const files = ((l.data.apps ?? []) as any[]).map(a => a.filename);
    assert(files.includes(SIGNED) && !files.includes(ORG), `bob's agent: ${short(files)}`);
    const d = await callTool(bobSession, 'aimeat_discover', { scope: 'public', type: 'app', q: `aud-org-${stamp}`, limit: 100 });
    assert(!d.isError, `discover: ${d.text.slice(0, 300)}`);
    assert(!JSON.stringify(d.data.entries ?? []).includes(ORG), `bob's discover: ${short(d.data.entries)}`);
});

await test('4 attack: the WebMCP listing describes the organism app to nobody outside it', async () => {
    expectRefusal(await json(appPath(ORG, 'webmcp')), 401, 'SIGN_IN_REQUIRED');
    const other = await json(appPath(ORG, 'webmcp'), { token: bob.token });
    expectRefusal(other, 404, 'APP_NOT_FOUND');
    assert(other.body?.app_surface === undefined, 'the app surface with its bundled agent leaked');
    expectRefusal(await json(appPath(SIGNED, 'webmcp')), 401, 'SIGN_IN_REQUIRED');
});

await test('4 attack: the bundled agent\'s deploy, status and instances answer an outsider the missing app\'s 404', async () => {
    const dep = await json(appPath(ORG, `agents/${AGENT}/deploy`), { method: 'POST', token: bob.token, body: '{}' });
    expectRefusal(dep, 404, 'NOT_FOUND');
    expectRefusal(await json(appPath(ORG, `agents/${AGENT}/status`), { token: bob.token }), 404, 'NOT_FOUND');
    expectRefusal(await json(appPath(ORG, `agents/${AGENT}/instances`)), 404, 'NOT_FOUND');
    const m = await callTool(bobSession, 'aimeat_app_manage', { action: 'agent_deploy', owner: alice.name, filename: ORG, bundled_agent: AGENT });
    assert(m.isError && /NOT_FOUND/.test(m.text), `MCP deploy: ${m.text.slice(0, 300)}`);
    const proposals = await json('/v1/agents/v2/agent-proposals', { token: bob.token });
    assert(proposals.status === 200, `bob's proposals: ${proposals.status} ${short(proposals.body?.error)}`);
    assert(!JSON.stringify(proposals.body.data?.proposals ?? []).includes(AGENT), `a proposal was made for bob: ${short(proposals.body.data)}`);
});

await test('4 attack: the use-with-ai page head does not name the organism app', async () => {
    const r = await fetch(`${BASE}/v1/use-with-ai/${alice.name}/${ORG}`);
    const html = await r.text();
    assert(r.status === 200 && !html.includes(`Audience ${ORG}`), `the head names the app: ${r.status}`);
    assert((r.headers.get('x-robots-tag') ?? '').includes('noindex'), `indexed: ${r.headers.get('x-robots-tag')}`);
});

await test('4 use kept: a member, the owner and the operator see the organism app in every listing', async () => {
    for (const [who, token] of [['carol', carol.token], ['alice', alice.token], ['operator', operator.token]] as const) {
        const r = await catalogue(token);
        assert(listed(r.body).includes(ORG) && listed(r.body).includes(SIGNED), `${who}: ${short(listed(r.body))}`);
    }
    const l = await callTool(carolSession, 'aimeat_app_list', { search: 'aud-', limit: 200 });
    assert(((l.data.apps ?? []) as any[]).some(a => a.filename === ORG), `carol's agent: ${l.text.slice(0, 300)}`);
    const d = await callTool(carolSession, 'aimeat_discover', { scope: 'public', type: 'app', q: `aud-org-${stamp}`, limit: 100 });
    assert(JSON.stringify(d.data.entries ?? []).includes(ORG), `carol's discover: ${d.text.slice(0, 300)}`);
});

await test('4 use kept: a member reads the WebMCP listing with its crew agent, and the bundled agent\'s status and instances', async () => {
    const w = await json(appPath(ORG, 'webmcp'), { token: carol.token });
    assert(w.status === 200 && (w.body.app_surface?.bundled_agents ?? []).length === 1, `carol's listing: ${w.status} ${short(w.body?.app_surface)}`);
    const own = await json(appPath(ORG, 'webmcp'), { token: alice.token });
    assert(own.status === 200, `alice's listing: ${own.status}`);
    const s = await json(appPath(ORG, `agents/${AGENT}/status`), { token: carol.token });
    assert(s.status === 200, `carol's status: ${s.status} ${short(s.body?.error)}`);
    const i = await json(appPath(ORG, `agents/${AGENT}/instances`), { token: carol.token });
    assert(i.status === 200, `carol's instances: ${i.status} ${short(i.body?.error)}`);
    const signed = await json(appPath(SIGNED, 'webmcp'), { token: bob.token });
    assert(signed.status === 200, `bob on the signed-in app: ${signed.status}`);
    const open = await json(appPath(OPEN, 'webmcp'));
    assert(open.status === 200, `anonymous on the open app: ${open.status}`);
});

finish();
