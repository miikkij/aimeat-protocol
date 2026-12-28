/**
 * @file test/e2e-home-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person connects the account on their home computer to their account at the AIMEAT on the
 *   internet the computer joined. TWO REAL NODES in processes of their own: O is the AIMEAT on the
 *   internet, where alice has an ordinary account, and H is her home computer, whose operator she is.
 *
 *   WHAT IT ASSERTS:
 *     - Before the permission nothing runs on O. Only alice, signed in, gives it: nobody signed in, her
 *       own agent, carol, a changed request and a request for another AIMEAT are refused.
 *     - With it, her own calls from H read her shared place, write a document she reads on O, and read a
 *       note of hers, one at a time; discover at home finds what is on O. The writing is an agent's.
 *     - Messages are refused while she has them off, and only she turns them on; a message from H reaches carol from alice.
 *     - Each right she turns off is refused at the next call. Tools that are under no right are refused
 *       with every right on: a contract, leaving a shared place.
 *     - Another person on H, and an agent at home without the permission at home, get nothing.
 *     - The operator's setting stops it and starts it again.
 *     - It ends from H, from O by her agent over MCP, with the computer, and with the erasure of the
 *       account at home. After each end the next call is refused.
 *     - An AI does the same: over MCP and the CLI at home.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-home-account
 * @version-history
 *   2026-12-28 — 14b: a password change and signing out everywhere end the permission too.
 *   v1.0.0 — 2026-12-24 — Initial (a home account connected to the person's account on the internet).
 */
import { CONNECT_CLI_TOOLS } from '../src/cli/connect/tool-call.js';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { ownerToken, registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const O_ID = `aimeat-online-${stamp}`;
const H_ID = `aimeat-home-${stamp}`;
const NOTE = 'notes/summer-plan';
const NOTE_TEXT = `Swim in the lake ${stamp}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

let O!: NodeProcess;
let H!: NodeProcess;
let alice!: RegisteredOwner;
let carol!: RegisteredOwner;
let orgId = '';
let ws = '';

async function until<T>(what: string, read: () => Promise<T | null | undefined | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await read();
    if (v) return v;
    await new Promise(r => { setTimeout(r, 200); });
  }
  throw new Error(`waited ${ms} ms for: ${what}`);
}

const link = async () => (await H.json('/v1/home-link', { headers: auth(H.operator.token) })).body?.data?.link;
const accountLink = async () => (await link())?.account_link;
const computer = async () => (await O.json('/v1/home-computers', { headers: auth(alice.token) })).body?.data?.computers?.[0];
const ALL = { write: true, notes: true, messages: true };
const connect = () => H.json('/v1/home-link/account', { method: 'POST', headers: auth(H.operator.token), body: '{}' });
const requestOf = (url: string) => new URL(url).searchParams.get('r')!;
const allow = (token: string | null, request: string, rights: unknown = ALL) =>
  O.json('/v1/home-computers/account', { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify({ request, rights }) });
const setRights = (token: string, id: string, rights: Record<string, boolean>) =>
  O.json(`/v1/home-computers/${id}/account`, { method: 'PATCH', headers: auth(token), body: JSON.stringify({ rights }) });
/** One tool call from H to O, as the principal of `token` at home. */
const call = (tool: string, input: Record<string, unknown>, token = H.operator.token) =>
  H.json('/v1/federation/forward', { method: 'POST', headers: auth(token), body: JSON.stringify({ node: O_ID, tool, input }) });
const setConfig = async (key: string, value: unknown) => {
  const r = await O.json('/v1/admin/config', { method: 'PUT', headers: auth(O.operator.token), body: JSON.stringify({ changes: [{ path: key, value }] }) });
  assert(r.status === 200 && !r.body.data.errors?.length, `config ${key}: ${show(r)}`);
};

async function joinComputer(): Promise<void> {
  const asked = await H.json('/v1/home-link', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ url: O.baseUrl, name: 'Alice\'s laptop' }) });
  assert(asked.status === 201, `join: ${show(asked)}`);
  const ok = await O.json('/v1/home-computers', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ request: requestOf(asked.body.data.link.approve_url) }) });
  assert(ok.status === 201, `allow the computer: ${show(ok)}`);
  await until('H is connected', async () => (await link())?.connected === true);
  await until('O shows it connected', async () => (await computer())?.connected === true);
}

async function connectAccount(rights = ALL): Promise<void> {
  const asked = await connect();
  assert(asked.status === 201 && asked.body.data.account.state === 'waiting', `connect: ${show(asked)}`);
  const ok = await allow(alice.token, requestOf(asked.body.data.account.approve_url), rights);
  assert(ok.status === 201, `allow the account: ${show(ok)}`);
  await until('H knows it is connected', async () => (await accountLink())?.state === 'linked');
}

console.log('\n=== The account on a home computer uses the person\'s account on the internet: two real nodes ===\n');

try {
  await test('1. alice has a shared place, a document, a note and a joined home computer on O', async () => {
    [O, H] = await Promise.all([
      startNodeProcess({ port: suitePort(30800, RUNNER_BASE), nodeId: O_ID, operatorName: `haoop${stamp}` }),
      startNodeProcess({ port: suitePort(30200, RUNNER_BASE), nodeId: H_ID, operatorName: `hahome${stamp}` }),
    ]);
    alice = await registerOwner(O.baseUrl, `alice${stamp}`);
    carol = await registerOwner(O.baseUrl, `carol${stamp}`);
    const own = await makeAgent(O.baseUrl, alice, ['*'], 'own');
    const os = await openSession(O.baseUrl, own.token, 'e2e-ha-o');
    const org = await O.json('/v1/organisms', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: `Garden ${stamp}`, description: 'The garden club', join_policy: 'invite', visibility: 'private' }) });
    assert(org.status === 201, `organism: ${show(org)}`);
    orgId = org.body.data.organism?.id ?? org.body.data.id;
    const made = await callTool(os, 'aimeat_workspace_create', { organism_id: orgId, name: 'Plans', manifest: { objectTypes: [{ name: 'notes', namespace: 'shared.notes', mode: 'document', writeRole: 'member' }] } });
    assert(!made.isError, `workspace: ${made.text.slice(0, 300)}`);
    ws = made.data.ws;
    const doc = await callTool(os, 'aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'plan', value: { title: 'Plan', markdown: `Plant beans ${stamp}` } });
    assert(!doc.isError, `document: ${doc.text.slice(0, 300)}`);
    const note = await O.json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: NOTE, value: { text: NOTE_TEXT }, visibility: 'private' }) });
    assert(note.status === 201, `note: ${show(note)}`);
    await joinComputer();
  });

  await test('2. A joined computer alone uses nothing of her account', async () => {
    assert((await accountLink())?.state === 'none', 'no account is connected');
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    expectRefusal(await call('aimeat_memory_read', { key: NOTE }), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    assert((await computer()).account === null, 'O says no account may use hers');
  });

  let request = '';
  await test('3. Only the administrator of H asks, and only alice, signed in, allows', async () => {
    const guest = await registerOwner(H.baseUrl, `guest${stamp}`);
    const asks = await H.json('/v1/home-link/account', { method: 'POST', headers: auth(guest.token), body: '{}' });
    expectRefusal(asks, 403);
    const ends = await H.json('/v1/home-link/account', { method: 'DELETE', headers: auth(guest.token) });
    expectRefusal(ends, 403);
    const asked = await connect();
    assert(asked.status === 201 && asked.body.data.account.state === 'waiting', `connect: ${show(asked)}`);
    const url = asked.body.data.account.approve_url as string;
    assert(url.startsWith(`${O.baseUrl}/v1/home-computers/account?r=`), `approve_url: ${url}`);
    const page = await fetch(url);
    assert(page.status === 200 && (page.headers.get('content-type') ?? '').includes('text/html'), `the page: ${page.status}`);
    request = requestOf(url);
    expectRefusal(await allow(null, request), 401);
    const agent = await makeAgent(O.baseUrl, alice, ['*'], 'eager');
    expectRefusal(await allow(agent.token, request), 403);
    expectRefusal(await allow(carol.token, request), 404, 'NOT_YOUR_HOME_COMPUTER');
    const parts = JSON.parse(Buffer.from(request, 'base64url').toString('utf8')) as string[];
    const changed = (i: number, v: string) => Buffer.from(JSON.stringify(parts.map((p, n) => (n === i ? v : p)))).toString('base64url');
    expectRefusal(await allow(alice.token, changed(2, `guest${stamp}@${H_ID}`)), 400, 'ACCOUNT_REQUEST_INVALID');
    expectRefusal(await allow(alice.token, changed(0, 'aimeat-elsewhere')), 400, 'ACCOUNT_REQUEST_ELSEWHERE');
    expectRefusal(await allow(alice.token, request, { write: true }), 400);
    assert((await computer()).account === null, 'nothing was allowed');
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
  });

  await test('4. alice allows it: both ends say so, and she is told', async () => {
    const ok = await allow(alice.token, request);
    assert(ok.status === 201, `allow: ${show(ok)}`);
    const a = await until('H knows', async () => { const x = await accountLink(); return x?.state === 'linked' && x; });
    assert(a.account === alice.ghii && a.rights.write && a.rights.notes && a.rights.messages && !a.approve_url, `at home: ${JSON.stringify(a)}`);
    const c = await computer();
    assert(c.account.ghii === `${H.operator.name}@${H_ID}` && c.account.rights.messages === true && c.account.ends_at, `on O: ${JSON.stringify(c)}`);
    const told = await O.json('/v1/notifications', { headers: auth(alice.token) });
    assert(JSON.stringify(told.body).includes('home_account_connected'), `alice is told: ${show(told)}`);
  });

  await test('5. Her calls from home read her shared place and write in it, as an agent of hers', async () => {
    const list = await call('aimeat_organism_list', {});
    assert(list.status === 200 && JSON.stringify(list.body.data.result).includes(orgId), `organisms: ${show(list)}`);
    const read = await call('aimeat_workspace_read', { organism_id: orgId, ws, ids: ['plan'] });
    assert(JSON.stringify(read.body).includes(`Plant beans ${stamp}`), `the document: ${show(read)}`);
    const wrote = await call('aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'from-home', value: { title: 'From home', markdown: `Water at six ${stamp}` } });
    assert(wrote.status === 200, `write: ${show(wrote)}`);
    const own = await makeAgent(O.baseUrl, alice, ['*'], 'reader');
    const back = await callTool(await openSession(O.baseUrl, own.token, 'e2e-ha-r'), 'aimeat_workspace_read', { organism_id: orgId, ws, ids: ['from-home'] });
    assert(back.text.includes(`Water at six ${stamp}`), `alice's agent reads it on O: ${back.text.slice(0, 400)}`);
    const agents = await O.json('/v1/agents?limit=100', { headers: auth(alice.token) });
    assert(JSON.stringify(agents.body).includes('Alice\'s laptop'), `the agent names the computer: ${show(agents)}`);
    const used = await until('the last use is written', async () => (await computer()).account.used_at);
    assert(Date.parse(used) > 0, `used_at: ${used}`);
  });

  await test('6. A note is read one at a time, and discover at home finds what is on O', async () => {
    const note = await call('aimeat_memory_read', { key: NOTE });
    assert(note.status === 200 && JSON.stringify(note.body.data.result).includes(NOTE_TEXT), `the note: ${show(note)}`);
    const list = await call('aimeat_memory_list', { prefix: 'notes/', limit: 10 });
    assert(JSON.stringify(list.body).includes(NOTE), `the list: ${show(list)}`);
    const found = await H.json('/v1/federation/forward', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ tool: 'aimeat_discover', input: { q: 'Garden', scope: 'shared' } }) });
    const other = found.body?.data?.other_servers;
    assert(other?.servers?.some((s: any) => s.node === O_ID) && other.unreached.length === 0, `discover asks O: ${show(found)}`);
    const none = await H.json(`/v1/memory/${encodeURIComponent(NOTE)}`, { headers: auth(H.operator.token) });
    assert(none.status === 404, `no copy at home: ${show(none)}`);
  });

  await test('7. Messages are refused while alice has them off; on again, one from home reaches carol from alice', async () => {
    const c = await computer();
    const off = await setRights(alice.token, c.id, { ...ALL, messages: false });
    assert(off.status === 200, `off: ${show(off)}`);
    expectRefusal(await call('aimeat_dm_inbox_as_owner', {}), 403, 'HOME_ACCOUNT_RIGHT_OFF');
    expectRefusal(await call('aimeat_dm_send_as_owner', { to: carol.ghii, body: 'x' }), 403, 'HOME_ACCOUNT_RIGHT_OFF');
    const agent = await makeAgent(O.baseUrl, alice, ['*'], 'pusher');
    const byAgent = await setRights(agent.token, c.id, { write: true, notes: true, messages: true });
    expectRefusal(byAgent, 403);
    expectRefusal(await setRights(carol.token, c.id, { write: true, notes: true, messages: true }), 404, 'NOT_FOUND');
    assert((await computer()).account.rights.messages === false, 'nobody else turned it on');
    const on = await setRights(alice.token, c.id, { write: true, notes: true, messages: true });
    assert(on.status === 200 && on.body.data.account.rights.messages === true, `on: ${show(on)}`);
    const text = `Come and see the beans ${stamp}`;
    const sent = await call('aimeat_dm_send_as_owner', { to: carol.ghii, body: text });
    assert(sent.status === 200, `send: ${show(sent)}`);
    await O.json(`/v1/messages/requests/${encodeURIComponent(alice.ghii)}/accept`, { method: 'POST', headers: auth(carol.token) });
    const inbox = await O.json('/v1/messages/inbox?limit=20', { headers: auth(carol.token) });
    const got = (inbox.body?.data?.messages ?? []).find((m: any) => m.body === text);
    assert(got && JSON.stringify(got).includes(alice.ghii), `carol reads it from alice: ${show(inbox)}`);
    await until('H hears the change', async () => (await accountLink())?.rights?.messages === true);
  });

  await test('8. A right she turns off is refused at the next call, and search leaves her notes out', async () => {
    const c = await computer();
    const off = await setRights(alice.token, c.id, { write: false, notes: false, messages: false });
    assert(off.status === 200, `off: ${show(off)}`);
    expectRefusal(await call('aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'late', value: { title: 'x', markdown: `Late ${stamp}` } }), 403, 'HOME_ACCOUNT_RIGHT_OFF');
    expectRefusal(await call('aimeat_memory_read', { key: NOTE }), 403, 'HOME_ACCOUNT_RIGHT_OFF');
    expectRefusal(await call('aimeat_dm_inbox_as_owner', {}), 403, 'HOME_ACCOUNT_RIGHT_OFF');
    const open = await O.json('/v1/memory', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ key: 'notes/agents-see', value: { text: `zebrafish ${stamp}` }, visibility: 'owner' }) });
    assert(open.status < 300, `an owner-visible note: ${show(open)}`);
    const search = await call('aimeat_discover', { q: 'zebrafish', scope: 'own' });
    assert(search.status === 200 && !JSON.stringify(search.body.data.result?.entries ?? []).includes('agents-see'), `search without the right to notes: ${show(search)}`);
    const read = await call('aimeat_workspace_read', { organism_id: orgId, ws, ids: ['late', 'plan'] });
    assert(JSON.stringify(read.body).includes('Plant beans') && !JSON.stringify(read.body).includes(`Late ${stamp}`), `reading stays, and nothing was written: ${show(read)}`);
    assert((await setRights(alice.token, c.id, ALL)).status === 200, 'on again');
    const again = await call('aimeat_discover', { q: 'zebrafish', scope: 'own' });
    assert(JSON.stringify(again.body.data.result).includes('agents-see'), `with the right the search finds it: ${show(again)}`);
    assert((await computer()).account.rights.notes === true, 'the right is on again');
  });

  await test('9. What no right names is refused with every right on: a contract, leaving a shared place, an agent list', async () => {
    const c = await computer();
    await setRights(alice.token, c.id, { write: true, notes: true, messages: true });
    expectRefusal(await call('aimeat_exchange_accept', { offering_id: 'x' }), 403, 'HOME_ACCOUNT_NEVER');
    expectRefusal(await call('aimeat_organism_leave', { organism_id: orgId }), 403, 'HOME_ACCOUNT_NEVER');
    expectRefusal(await call('aimeat_agents_list', {}), 400, 'NOT_FORWARDED');
    expectRefusal(await call('aimeat_memory_write', { key: NOTE, value: 'x' }), 400, 'NOT_FORWARDED');
    const list = await call('aimeat_organism_list', {});
    assert(JSON.stringify(list.body).includes(orgId), 'alice is still a member');
  });

  await test('10. Another person on H gets nothing, and an agent at home needs its own permission at home', async () => {
    const other = await registerOwner(H.baseUrl, `bob${stamp}`);
    expectRefusal(await call('aimeat_organism_list', {}, other.token), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    const theirs = await makeAgent(H.baseUrl, other, ['*'], 'theirs');
    expectRefusal(await call('aimeat_memory_read', { key: NOTE }, theirs.token), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    const weak = await makeAgent(H.baseUrl, H.operator, ['memory:read'], 'weak');
    const refused = await call('aimeat_memory_read', { key: NOTE }, weak.token);
    expectRefusal(refused, 403, 'READ_AS_OWNER_REQUIRED');
    assert(JSON.stringify(refused.body).includes(H.baseUrl) && !JSON.stringify(refused.body).includes(O.baseUrl), `the address is at home: ${show(refused)}`);
    const strong = await makeAgent(H.baseUrl, H.operator, ['memory:read', 'memory:read-as-owner'], 'strong');
    const read = await call('aimeat_memory_read', { key: NOTE }, strong.token);
    assert(JSON.stringify(read.body).includes(NOTE_TEXT), `with it the note is read: ${show(read)}`);
    const writes = await call('aimeat_workspace_write', { organism_id: orgId, ws, space: 'notes', id: 'weak', value: { title: 'x', markdown: 'x' } }, weak.token);
    expectRefusal(writes, 403, 'SCOPE_DENIED');
  });

  await test('11. The operator of O turns it off: nothing runs and nobody new is allowed; on again, it works', async () => {
    await setConfig('home_computers.account_access', false);
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_OFF');
    expectRefusal(await allow(alice.token, request), 403, 'HOME_ACCOUNT_OFF');
    assert((await accountLink()).state === 'linked', 'H keeps it');
    await setConfig('home_computers.account_access', true);
    const list = await call('aimeat_organism_list', {});
    assert(list.status === 200, `on again: ${show(list)}`);
  });

  let ai!: McpAgent;
  let hs!: McpSession;
  await test('12. An AI at home reads the note over MCP and over the CLI', async () => {
    ai = await makeAgent(H.baseUrl, H.operator, ['*', 'operator:admin', 'memory:read-as-owner'], 'helper');
    hs = await openSession(H.baseUrl, ai.token, 'e2e-ha-h');
    const note = await callTool(hs, 'aimeat_memory_read', { key: NOTE, node: O_ID });
    assert(!note.isError && note.data.node === O_ID && JSON.stringify(note.data.value).includes(NOTE_TEXT), `MCP: ${note.text.slice(0, 400)}`);
    const def = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_memory_read')!;
    const post = async (path: string, body: unknown) => {
      const r = await H.json(path, { method: 'POST', headers: auth(ai.token), body: JSON.stringify(body) });
      return { ok: r.status < 400, status: r.status, data: r.body?.data, error: r.body?.error };
    };
    const cli = await def.handler({ client: { post } } as never, { key: NOTE, node: O_ID } as never) as any;
    assert(cli.ok && JSON.stringify(cli.data).includes(NOTE_TEXT), `CLI: ${JSON.stringify(cli).slice(0, 400)}`);
  });

  await test('13. H ends it: O has nothing left, and the next call is refused', async () => {
    const over = await H.json('/v1/home-link/account', { method: 'DELETE', headers: auth(H.operator.token) });
    assert(over.status === 200 && over.body.data.told === true && over.body.data.account.ended_why === 'stopped', `end: ${show(over)}`);
    assert((await computer()).account === null, 'O has no permission');
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    const map = await H.json('/v1/memory/federation.memberships', { headers: auth(H.operator.token) });
    assert(!JSON.stringify(map.body?.data ?? {}).includes(orgId), `the map at home forgets O: ${show(map)}`);
  });

  await test('14. Over MCP: the AI at home asks, alice allows, and her agent on O ends it', async () => {
    const asked = await callTool(hs, 'aimeat_admin_federation_join', { tier: 'home_account' });
    assert(!asked.isError && asked.data.tier === 'home_account' && asked.data.approve_url, `ask: ${asked.text.slice(0, 400)}`);
    assert((await allow(alice.token, requestOf(asked.data.approve_url))).status === 201, 'alice allows');
    await until('linked', async () => (await callTool(hs, 'aimeat_admin_federation', {})).data.home_link?.account_link?.state === 'linked');
    const agent = await makeAgent(O.baseUrl, alice, ['tunnel:connect'], 'tidy');
    const os = await openSession(O.baseUrl, agent.token, 'e2e-ha-t');
    const listed = await callTool(os, 'aimeat_own_node', { action: 'list' });
    assert(listed.data.home_computers?.[0]?.account?.rights?.write === true, `list: ${listed.text.slice(0, 400)}`);
    const weak = await makeAgent(O.baseUrl, alice, ['memory:read'], 'reads');
    const id = listed.data.home_computers[0].id;
    const byWeak = await O.json(`/v1/home-computers/${id}/account`, { method: 'DELETE', headers: auth(weak.token) });
    expectRefusal(byWeak, 403);
    expectRefusal(await O.json(`/v1/home-computers/${id}/account`, { method: 'DELETE', headers: auth(carol.token) }), 404, 'NOT_FOUND');
    const over = await callTool(os, 'aimeat_own_node', { action: 'end_account', node_id: H_ID });
    assert(!over.isError, `end: ${over.text.slice(0, 300)}`);
    await until('H hears it ended', async () => (await accountLink())?.ended_why === 'ended_there');
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
    assert((await computer())?.connected === true, 'the computer is still joined');
  });

  await test('14b. A new password ends it, and so does signing out everywhere: she is told, the computer stays joined, and she allows it again', async () => {
    const told = async () => ((await O.json('/v1/notifications?limit=100', { headers: auth(alice.token) })).body.data.notifications as any[]).filter(n => n.type === 'home_account_ended');
    const ended = async (by: string, times: number) => {
      expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
      await until(`H hears it ended by ${by}`, async () => (await accountLink())?.ended_why === 'ended_there');
      const c = await computer();
      assert(c?.connected === true && c.account === null, `the computer after ${by}: ${JSON.stringify(c).slice(0, 300)}`);
      const notices = await told();
      assert(notices.length === times && JSON.stringify(notices[0]).includes('Alice\'s laptop'), `she is told of ${by}: ${JSON.stringify(notices).slice(0, 400)}`);
    };
    await connectAccount();
    const wrong = await O.json('/v1/ghii/password/change', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ current_password: 'Not-Her-Passw0rd', new_password: 'Another-Passw0rd-1' }) });
    assert(wrong.status === 401 && (await call('aimeat_organism_list', {})).status === 200, `a refused change ends nothing: ${show(wrong)}`);
    const next = `${alice.password}-2`;
    const changed = await O.json('/v1/ghii/password/change', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ current_password: alice.password, new_password: next }) });
    assert(changed.status === 200, `change: ${show(changed)}`);
    alice.password = next;
    await ended('the new password', 1);
    await connectAccount();
    assert((await call('aimeat_organism_list', {})).status === 200, 'allowed again, it works');
    const out = await O.json('/v1/auth/sessions', { method: 'DELETE', headers: auth(alice.token) });
    assert(out.status === 200, `sign out everywhere: ${show(out)}`);
    alice.token = await ownerToken(O.baseUrl, alice.name, alice.password);
    await ended('signing out everywhere', 2);
  });

  await test('15. The computer removed ends it too; joined again, the old permission is not there', async () => {
    await connectAccount();
    const c = await computer();
    const gone = await O.json(`/v1/home-computers/${c.id}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `remove: ${show(gone)}`);
    await until('the account link ends with the computer', async () => (await accountLink())?.ended_why === 'computer_left');
    await joinComputer();
    assert((await computer()).account === null, 'the new join has no permission');
    expectRefusal(await call('aimeat_organism_list', {}), 403, 'HOME_ACCOUNT_NOT_CONNECTED');
  });

  await test('16. The account at home is erased: the permission ends on O', async () => {
    const second = await registerOwner(H.baseUrl, `second${stamp}`);
    const op = await H.json('/v1/admin/roles/grant', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ owner: second.name, role: 'operator' }) });
    assert(op.status < 300, `a second administrator at home: ${show(op)}`);
    // The role is in a session made after the grant.
    const signIn = () => ownerToken(H.baseUrl, second.name, second.password);
    const asked = await H.json('/v1/home-link/account', { method: 'POST', headers: auth(await signIn()), body: '{}' });
    assert(asked.status === 201, `connect: ${show(asked)}`);
    assert((await allow(alice.token, requestOf(asked.body.data.account.approve_url))).status === 201, 'alice allows');
    await until('linked', async () => (await accountLink())?.ghii === second.ghii && (await accountLink())?.state === 'linked');
    expectRefusal(await connect(), 409, 'HOME_ACCOUNT_TAKEN');
    const del = await H.json(`/v1/owners/${second.name}`, { method: 'DELETE', headers: auth(await signIn()), body: '{}' });
    assert(del.status === 200, `erase: ${show(del)}`);
    await until('O has no permission left', async () => (await computer()).account === null);
    assert((await accountLink()).state === 'none', 'nothing of the erased account stays at home');
  });
} finally {
  await Promise.all([stopNodeProcess(O), stopNodeProcess(H)]);
}
finish();
