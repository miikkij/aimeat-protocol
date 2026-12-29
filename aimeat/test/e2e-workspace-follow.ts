/**
 * @file e2e-workspace-follow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for following a workspace document on the server: the follow, the notification a
 *   published change gives, and every end of a follow (/v1/workspace-follows, aimeat_workspace_follow,
 *   aimeat_workspace_follows).
 *
 *   The cast: A created the organism and the workspace; B is a contributor who follows; C is a viewer who
 *   follows and later loses the access; X is not a member. B connects an agent over MCP.
 *
 *   What it holds: a published change tells the follower who made it, with a link and a button that stops;
 *   a draft tells nobody and one's own change does not tell oneself; an own agent's change does; an unread
 *   notification takes no second one within ten minutes; a read one lets the next change through; a stranger
 *   gets the 404 of a missing document and sees nobody's follows; an agent the organism does not admit learns
 *   nothing of them, and neither does an app; a visitor's message on a public form names nobody; the answer of
 *   a workflow step tells the followers; a record written through the memory route follows nothing; a person who
 *   lost the access hears nothing and can still stop; the follows end with the membership and the workspace. What needs the
 *   clock moved is in test/unit/workspace-follow-notices.test.ts.
 *
 *   A silence is proven with a second document: the change that must tell nobody is made first, a change
 *   that must tell is made after it, and when the second has arrived the first is asked for. Changes are
 *   delivered in order, so its absence is an answer and no guess about time.
 * @version-history
 *   v1.0.2 — 2026-12-29 — An agent the organism does not admit stops a follow over MCP, as over REST.
 *   v1.0.1 — 2026-12-29 — The record with the id `constructor` is read back: its words are stored.
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=workspace-follow

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { appTokenByGrant } from './helpers/app-grant.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { assert, BASE, expectRefusal, finish, json, test } from './helpers/harness.js';
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

interface Person { name: string; token: string }
interface Notice { id: string; key?: string; type: string; title: string; body: string; link?: string; read?: boolean; actions?: { id: string; label: string; method?: string; endpoint?: string }[] }

async function setupOwner(label: string): Promise<Person> {
    const name = `wsf${label}${Date.now()}`;
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'WS Follow', password: 'WsFollow12345' }) });
    assert(reg.status === 201, `ghii ${reg.status}`);
    const tok = await ownerSignIn(BASE, name, 'WsFollow12345');
    return { name, token: tok.body.data.token as string };
}
const auth = (p: Person) => ({ Authorization: `Bearer ${p.token}` });

function lastSse(text: string, id: number): any {
    for (const evt of text.split('\n\n')) {
        const data = evt.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('');
        if (!data) continue;
        const msg = JSON.parse(data);
        if (msg.id === id) return msg;
    }
    return {};
}

/** An agent of `owner`, connected over MCP. */
async function connectAgent(owner: Person) {
    const ag = await json('/v1/agents', { method: 'POST', headers: auth(owner), body: JSON.stringify({ name: 'wsfagent', owner: owner.name, capabilities: ['social'], model: 'gpt-4o', scopes: ['memory:read', 'memory:write', 'organism:read', 'organism:write'] }) });
    assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body.error)}`);
    const gaii = ag.body.data.agent.gaii as string;
    const priv = ag.body.data.private_key as string;
    const cl = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'WS Follow', redirect_uris: [] }) });
    const ts = new Date().toISOString();
    const pkce = mcpPkce(BASE);
    const signature = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + NODE_ID + ts), Buffer.from(priv, 'base64'))).toString('base64');
    const authz = await json(`/v1/mcp/authorize?${new URLSearchParams({ response_type: 'code', client_id: cl.body.client_id, gaii, signature, timestamp: ts, ...authorizeParams(pkce) })}`);
    const tk = await json('/v1/mcp/token', { method: 'POST', body: JSON.stringify({ grant_type: 'authorization_code', code: authz.body.code, client_id: cl.body.client_id, client_secret: cl.body.client_secret, ...tokenParams(pkce) }) });
    const token = tk.body.access_token as string;
    let session = '';
    const rpc = async (method: string, params: Record<string, unknown>, id: number) => {
        const res = await fetch(`${BASE}/v1/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...(session ? { 'mcp-session-id': session, 'mcp-protocol-version': '2025-03-26' } : {}) },
            body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        session = res.headers.get('mcp-session-id') ?? session;
        return (res.headers.get('content-type') ?? '').includes('text/event-stream') ? lastSse(await res.text(), id) : await res.json() as any;
    };
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'WS Follow', version: '1.0.0' } }, 1);
    const call = async (name: string, args: Record<string, unknown>) => {
        const r = await rpc('tools/call', { name, arguments: args }, 2);
        const text = (r.result?.content?.[0]?.text ?? '') as string;
        return { isError: r.result?.isError === true, text, data: r.result?.isError ? null : JSON.parse(text) };
    };
    // The token a fleet daemon calls REST with; the MCP token opens the MCP endpoint only.
    const at = new Date().toISOString();
    const proof = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + at), Buffer.from(priv, 'base64'))).toString('base64');
    const rest = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: at, signature: proof }) });
    assert(rest.status === 200, `agent token ${rest.status}: ${JSON.stringify(rest.body.error)}`);
    return { gaii, restToken: rest.body.data.token as string, call };
}

console.log('\n=== AIMEAT Workspace Follow E2E ===\n');

let A!: Person, B!: Person, C!: Person, X!: Person;
let agent!: Awaited<ReturnType<typeof connectAgent>>;
let orgId = '';
let WS = '';

const target = (id: string, space = 'note') => ({ organism_id: orgId, ws: WS, space, instance_id: id });
const query = (id: string, space = 'note') => new URLSearchParams(target(id, space)).toString();
const follow = (p: Person, id: string, space?: string) => json('/v1/workspace-follows', { method: 'POST', headers: auth(p), body: JSON.stringify(target(id, space)) });
const stop = (p: Person, id: string, space?: string) => json(`/v1/workspace-follows?${query(id, space)}`, { method: 'DELETE', headers: auth(p) });
const follows = async (p: Person, q = ''): Promise<any> => (await json(`/v1/workspace-follows${q}`, { headers: auth(p) })).body.data;

async function publish(as: { token: string }, id: string, title: string, namespace = 'shared.notes'): Promise<void> {
    const r = await json(`/v1/organisms/${orgId}/workspace/records/publish`, {
        method: 'POST', headers: { Authorization: `Bearer ${as.token}` },
        body: JSON.stringify({ ws: WS, namespace, records: [{ id, value: { title, markdown: `# ${title}\n\n${Date.now()}` } }] }),
    });
    assert(r.status === 200, `publish ${id} ${r.status}: ${JSON.stringify(r.body.error)}`);
}

const changed = async (p: Person): Promise<Notice[]> => ((await json('/v1/notifications?limit=200', { headers: auth(p) })).body.data?.notifications ?? [])
    .filter((n: Notice) => n.type === 'workspace_follow_changed');
const about = async (p: Person, title: string): Promise<Notice[]> => (await changed(p)).filter(n => n.title.includes(`"${title}"`));

async function arrives(p: Person, title: string): Promise<Notice> {
    for (let i = 0; i < 100; i++) {
        const [n] = await about(p, title);
        if (n) return n;
        await new Promise(r => setTimeout(r, 100));
    }
    throw new Error(`no notification about "${title}" reached ${p.name}`);
}

/** Every change made before this call has been delivered: a change made after them has arrived. */
let marks = 0;
async function delivered(p: Person): Promise<void> {
    const title = `Mark ${++marks}`;
    await publish(A, `mark-${marks}`, title);
    const f = await follow(p, `mark-${marks}`);
    assert(f.status === 201, `follow mark ${f.status}: ${JSON.stringify(f.body.error)}`);
    await publish(p === A ? B : A, `mark-${marks}`, title);
    await arrives(p, title);
}

await test('Setup: the people, an agent, an organism with a document space and a record space', async () => {
    [A, B, C, X] = [await setupOwner('a'), await setupOwner('b'), await setupOwner('c'), await setupOwner('x')];
    agent = await connectAgent(B);
    const o = await json('/v1/organisms', { method: 'POST', headers: auth(A), body: JSON.stringify({ name: 'Follow Org', description: 'x', type: 'project', join_policy: 'open', visibility: 'public' }) });
    assert(o.status === 201, `org ${o.status}`);
    orgId = o.body.data.organism.id;
    const w = await json(`/v1/organisms/${orgId}/workspaces`, {
        method: 'POST', headers: auth(A),
        body: JSON.stringify({ name: 'Handbook', manifest: { objectTypes: [
            { name: 'note', namespace: 'shared.notes', mode: 'document', backing: 'memory', writeRole: 'member', schemaRef: 'schema:note@1' },
            { name: 'task', namespace: 'shared.tasks', mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: 'schema:task@1' },
            ...['threads', 'replies', 'signals'].map(n => ({ name: n, namespace: `chat.${n}`, mode: 'records', backing: 'memory', writeRole: 'member', schemaRef: `schema:${n}@1` })),
        ] } }),
    });
    assert(w.status === 201, `workspace ${w.status}: ${JSON.stringify(w.body.error)}`);
    WS = w.body.data.ws;
    for (const [p, role] of [[B, 'contributor'], [C, 'viewer']] as const) {
        const j = await json(`/v1/organisms/${orgId}/join`, { method: 'POST', headers: auth(p), body: '{}' });
        assert(j.status === 201, `join ${j.status}`);
        const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(A), body: JSON.stringify({ ws: WS, grantee: p.name, role }) });
        assert(g.status === 200, `grant ${g.status}`);
    }
    await publish(A, 'guide', 'Guide');
    await publish(A, 'price', 'Price list');
});

await test('B follows a document: 201, then 200 with already, and the list shows it to B alone', async () => {
    const first = await follow(B, 'guide');
    assert(first.status === 201 && first.body.data.already === false, `first ${first.status}: ${JSON.stringify(first.body)}`);
    assert(first.body.data.follow.title === 'Guide' && first.body.data.follow.document === true, `the follow names the document: ${JSON.stringify(first.body.data.follow)}`);
    const again = await follow(B, 'guide', 'shared.notes');
    assert(again.status === 200 && again.body.data.already === true, `again ${again.status}`);
    const mine = await follows(B);
    assert(mine.total === 1 && mine.follows[0].instance_id === 'guide' && mine.follows[0].readable === true, `B's list: ${JSON.stringify(mine)}`);
    assert((await follows(A)).total === 0, 'A does not see what B follows');
});

await test('A published change tells B who made it, with a link to the document and a button that stops', async () => {
    await publish(A, 'guide', 'Guide');
    const n = await arrives(B, 'Guide');
    assert(n.title === `${A.name} changed "Guide"`, `title: ${n.title}`);
    assert(n.body.includes('Handbook'), `body names the workspace: ${n.body}`);
    assert(!!n.link && n.link.includes('guide') && n.link.includes(WS), `link: ${n.link}`);
    const button = n.actions?.find(a => a.id === 'stop_following');
    assert(button?.method === 'DELETE' && !!button.endpoint?.startsWith('/v1/workspace-follows?'), `button: ${JSON.stringify(n.actions)}`);
});

await test('A second change while the notification is unread adds none', async () => {
    await publish(A, 'guide', 'Guide');
    await delivered(B);
    assert((await about(B, 'Guide')).length === 1, 'one notification about the document');
});

await test('B\'s agent reads in the bell that something changed, and what it was in the list of follows', async () => {
    const r = await json('/v1/notifications?limit=200', { headers: { Authorization: `Bearer ${agent.restToken}` } });
    assert(r.status === 200, `the agent reads the bell ${r.status}: ${JSON.stringify(r.body.error)}`);
    const rows = r.body.data.notifications.filter((n: Notice) => n.type === 'workspace_follow_changed');
    assert(rows.length > 0, 'the notification is there');
    for (const n of rows) assert(!JSON.stringify(n).includes('Guide') && !JSON.stringify(n).includes(WS), `no title and no address: ${JSON.stringify(n)}`);
    const list = await agent.call('aimeat_workspace_follows', {});
    const guide = list.data.follows.find((x: any) => x.instance_id === 'guide');
    assert(guide?.title === 'Guide' && Number.isFinite(Date.parse(guide.last_notified_at)), `the list names it, with the time: ${list.text}`);
});

await test('An agent the organism does not admit learns nothing of what B follows there', async () => {
    const access = async (agent_access: string) => {
        const r = await json(`/v1/organisms/${orgId}`, { method: 'PUT', headers: auth(A), body: JSON.stringify({ agent_access }) });
        assert(r.status === 200, `agent_access ${agent_access} ${r.status}: ${JSON.stringify(r.body.error)}`);
    };
    const bearer = { Authorization: `Bearer ${agent.restToken}` };
    await access('listed');
    const list = await json('/v1/workspace-follows', { headers: bearer });
    assert(list.status === 200 && list.body.data.follows.length === 0 && list.body.data.total === undefined, `the list: ${JSON.stringify(list.body.data)}`);
    const mcp = await agent.call('aimeat_workspace_follows', {});
    assert(!mcp.text.includes(orgId) && !mcp.text.includes('guide'), `over MCP: ${mcp.text}`);
    expectRefusal(await json('/v1/workspace-follows', { method: 'POST', headers: bearer, body: JSON.stringify(target('price')) }), 404, 'NOT_FOUND');
    const refused = await agent.call('aimeat_workspace_follow', target('price'));
    assert(refused.isError === true && !refused.text.includes('Price list'), `a follow over MCP is refused: ${refused.text}`);
    const s = await json(`/v1/workspace-follows?${query('price')}`, { method: 'DELETE', headers: bearer });
    assert(s.body.data?.was_following === undefined, `a stop does not say what was followed: ${JSON.stringify(s.body)}`);
    // The same stop over MCP: it ends B's follow, and answers as for an organism nobody has.
    assert((await follow(B, 'price')).status === 201, 'B follows the price list');
    // A space after an id is ignored, as on REST.
    const stopped = await agent.call('aimeat_workspace_follow', { ...target('price '), organism_id: `${orgId} `, follow: false });
    assert(!stopped.isError && stopped.data.following === false, `a stop over MCP: ${stopped.text}`);
    assert(!(await follows(B)).follows.some((x: any) => x.instance_id === 'price'), 'the follow is gone');
    const nowhere = await agent.call('aimeat_workspace_follow', { ...target('price'), organism_id: 'org-none', follow: false });
    assert(stopped.text === nowhere.text, `one answer for both: ${stopped.text} and ${nowhere.text}`);
    assert((await follows(B)).follows.some((x: any) => x.instance_id === 'guide' && x.readable), 'B sees it as before');
    await access('all');
    const back = await json('/v1/workspace-follows', { headers: bearer });
    assert(back.body.data.follows.some((x: any) => x.instance_id === 'guide'), 'admitted again, the agent sees it');
});

await test('After B has read it, the next change tells at once', async () => {
    const [n] = await about(B, 'Guide');
    const read = await json('/v1/notifications/read', { method: 'POST', headers: auth(B), body: JSON.stringify({ ids: [n!.id] }) });
    assert(read.status === 200, `read ${read.status}: ${JSON.stringify(read.body.error)}`);
    await publish(A, 'guide', 'Guide');
    await delivered(B);
    const unread = (await about(B, 'Guide')).filter(m => !m.read);
    assert(unread.length === 1 && unread[0]!.id !== n!.id, `a new unread one: ${JSON.stringify(unread)}`);
});

await test('A draft and B\'s own change tell B nothing', async () => {
    assert((await follow(B, 'price')).status === 201, 'B follows the price list');
    const d = await json(`/v1/organisms/${orgId}/workspace/drafts`, { method: 'POST', headers: auth(A), body: JSON.stringify({ ws: WS, space: 'note', id: 'price', value: { title: 'Price list', markdown: 'draft' } }) });
    assert(d.status === 200, `draft ${d.status}: ${JSON.stringify(d.body.error)}`);
    await delivered(B);
    assert((await about(B, 'Price list')).length === 0, 'a draft gives none');
    await publish(B, 'price', 'Price list');
    await delivered(B);
    assert((await about(B, 'Price list')).length === 0, 'B\'s own change gives none');
});

await test('B\'s own agent changes it over MCP: B hears, and the agent is named', async () => {
    const w = await agent.call('aimeat_workspace_write', { organism_id: orgId, ws: WS, space: 'note', id: 'price', value: { title: 'Price list', markdown: 'by the agent' } });
    assert(!w.isError, `write: ${w.text}`);
    const p = await agent.call('aimeat_workspace_publish', { organism_id: orgId, ws: WS, namespace: 'note', id: 'price' });
    assert(!p.isError, `publish: ${p.text}`);
    const n = await arrives(B, 'Price list');
    assert(n.title.startsWith(`wsfagent (${B.name})`), `title: ${n.title}`);
});

await test('The agent follows for B over MCP, lists B\'s follows and stops one', async () => {
    await publish(A, 'plan', 'Plan', 'shared.tasks');
    const f = await agent.call('aimeat_workspace_follow', target('plan', 'task'));
    assert(!f.isError && f.data.following === true && f.data.follow.document === false, `follow: ${f.text}`);
    const mine = await follows(B, `?organism_id=${orgId}&ws=${WS}`);
    assert(mine.follows.some((x: any) => x.instance_id === 'plan'), 'the follow is B\'s own');
    await publish(A, 'plan', 'Plan', 'shared.tasks');
    await arrives(B, 'Plan');
    const list = await agent.call('aimeat_workspace_follows', { limit: 2 });
    const total = (await follows(B)).total;
    assert(!list.isError && list.data.follows.length === 2 && total > 2 && !!list.data.next_cursor, `first page of ${total}: ${list.text}`);
    const seen = new Set<string>(list.data.follows.map((x: any) => x.instance_id));
    let cursor = list.data.next_cursor as string | undefined;
    while (cursor) {
        const next = await agent.call('aimeat_workspace_follows', { limit: 2, cursor });
        assert(!next.isError, `next page: ${next.text}`);
        for (const x of next.data.follows) { assert(!seen.has(x.instance_id), `${x.instance_id} came twice`); seen.add(x.instance_id); }
        cursor = next.data.next_cursor;
    }
    assert(seen.size === total, `every follow is in one page: ${seen.size} of ${total}`);
    const s = await agent.call('aimeat_workspace_follow', { ...target('plan', 'task'), follow: false });
    assert(!s.isError && s.data.following === false && s.data.was_following === true, `stop: ${s.text}`);
    assert(!(await follows(B)).follows.some((x: any) => x.instance_id === 'plan'), 'the follow is gone');
});

await test('The CLI handlers follow, list and stop on the node', async () => {
    const run = (name: string, input: Record<string, unknown>) => CONNECT_CLI_TOOLS.find(t => t.name === name)!
        .handler({ client: new AimeatClient(BASE, agent.restToken), config: {} as never, agentPath: 'e2e' }, input as never) as Promise<any>;
    const listed = async () => (await run('aimeat_workspace_follows', { organism_id: orgId, ws: WS, limit: 150 })).data.follows.some((x: any) => x.instance_id === 'plan');
    const f = await run('aimeat_workspace_follow', target('plan', 'task'));
    assert(f.ok === true && f.data.already === false && await listed(), `follow: ${JSON.stringify(f)}`);
    const s = await run('aimeat_workspace_follow', { ...target('plan', 'task'), follow: false });
    assert(s.ok === true && s.data.was_following === true && !await listed(), `stop: ${JSON.stringify(s)}`);
});

await test('A stranger gets one 404 for a document that exists, one that does not and an organism that does not', async () => {
    for (const body of [target('guide'), target('nothing'), { ...target('guide'), organism_id: 'org-none' }]) {
        const r = await json('/v1/workspace-follows', { method: 'POST', headers: auth(X), body: JSON.stringify(body) });
        expectRefusal(r, 404, 'NOT_FOUND');
        assert(!JSON.stringify(r.body).includes('Guide'), 'no title in the refusal');
    }
    assert((await follows(X)).total === 0, 'nothing is stored');
});

await test('A request that names no document, a repeated name or a bad cursor is a 400', async () => {
    expectRefusal(await json('/v1/workspace-follows', { method: 'POST', headers: auth(B), body: JSON.stringify({ organism_id: orgId, ws: WS }) }), 400, 'VALIDATION_ERROR');
    expectRefusal(await json('/v1/workspace-follows', { method: 'POST', headers: auth(B), body: JSON.stringify(target('  ')) }), 400, 'VALIDATION_ERROR');
    expectRefusal(await json('/v1/workspace-follows?cursor=zz', { headers: auth(B) }), 400, 'INVALID_INPUT');
    expectRefusal(await json(`/v1/workspace-follows?${query('guide')}&space=task`, { method: 'DELETE', headers: auth(B) }), 400);
    const anon = await json('/v1/workspace-follows');
    assert(anon.status === 401, `without a sign-in ${anon.status}`);
});

await test('A record of that name written through the memory route follows nothing and removes nothing', async () => {
    const key = `workspace-follow.organism.${orgId}.w.${WS}.items`;
    const write = (p: Person, k: string, value: unknown) => json('/v1/memory', { method: 'POST', headers: auth(p), body: JSON.stringify({ key: k, visibility: 'private', value }) });
    const planted = { items: { 'shared.notes.guide': { space: 'note', namespace: 'shared.notes', id: 'guide', document: true, followed_at: new Date().toISOString(), last_notice: { key: 'my.own.record', at: '2026-01-01T00:00:00.000Z' } } } };
    for (const p of [X, B]) {
        assert((await write(p, 'my.own.record', { kept: true })).status === 201, 'a record of their own');
        assert((await write(p, key, planted)).status === 201, 'the planted record');
    }
    const before = (await follows(B)).total;
    await publish(A, 'guide', 'Guide');
    await delivered(B);
    assert((await changed(X)).length === 0 && (await follows(X)).total === 0, 'X follows nothing');
    assert((await follows(B)).total === before + 1, 'B follows what B followed, and the mark');
    for (const p of [X, B]) assert((await json('/v1/memory/my.own.record', { headers: auth(p) })).status === 200, 'the record it names is still there');
});

await test('A record nobody follows, named as every object\'s constructor, tells B nothing', async () => {
    const w = await json('/v1/memory', { method: 'POST', headers: auth(A), body: JSON.stringify({ key: `organism.${orgId}.w.${WS}.constructor.latest`, value: { title: 'Read this' }, visibility: 'workspace' }) });
    await publish(A, 'constructor', 'Read this');
    // Read back: a publish under this id once answered 200 on PostgreSQL and stored no words.
    const stored = await json(`/v1/memory/${encodeURIComponent(`organism.${orgId}.w.${WS}.shared.notes.constructor.latest`)}`, { headers: auth(A) });
    assert(stored.body.data?.value?.title === 'Read this', `the published words are stored: ${stored.status} ${JSON.stringify(stored.body.data?.value ?? stored.body.error)}`);
    await delivered(B);
    assert(!(await changed(B)).some(n => n.title.includes('Read this')), `nothing about it (the bare write answered ${w.status})`);
});

/** The notifications about one item, by its address: for an item whose title is made from its id. */
const aboutLinked = async (p: Person, part: string): Promise<Notice[]> => (await changed(p)).filter(n => JSON.stringify(n.actions).includes(part));

await test('A visitor\'s message on a public form names nobody, and the form\'s owner hears of it too', async () => {
    const d = await json('/v1/intake/forms', { method: 'POST', headers: auth(A), body: JSON.stringify({
        organism_id: orgId, ws: WS, namespace: 'chat.threads', form_id: 'chat', title: 'Ask us',
        thread: { reply_namespace: 'chat.replies', signal_namespace: 'chat.signals', max_turns: 5, max_chars: 200, max_agent_turns_per_day: 6 },
    }) });
    assert(d.status === 200, `form${d.status}: ${JSON.stringify(d.body.error)}`);
    const say = (body: object) => json(`/v1/intake/${orgId}/${WS}/chat/thread`, { method: 'POST', body: JSON.stringify(body) });
    const first = await say({ text: 'hello' });
    assert(first.status === 200, `first message ${first.status}: ${JSON.stringify(first.body.error)}`);
    const index = await json(`/v1/organisms/${orgId}/workspace/index?ws=${WS}`, { headers: auth(A) });
    const id = index.body.data.index.threads[0].id as string;
    await delivered(B); // the first message was written before anybody followed it
    // Both records a message writes: the conversation, and the signal that wakes the agent.
    for (const space of ['threads', 'signals']) for (const p of [A, B]) {
        const f = await follow(p, id, space);
        assert(f.status === 201, `${space} ${f.status}: ${JSON.stringify(f.body.error)}`);
    }
    await new Promise(r => setTimeout(r, 5200)); // the form takes one message in five seconds from one address
    const second = await say({ text: 'and one more thing', token: first.body.data.thread_token });
    assert(second.status === 200 && second.body.data.turn === 2, `second message ${second.status}: ${JSON.stringify(second.body)}`);
    await delivered(B);
    for (const p of [A, B]) {
        const heard = await aboutLinked(p, id);
        assert(heard.length === 2, `${p === A ? 'the owner' : 'the member'} hears of both: ${JSON.stringify(heard.map(n => n.title))}`);
        for (const n of heard) assert(!n.title.includes(A.name), `nobody is named: ${n.title}`);
    }
});

await test('The answer of a workflow step that replaces a published page tells its followers', async () => {
    await publish(A, 'answers', 'Answers');
    await delivered(B);
    assert((await follow(B, 'answers')).status === 201, 'B follows');
    const flow = `wsf-flow-${Date.now()}`;
    const saved = await json(`/v1/workflows/${flow}`, { method: 'PUT', headers: auth(A), body: JSON.stringify({
        title: 'Ask', description: 'asks', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
        steps: [{ id: 'ask', description: 'ask', required_to_function: 'none', action: {
            kind: 'human-input', question: { prompt: 'Go on?', options: [{ id: 'yes', label: 'Yes' }] },
            answer_to_key: `organism.${orgId}.w.${WS}.shared.notes.answers.latest`,
        } }],
    }) });
    assert(saved.status === 200, `save ${saved.status}: ${JSON.stringify(saved.body.error)}`);
    const run = await json(`/v1/workflows/${flow}/run`, { method: 'POST', headers: auth(A), body: JSON.stringify({ mode: 'full' }) });
    let answered = await json(`/v1/workflows/${flow}/runs/${run.body.data?.runId}/steps/ask/answer`, { method: 'POST', headers: auth(A), body: JSON.stringify({ picks: ['yes'] }) });
    for (let i = 0; i < 20 && answered.status !== 200; i++) {
        await new Promise(r => setTimeout(r, 100));
        answered = await json(`/v1/workflows/${flow}/runs/${run.body.data?.runId}/steps/ask/answer`, { method: 'POST', headers: auth(A), body: JSON.stringify({ picks: ['yes'] }) });
    }
    assert(answered.status === 200, `answer ${answered.status}: ${JSON.stringify(answered.body.error)}`);
    await delivered(B);
    const heard = await aboutLinked(B, 'instance_id=answers');
    assert(heard.length === 1 && heard[0]!.title.startsWith(`${A.name} changed`), `B hears who changed it: ${JSON.stringify(heard.map(n => n.title))}`);
});

await test('A hosted app of C sees no follow it may not read, as an agent does not', async () => {
    const appToken = await appTokenByGrant(BASE, { owner: C.name, ownerToken: C.token, filename: 'wsf-probe.html', scope: 'organism:read' });
    const bearer = { Authorization: `Bearer ${appToken}` };
    assert((await follow(C, 'guide')).status === 201, 'C follows');
    const open = await json('/v1/workspace-follows', { headers: bearer });
    assert(open.body.data.follows.some((x: any) => x.instance_id === 'guide' && x.title === 'Guide'), `the app sees what it may read: ${JSON.stringify(open.body)}`);
    const access = (what: 'revoke' | 'grant') => json(`/v1/organisms/${orgId}/workspace-access/${what}`, { method: 'POST', headers: auth(A), body: JSON.stringify({ ws: WS, grantee: C.name, ...(what === 'grant' ? { role: 'viewer' } : {}) }) });
    assert((await access('revoke')).status === 200, 'C loses the access');
    const list = await json('/v1/workspace-follows', { headers: bearer });
    assert(list.status === 200 && list.body.data.follows.length === 0 && list.body.data.total === undefined, `the app's list: ${JSON.stringify(list.body.data)}`);
    const s = await json(`/v1/workspace-follows?${query('guide')}`, { method: 'DELETE', headers: bearer });
    assert(s.status === 200 && s.body.data.was_following === undefined, `a stop does not say what was followed: ${JSON.stringify(s.body)}`);
    assert((await follows(C)).total === 0, 'and the follow is stopped');
    assert((await access('grant')).status === 200, 'C has the access again');
});

await test('C follows, loses the access and hears nothing more; stopping still works', async () => {
    assert((await follow(C, 'price')).status === 201, 'C follows');
    const revoke = await json(`/v1/organisms/${orgId}/workspace-access/revoke`, { method: 'POST', headers: auth(A), body: JSON.stringify({ ws: WS, grantee: C.name }) });
    assert(revoke.status === 200, `revoke ${revoke.status}: ${JSON.stringify(revoke.body.error)}`);
    const ws = await json(`/v1/organisms/${orgId}/workspace/records?ws=${WS}&space=note`, { headers: auth(C) });
    assert(ws.status === 404, `C cannot read the workspace now: ${ws.status} ${ws.text.slice(0, 300)}`);
    await publish(A, 'price', 'Price list');
    await delivered(B);
    assert((await changed(C)).length === 0, 'C hears nothing');
    const [mine] = (await follows(C)).follows;
    assert(mine.readable === false && mine.title === undefined, `C's list: ${JSON.stringify(mine)}`);
    const s = await stop(C, 'price');
    assert(s.status === 200 && s.body.data.was_following === true, `stop ${s.status}`);
    assert((await follows(C)).total === 0, 'nothing is left');
});

await test('B stops with the notification\'s own button, and the next change tells nothing', async () => {
    const [n] = await about(B, 'Price list');
    const button = n!.actions!.find(a => a.id === 'stop_following')!;
    const s = await json(button.endpoint!, { method: 'DELETE', headers: auth(B) });
    assert(s.status === 200 && s.body.data.was_following === true, `the button ${s.status}: ${JSON.stringify(s.body)}`);
    const before = (await about(B, 'Price list')).length;
    await json('/v1/notifications/read', { method: 'POST', headers: auth(B), body: JSON.stringify({ ids: [n!.id] }) });
    await publish(A, 'price', 'Price list');
    await delivered(B);
    assert((await about(B, 'Price list')).length === before, 'no new one');
});

await test('The follows end when A removes C from the organism', async () => {
    const g = await json(`/v1/organisms/${orgId}/workspace-access/grant`, { method: 'POST', headers: auth(A), body: JSON.stringify({ ws: WS, grantee: C.name, role: 'viewer' }) });
    assert(g.status === 200, `grant ${g.status}`);
    assert((await follow(C, 'guide')).status === 201, 'C follows again');
    const r = await json(`/v1/organisms/${orgId}/members/${encodeURIComponent(`${C.name}@${NODE_ID}`)}`, { method: 'DELETE', headers: auth(A) });
    assert(r.status === 200, `remove ${r.status}: ${JSON.stringify(r.body.error)}`);
    assert((await follows(C)).total === 0, 'nothing is left of C\'s follows');
});

await test('The follows end when B leaves the organism', async () => {
    assert((await follows(B)).total > 0, 'B follows something');
    const l = await json(`/v1/organisms/${orgId}/leave`, { method: 'POST', headers: auth(B), body: '{}' });
    assert(l.status === 200, `leave ${l.status}: ${JSON.stringify(l.body.error)}`);
    assert((await follows(B)).total === 0, 'nothing is left of B\'s follows');
});

await test('The follows end with the workspace', async () => {
    assert((await follow(A, 'guide')).status === 201, 'A follows');
    const d = await json(`/v1/organisms/${orgId}/workspace?ws=${WS}`, { method: 'DELETE', headers: auth(A) });
    assert(d.status === 200, `delete ${d.status}: ${JSON.stringify(d.body.error)}`);
    assert((await follows(A)).total === 0, 'nothing is left of A\'s follows');
});

finish();
