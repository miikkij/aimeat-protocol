/**
 * @file test/e2e-app-ref-bare-name.ts
 * @description An app named without `.html` is the same app on every kind of input: a REST path, a
 *   REST body, the MCP tools that read and call an app's tools, and the owner-only PATCH and DELETE.
 *
 *   WHY THIS SUITE EXISTS. An app is stored by its filename (`lifecycle-central.html`) and every
 *   person and AI names it without the extension. aimeat_app_tools_get and aimeat_app_tool_invoke
 *   answered APP_TOOLS_NOT_FOUND to `lifecycle-central`, and their hint, cut at twelve names in
 *   alphabetical order, never named the right one. services/app/app-ref.ts is now the one rule
 *   (exact filename first, then `.html`), and middleware/app-ref-path.ts applies it to every
 *   `/v1/apps/<owner>/<name>` path. Seen red on the code before the change: tests 2 to 7 failed.
 *
 *   WHAT IT REFUSES. A name prefixed with ANOTHER owner never resolves into this owner's app, and
 *   another owner's PATCH or DELETE by the bare name reaches nothing of the app's owner.
 * @structure
 *   - Phase 1: fixtures (two owners, an agent of each, an app with a tool manifest)
 *   - Phase 2: the designed use (REST path, MCP read and call, publish by the bare name, PATCH, DELETE)
 *   - Phase 3: the refusals (another owner's prefix, another owner's PATCH and DELETE)
 *   - Phase 4: a new app's name is its address (services/app/new-app-name.ts): the publish, the draft,
 *     the plan, the fork and the MCP publish refuse a name that cannot be a subdomain, with a
 *     suggested name, and an app already published keeps its name
 *   - Phase 5: the inputs a sandbox probe found refusing the bare name on 2026-12-07: the
 *     `/v1/apps/me/<name>/...` routes (middleware/app-ref-path.ts now resolves `me` among the caller's
 *     own apps), the trail's app filter, the dependency map, the events ticket, the REST fork's new
 *     name and the rollback; a name that matches nothing is named back in the 404; another owner's
 *     bare name is refused as the full one, and `me` never reaches another owner's app. Seen red on
 *     the code before the change: tests 15 to 21 failed, 22 failed on the named 404.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=app-ref-bare-name
 * @version-history
 *   2026-12-15 — Rule 2b: tests 5, 11, 12 and 13 read alice's own app list after the publish or refusal.
 *   v1.2.0 — 2026-12-07 — Phase 5 (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.1.0 — 2026-12-03 — Phase 4 (wish-appin-nimi-selke-kuvaava-englanninkielinen-ja-aliverkkotunnu).
 *   v1.0.0 — 2026-11-20 — Initial (wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 */

import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';

const authed = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

function publishBody(filename: string, title: string): string {
    return JSON.stringify({
        filename, content: Buffer.from(`<!doctype html><title>${title}</title><h1>${title}</h1>`).toString('base64'),
        mime_type: 'text/html', name: title, description: 'An app for the bare-name suite', version: '1.0.0', category: 'tools', tags: [],
    });
}

console.log('═══ E2E: an app named without .html is the same app everywhere ═══');
console.log(`Base: ${BASE}`);

const STAMP = Date.now().toString(36).slice(-6);
const APP = `bnapp${STAMP}`;
const FILE = `${APP}.html`;
const NEW = `bnnew${STAMP}`;
const TOOL = { name: 'ping', description: 'A tool with no backing action', inputSchema: { type: 'object', properties: {} } };

const alice = await registerOwner(BASE, `bnalice${STAMP}`);
const bob = await registerOwner(BASE, `bnbob${STAMP}`);
const aliceAgent = await makeAgent(BASE, alice, ['app:read', 'app:write', 'commerce:sell', 'exchange:read', 'exchange:write', 'memory:read', 'memory:write', 'ext:invoke']);
const session = await openSession(BASE, aliceAgent.token, 'e2e-app-ref-bare-name');
const bobAgent = await makeAgent(BASE, bob, ['app:read', 'exchange:read', 'exchange:write', 'memory:read']);
const bobSession = await openSession(BASE, bobAgent.token, 'e2e-app-ref-bare-name-bob');

console.log('\nPhase 1 — fixtures');

await test('1. Alice publishes the app as a .html file and a public tool manifest for it', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(FILE, 'Bare one') });
    assert(pub.status === 200 || pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const tools = await callTool(session, 'aimeat_app_tools_publish', { app_id: FILE, tools: [TOOL] });
    assert(!tools.isError, `tools publish refused: ${tools.text.slice(0, 300)}`);
});

console.log('\nPhase 2 — the bare name reaches the app on every input');

await test('2. GET /v1/apps/<owner>/<name> answers as GET /v1/apps/<owner>/<name>.html does', async () => {
    const full = await json(`/v1/apps/${alice.name}/${FILE}`, { redirect: 'manual' });
    const bare = await json(`/v1/apps/${alice.name}/${APP}`, { redirect: 'manual' });
    assert(full.status === 200 || (full.status >= 300 && full.status < 400), `the .html path answers: ${full.status}`);
    assert(bare.status === full.status, `the bare path answers the same status: ${bare.status} vs ${full.status}`);
    assert(bare.headers.get('location') === full.headers.get('location'), `the same redirect target: ${bare.headers.get('location')} vs ${full.headers.get('location')}`);
});

await test('3. A JSON route under the app takes the bare name too (GET .../news)', async () => {
    const full = await json(`/v1/apps/${alice.name}/${FILE}/news`, { headers: authed(alice.token) });
    const bare = await json(`/v1/apps/${alice.name}/${APP}/news`, { headers: authed(alice.token) });
    assert(full.status === 200, `the .html route answers: ${full.status} ${JSON.stringify(full.body?.error)}`);
    assert(bare.status === 200, `the bare route answers: ${bare.status} ${JSON.stringify(bare.body?.error)}`);
});

await test('4. aimeat_app_tools_get reads the manifest by the bare name, and by owner/name with no owner argument', async () => {
    const bare = await callTool(session, 'aimeat_app_tools_get', { app_id: APP });
    assert(!bare.isError, `read by the bare name refused: ${bare.text.slice(0, 300)}`);
    assert(bare.data.manifest?.tools?.[0]?.name === 'ping', `the manifest comes back: ${bare.text.slice(0, 300)}`);
    const prefixed = await callTool(bobSession, 'aimeat_app_tools_get', { app_id: `${alice.name}/${APP}` });
    assert(!prefixed.isError, `another owner's public read by owner/name refused: ${prefixed.text.slice(0, 300)}`);
    assert(prefixed.data.manifest?.tools?.[0]?.name === 'ping', `the public manifest comes back: ${prefixed.text.slice(0, 300)}`);
});

// Rule 2b read twin: the filenames on alice's own app list.
const ownApps = async (): Promise<string[]> =>
    ((await json('/v1/apps?own=true&limit=200', { headers: authed(alice.token) })).body.data?.apps ?? []).map((a: any) => a.filename as string);
await test('5. POST /v1/apps under the bare name updates the .html app instead of starting a second one', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(APP, 'Bare two') });
    assert(pub.status === 200 || pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    const data = pub.body.data ?? {};
    assert(data.filename === FILE, `the publish lands on ${FILE}: ${JSON.stringify(data).slice(0, 300)}`);
    assert(Number(data.version_number ?? data.versionNumber) === 2, `it is the app's second version: ${JSON.stringify(data).slice(0, 300)}`);
    const own = await ownApps();
    assert(own.filter(f => f === FILE).length === 1 && !own.includes(APP), `one app under ${FILE} on her list: ${own}`);
});

await test('6. A new HTML app published under a name with no extension is stored as name.html', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(NEW, 'Brand new') });
    assert(pub.status === 200 || pub.status === 201, `publish ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    assert(pub.body.data?.filename === `${NEW}.html`, `stored as ${NEW}.html: ${JSON.stringify(pub.body.data).slice(0, 300)}`);
});

await test('7. PATCH /v1/apps/<name> (the owner is the caller) changes the .html app', async () => {
    const p = await json(`/v1/apps/${APP}`, { method: 'PATCH', headers: authed(alice.token), body: JSON.stringify({ description: 'Patched by the bare name' }) });
    assert(p.status === 200, `patch ${p.status}: ${JSON.stringify(p.body?.error)}`);
    const list = await json(`/v1/apps?owner=${alice.name}&q=${APP}`, { headers: authed(alice.token) });
    const row = (list.body.data?.apps ?? []).find((a: any) => a.filename === FILE);
    assert(row, `the app is listed: ${JSON.stringify(list.body.data).slice(0, 300)}`);
    const desc = row.description ?? row.manifest?.description;
    assert(desc === 'Patched by the bare name', `the description changed: ${desc}`);
});

console.log('\nPhase 3 — the refusals');

await test('8. A name prefixed with another owner never resolves into this owner\'s app', async () => {
    const out = await callTool(session, 'aimeat_app_tool_invoke', { owner: alice.name, app: `${bob.name}/${APP}`, tool: 'ping', input: {} });
    assert(out.isError && out.text.startsWith('APP_TOOLS_NOT_FOUND'), `expected APP_TOOLS_NOT_FOUND: ${out.text.slice(0, 300)}`);
    const path = await json(`/v1/apps/${bob.name}/${APP}/news`, { headers: authed(bob.token) });
    expectRefusal(path, 404, 'NOT_FOUND');
});

await test('9. Another owner\'s PATCH and DELETE by the bare name reach nothing of alice\'s', async () => {
    const p = await json(`/v1/apps/${APP}`, { method: 'PATCH', headers: authed(bob.token), body: JSON.stringify({ description: 'hijack' }) });
    expectRefusal(p, 404, 'NOT_FOUND');
    const d = await json(`/v1/apps/${APP}`, { method: 'DELETE', headers: authed(bob.token) });
    expectRefusal(d, 404, 'NOT_FOUND');
    const still = await json(`/v1/apps/${alice.name}/${FILE}/news`, { headers: authed(alice.token) });
    assert(still.status === 200, `alice's app is still there: ${still.status}`);
});

await test('10. DELETE /v1/apps/<name> by the owner removes the .html app', async () => {
    const before = await json(`/v1/apps/${alice.name}/${NEW}.html/news`, { headers: authed(alice.token) });
    assert(before.status === 200, `the .html app is there before the delete: ${before.status}`);
    const d = await json(`/v1/apps/${NEW}`, { method: 'DELETE', headers: authed(alice.token) });
    assert(d.status === 200, `delete ${d.status}: ${JSON.stringify(d.body?.error)}`);
    const gone = await json(`/v1/apps/${alice.name}/${NEW}.html/news`, { headers: authed(alice.token) });
    expectRefusal(gone, 404, 'NOT_FOUND');
});

console.log('\nPhase 4 — a new app\'s name is its address');

const BAD = `Team_Calendar_${STAMP}`;
const GOOD = `team-calendar-${STAMP}`;

await test('11. A new app whose name cannot be a subdomain is refused with a name that can, and nothing is stored', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(`${BAD}.html`, 'Team calendar') });
    expectRefusal(pub, 400, 'APP_NAME_INVALID');
    assert(pub.body.error?.details?.suggested === GOOD, `suggested ${JSON.stringify(pub.body.error?.details)}`);
    const none = await json(`/v1/apps/${alice.name}/${BAD}.html/news`, { headers: authed(alice.token) });
    expectRefusal(none, 404, 'NOT_FOUND');
    const ok = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(`${GOOD}.html`, 'Team calendar') });
    assert(ok.status === 200 || ok.status === 201, `the suggested name publishes: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
    const own = await ownApps();
    assert(own.includes(`${GOOD}.html`) && !own.includes(`${BAD}.html`), `the suggested name is stored, the refused one is not: ${own}`);
});

await test('12. The draft and the plan of a new app, and a fork, are refused the same way', async () => {
    const draft = await json(`/v1/apps/${alice.name}/${BAD}.html/draft`, {
        method: 'PUT', headers: authed(alice.token),
        body: JSON.stringify({ content: Buffer.from('<!doctype html><title>d</title>').toString('base64'), name: 'Draft' }),
    });
    expectRefusal(draft, 400, 'APP_NAME_INVALID');
    const plan = await json(`/v1/apps/${alice.name}/${BAD}.html/structure`, {
        method: 'PUT', headers: authed(alice.token), body: JSON.stringify({ purpose: 'A calendar for the team.' }),
    });
    expectRefusal(plan, 400, 'APP_NAME_INVALID');
    const fork = await json(`/v1/apps/${alice.name}/${FILE}/fork`, {
        method: 'POST', headers: authed(alice.token), body: JSON.stringify({ new_filename: `${BAD}.html` }),
    });
    expectRefusal(fork, 400, 'APP_NAME_INVALID');
    assert(!(await ownApps()).includes(`${BAD}.html`), 'no draft, plan or fork stored under the refused name');
});

await test('13. aimeat_app_publish refuses it too and says the name that passes', async () => {
    const out = await callTool(session, 'aimeat_app_publish', {
        filename: BAD, name: 'Team calendar', description: 'A calendar for the team',
        content: '<!doctype html><title>Team calendar</title><h1>Team calendar</h1>',
        ai_provenance: { level: 'ai-generated', model: 'e2e-test-model' },
    });
    assert(out.isError && /APP_NAME_INVALID|cannot be this app's name/.test(out.text) && out.text.includes(GOOD), `expected the name refusal: ${out.text.slice(0, 400)}`);
    const own = await ownApps();
    assert(!own.includes(BAD) && !own.includes(`${BAD}.html`), `the tool stored nothing under the refused name: ${own}`);
});

await test('14. An app already published keeps publishing under its name (the rule is for new apps)', async () => {
    const pub = await json('/v1/apps', { method: 'POST', headers: authed(alice.token), body: publishBody(`${GOOD}.html`, 'Team calendar two') });
    assert(pub.status === 200 || pub.status === 201, `update ${pub.status}: ${JSON.stringify(pub.body?.error)}`);
    assert(Number(pub.body.data?.version_number ?? pub.body.data?.versionNumber) === 2, `second version: ${JSON.stringify(pub.body.data).slice(0, 300)}`);
});

console.log('\nPhase 5 — the inputs found refusing the bare name on 2026-12-07');

const ME = '/v1/apps/me';
const NONE = `bnnone${STAMP}`;
const same = async (label: string, full: string, bare: string, init: RequestInit = {}) => {
    const a = await json(full, { headers: authed(alice.token), ...init });
    const b = await json(bare, { headers: authed(alice.token), ...init });
    assert(b.status === a.status, `${label}: the bare name answers ${b.status}, the full name ${a.status} (${JSON.stringify(b.body?.error)})`);
    return { full: a, bare: b };
};

await test('15. /v1/apps/me/<name>/... answers as /v1/apps/me/<name>.html/... (design-spec, freshness, scope-allowance)', async () => {
    for (const tail of ['design-spec', 'freshness', 'scope-allowance']) {
        const r = await same(tail, `${ME}/${FILE}/${tail}`, `${ME}/${APP}/${tail}`);
        assert(r.full.status === 200, `${tail} answers the owner: ${r.full.status} ${JSON.stringify(r.full.body?.error)}`);
    }
});

await test('16. PUT /v1/apps/me/<name>/structure updates the app\'s plan instead of starting a second one', async () => {
    const put = (name: string, purpose: string) => json(`${ME}/${name}/structure`, {
        method: 'PUT', headers: authed(alice.token), body: JSON.stringify({ name: 'Bare one', purpose }),
    });
    const first = await put(FILE, 'A plan written under the full name.');
    assert(first.status === 200 || first.status === 201, `the plan is written: ${first.status} ${JSON.stringify(first.body?.error)}`);
    const second = await put(APP, 'The same plan, rewritten under the bare name.');
    assert(second.status === 200, `the bare name updates the plan (200), it does not create one (201): ${second.status}`);
    const read = await json(`${ME}/${FILE}/structure`, { headers: authed(alice.token) });
    assert(JSON.stringify(read.body?.data ?? {}).includes('rewritten under the bare name'), `the app's plan holds the bare-name write: ${JSON.stringify(read.body?.data).slice(0, 300)}`);
});

await test('17. The trail\'s app filter, REST and MCP, finds the app by its bare name', async () => {
    // A trail row names an app when the app is opened (services/usage/record-app-open.ts).
    const open = await fetch(`${BASE}/v1/apps/${alice.name}/${FILE}?mode=inline`, { headers: authed(alice.token), redirect: 'manual' });
    assert(open.status < 400, `alice opens her app: ${open.status}`);
    const r = await same('trail', `/v1/build-with-you/trail?app=${FILE}`, `/v1/build-with-you/trail?app=${APP}`);
    const n = (x: any) => (x.body?.data?.entries ?? []).length;
    assert(n(r.full) > 0, `the full name finds the app's entries: ${JSON.stringify(r.full.body?.data).slice(0, 200)}`);
    assert(n(r.bare) === n(r.full), `the bare name finds as many: ${n(r.bare)} vs ${n(r.full)}`);
    const tool = await callTool(session, 'aimeat_trail_list', { app: APP });
    assert(!tool.isError && (tool.data?.entries ?? []).length > 0, `aimeat_trail_list by the bare name: ${tool.text.slice(0, 300)}`);
});

await test('18. GET /v1/dependencies?app=owner/<name> and POST /v1/events/ticket { app } take the bare name', async () => {
    const dep = await same('dependencies', `/v1/dependencies?app=${alice.name}/${FILE}`, `/v1/dependencies?app=${alice.name}/${APP}`);
    assert(dep.full.status === 200, `dependencies of the app: ${dep.full.status} ${JSON.stringify(dep.full.body?.error)}`);
    const ticket = (app: string) => json('/v1/events/ticket', { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ app }) });
    const full = await ticket(`${alice.name}/${FILE}`);
    const bare = await ticket(`${alice.name}/${APP}`);
    assert(full.status === 200 && bare.status === 200, `a stream ticket for the app: full ${full.status}, bare ${bare.status} ${JSON.stringify(bare.body?.error)}`);
});

await test('19. A fork named without an extension is stored as name.html, and a name in use is refused as the full name is', async () => {
    const fork = (name: string) => json(`/v1/apps/${alice.name}/${FILE}/fork`, { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ new_filename: name }) });
    const made = await fork(`bnfork${STAMP}`);
    assert(made.status === 200 || made.status === 201, `fork ${made.status} ${JSON.stringify(made.body?.error)}`);
    assert(made.body?.data?.filename === `bnfork${STAMP}.html`, `stored as bnfork${STAMP}.html: ${JSON.stringify(made.body?.data).slice(0, 200)}`);
    expectRefusal(await fork(`bnfork${STAMP}.html`), 409, 'ALREADY_EXISTS');
    expectRefusal(await fork(`bnfork${STAMP}`), 409, 'ALREADY_EXISTS');
});

await test('20. POST /v1/apps/me/<name>/rollback puts an earlier version back by the bare name', async () => {
    const r = await json(`${ME}/${APP}/rollback`, { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ version: 1, note: 'Rolled back by the bare name.' }) });
    assert(r.status === 200 || r.status === 201, `rollback ${r.status} ${JSON.stringify(r.body?.error)}`);
    const versions = await json(`/v1/apps/${alice.name}/${FILE}/versions`, { headers: authed(alice.token) });
    assert(JSON.stringify(versions.body?.data ?? {}).includes('"version_number":3') || JSON.stringify(versions.body?.data ?? {}).includes('"versionNumber":3'),
        `a third version exists: ${JSON.stringify(versions.body?.data).slice(0, 300)}`);
});

await test('21. A name that matches nothing still answers 404, and the answer names the name sent', async () => {
    for (const tail of ['design-spec', 'freshness', 'scope-allowance']) {
        const r = await json(`${ME}/${NONE}/${tail}`, { headers: authed(alice.token) });
        expectRefusal(r, 404, 'NOT_FOUND');
        assert(String(r.body?.error?.message ?? '').includes(`"${NONE}"`), `${tail} names the name sent: ${r.body?.error?.message}`);
    }
    const t = await json('/v1/events/ticket', { method: 'POST', headers: authed(alice.token), body: JSON.stringify({ app: `${alice.name}/${NONE}` }) });
    expectRefusal(t, 404, 'NOT_FOUND');
    assert(String(t.body?.error?.message ?? '').includes(NONE), `the ticket names the name sent: ${t.body?.error?.message}`);
});

await test('22. Another owner gets the same answer for alice\'s app by the bare name as by the full name, and `me` never reaches it', async () => {
    for (const tail of ['design-spec', 'freshness', 'scope-allowance', 'structure']) {
        expectRefusal(await json(`/v1/apps/${alice.name}/${FILE}/${tail}`, { headers: authed(bob.token) }), 403, 'FORBIDDEN');
        expectRefusal(await json(`/v1/apps/${alice.name}/${APP}/${tail}`, { headers: authed(bob.token) }), 403, 'FORBIDDEN');
    }
    const mine = await json(`${ME}/${APP}/design-spec`, { headers: authed(bob.token) });
    expectRefusal(mine, 404, 'NOT_FOUND');
    assert(String(mine.body?.error?.message ?? '').includes(`"${APP}"`), `bob's me/<name> looks among bob's apps only: ${mine.body?.error?.message}`);
    const trail = await json(`/v1/build-with-you/trail?app=${alice.name}/${APP}`, { headers: authed(bob.token) });
    expectRefusal(trail, 400, 'INVALID_INPUT');
});

finish();
