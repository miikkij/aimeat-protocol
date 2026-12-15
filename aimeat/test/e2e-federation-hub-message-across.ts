/**
 * @file test/e2e-federation-hub-message-across.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A direct message between members of two networks that hold an agreement: it goes
 *   through both hubs (federation phase 5.2, decision V4, plan doc-mxnpsvws3tao), between six real
 *   nodes, each its own process with its own database: K, the hub of network N1; K2, the hub of
 *   networks N2 and N3; A and D, members of N1 (A in the role jasen, which the agreement maps; D in the
 *   role ulko, which it maps to nothing); W, a member of N2; Y, a member of N3, which has no agreement.
 *   No member links to another. Nothing is set up by writing to a database.
 *
 *   THE JOURNEY:
 *     1. The hubs run their networks; A, D, W and Y join theirs; K and K2 make an agreement for N1 and
 *        N2, and the members sync it.
 *     2. A's person writes to W's person: the message reaches W as a first-contact request through K
 *        and K2, A's copy is delivered, and both hubs count it, which another person on K may not
 *        read. Neither hub's database holds a word of it.
 *     3. W accepts; A writes again and it lands in W's inbox; W answers, and the answer reaches A
 *        through K2 and K.
 *     4. A sends W a file: W's node asks A's node for the download as a member of the partner network,
 *        and W holds its own copy of the bytes.
 *     5. W reads A's message: the read receipt goes back through both hubs, and A's copy shows it read.
 *     6. Refusals: D's message to W stays queued, because the agreement maps D's role to nothing; Y's
 *        message to A stays queued, because trust does not pass on; a relay posted to K2 without K's
 *        signature is refused; after K ends the agreement, A's next message to W stays queued.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-hub-message-across
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.2).
 */
import { readFileSync } from 'node:fs';
import { startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-xk-${stamp}`;
const K2_ID = `aimeat-xk2-${stamp}`;
const A_ID = `aimeat-xa-${stamp}`;
const D_ID = `aimeat-xd-${stamp}`;
const W_ID = `aimeat-xw-${stamp}`;
const Y_ID = `aimeat-xy-${stamp}`;
const N1 = `xn1-${stamp}`.slice(0, 40);
const N2 = `xn2-${stamp}`.slice(0, 40);
const N3 = `xn3-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const FLAGS = { shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: false };
const role = (id: string) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: FLAGS });

let K!: NodeProcess;
let K2!: NodeProcess;
let A!: NodeProcess;
let D!: NodeProcess;
let W!: NodeProcess;
let Y!: NodeProcess;
let agreementId = '';
const SECRET = `the-word-across-${stamp}`;

async function joinTo(hub: NodeProcess, network: string, roleId: string, node: NodeProcess): Promise<void> {
  const code = await hub.json(`/v1/federation/networks/${network}/invites`, { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ role: roleId }) });
  assert(code.status === 201, `invite to ${network}: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: hub.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins ${network}: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}
const sync = async (node: NodeProcess) => {
  const s = await node.json('/v1/federation/network/sync', { method: 'POST', headers: auth(node.operator.token), body: '{}' });
  assert(s.status === 200, `${node.nodeId} syncs: ${s.status}`);
};
const hubView = async (hub: NodeProcess, network: string) =>
  (await hub.json('/v1/federation/networks', { headers: auth(hub.operator.token) })).body?.data?.hub?.find((n: { id: string }) => n.id === network);

const ghii = (n: NodeProcess) => `${n.operator.name}@${n.nodeId}`;
async function send(from: NodeProcess, to: NodeProcess, body: string): Promise<{ id: string; conversationId: string }> {
  const r = await from.json('/v1/messages', { method: 'POST', headers: auth(from.operator.token), body: JSON.stringify({ to: ghii(to), body }) });
  assert(r.status === 201, `${from.nodeId} sends: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return { id: r.body.data.message.id, conversationId: r.body.data.message.conversationId };
}
async function copyOn(node: NodeProcess, m: { id: string; conversationId: string }): Promise<any> {
  const r = await node.json(`/v1/messages/conversations/${encodeURIComponent(m.conversationId)}`, { headers: auth(node.operator.token) });
  return (r.body?.data?.messages ?? []).find((x: { id: string }) => x.id === m.id);
}
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) { await new Promise(r => setTimeout(r, 300)); v = await read(); }
  assert(ok(v), `${what}: ${JSON.stringify(v).slice(0, 400)}`);
  return v;
}
/** A copy that stays queued for `ms`: no route took it. */
async function staysQueued(node: NodeProcess, m: { id: string; conversationId: string }, what: string): Promise<void> {
  await new Promise(r => setTimeout(r, 1500));
  const c = await copyOn(node, m);
  assert(c?.status === 'queued', `${what}: ${JSON.stringify(c).slice(0, 200)}`);
}

// Port blocks shared with the agreement suite: a lane runs one suite at a time (helpers/free-port.ts).
console.log('\n=== A message across two networks under one agreement: six real nodes ===\n');

try {
  await test('the hubs run their networks, the members join, and K and K2 make an agreement for N1 and N2', async () => {
    [K, K2, A, D, W, Y] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `xkop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: K2_ID, operatorName: `xk2op${stamp}` }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: A_ID, operatorName: `xaop${stamp}` }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: D_ID, operatorName: `xdop${stamp}` }),
      startNodeProcess({ port: suitePort(31800, RUNNER_BASE), nodeId: W_ID, operatorName: `xwop${stamp}` }),
      startNodeProcess({ port: suitePort(31900, RUNNER_BASE), nodeId: Y_ID, operatorName: `xyop${stamp}` }),
    ]);
    for (const [hub, id, roles] of [[K, N1, [role('jasen'), role('ulko')]], [K2, N2, [role('insinoori')]], [K2, N3, [role('vieras')]]] as const) {
      const made = await hub.json('/v1/federation/networks', { method: 'POST', headers: auth(hub.operator.token), body: JSON.stringify({ id, name: id, roles }) });
      assert(made.status === 201, `network ${id}: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    }
    await joinTo(K, N1, 'jasen', A);
    await joinTo(K, N1, 'ulko', D);
    await joinTo(K2, N2, 'insinoori', W);
    await joinTo(K2, N3, 'vieras', Y);
    const proposed = await K.json(`/v1/federation/networks/${N1}/agreements`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ partner_url: K2.baseUrl, partner_network: N2, map: { insinoori: 'jasen' }, valid_days: 30 }) });
    assert(proposed.status === 200, `K proposes: ${proposed.status} ${JSON.stringify(proposed.body).slice(0, 300)}`);
    agreementId = proposed.body.data.agreement.id;
    // K2's side maps only jasen: D's role ulko is given nothing in N2.
    const approved = await K2.json(`/v1/federation/agreements/${agreementId}/approve`, { method: 'POST', headers: auth(K2.operator.token), body: JSON.stringify({ map: { jasen: 'insinoori' } }) });
    assert(approved.status === 200 && approved.body.data.agreement.state === 'active', `K2 approves: ${approved.status} ${JSON.stringify(approved.body).slice(0, 300)}`);
    for (const n of [A, D, W, Y]) await sync(n);
    const peersOfA = (await A.json('/v1/federation/peers', { headers: auth(A.operator.token) })).body?.data?.peers ?? [];
    assert(!peersOfA.some((p: { node_id?: string; nodeId?: string }) => (p.node_id ?? p.nodeId) === W_ID), `A has no link to W: ${JSON.stringify(peersOfA).slice(0, 300)}`);
  });

  let first!: { id: string; conversationId: string };
  await test('A writes to W: it arrives through K and K2 as a request, both hubs count it, and neither holds a word of it', async () => {
    first = await send(A, W, `hello across ${SECRET}`);
    await until(() => copyOn(A, first), c => c?.status === 'delivered', 'A\'s copy is delivered');
    const asks = await W.json('/v1/messages/requests', { headers: auth(W.operator.token) });
    assert(JSON.stringify(asks.body).includes(SECRET), `W holds the request: ${JSON.stringify(asks.body).slice(0, 300)}`);
    assert((await hubView(K, N1))?.relayed_today?.relayed >= 1, 'K counts the message it passed to K2');
    assert((await hubView(K2, N2))?.relayed_today?.relayed >= 1, 'K2 counts the message it passed to W');
    // The count is the operator's: another person signed in on K is refused the networks.
    const person = await registerOwner(K.baseUrl, `xperson${stamp}`);
    const theirs = await K.json('/v1/federation/networks', { headers: auth(person.token) });
    assert(theirs.status === 403, `a person on K who is not the operator: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
    // The sealed box: neither hub's database has a copy of the words (SQLite file; PostgreSQL has no file to read).
    for (const hub of [K, K2]) {
      const file = hub.db.sqlitePath;
      const held = file ? readFileSync(file).includes(Buffer.from(SECRET)) : false;
      assert(!held, `${hub.nodeId}'s database holds the message text`);
    }
  });

  let second!: { id: string; conversationId: string };
  await test('W accepts; A writes again and it lands in W\'s inbox; W answers and it reaches A', async () => {
    const acc = await W.json(`/v1/messages/requests/${encodeURIComponent(ghii(A))}/accept`, { method: 'POST', headers: auth(W.operator.token) });
    assert(acc.status === 200, `W accepts: ${acc.status} ${JSON.stringify(acc.body).slice(0, 200)}`);
    second = await send(A, W, `second ${SECRET}`);
    await until(() => copyOn(A, second), c => c?.status === 'delivered', 'A\'s second copy is delivered');
    const inbox = await W.json('/v1/messages/inbox', { headers: auth(W.operator.token) });
    assert(JSON.stringify(inbox.body).includes(`second ${SECRET}`), `W's inbox: ${JSON.stringify(inbox.body).slice(0, 300)}`);
    const answer = await send(W, A, `answer ${SECRET}`);
    await until(() => copyOn(W, answer), c => c?.status === 'delivered', 'W\'s answer is delivered');
    const onA = await A.json(`/v1/messages/conversations/${encodeURIComponent(first.conversationId)}`, { headers: auth(A.operator.token) });
    assert(JSON.stringify(onA.body).includes(`answer ${SECRET}`), `A holds W's answer: ${JSON.stringify(onA.body).slice(0, 300)}`);
  });

  await test('a file A attaches reaches W: A\'s node grants it to a member of the partner network', async () => {
    const key = `x-file-${stamp}.txt`;
    const text = `the attached bytes ${SECRET}`;
    const up = await A.json('/v1/storage', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({ key, data: Buffer.from(text).toString('base64'), mime_type: 'text/plain', visibility: 'private' }) });
    assert(up.status === 201, `A uploads: ${up.status} ${JSON.stringify(up.body).slice(0, 200)}`);
    const r = await A.json('/v1/messages', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({
      to: ghii(W), body: 'with a file', attachments: [{ storage_key: key, mime: 'text/plain', size: Buffer.byteLength(text), kind: 'file', name: key }],
    }) });
    assert(r.status === 201, `A sends the file: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const sent = { id: r.body.data.message.id, conversationId: r.body.data.message.conversationId };
    await until(() => copyOn(A, sent), c => c?.status === 'delivered', 'A\'s copy with the file is delivered');
    const onW = async () => (await copyOn(W, sent))?.attachments?.[0];
    const att = await until(onW, a => a?.mode === 'duplicate', 'W holds its own copy of the file');
    const file = await W.json(`/v1/storage/${encodeURIComponent(att.localKey)}`, { headers: auth(W.operator.token) });
    // The file is served as its bytes, which here are text.
    assert(JSON.stringify(file.body).includes(text), `W's copy holds the bytes: ${file.status} ${JSON.stringify(file.body).slice(0, 200)}`);
  });

  await test('W reads A\'s message: the read receipt goes back through both hubs, and A\'s copy shows it read', async () => {
    const read = await W.json(`/v1/messages/${second.id}/read`, { method: 'PATCH', headers: auth(W.operator.token), body: '{}' });
    assert(read.status === 200, `W reads: ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`);
    await until(() => copyOn(A, second), c => !!(c?.readAt ?? c?.read_at), 'A\'s copy shows it read');
  });

  await test('refusals: a role mapped to nothing, a network with no agreement, a relay without K\'s signature, an ended agreement', async () => {
    const fromD = await send(D, W, 'D should not get across');
    await staysQueued(D, fromD, 'D\'s copy stays queued: the agreement maps its role to nothing');
    const fromY = await send(Y, A, 'Y should not get across');
    await staysQueued(Y, fromY, 'Y\'s copy stays queued: N3 has no agreement with N1');
    const reqW = JSON.stringify((await W.json('/v1/messages/requests', { headers: auth(W.operator.token) })).body);
    const reqA = JSON.stringify((await A.json('/v1/messages/requests', { headers: auth(A.operator.token) })).body);
    assert(!reqW.includes('D should not get across') && !reqA.includes('Y should not get across'), 'W and A hold nothing from D and Y');

    const unsigned = await K2.json('/v1/federation/agreements/relay', { method: 'POST', body: JSON.stringify({ kind: 'relay', agreement_id: agreementId, envelope: { id: 'x' } }) });
    assert(unsigned.status === 401, `a relay without K's signature: ${unsigned.status} ${JSON.stringify(unsigned.body?.error)}`);

    const ended = await K.json(`/v1/federation/agreements/${agreementId}/end`, { method: 'POST', headers: auth(K.operator.token), body: '{}' });
    assert(ended.status === 200 && ended.body.data.agreement.state === 'ended', `K ends it: ${ended.status} ${JSON.stringify(ended.body).slice(0, 300)}`);
    const after = await send(A, W, `after the end ${SECRET}`);
    await staysQueued(A, after, 'A\'s copy after the end stays queued');
    const inbox = JSON.stringify((await W.json('/v1/messages/inbox', { headers: auth(W.operator.token) })).body);
    assert(!inbox.includes(`after the end ${SECRET}`), 'W holds nothing sent after the end');
  });
} finally {
  await Promise.all([K, K2, A, D, W, Y].map(n => stopNodeProcess(n)));
}
finish();
