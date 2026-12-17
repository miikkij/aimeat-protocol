/**
 * @file test/e2e-app-services-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 23 (services/app, part 1): what a builder of another account may
 *   say and change in the owner's name, and the app's own gates on the services that describe one app.
 *     A. A builder's answer to feedback names the builder, and an answer takes a send turn of the
 *        writer's account (F-8e29d26495, F-a7e64ca550); a builder may not drop or reword an open
 *        acceptance criterion, which is the owner's waiver (F-8e54090036).
 *     B. An app opened to one organism gives its config (REST and config_get), its data map (REST),
 *        its detail (aimeat_app_get) and its skills list (GET .../skills, GET /v1/skills?binding=,
 *        aimeat_skill_list; an empty list to anyone else, as the app listing leaves the app out) to the
 *        readers its audience admits (F-f697b8fc2a, C3, the listing decision);
 *        an app the operator hid is not announced on the public feed when its owner publishes it again (C2).
 *     C. An opening grant minted under an access code stops opening the app when the owner changes
 *        the code (F-a87dd6fd14).
 *   Each refusal is followed by a read that shows nothing was written or shown; each use kept has its
 *   own test: the owner, an organism member, the owner's own answer, a status line past the limit.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-services-gates
 * @version-history
 *   2026-12-16 — Initial (security review portion 23, fix agent FY2).
 */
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
const FB = `svc-fb-${stamp}.html`;
const ORG = `svc-org-${stamp}.html`;
const ANN = `svc-ann-${stamp}.html`;
const CODED = `svc-code-${stamp}.html`;
const CODE = `first-${stamp}`;
const SKILL = `svc-org-guide-${stamp}`;

let operator: RegisteredOwner;
let alice: RegisteredOwner;
let bob: RegisteredOwner;
let carol: RegisteredOwner;
let dave: RegisteredOwner;
let erin: RegisteredOwner;
let orgId = '';
let daveSession: McpSession;
let erinSession: McpSession;
let itemId = '';
let conversationId = '';

const appPath = (file: string, sub = '') => `/v1/apps/${alice.name}/${file}${sub ? `/${sub}` : ''}`;
const patch = (file: string, body: Record<string, unknown>) => json(`/v1/apps/${file}`, { method: 'PATCH', token: alice.token, body: JSON.stringify(body) });
const lines = (body: any): any[] => (body?.data?.messages ?? []) as any[];

async function publish(file: string, extra: Record<string, unknown> = {}, head = '', word = file): Promise<JsonResponse> {
    const html = `<!DOCTYPE html><html><head><title>${file}</title>${head}</head><body><h1>${word}</h1></body></html>`;
    return json('/v1/apps', {
        method: 'POST', token: alice.token,
        body: JSON.stringify({ filename: file, content: Buffer.from(html).toString('base64'), name: `Services ${file}`, description: `A services fixture ${stamp}.`, category: 'utility', tags: [], ...extra }),
    });
}

const CONFIG = `<script type="application/json" id="aimeat-config">${JSON.stringify({ type: 'object', properties: { company: { type: 'string', title: 'Company' } } })}</script>`;
const SKILL_MD = (name: string, binding: string) => [
    '---', `name: ${name}`, 'description: How to use the organism app.', 'metadata:', `  binding: ${binding}`, '---', '', '# Guide', '', 'Open it and press the button.', '',
].join('\n');

console.log('\n=== APP SERVICES GATES E2E (portion 23) ===\n');

await test('fixture: an operator; alice with an organism erin joined; bob a drafter on her app; carol, dave outside', async () => {
    operator = await registerOwner(BASE, `svcop${stamp}`);
    assert(operator.roles.includes('operator'), `the first owner on the node is its operator: ${short(operator.roles)}`);
    alice = await registerOwner(BASE, `svcal${stamp}`);
    bob = await registerOwner(BASE, `svcbo${stamp}`);
    carol = await registerOwner(BASE, `svcca${stamp}`);
    dave = await registerOwner(BASE, `svcda${stamp}`);
    erin = await registerOwner(BASE, `svcer${stamp}`);
    const o = await json('/v1/organisms', { method: 'POST', token: alice.token, body: JSON.stringify({ name: `Services team ${stamp}`, type: 'team', join_policy: 'open', visibility: 'private' }) });
    assert(o.status === 201, `organism: ${o.status} ${short(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', token: erin.token, body: '{}' });
    assert(j.status === 201 && j.body.data?.status === 'joined', `erin joins: ${j.status} ${short(j.body?.error)}`);
    for (const [file, extra, head] of [[FB, {}, ''], [ORG, {}, CONFIG], [ANN, {}, ''], [CODED, { access_code: CODE }, '']] as const) {
        const r = await publish(file, extra, head);
        assert(r.status === 201, `publish ${file}: ${r.status} ${short(r.body?.error)}`);
    }
    for (const [file, body] of [[FB, { marks: { feedback: 'on' } }], [ORG, { open_to: `organism:${orgId}`, listing: 'listed' }], [ANN, { listing: 'listed' }]] as const) {
        const s = await patch(file, body);
        assert(s.status === 200, `settings ${file}: ${s.status} ${short(s.body?.error)}`);
    }
    const g = await json(appPath(FB, `dev-grants/${bob.name}`), { method: 'PUT', token: alice.token, body: JSON.stringify({ level: 'drafter' }) });
    assert(g.status === 200, `bob's right: ${g.status} ${short(g.body?.error)}`);
    const c = await json(appPath(ORG, 'config'), { method: 'PUT', token: alice.token, body: JSON.stringify({ values: { company: `Alice Oy ${stamp}` } }) });
    assert(c.status === 200, `config set: ${c.status} ${short(c.body?.error)}`);
    const sk = await json('/v1/skills', { method: 'POST', token: alice.token, body: JSON.stringify({ skill_md: SKILL_MD(SKILL, `app:${alice.name}/${ORG}`), visibility: 'public' }) });
    assert(sk.status === 201, `bound skill: ${sk.status} ${short(sk.body?.error)}`);
    const fb = await json(appPath(FB, 'feedback'), { method: 'POST', token: carol.token, body: JSON.stringify({ kind: 'bug', text: `The save button does nothing ${stamp}` }) });
    assert(fb.status === 201, `carol's feedback: ${fb.status} ${short(fb.body?.error)}`);
    itemId = fb.body.data.feedback.id;
    conversationId = fb.body.data.feedback.conversation_id;
    daveSession = await openSession(BASE, (await makeAgent(BASE, dave, ['memory:read', 'app:read', 'app:write'])).token, 'e2e-svc-dave');
    erinSession = await openSession(BASE, (await makeAgent(BASE, erin, ['memory:read', 'app:read', 'app:write'])).token, 'e2e-svc-erin');
});

console.log('\nA. Owner versus builder');

await test('A attack: a builder\'s answer reaches the giver naming the builder, not as the owner\'s own words', async () => {
    const reply = `Fixed on my side ${stamp}.`;
    const r = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: bob.token, body: JSON.stringify({ reply }) });
    assert(r.status === 200, `bob answers: ${r.status} ${short(r.body?.error)}`);
    const t = await json(`/v1/messages/conversations/${encodeURIComponent(conversationId)}`, { token: carol.token });
    const line = lines(t.body).find(m => m.kind === 'app-feedback-status' && String(m.body).includes(reply));
    assert(!!line, `carol got the line: ${short(t.body)}`);
    assert(String(line.body).includes(bob.ghii), `the line names bob (${bob.ghii}): ${short(line.body)}`);
});

await test('A use kept: the owner\'s own answer names nobody else', async () => {
    const reply = `Thanks from the owner ${stamp}.`;
    const r = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: alice.token, body: JSON.stringify({ reply }) });
    assert(r.status === 200, `alice answers: ${r.status} ${short(r.body?.error)}`);
    const t = await json(`/v1/messages/conversations/${encodeURIComponent(conversationId)}`, { token: carol.token });
    const line = lines(t.body).find(m => String(m.body).includes(reply));
    assert(!!line && !String(line.body).includes(bob.ghii) && !String(line.body).includes(alice.ghii), `the owner's line: ${short(line?.body)}`);
});

await test('A attack: a builder\'s answers count against the builder\'s send limit: the 31st in a minute is refused', async () => {
    // One answer was sent in the test before; 29 more fill the 30 of the minute.
    for (let i = 2; i <= 30; i++) {
        const r = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: bob.token, body: JSON.stringify({ reply: `Answer ${i} ${stamp}` }) });
        assert(r.status === 200, `answer ${i}: ${r.status} ${short(r.body?.error)}`);
    }
    const over = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: bob.token, body: JSON.stringify({ reply: `Answer 31 ${stamp}` }) });
    expectRefusal(over, 429, 'RATE_LIMITED');
    const back = await json(appPath(FB, 'feedback'), { token: alice.token });
    const item = (back.body?.data?.items ?? []).find((i: any) => i.id === itemId);
    assert(item && String(item.reply) === `Answer 30 ${stamp}`, `the refused answer was not written: ${short(item)}`);
    const t = await json(`/v1/messages/conversations/${encodeURIComponent(conversationId)}`, { token: carol.token });
    assert(!JSON.stringify(t.body).includes(`Answer 31 ${stamp}`), 'the refused answer did not reach the giver');
});

await test('A use kept: past the limit, the builder still sets a status, and the owner still answers', async () => {
    const s = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: bob.token, body: JSON.stringify({ status: 'working' }) });
    assert(s.status === 200 && s.body.data.feedback.status === 'working', `a status line is the node's own: ${s.status} ${short(s.body?.error)}`);
    const a = await json(appPath(FB, `feedback/${itemId}`), { method: 'PATCH', token: alice.token, body: JSON.stringify({ reply: `The owner again ${stamp}` }) });
    assert(a.status === 200, `the owner's own account has its own turns: ${a.status} ${short(a.body?.error)}`);
    const back = await json(appPath(FB, 'feedback'), { token: alice.token });
    const item = (back.body?.data?.items ?? []).find((i: any) => i.id === itemId);
    assert(item?.status === 'working' && item?.reply === `The owner again ${stamp}`, `both read back: ${short(item)}`);
});

const LINES = [
    { id: 'empty-state', text: 'An empty list says how to add the first item.', check: 'screenshot' },
    { id: 'phone', text: 'Every screen works at 390 px without sideways scrolling.', check: 'scenario' },
];
const setCriteria = (criteria: unknown[], token: string) =>
    json(appPath(FB, 'design-spec/criteria'), { method: 'PUT', token, body: JSON.stringify({ criteria }) });
const storedLines = async () => ((await json(appPath(FB, 'design-spec'), { token: alice.token })).body?.data?.design_spec?.criteria ?? []) as any[];

await test('A attack: a builder may not drop an open criterion or change its words', async () => {
    const spec = await json(appPath(FB, 'design-spec'), { method: 'PUT', token: alice.token, body: JSON.stringify({ markdown: '# Design spec\n\n## Purpose\nA list.\n' }) });
    assert(spec.status === 201, `spec: ${spec.status} ${short(spec.body?.error)}`);
    const w = await setCriteria(LINES, alice.token);
    assert(w.status === 200 && w.body.data.counts.open === 2, `two open lines: ${w.status} ${short(w.body?.error)}`);
    expectRefusal(await setCriteria([LINES[0]], bob.token), 403, 'FORBIDDEN');
    expectRefusal(await setCriteria([LINES[0], { ...LINES[1], text: 'Phones are fine.' }], bob.token), 403, 'FORBIDDEN');
    const back = await storedLines();
    assert(back.length === 2 && back[1].text === LINES[1].text && back[1].status === 'open', `the list is as the owner wrote it: ${short(back)}`);
});

await test('A use kept: a builder evidences a line as it reads; the owner drops one', async () => {
    const ev = await setCriteria([{ ...LINES[0], status: 'evidenced', evidence: 'The empty list shows the add hint.' }, LINES[1]], bob.token);
    assert(ev.status === 200 && ev.body.data.counts.evidenced === 1, `bob evidences: ${ev.status} ${short(ev.body?.error)}`);
    const own = await setCriteria([{ ...LINES[0], status: 'evidenced', evidence: 'The empty list shows the add hint.' }], alice.token);
    assert(own.status === 200, `alice drops the open line: ${own.status} ${short(own.body?.error)}`);
    const back = await storedLines();
    assert(back.length === 1 && back[0].id === 'empty-state' && back[0].status === 'evidenced', `read back: ${short(back)}`);
});

console.log('\nB. The app\'s audience on the services that describe one app');

await test('B attack: the config of an organism app answers no token 401 and an outsider 403, on REST and config_get', async () => {
    const anon = await json(appPath(ORG, 'config'));
    expectRefusal(anon, 401, 'SIGN_IN_REQUIRED');
    assert(!JSON.stringify(anon.body).includes(`Alice Oy ${stamp}`), 'the value leaked');
    const out = await json(appPath(ORG, 'config'), { token: dave.token });
    expectRefusal(out, 403, 'ACCESS_DENIED');
    const mcp = await callTool(daveSession, 'aimeat_app_manage', { action: 'config_get', owner: alice.name, filename: ORG });
    assert(mcp.isError && !mcp.text.includes(`Alice Oy ${stamp}`), `config_get refused: ${mcp.text.slice(0, 200)}`);
});

await test('B use kept: a member of the organism and the owner read the config, on REST and config_get', async () => {
    const m = await json(appPath(ORG, 'config'), { token: erin.token });
    assert(m.status === 200 && m.body.data.values.company === `Alice Oy ${stamp}`, `erin: ${m.status} ${short(m.body)}`);
    const o = await json(appPath(ORG, 'config'), { token: alice.token });
    assert(o.status === 200 && o.body.data.values.company === `Alice Oy ${stamp}`, `alice: ${o.status} ${short(o.body)}`);
    const mcp = await callTool(erinSession, 'aimeat_app_manage', { action: 'config_get', owner: alice.name, filename: ORG });
    assert(!mcp.isError && mcp.text.includes(`Alice Oy ${stamp}`), `erin's agent: ${mcp.text.slice(0, 200)}`);
});

await test('B attack: the data map of an organism app answers no token and an outsider the missing app\'s 404', async () => {
    const anon = await json(`/v1/datamap/apps/${alice.name}/${ORG}`);
    expectRefusal(anon, 404, 'NOT_FOUND');
    const out = await json(`/v1/datamap/apps/${alice.name}/${ORG}`, { token: dave.token });
    expectRefusal(out, 404, 'NOT_FOUND');
    assert(!JSON.stringify([anon.body, out.body]).includes('data_map'), 'no map was answered');
});

await test('B use kept: a member and the owner read the data map', async () => {
    const m = await json(`/v1/datamap/apps/${alice.name}/${ORG}`, { token: erin.token });
    assert(m.status === 200, `erin: ${m.status} ${short(m.body?.error)}`);
    const o = await json(`/v1/datamap/apps/${alice.name}/${ORG}`, { token: alice.token });
    assert(o.status === 200, `alice: ${o.status} ${short(o.body?.error)}`);
});

await test('B attack: aimeat_app_get describes the organism app to no agent of an outsider', async () => {
    const r = await callTool(daveSession, 'aimeat_app_get', { owner: alice.name, filename: ORG });
    // The node MCP answers "App … not found", the CLI handler the REST read's NOT_FOUND.
    assert(r.isError && /not.?found/i.test(r.text) && !r.text.includes(`Services ${ORG}`), `dave's agent: ${r.text.slice(0, 200)}`);
});

await test('B use kept: aimeat_app_get describes it to a member\'s agent', async () => {
    const r = await callTool(erinSession, 'aimeat_app_get', { owner: alice.name, filename: ORG });
    assert(!r.isError && r.text.includes(`Services ${ORG}`), `erin's agent: ${r.text.slice(0, 200)}`);
});

/** The skill names a skills-list answer carries; the empty list for a refused caller. */
const skillNames = (body: any): string[] => ((body?.data?.skills ?? body?.skills ?? []) as any[]).map(s => String(s.name));

await test('B attack: the organism app\'s skills list is empty to no token and to an outsider, on every surface', async () => {
    // As the app listing leaves the app out: the empty list a name with no app gets, not a refusal.
    const anon = await json(appPath(ORG, 'skills'));
    assert(anon.status === 200 && skillNames(anon.body).length === 0, `no token: ${anon.status} ${short(anon.body)}`);
    const out = await json(appPath(ORG, 'skills'), { token: dave.token });
    assert(out.status === 200 && skillNames(out.body).length === 0, `dave: ${out.status} ${short(out.body)}`);
    const q = await json(`/v1/skills?binding=${encodeURIComponent(`app:${alice.name}/${ORG}`)}`, { token: dave.token });
    assert(q.status === 200 && skillNames(q.body).length === 0, `dave by binding: ${q.status} ${short(q.body)}`);
    const mcp = await callTool(daveSession, 'aimeat_skill_list', { binding: `app:${alice.name}/${ORG}` });
    assert(!mcp.isError && skillNames(mcp.data).length === 0 && !mcp.text.includes(SKILL), `aimeat_skill_list: ${mcp.text.slice(0, 200)}`);
});

await test('B use kept: a member lists the skill on every surface; an open app\'s list stays open', async () => {
    const m = await json(appPath(ORG, 'skills'), { token: erin.token });
    assert(m.status === 200 && skillNames(m.body).includes(SKILL), `erin: ${m.status} ${short(m.body)}`);
    const q = await json(`/v1/skills?binding=${encodeURIComponent(`app:${alice.name}/${ORG}`)}`, { token: erin.token });
    assert(q.status === 200 && skillNames(q.body).includes(SKILL), `erin by binding: ${q.status} ${short(q.body)}`);
    const mcp = await callTool(erinSession, 'aimeat_skill_list', { binding: `app:${alice.name}/${ORG}` });
    assert(!mcp.isError && skillNames(mcp.data).includes(SKILL), `erin's agent: ${mcp.text.slice(0, 200)}`);
    const open = await json(appPath(ANN, 'skills'));
    assert(open.status === 200, `an open app's list answers anyone: ${open.status}`);
    const none = await json(`/v1/apps/${alice.name}/no-such-${stamp}.html/skills`);
    assert(none.status === 200 && (none.body.data.skills ?? []).length === 0, `a name with no app answers the empty list: ${none.status}`);
});

/** The public activity feed's app events; a fresh limit each time, past the route's ten-second cache. */
let feedLimit = 200;
const feedLinks = async (): Promise<string[]> => {
    const r = await json(`/v1/public/activity-feed?category=apps&limit=${feedLimit--}`);
    return ((r.body?.data?.items ?? []) as any[]).map(e => `${e.summary} ${e.link}`);
};
const settle = () => new Promise(r => setTimeout(r, 400));

await test('B attack: an app the operator hid is not announced on the public feed when its owner publishes it again', async () => {
    const h = await json(`/v1/admin/apps/${alice.name}/${ANN}/moderate`, { method: 'POST', token: operator.token, body: JSON.stringify({ hidden: true, reason: 'test' }) });
    assert(h.status === 200, `the operator hides it: ${h.status} ${short(h.body?.error)}`);
    const v2 = await publish(ANN, {}, '', `second ${stamp}`);
    assert(v2.status === 201, `alice republishes: ${v2.status} ${short(v2.body?.error)}`);
    await settle();
    const items = await feedLinks();
    assert(!items.some(i => i.includes(ANN) && i.includes('(v2)')), `the hidden app's update is on the public feed: ${short(items.filter(i => i.includes(ANN)))}`);
});

await test('B use kept: once the operator shows it again, the next publish is announced', async () => {
    const h = await json(`/v1/admin/apps/${alice.name}/${ANN}/moderate`, { method: 'POST', token: operator.token, body: JSON.stringify({ hidden: false }) });
    assert(h.status === 200, `the operator shows it: ${h.status} ${short(h.body?.error)}`);
    const v3 = await publish(ANN, {}, '', `third ${stamp}`);
    assert(v3.status === 201, `alice publishes: ${v3.status} ${short(v3.body?.error)}`);
    await settle();
    const items = await feedLinks();
    assert(items.some(i => i.includes(ANN) && i.includes('(v3)')), `the update is announced: ${short(items.filter(i => i.includes(ANN)))}`);
});

console.log('\nC. An opening grant and the access code it was minted under');

let grant = '';
await test('C use kept: a person who gives the code gets a grant that opens the app', async () => {
    const o = await json(appPath(CODED, 'open'), { method: 'POST', token: dave.token, body: JSON.stringify({ code: CODE }) });
    assert(o.status === 200, `open: ${o.status} ${short(o.body?.error)}`);
    grant = new URL(o.body.data.url, BASE).searchParams.get('access') ?? '';
    assert(grant.length > 0, `a grant: ${short(o.body.data)}`);
    const r = await fetch(`${BASE}${appPath(CODED)}?access=${encodeURIComponent(grant)}`);
    assert(r.status === 200, `the grant opens the app: ${r.status}`);
});

await test('C attack: after the owner changes the code, the old grant opens nothing', async () => {
    const s = await patch(CODED, { access_code: `second-${stamp}` });
    assert(s.status === 200, `alice changes the code: ${s.status} ${short(s.body?.error)}`);
    const r = await fetch(`${BASE}${appPath(CODED)}?access=${encodeURIComponent(grant)}`);
    assert(r.status === 403, `the old grant is refused: ${r.status}`);
    const o = await json(appPath(CODED, 'open'), { method: 'POST', token: dave.token, body: JSON.stringify({ code: `second-${stamp}` }) });
    assert(o.status === 200, `the new code opens it again: ${o.status} ${short(o.body?.error)}`);
    const fresh = new URL(o.body.data.url, BASE).searchParams.get('access') ?? '';
    const again = await fetch(`${BASE}${appPath(CODED)}?access=${encodeURIComponent(fresh)}`);
    assert(again.status === 200, `the new grant opens the app: ${again.status}`);
});

finish();
