/**
 * @file e2e-app-feedback.ts
 * @description App feedback, end to end: the owner's three-way switch (off by default, on with the
 *   mark, hidden without it), a signed-in person giving feedback that opens a Messages thread to the
 *   owner, the build reading and handling it (status, answer, raise into the roadmap's wishes, fixed
 *   in the next version and stamped by the publish), every change reaching the giver in the same
 *   thread, the owner's overview, withdrawal, the caps, the erasure of a giver, and the agent path on
 *   the node MCP and the CLI dispatch. Each who-may rule is asserted from the refused side too.
 * @usage pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-app-feedback
 * @version-history
 *   2026-12-26 — The CLI handlers and REST take the app references the node MCP takes (`user:<name>/app`,
 *     `<name>@<node>/app`, the name without .html), each read back (security review portion 75, C1).
 *   2026-12-15 — Rule 2b: the three refused sends are absent from the owner's feedback read.
 *   2026-12-14 — aimeat_app_feedback_withdraw read back on the owner's and the giver's lists (CLI handler and
 *     node MCP), and refused to another account's agent with the item still listed.
 *   2026-12-14 — The giver reads the reply line of an item answered over aimeat_app_feedback_update (node
 *     MCP) and through the CLI handler run with its own client against the node (Rule 2b, stub scan round 2 B19).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { assert, BASE, expectHiddenFromOther, expectRefusal, finish, json, test } from './helpers/harness.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { appFeedbackCliTools } from '../src/tool-dispatch/tool-call-defs-app-feedback.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body).slice(0, 300)}`;

async function setupOwner(label: string) {
    const name = `fb${label}${Date.now().toString(36)}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'FB', password: 'FbTest1234' }) });
    assert(reg.status === 201, `ghii ${show(reg)}`);
    const tok = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: name, password: 'FbTest1234' }) });
    assert(tok.status === 200, `login ${show(tok)}`);
    return { name, token: tok.body.data.token as string };
}
type Owner = Awaited<ReturnType<typeof setupOwner>>;

const page = (s: string) => Buffer.from(`<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><h1>${s}</h1></body></html>`).toString('base64');
const publish = (token: string, filename: string, body: string, extra: Record<string, unknown> = {}) =>
    json('/v1/apps', { method: 'POST', headers: auth(token),
        body: JSON.stringify({ filename, name: 'Feedback demo', description: 'feedback e2e', content: page(body), ...extra }) });

console.log('\n=== AIMEAT app feedback E2E ===\n');

let owner: Owner;
let giver: Owner;
let builder: Owner;
let stranger: Owner;
const APP = 'feedback-demo.html';
const setMode = (mode: string) => json(`/v1/apps/${APP}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ marks: { feedback: mode } }) });
const give = (token: string, text: string, kind = 'bug', extra: Record<string, unknown> = {}) =>
    json(`/v1/apps/${owner.name}/${APP}/feedback`, { method: 'POST', headers: auth(token), body: JSON.stringify({ kind, text, ...extra }) });
const read = (token?: string) => json(`/v1/apps/${owner.name}/${APP}/feedback`, token ? { headers: auth(token) } : {});
const thread = (token: string, id: string) => json(`/v1/messages/conversations/${encodeURIComponent(id)}`, { headers: auth(token) });
let first: any;

await test('setup: an owner with an app, a giver, a builder with a development right, and a stranger', async () => {
    owner = await setupOwner('own');
    giver = await setupOwner('giv');
    builder = await setupOwner('bld');
    stranger = await setupOwner('str');
    const pub = await publish(owner.token, APP, 'v1');
    assert(pub.status === 201, `publish ${show(pub)}`);
    const grant = await json(`/v1/apps/${owner.name}/${APP}/dev-grants/${builder.name}`, { method: 'PUT', headers: auth(owner.token), body: JSON.stringify({ level: 'drafter' }) });
    assert(grant.status === 200, `grant ${show(grant)}`);
});

// ── The switch ─────────────────────────────────────────────────────────────────────────────────────

await test('feedback is off by default: the read says so and a send is refused with FEEDBACK_OFF', async () => {
    const r = await read();
    assert(r.status === 200 && r.body.data.mode === 'off' && r.body.data.takes_feedback === false, `read ${show(r)}`);
    const s = await json(`/v1/apps/${owner.name}/${APP}/feedback`, { method: 'POST', headers: auth(giver.token), body: JSON.stringify({ text: 'The save button does nothing.' }) });
    expectRefusal(s, 403, 'FEEDBACK_OFF');
    const after = await read(owner.token);
    assert(after.status === 200 && !JSON.stringify(after.body.data).includes('The save button does nothing.'), `a refused send is listed: ${show(after)}`);
});

await test('a mode that is not one is refused, and another owner cannot set it', async () => {
    const bad = await setMode('maybe');
    assert(bad.status === 400, `bad mode ${show(bad)}`);
    const other = await json(`/v1/apps/${APP}`, { method: 'PATCH', headers: auth(stranger.token), body: JSON.stringify({ marks: { feedback: 'on' } }) });
    expectHiddenFromOther(other, `another owner ${show(other)}`);
});

await test('on: the served app carries the feedback mark linking to its feedback page', async () => {
    const on = await setMode('on');
    assert(on.status === 200, `mode on ${show(on)}`);
    const text = await (await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`)).text();
    assert(text.includes('id="aimeat-feedback"'), 'the mark is served');
    assert(text.includes(`/v1/feedback/${owner.name}/${APP}`), 'it links to the feedback page');
    assert(text.includes('--aimeat-mark-feedback-w'), 'it declares its room on the row');
    const pageRes = await fetch(`${BASE}/v1/feedback/${owner.name}/${APP}`);
    assert(pageRes.status === 200 && (await pageRes.text()).includes('<div id="app"'), 'the feedback page serves the app shell');
});

await test('hidden: no mark on the served app, and feedback is still taken', async () => {
    const hidden = await setMode('hidden');
    assert(hidden.status === 200, `mode hidden ${show(hidden)}`);
    const text = await (await fetch(`${BASE}/v1/apps/${owner.name}/${APP}?mode=inline`)).text();
    assert(!text.includes('id="aimeat-feedback"'), 'no mark');
    const r = await read();
    assert(r.body.data.mode === 'hidden' && r.body.data.takes_feedback === true, `read ${show(r)}`);
});

// ── Giving ─────────────────────────────────────────────────────────────────────────────────────────

await test('a visitor who is not signed in cannot give feedback', async () => {
    const s = await json(`/v1/apps/${owner.name}/${APP}/feedback`, { method: 'POST', body: JSON.stringify({ text: 'Anonymous words.' }) });
    assert(s.status === 401, `signed out ${show(s)}`);
    const after = await read(owner.token);
    assert(after.status === 200 && !JSON.stringify(after.body.data).includes('Anonymous words.'), `a refused send is listed: ${show(after)}`);
});

await test('the owner cannot give feedback on their own app', async () => {
    const s = await give(owner.token, 'My own words.');
    expectRefusal(s, 400, 'OWN_APP');
    const after = await read(owner.token);
    assert(after.status === 200 && !JSON.stringify(after.body.data).includes('My own words.'), `a refused send is listed: ${show(after)}`);
});

await test('a bad kind and too short a text are refused before anything is written', async () => {
    expectRefusal(await give(giver.token, 'A fine text here.', 'rant'), 400, 'VALIDATION_ERROR');
    expectRefusal(await give(giver.token, 'no'), 400, 'VALIDATION_ERROR');
});

await test('a signed-in person gives feedback: 201, and it opens a Messages thread to the owner', async () => {
    const s = await give(giver.token, 'The save button does nothing when the list is empty.', 'bug',
        { context: { version: 1, view: '/list', lang: 'fi', browser: 'Firefox 133, Windows', junk: 'x' } });
    assert(s.status === 201, `send ${show(s)}`);
    first = s.body.data.feedback;
    assert(first.status === 'new' && first.kind === 'bug' && typeof first.conversation_id === 'string', `item ${JSON.stringify(first)}`);
    assert(first.context.view === '/list' && first.context.junk === undefined, 'the context is bounded to its fields');
    const ownerSide = await thread(owner.token, first.conversation_id);
    assert(ownerSide.status === 200, `owner thread ${show(ownerSide)}`);
    const msgs = ownerSide.body.data.messages as any[];
    assert(msgs.some(m => m.kind === 'app-feedback' && String(m.body).includes('The save button does nothing')), 'the owner has the feedback in Messages');
});

// ── Reading ────────────────────────────────────────────────────────────────────────────────────────

await test('the build reads every item; the giver reads their own; a stranger reads none', async () => {
    const o = await read(owner.token);
    assert(o.body.data.inside_the_build === true && o.body.data.items.some((i: any) => i.id === first.id), `owner ${show(o)}`);
    assert(o.body.data.counts.open >= 1, 'counts for the build');
    const b = await read(builder.token);
    assert(b.body.data.inside_the_build === true && b.body.data.items.length >= 1, `builder ${show(b)}`);
    const g = await read(giver.token);
    assert(g.body.data.inside_the_build === false && g.body.data.items.length === 1 && g.body.data.items[0].id === first.id, `giver ${show(g)}`);
    const s = await read(stranger.token);
    assert(s.body.data.items.length === 0 && s.body.data.counts === undefined, `stranger ${show(s)}`);
    const mine = await json(`/v1/apps/${owner.name}/${APP}/feedback?mine=1`, { headers: auth(owner.token) });
    assert(mine.status === 200 && mine.body.data.items.length === 0, `mine=1 lists only what the caller gave, also inside the build: ${show(mine)}`);
});

await test('the owner\'s overview names the app with its open feedback; a visitor who is not signed in gets none', async () => {
    const r = await json('/v1/apps/feedback', { headers: auth(owner.token) });
    assert(r.status === 200, `overview ${show(r)}`);
    const row = (r.body.data.apps as any[]).find(a => a.filename === APP);
    assert(!!row && row.counts.open >= 1 && row.items.some((i: any) => i.id === first.id), `row ${JSON.stringify(row)}`);
    const anon = await json('/v1/apps/feedback');
    assert(anon.status === 401, `signed out ${show(anon)}`);
    const s = await json('/v1/apps/feedback', { headers: auth(stranger.token) });
    assert(!(s.body.data.apps as any[]).some(a => a.filename === APP), 'another person\'s overview does not list this app');
});

// ── Handling ───────────────────────────────────────────────────────────────────────────────────────

await test('the giver and a stranger cannot handle an item', async () => {
    for (const who of [giver, stranger]) {
        const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}`, { method: 'PATCH', headers: auth(who.token), body: JSON.stringify({ status: 'read' }) });
        assert(r.status === 403, `${who.name} handles: ${show(r)}`);
        expectRefusal(r, 403, 'FORBIDDEN');
    }
});

await test('the owner marks it read with an answer, and the giver hears it in the same thread', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ status: 'read', reply: 'Thanks, I see it too.' }) });
    assert(r.status === 200 && r.body.data.feedback.status === 'read' && r.body.data.feedback.reply === 'Thanks, I see it too.', `patch ${show(r)}`);
    const g = await thread(giver.token, first.conversation_id);
    const msgs = g.body.data.messages as any[];
    assert(msgs.some(m => m.kind === 'app-feedback-status' && String(m.body).includes('Thanks, I see it too.')), 'the giver got the status line with the answer');
});

await test('the giver cannot raise an item; a builder raises it into the roadmap\'s wishes, once', async () => {
    const no = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}/roadmap`, { method: 'POST', headers: auth(giver.token), body: '{}' });
    assert(no.status === 403, `the giver raises: ${show(no)}`);
    expectRefusal(no, 403, 'FORBIDDEN');
    const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}/roadmap`, { method: 'POST', headers: auth(builder.token), body: JSON.stringify({ what: 'Saving works on an empty list.' }) });
    assert(r.status === 200 && typeof r.body.data.roadmap_entry_id === 'string', `raise ${show(r)}`);
    const road = await json(`/v1/apps/${owner.name}/${APP}/roadmap`, { headers: auth(owner.token) });
    assert((road.body.data.roadmap.entries as any[]).some(e => e.id === r.body.data.roadmap_entry_id && e.state === 'wanted'), 'the wish is on the roadmap');
    const again = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}/roadmap`, { method: 'POST', headers: auth(builder.token), body: '{}' });
    expectRefusal(again, 409, 'ALREADY_RAISED');
});

await test('fixed in the next version: pending until the publish, which stamps the version, takes the wish off and tells the giver', async () => {
    const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${first.id}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ status: 'fixed', version: 'next' }) });
    assert(r.status === 200 && r.body.data.feedback.fix_pending === true && r.body.data.feedback.open === true, `pending ${show(r)}`);
    const pub = await publish(owner.token, APP, 'v2', { roadmap: 'Saving works on an empty list.' });
    assert(pub.status === 201, `publish ${show(pub)}`);
    const after = await read(owner.token);
    const item = (after.body.data.items as any[]).find(i => i.id === first.id);
    assert(item && item.status === 'fixed' && item.fixed_version === 2 && !item.fix_pending, `stamped ${JSON.stringify(item)}`);
    const road = await json(`/v1/apps/${owner.name}/${APP}/roadmap`, { headers: auth(owner.token) });
    assert(!(road.body.data.roadmap.entries as any[]).some(e => e.id === item.roadmap_entry_id), 'the wish came off the list');
    const g = await thread(giver.token, first.conversation_id);
    const lines = (g.body.data.messages as any[]).filter(m => m.kind === 'app-feedback-status');
    assert(lines.length >= 4, `read, raised, fixed next and published reached the giver: ${lines.length}`);
});

await test('a version that was never published is refused for fixed', async () => {
    const s = await give(giver.token, 'The title is cut on a phone.');
    assert(s.status === 201, `send ${show(s)}`);
    const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${s.body.data.feedback.id}`, { method: 'PATCH', headers: auth(owner.token), body: JSON.stringify({ status: 'fixed', version: 99 }) });
    expectRefusal(r, 400, 'INVALID_INPUT');
});

// ── Withdrawing and the caps ───────────────────────────────────────────────────────────────────────

await test('a stranger cannot withdraw somebody\'s item; the giver can', async () => {
    const s = await give(giver.token, 'Please add a dark theme.', 'wish');
    const id = s.body.data.feedback.id;
    const no = await json(`/v1/apps/${owner.name}/${APP}/feedback/${id}`, { method: 'DELETE', headers: auth(stranger.token) });
    assert(no.status === 403, `a stranger withdraws: ${show(no)}`);
    expectRefusal(no, 403, 'FORBIDDEN');
    const yes = await json(`/v1/apps/${owner.name}/${APP}/feedback/${id}`, { method: 'DELETE', headers: auth(giver.token) });
    assert(yes.status === 200, `giver ${show(yes)}`);
    const g = await read(giver.token);
    assert(!(g.body.data.items as any[]).some(i => i.id === id), 'gone from the record');
});

await test('one account holds at most ten open items on one app; another account still can give', async () => {
    const before = (await read(giver.token)).body.data.items.filter((i: any) => i.open).length;
    for (let n = before; n < 10; n++) {
        const s = await give(giver.token, `Open item number ${n}.`);
        assert(s.status === 201, `item ${n}: ${show(s)}`);
    }
    expectRefusal(await give(giver.token, 'One too many.'), 409, 'FEEDBACK_LIMIT_REACHED');
    const other = await give(stranger.token, 'A stranger still has room.', 'question');
    assert(other.status === 201, `stranger ${show(other)}`);
});

// ── The agent path ─────────────────────────────────────────────────────────────────────────────────

await test('node MCP: the giver\'s agent sends feedback, the owner\'s agent lists, raises and handles it', async () => {
    const gAgent = await makeAgent(BASE, stranger, ['social:write']);
    const oAgent = await makeAgent(BASE, owner, ['app:write']);
    const g = await openSession(BASE, gAgent.token, 'fb-sender');
    const o = await openSession(BASE, oAgent.token, 'fb-reader');
    const sent = await callTool(g, 'aimeat_app_feedback_send', { app: `${owner.name}/feedback-demo`, kind: 'praise', text: 'Sent by my AI: the list is quick.' });
    assert(!sent.isError, `send ${sent.text.slice(0, 300)}`);
    const item = sent.data.feedback;
    assert(typeof item.via_agent === 'string' && item.by_account === stranger.name, `in the person's name, through the agent: ${JSON.stringify(item)}`);
    const listed = await callTool(o, 'aimeat_app_feedback_list', {});
    assert(!listed.isError, `list ${listed.text.slice(0, 300)}`);
    const row = (listed.data.apps as any[]).find(a => a.filename === APP);
    assert(row && row.items.some((i: any) => i.id === item.id), 'the owner\'s agent sees it');
    const raised = await callTool(o, 'aimeat_app_feedback_to_roadmap', { app: 'feedback-demo', id: item.id });
    assert(!raised.isError && typeof raised.data.roadmap_entry_id === 'string', `the agent raises it: ${raised.text.slice(0, 300)}`);
    const handled = await callTool(o, 'aimeat_app_feedback_update', { app: 'feedback-demo', id: item.id, status: 'declined', reply: 'Kind words, nothing to do.' });
    assert(!handled.isError && handled.data.feedback.status === 'declined', `handle ${handled.text.slice(0, 300)}`);
    // The giver reads the reply line in their thread (Rule 2b, stub scan round 2 B19).
    const gThread = await thread(stranger.token, item.conversation_id);
    const replyLine = ((gThread.body.data?.messages ?? []) as any[]).find(m => m.kind === 'app-feedback-status' && String(m.body).includes('Kind words, nothing to do.'));
    assert(gThread.status === 200 && !!replyLine, `the giver reads the agent's reply: ${JSON.stringify(gThread.body.data?.messages ?? gThread.body.error).slice(0, 300)}`);
    const refused = await callTool(g, 'aimeat_app_feedback_list', {});
    assert(refused.isError, 'an agent without app:write does not list');
    const declared = await callTool(g, 'aimeat_app_feedback_send', { app: `${owner.name}/feedback-demo`, kind: 'question', text: 'Declared without the permission.', ai_provenance: { level: 'original' } });
    assert(declared.isError && declared.text.includes('SCOPE_DENIED'), `a declaration without provenance:write is refused: ${declared.text.slice(0, 200)}`);
});

await test('a builder\'s agent handles an item: the line goes in the owner\'s name and names no agent of another account', async () => {
    // The stranger gives it: the giver is at the open-items cap by now.
    const s = await give(stranger.token, 'The list scrolls back to the top after a save.');
    assert(s.status === 201, `send ${show(s)}`);
    const bAgent = await makeAgent(BASE, builder, ['app:write']);
    const r = await json(`/v1/apps/${owner.name}/${APP}/feedback/${s.body.data.feedback.id}`, { method: 'PATCH', headers: auth(bAgent.token), body: JSON.stringify({ status: 'working', reply: 'On it.' }) });
    assert(r.status === 200, `the builder's agent handles: ${show(r)}`);
    const g = await thread(stranger.token, s.body.data.feedback.conversation_id);
    const line = (g.body.data.messages as any[]).find(m => m.kind === 'app-feedback-status');
    assert(!!line && String(line.body).includes('On it.'), `the giver got the line: ${JSON.stringify(g.body.data.messages).slice(0, 300)}`);
    assert(!line.sentByAgent && !line.sent_by_agent, `no agent of another account is named on the owner's message: ${JSON.stringify(line).slice(0, 300)}`);
});

await test('CLI dispatch: the handlers reach the real REST endpoints with every parameter', async () => {
    const live = (token: string) => ({
        get: async (path: string) => (await json(path, { headers: auth(token) })).body,
        post: async (path: string, body?: unknown) => (await json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body ?? {}) })).body,
        patch: async (path: string, body?: unknown) => (await json(path, { method: 'PATCH', headers: auth(token), body: JSON.stringify(body ?? {}) })).body,
        delete: async (path: string) => (await json(path, { method: 'DELETE', headers: auth(token) })).body,
    });
    const run = (name: string, token: string, input: Record<string, unknown>) =>
        appFeedbackCliTools.find(t => t.name === name)!.handler({ client: live(token) } as never, input as never) as Promise<any>;
    const sent = await run('aimeat_app_feedback_send', builder.token, { app: `${owner.name}/${APP}`, kind: 'question', text: 'Through the CLI dispatch.', context: { lang: 'en' } });
    assert(sent.data?.feedback?.context?.lang === 'en', `send ${JSON.stringify(sent).slice(0, 300)}`);
    const id = sent.data.feedback.id;
    const upd = await run('aimeat_app_feedback_update', owner.token, { app: APP, id, status: 'fixed', version: '1', reply: 'Answered.' });
    assert(upd.data?.feedback?.fixed_version === 1, `update ${JSON.stringify(upd).slice(0, 300)}`);
    // The reply reaches the giver; the handler run as itself with the CLI's own client (Rule 2b, stub scan round 2 B19).
    const cli = CONNECT_CLI_TOOLS.find((t) => t.name === 'aimeat_app_feedback_update');
    assert(!!cli, 'aimeat_app_feedback_update is in the CLI dispatch table');
    const ownerCliAgent = await makeAgent(BASE, owner, ['app:write']);
    const viaCli = await cli!.handler({ client: new AimeatClient(BASE, ownerCliAgent.token), config: {} as never, agentPath: 'e2e' },
        { app: APP, id, status: 'working', reply: 'Second answer, through the CLI.' }) as any;
    assert(viaCli?.data?.feedback?.status === 'working', `the CLI handler's update: ${JSON.stringify(viaCli).slice(0, 300)}`);
    const bThread = await thread(builder.token, sent.data.feedback.conversation_id);
    const bodies = ((bThread.body.data?.messages ?? []) as any[]).filter(m => m.kind === 'app-feedback-status').map(m => String(m.body));
    assert(bodies.some(b => b.includes('Answered.')) && bodies.some(b => b.includes('Second answer, through the CLI.')),
        `the giver reads both reply lines: ${JSON.stringify(bodies).slice(0, 300)}`);
    const list = await run('aimeat_app_feedback_list', owner.token, { app: APP, status: 'all' });
    assert((list.data?.items as any[]).some(i => i.id === id), 'listed');
    const gone = await run('aimeat_app_feedback_withdraw', owner.token, { app: APP, id });
    assert(gone.data?.removed === id, `withdraw ${JSON.stringify(gone).slice(0, 300)}`);
    // Read-back: the owner's list and the giver's own list no longer hold the item (Rule 2b, 2026-12-14).
    const after = await read(owner.token);
    assert(!(after.body.data.items as any[]).some(i => i.id === id), `the owner still reads the withdrawn item: ${show(after)}`);
    const giverView = await read(builder.token);
    assert(!(giverView.body.data.items as any[]).some(i => i.id === id), 'the giver still reads the withdrawn item');

    // The app references the node MCP takes (`user:alice/club`, `alice@<node>/club`, `alice/club`) reach the
    // same app through the CLI handlers, sent, handled and withdrawn, each read back on the owner's list
    // (security review portion 75, coherence C1).
    const node = String(sent.node ?? '');
    assert(node.length > 0, `the answer names the node: ${JSON.stringify(sent).slice(0, 200)}`);
    for (const ref of [`user:${owner.name}/feedback-demo`, `${owner.name}@${node}/feedback-demo`, `${owner.name}/feedback-demo`]) {
        const given = await run('aimeat_app_feedback_send', builder.token, { app: ref, kind: 'question', text: `Through the CLI as ${ref}.` });
        assert(given.ok === true && typeof given.data?.feedback?.id === 'string', `send as ${ref}: ${JSON.stringify(given).slice(0, 300)}`);
        const refId = given.data.feedback.id as string;
        const handled = await run('aimeat_app_feedback_update', owner.token, { app: 'feedback-demo', id: refId, status: 'declined', reply: `Read, ${ref}.` });
        assert(handled.ok === true, `update by the bare name: ${JSON.stringify(handled).slice(0, 300)}`);
        const seen = ((await read(owner.token)).body.data.items as any[]).find(i => i.id === refId);
        assert(seen?.status === 'declined' && seen?.text === `Through the CLI as ${ref}.`, `the owner reads the item sent as ${ref}: ${JSON.stringify(seen).slice(0, 300)}`);
        const taken = await run('aimeat_app_feedback_withdraw', builder.token, { app: ref, id: refId });
        assert(taken.data?.removed === refId, `withdraw as ${ref}: ${JSON.stringify(taken).slice(0, 300)}`);
        assert(!((await read(owner.token)).body.data.items as any[]).some(i => i.id === refId), `the owner still reads the item withdrawn as ${ref}`);
    }
});

await test('REST: the owner written `user:<name>` reaches the app named without .html, read back on the owner\'s list', async () => {
    const path = `/v1/apps/${encodeURIComponent(`user:${owner.name}`)}/feedback-demo/feedback`;
    const s = await json(path, { method: 'POST', headers: auth(builder.token), body: JSON.stringify({ kind: 'question', text: 'Through REST with the user form.' }) });
    assert(s.status === 201, `send ${show(s)}`);
    const restId = s.body.data.feedback.id as string;
    assert(((await read(owner.token)).body.data.items as any[]).some(i => i.id === restId && i.text === 'Through REST with the user form.'), 'the owner reads the item sent over REST');
    const gone = await json(`${path}/${encodeURIComponent(restId)}`, { method: 'DELETE', headers: auth(builder.token) });
    assert(gone.status === 200, `withdraw ${show(gone)}`);
    assert(!((await read(owner.token)).body.data.items as any[]).some(i => i.id === restId), 'the owner still reads the withdrawn item');
});

await test('node MCP: the giver\'s agent withdraws its own item; another account\'s agent is refused and the item stays', async () => {
    const sAgent = await makeAgent(BASE, stranger, ['social:write']);
    const gAgent = await makeAgent(BASE, giver, ['social:write']);
    const oAgent = await makeAgent(BASE, owner, ['app:write']);
    const s = await openSession(BASE, sAgent.token, 'fb-withdraw');
    const g = await openSession(BASE, gAgent.token, 'fb-withdraw-other');
    const o = await openSession(BASE, oAgent.token, 'fb-withdraw-owner');
    const sent = await callTool(s, 'aimeat_app_feedback_send', { app: `${owner.name}/feedback-demo`, kind: 'wish', text: 'Sent by my AI, to be taken back.' });
    assert(!sent.isError, `send ${sent.text.slice(0, 300)}`);
    const id = sent.data.feedback.id as string;
    const other = await callTool(g, 'aimeat_app_feedback_withdraw', { app: `${owner.name}/feedback-demo`, id });
    assert(other.isError, `another account's agent withdrew the item: ${other.text.slice(0, 200)}`);
    assert((await read(owner.token)).body.data.items.some((i: any) => i.id === id), 'the refused withdraw removed the item');
    const yes = await callTool(s, 'aimeat_app_feedback_withdraw', { app: `${owner.name}/feedback-demo`, id });
    assert(!yes.isError && yes.data.removed === id, `withdraw ${yes.text.slice(0, 300)}`);
    assert(!(await read(owner.token)).body.data.items.some((i: any) => i.id === id), 'the owner still reads the withdrawn item');
    assert(!(await read(stranger.token)).body.data.items.some((i: any) => i.id === id), 'the giver still reads the withdrawn item');
    const listed = await callTool(o, 'aimeat_app_feedback_list', { app: 'feedback-demo', status: 'all' });
    assert(!listed.isError && !JSON.stringify(listed.data).includes(id), `the owner's agent still lists it: ${listed.text.slice(0, 300)}`);
});

await test('a giver who erases their account takes their feedback with them', async () => {
    const leaver = await setupOwner('lv');
    const s = await give(leaver.token, 'Words that leave with me.');
    assert(s.status === 201, `send ${show(s)}`);
    const del = await json(`/v1/owners/${leaver.name}`, { method: 'DELETE', headers: auth(leaver.token), body: '{}' });
    assert(del.status === 200 && del.body?.data?.deleted === true, `erase ${show(del)}`);
    assert((del.body.data.deletion_log as string[]).some(l => l.startsWith('app_feedback_given:')), `deletion log: ${JSON.stringify(del.body.data.deletion_log)}`);
    const o = await read(owner.token);
    assert(!(o.body.data.items as any[]).some(i => i.by_account === leaver.name), 'no item of the erased account is left');
});

await test('off again: a send is refused, and what was given stays readable to the build', async () => {
    const off = await setMode('off');
    assert(off.status === 200, `off ${show(off)}`);
    expectRefusal(await give(stranger.token, 'After it was switched off.'), 403, 'FEEDBACK_OFF');
    const o = await read(owner.token);
    assert(o.body.data.items.length > 0, 'the items stay');
});

finish();
