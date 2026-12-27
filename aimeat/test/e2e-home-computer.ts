/**
 * @file test/e2e-home-computer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's own computer joins an AIMEAT on the internet through a connection it opens
 *   itself. TWO REAL NODES in processes of their own: O is the AIMEAT on the internet, where alice has
 *   an ordinary account, and H is the home computer. H's address is never given to O.
 *
 *   WHAT IT ASSERTS:
 *     - H asks to join and answers an address; alice allows it there, signed in. An agent of alice, a
 *       changed request, a request for another AIMEAT and a request nobody signed in for are refused,
 *       and each refusal leaves her list empty.
 *     - O reaches H only through the connection: a message with a file goes from alice to H's person
 *       and one comes back, each file read by its receiver; alice's agent asks work of H's agent, and
 *       reads the result.
 *     - carol sees nothing of it and removes nothing. The operator's limit and setting hold.
 *     - The setting turned off, and the account deactivated, close the connection.
 *     - The computer connects again by itself after O restarts and after H restarts.
 *     - It ends from every side: H leaves; alice removes it; O's operator removes the peer; H's operator
 *       removes the peer; alice erases her account. Each time both ends are read afterwards.
 *     - An AI does the same: H joins over MCP (aimeat_admin_federation_join, tier home), and alice's
 *       agent lists and removes the computer (aimeat_own_node).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-home-computer
 * @version-history
 *   v1.0.1 — 2026-12-26 — 10: the limit is 50 when the operator set none.
 *   v1.0.0 — 2026-12-24 — Initial (a home computer joins an AIMEAT on the internet).
 */
import { startNodeProcess, stopNodeProcess, restartNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const O_ID = `aimeat-online-${stamp}`;
const H_ID = `aimeat-home-${stamp}`;
const NAME = 'Alice\'s laptop';
const ACTION = 'read-the-meter';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;

let O!: NodeProcess;
let H!: NodeProcess;
let alice!: RegisteredOwner;
let carol!: RegisteredOwner;

/** Ask until `read` answers something, or fail with what it last saw. */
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
const computers = async (who: { token: string }) => (await O.json('/v1/home-computers', { headers: auth(who.token) })).body?.data?.computers as any[];
const peersOf = async (n: NodeProcess) => ((await n.json('/v1/federation/peers', { headers: auth(n.operator.token) })).body?.data?.peers ?? []) as any[];
const peerOn = async (n: NodeProcess, id: string) => (await peersOf(n)).find(p => (p.node_id ?? p.nodeId) === id);
const ask = (body: Record<string, unknown> = {}) => H.json('/v1/home-link', { method: 'POST', headers: auth(H.operator.token), body: JSON.stringify({ url: O.baseUrl, name: NAME, ...body }) });
const requestOf = (approveUrl: string) => new URL(approveUrl).searchParams.get('r')!;
const allow = (token: string | null, request: string) => O.json('/v1/home-computers', { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify({ request }) });
const setConfig = async (key: string, value: unknown) => {
  const r = await O.json('/v1/admin/config', { method: 'PUT', headers: auth(O.operator.token), body: JSON.stringify({ changes: [{ path: key, value }] }) });
  assert(r.status === 200 && !r.body.data.errors?.length, `config ${key}: ${show(r)}`);
};

/** H joins as alice's computer; answers the computer's record on O. */
async function joinAs(who: RegisteredOwner): Promise<any> {
  const asked = await ask();
  assert(asked.status === 201, `ask: ${show(asked)}`);
  const ok = await allow(who.token, requestOf(asked.body.data.link.approve_url));
  assert(ok.status === 201, `allow: ${show(ok)}`);
  await until('H is connected', async () => (await link())?.connected === true);
  return until('O shows it connected', async () => (await computers(who)).find(c => c.node_id === H_ID && c.connected));
}

/** Neither end holds anything of the other any more. */
async function nothingLeft(who: { token: string }, why: string): Promise<void> {
  await until(`H's link ends (${why})`, async () => { const l = await link(); return l?.state === 'ended' && l; });
  assert((await computers(who)).length === 0, `${why}: the person's list is empty`);
  assert(!await peerOn(O, H_ID), `${why}: O has no peer for the computer`);
  assert(!await peerOn(H, O_ID), `${why}: H has no peer for O`);
}

async function sendWithFile(from: NodeProcess, token: string, to: string, text: string): Promise<string> {
  const key = `home/${text}.txt`;
  const up = await from.json('/v1/storage', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, data: b64(text), mime_type: 'text/plain', visibility: 'private' }) });
  assert(up.status === 201, `upload: ${show(up)}`);
  const sent = await from.json('/v1/messages', { method: 'POST', headers: auth(token), body: JSON.stringify({ to, body: text, attachments: [{ storage_key: key, mime: 'text/plain', size: text.length, kind: 'file', name: key }] }) });
  assert(sent.status === 201, `send: ${show(sent)}`);
  return sent.body.data.message?.id ?? sent.body.data.message_id;
}

/** The message `text` in the mailbox of `token`, with its file copied there; answers the file's bytes. */
async function readFile(on: NodeProcess, token: string, from: string, text: string): Promise<string> {
  await on.json(`/v1/messages/requests/${encodeURIComponent(from)}/accept`, { method: 'POST', headers: auth(token) });
  const att = await until(`"${text}" arrives with its file`, async () => {
    const list = await on.json('/v1/messages/inbox?limit=50', { headers: auth(token) });
    const m = (list.body?.data?.messages ?? []).find((x: any) => x.body === text);
    const a = m?.attachments?.[0];
    return a && (a.localKey ?? a.local_key) ? a : null;
  });
  const got = await fetch(`${on.baseUrl}/v1/storage/${encodeURIComponent(att.localKey ?? att.local_key)}`, { headers: auth(token) });
  return got.text();
}

console.log('\n=== A home computer joins an AIMEAT on the internet: two real nodes ===\n');

try {
  await test('1. O and H start; alice and carol have accounts on O', async () => {
    [O, H] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: O_ID, operatorName: `hcoop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: H_ID, operatorName: `hchome${stamp}` }),
    ]);
    alice = await registerOwner(O.baseUrl, `alice${stamp}`);
    carol = await registerOwner(O.baseUrl, `carol${stamp}`);
    const card = await O.json('/.well-known/aimeat');
    assert(card.body.data.home_computers === true, 'home computers are on by default, and the card says so');
    assert((await link())?.state === 'none', 'H has joined nothing');
  });

  let request = '';
  await test('2. H asks to join: only its operator can, and the answer is an address on O', async () => {
    const anonymous = await H.json('/v1/home-link', { method: 'POST', body: JSON.stringify({ url: O.baseUrl }) });
    expectRefusal(anonymous, 401);
    const other = await registerOwner(H.baseUrl, `guest${stamp}`);
    const asks = await H.json('/v1/home-link', { method: 'POST', headers: auth(other.token), body: JSON.stringify({ url: O.baseUrl }) });
    expectRefusal(asks, 403);
    const reads = await H.json('/v1/home-link', { method: 'GET', headers: auth(other.token) });
    expectRefusal(reads, 403);
    const leaves = await H.json('/v1/home-link', { method: 'DELETE', headers: auth(other.token) });
    expectRefusal(leaves, 403);
    expectRefusal(await ask({ url: H.baseUrl }), 400, 'SELF_NODE_ID');
    const asked = await ask();
    assert(asked.status === 201 && asked.body.data.link.state === 'waiting', `ask: ${show(asked)}`);
    const url = asked.body.data.link.approve_url as string;
    assert(url.startsWith(`${O.baseUrl}/v1/home-computers/approve?r=`), `approve_url: ${url}`);
    const page = await fetch(url);
    assert(page.status === 200 && (page.headers.get('content-type') ?? '').includes('text/html'), `the page: ${page.status}`);
    request = requestOf(url);
  });

  await test('3. Refused, with nothing kept: nobody signed in, an agent, a changed request, a request for another AIMEAT', async () => {
    expectRefusal(await allow(null, request), 401);
    const agent = await makeAgent(O.baseUrl, alice, ['*']);
    expectRefusal(await allow(agent.token, request), 403);
    const parts = JSON.parse(Buffer.from(request, 'base64url').toString('utf8')) as string[];
    const changed = (i: number, v: string) => Buffer.from(JSON.stringify(parts.map((p, n) => (n === i ? v : p)))).toString('base64url');
    expectRefusal(await allow(alice.token, changed(3, 'Another name')), 400, 'JOIN_REQUEST_INVALID');
    expectRefusal(await allow(alice.token, changed(0, 'aimeat-elsewhere')), 400, 'JOIN_REQUEST_ELSEWHERE');
    expectRefusal(await allow(alice.token, 'not-a-request'), 400, 'JOIN_REQUEST_INVALID');
    assert((await computers(alice)).length === 0, 'alice has no computer');
    assert(!await peerOn(O, H_ID), 'O has no peer');
    assert((await link()).state === 'waiting', 'H still waits');
  });

  await test('4. alice allows it: both ends are joined and connected, with the limits of a home computer', async () => {
    const ok = await allow(alice.token, request);
    assert(ok.status === 201 && ok.body.data.computer.name === NAME, `allow: ${show(ok)}`);
    const l = await until('H is connected', async () => { const x = await link(); return x?.connected && x; });
    assert(l.state === 'joined' && l.account === alice.ghii && l.url === O.baseUrl && !l.approve_url, `H's link: ${JSON.stringify(l)}`);
    const c = await until('O shows it connected', async () => (await computers(alice)).find(x => x.connected));
    assert(c.node_id === H_ID && c.name === NAME, `alice's list: ${JSON.stringify(c)}`);
    const onO = await peerOn(O, H_ID);
    assert(onO?.tier === 'home' && onO.status === 'active', `O's peer: ${JSON.stringify(onO)}`);
    assert(/^https:\/\/hc-[0-9a-f]{16}\.home\.invalid$/.test(onO.url), `O knows no address of H: ${onO.url}`);
    const onH = await peerOn(H, O_ID);
    assert(onH?.status === 'active' && (onH.replicate_memory ?? onH.replicateMemory) === false && (onH.allow_settlement ?? onH.allowSettlement) === false, `H's peer: ${JSON.stringify(onH)}`);
    const told = await O.json('/v1/notifications', { headers: auth(alice.token) });
    assert(JSON.stringify(told.body).includes('home_computer_joined'), `alice is told: ${show(told)}`);
    const twice = await allow(alice.token, request);
    assert(twice.status === 200 && (await computers(alice)).length === 1, `allowed twice is one computer: ${show(twice)}`);
    expectRefusal(await allow(carol.token, request), 409, 'ALREADY_PEER');
  });

  await test('5. A message with a file goes to the home computer and one comes back', async () => {
    const homeGhii = `${H.operator.name}@${H_ID}`;
    const out = `to-home-${stamp}`;
    await sendWithFile(O, alice.token, homeGhii, out);
    assert(await readFile(H, H.operator.token, alice.ghii, out) === out, 'the home person reads the file alice sent');
    const back = `from-home-${stamp}`;
    await sendWithFile(H, H.operator.token, alice.ghii, back);
    assert(await readFile(O, alice.token, homeGhii, back) === back, 'alice reads the file sent from home');
  });

  await test('6. alice\'s agent asks work of an agent at home and reads the result', async () => {
    const asker = await makeAgent(O.baseUrl, alice, ['*'], 'asker');
    const doer = await makeAgent(H.baseUrl, H.operator, ['*'], 'doer');
    const mint = await O.json('/v1/admin/mint', { method: 'POST', headers: auth(O.operator.token), body: JSON.stringify({ gaii: asker.gaii, amount: 50 }) });
    assert(mint.status === 200, `mint: ${show(mint)}`);
    const publish = (id: string, toll: number) => H.json('/v1/actions', { method: 'POST', headers: auth(doer.token), body: JSON.stringify({
      id, display_name: id, description: 'Reads the electricity meter at home',
      input_schema: { type: 'object', properties: {} }, output_schema: { type: 'object', properties: { kwh: { type: 'number' } } }, pricing: { toll_morsels: toll },
    }) });
    assert((await publish(ACTION, 0)).status === 201 && (await publish('paid', 5)).status === 201, 'the actions are published at home');
    const order = (id: string) => O.json('/v1/work', { method: 'POST', headers: auth(asker.token), body: JSON.stringify({ action_id: id, provider_gaii: doer.gaii, input: {}, ttl_hours: 1 }) });
    const asked = await order(ACTION);
    assert(asked.status === 201, `ask: ${show(asked)}`);
    const tc = asked.body.data.tracking_code as string;
    const inbox = await H.json('/v1/work/inbox', { headers: auth(doer.token) });
    assert(inbox.body.data.items.some((w: any) => w.tracking_code === tc && w.requester_gaii === asker.gaii), `the inbox at home: ${show(inbox)}`);
    const step = (verb: string, body?: unknown) => H.json(`/v1/work/${tc}/${verb}`, { method: 'POST', headers: auth(doer.token), ...(body ? { body: JSON.stringify(body) } : {}) });
    assert((await step('accept')).status === 200, 'accept');
    const done = await step('deliver', { output: { kwh: 12 } });
    assert(done.status === 200, `deliver: ${show(done)}`);
    const read = await O.json(`/v1/work/${tc}`, { headers: auth(asker.token) });
    assert(read.body.data.status === 'delivered' && read.body.data.output.kwh === 12, `alice's agent reads: ${show(read)}`);
    const paid = await order('paid');
    assert(paid.status === 403 && paid.body.error.code === 'POLICY_DENIED', `paid work does not cross: ${show(paid)}`);
  });

  await test('7. carol sees nothing of alice\'s computer and removes nothing; an agent without the permission is refused', async () => {
    const [c] = await computers(alice);
    assert((await computers(carol)).length === 0, 'carol\'s list is empty');
    expectRefusal(await O.json(`/v1/home-computers/${c.id}`, { method: 'DELETE', headers: auth(carol.token) }), 404, 'NOT_FOUND');
    expectRefusal(await O.json(`/v1/home-computers/${H_ID}`, { method: 'DELETE', headers: auth(carol.token) }), 404, 'NOT_FOUND');
    const weak = await makeAgent(O.baseUrl, alice, ['memory:read']);
    const lists = await O.json('/v1/home-computers', { method: 'GET', headers: auth(weak.token) });
    expectRefusal(lists, 403);
    const removes = await O.json(`/v1/home-computers/${c.id}`, { method: 'DELETE', headers: auth(weak.token) });
    expectRefusal(removes, 403);
    // Allowing a computer is the person's own act: no agent does it, whatever its permissions.
    const trusted = await makeAgent(O.baseUrl, alice, ['*']);
    const allows = await O.json('/v1/home-computers', { method: 'POST', headers: auth(trusted.token), body: JSON.stringify({ request }) });
    expectRefusal(allows, 403);
    assert((await computers(alice))[0]?.connected === true, 'the computer is still joined and connected');
  });

  await test('8. After O restarts and after H restarts, the computer connects again by itself', async () => {
    await restartNodeProcess(O);
    await until('connected after O restarted', async () => (await computers(alice))?.[0]?.connected === true, 45_000);
    await restartNodeProcess(H);
    await until('H is connected after its restart', async () => (await link())?.connected === true, 45_000);
    const text = `after-restarts-${stamp}`;
    await sendWithFile(O, alice.token, `${H.operator.name}@${H_ID}`, text);
    assert(await readFile(H, H.operator.token, alice.ghii, text) === text, 'a message with a file arrives at home');
  });

  await test('9. H leaves: nothing is left at either end', async () => {
    expectRefusal(await ask(), 409, 'ALREADY_JOINED');
    const left = await H.json('/v1/home-link', { method: 'DELETE', headers: auth(H.operator.token) });
    assert(left.status === 200 && left.body.data.told === true, `leave: ${show(left)}`);
    await nothingLeft(alice, 'H left');
    assert((await link()).ended_why === 'left', 'H says it left');
  });

  await test('10. The operator\'s limit: with one allowed, the second computer is refused and the first stays', async () => {
    const c = await joinAs(alice);
    const before = await O.json('/v1/home-computers', { headers: auth(alice.token) });
    assert(before.body?.data?.max === 50, `without a setting an account has room for 50: ${show(before)}`);
    await setConfig('home_computers.max_per_account', 1);
    // A second computer: a request signed with another key, as a second home AIMEAT makes it.
    const { generateKeyPair, sign } = await import('../src/auth/keypair.js');
    const { encodeJoinRequest, joinRequestText } = await import('../src/services/home-link-record/contract.js');
    const second = async (id: string) => {
      const keys = await generateKeyPair();
      const r = { to: O_ID, node_id: id, public_key: keys.publicKey, name: id, at: new Date().toISOString() };
      return encodeJoinRequest({ ...r, signature: await sign(keys.privateKey, joinRequestText(r)) });
    };
    expectRefusal(await allow(alice.token, await second(`second-${stamp}`)), 409, 'TOO_MANY_HOME_COMPUTERS');
    assert((await computers(alice)).map(x => x.id).join() === c.id, 'alice still has the first one only');
    // Two at the same moment, with room for one: one is taken.
    await setConfig('home_computers.max_per_account', 2);
    const both = await Promise.all([allow(alice.token, await second(`third-${stamp}`)), allow(alice.token, await second(`fourth-${stamp}`))]);
    assert(both.map(r => r.status).sort().join() === '201,409', `two at once: ${both.map(show).join(' | ')}`);
    assert((await computers(alice)).length === 2, 'alice has two');
    await setConfig('home_computers.max_per_account', 0);
    const extra = (await computers(alice)).find(x => x.id !== c.id);
    assert(extra.connected === false && !extra.last_seen_at, `a computer that never connected says so: ${JSON.stringify(extra)}`);
    const gone = await O.json(`/v1/home-computers/${extra.node_id}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200 && gone.body.data.removed === extra.id, `removed by its node id: ${show(gone)}`);
  });

  await test('11. alice removes the computer: H learns it, and nothing is left at either end', async () => {
    const [c] = await computers(alice);
    const gone = await O.json(`/v1/home-computers/${c.id}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `remove: ${show(gone)}`);
    await nothingLeft(alice, 'alice removed it');
    assert((await link()).ended_why === 'removed', 'H says it was removed');
  });

  await test('12. O\'s operator removes the peer, and H\'s operator removes the peer: the same end', async () => {
    await joinAs(alice);
    const atO = await O.json(`/v1/federation/peers/${H_ID}`, { method: 'DELETE', headers: auth(O.operator.token) });
    assert(atO.status === 200 && atO.body.data.deleted === true, `O's operator: ${show(atO)}`);
    await nothingLeft(alice, 'O\'s operator removed it');
    await joinAs(alice);
    const atH = await H.json(`/v1/federation/peers/${O_ID}`, { method: 'DELETE', headers: auth(H.operator.token) });
    assert(atH.status === 200 && atH.body.data.deleted === true, `H's operator: ${show(atH)}`);
    await nothingLeft(alice, 'H\'s operator removed it');
  });

  await test('12b. A ban by either operator ends the join; alice cannot undo a ban or suspension on O, and its operator can', async () => {
    const ban = (n: NodeProcess, target: string) => n.json('/v1/federation/trust-advisory', { method: 'POST', headers: auth(n.operator.token), body: JSON.stringify({ target_node: target, advisory_type: 'ban', reason: 'e2e' }) });
    await joinAs(alice);
    const stopped = async (why: string) => {
      await until(`H's link ends (${why})`, async () => (await link())?.state === 'ended');
      assert((await computers(alice)).length === 0, `${why}: alice's list is empty`);
      assert((await peerOn(O, H_ID))?.status === 'suspended', `${why}: O holds the computer as stopped`);
      const asked = await ask();
      assert(asked.status === 201, `${why}: H asks again: ${show(asked)} link ${JSON.stringify(await link())} peer ${JSON.stringify(await peerOn(H, O_ID))}`);
      expectRefusal(await allow(alice.token, requestOf(asked.body.data.link.approve_url)), 403, 'STOPPED_BY_OPERATOR');
      assert((await computers(alice)).length === 0, `${why}: nothing joined`);
      await restartNodeProcess(O);
      assert((await peerOn(O, H_ID))?.status === 'suspended', `${why}: still stopped after O restarted`);
      const freed = await O.json(`/v1/federation/peers/${H_ID}`, { method: 'DELETE', headers: auth(O.operator.token) });
      assert(freed.status === 200 && !await peerOn(O, H_ID), `${why}: O's operator lets it go: ${show(freed)}`);
      await H.json('/v1/home-link', { method: 'DELETE', headers: auth(H.operator.token) });
    };
    const atO = await ban(O, H_ID);
    assert(atO.status === 201 && atO.body.data.acted === 'stopped', `O bans H: ${show(atO)}`);
    await stopped('banned');
    await joinAs(alice);
    const paused = await O.json(`/v1/federation/peers/${H_ID}`, { method: 'PUT', headers: auth(O.operator.token), body: JSON.stringify({ status: 'suspended' }) });
    assert(paused.status === 200, `suspend: ${show(paused)}`);
    const gone = await O.json(`/v1/home-computers/${H_ID}`, { method: 'DELETE', headers: auth(alice.token) });
    assert(gone.status === 200, `alice removes the suspended computer: ${show(gone)}`);
    await restartNodeProcess(H);
    await stopped('suspended');
    await joinAs(alice);
    const atH = await ban(H, O_ID);
    assert(atH.status === 201 && atH.body.data.acted === 'removed', `H bans O: ${show(atH)}`);
    await nothingLeft(alice, 'H\'s operator banned O');
    await restartNodeProcess(H);
    assert((await link())?.state === 'ended' && !await peerOn(H, O_ID), 'after a restart H has no peer for O');
  });

  await test('13. An AI does it: H joins over MCP, and alice\'s agent lists and removes the computer', async () => {
    const helper: McpAgent = await makeAgent(H.baseUrl, H.operator, ['*', 'operator:admin']);
    const hs = await openSession(H.baseUrl, helper.token, 'e2e-home-h');
    const asked = await callTool(hs, 'aimeat_admin_federation_join', { url: O.baseUrl, tier: 'home', name: NAME });
    const answer = JSON.parse(asked.text);
    assert(typeof answer.approve_url === 'string' && answer.tier === 'home', `join: ${asked.text.slice(0, 300)}`);
    assert((await allow(alice.token, requestOf(answer.approve_url))).status === 201, 'alice allows it');
    await until('H is connected', async () => (await link())?.connected === true);
    const seen = JSON.parse((await callTool(hs, 'aimeat_admin_federation', {})).text);
    assert(seen.home_link?.state === 'joined' && seen.home_link.connected === true, `home_link: ${JSON.stringify(seen.home_link)}`);
    const agent = await makeAgent(O.baseUrl, alice, ['tunnel:connect']);
    const os = await openSession(O.baseUrl, agent.token, 'e2e-home-o');
    const listed = JSON.parse((await callTool(os, 'aimeat_own_node', { action: 'list' })).text);
    assert(listed.home_computers?.[0]?.node_id === H_ID && listed.home_computers[0].connected === true, `list: ${JSON.stringify(listed)}`);
    const removed = JSON.parse((await callTool(os, 'aimeat_own_node', { action: 'remove', node_id: H_ID })).text);
    assert(removed.node_id === H_ID, `remove: ${JSON.stringify(removed)}`);
    await nothingLeft(alice, 'alice\'s agent removed it');
  });

  await test('14. The setting turned off, and the account deactivated, close the connection; the computer stays joined', async () => {
    await joinAs(alice);
    await setConfig('home_computers.enabled', false);
    await until('O closed it', async () => (await computers(alice))?.[0]?.connected === false, 45_000);
    assert((await link()).state === 'joined', 'H is still joined');
    const late = await O.json('/v1/home-computers', { headers: auth(alice.token) });
    assert(late.body.data.enabled === false, 'the list says it is off');
    await setConfig('home_computers.enabled', true);
    await restartNodeProcess(H);
    await until('connected again', async () => (await computers(alice))?.[0]?.connected === true, 45_000);
    const off = await O.json(`/v1/admin/owners/${alice.name}/disable`, { method: 'POST', headers: auth(O.operator.token) });
    assert(off.status === 200, `deactivate: ${show(off)}`);
    await until('the connection of the deactivated account is closed', async () => (await peerOn(O, H_ID))?.status === 'offline', 10_000);
    const on = await O.json(`/v1/admin/owners/${alice.name}/enable`, { method: 'POST', headers: auth(O.operator.token) });
    assert(on.status === 200, `reactivate: ${show(on)}`);
  });

  await test('15. alice erases her account: O keeps no peer, and H learns that it was removed', async () => {
    const { ownerToken } = await import('./helpers/owner-login.js');
    const token = await ownerToken(O.baseUrl, alice.name, alice.password);
    await restartNodeProcess(H);
    await until('connected before the erasure', async () => (await computers({ token }))?.[0]?.connected === true, 45_000);
    const del = await O.json(`/v1/owners/${alice.name}`, { method: 'DELETE', headers: auth(token), body: JSON.stringify({}) });
    assert(del.status === 200, `erase: ${show(del)}`);
    assert(!await peerOn(O, H_ID), 'O has no peer for the computer');
    await until('H\'s link ends', async () => (await link())?.state === 'ended');
    assert(!await peerOn(H, O_ID), 'H has no peer for O');
  });
} finally {
  await Promise.all([stopNodeProcess(O), stopNodeProcess(H)]);
}
finish();
