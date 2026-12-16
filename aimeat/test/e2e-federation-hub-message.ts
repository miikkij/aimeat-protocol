/**
 * @file test/e2e-federation-hub-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A direct message between two members of a network that have no direct link: it goes
 *   through the hub, sealed for the receiving node (federation phase 5.1, decisions V1 to V3 and V6,
 *   plan doc-mxnpsvws3tao), between four real nodes, each its own process with its own database: K,
 *   the hub; A and B, members in the role jasen, which allows messages; D, a member in the role
 *   hiljainen, which does not. A and B never link to each other. Nothing is set up by writing to a
 *   database.
 *
 *   THE JOURNEY:
 *     1. K runs the network; A, B and D join it. A and B hold no link to each other.
 *     2. A's person writes to B's person: the message reaches B as a first-contact request, A's copy
 *        is delivered, and K counts one relayed message, which another person on K may not read. K's
 *        database holds no word of the message.
 *     3. B accepts; A writes again and it lands in B's inbox, from A's node.
 *     4. A sends B a file: B's node asks A's node for the download as a member of the network, and B
 *        holds its own copy of the bytes.
 *     5. B reads it: the read receipt goes back through K, and A's copy shows it read.
 *     6. B is away: K keeps A's message and B's person gets it on B's next sync, and only once.
 *     7. Refusals: D's message to A stays queued, because the rules give D no messages and K answers
 *        it as no member; an envelope posted to B straight, without the hub's signature, is refused; a
 *        download asked of A with a credential the hub did not sign is refused; when B blocks A's person, A's
 *        next message is undeliverable.
 *
 *   Follows the run's backend (test/helpers/own-node-db.ts).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-hub-message
 * @version-history
 *   v1.1.0 — 2026-12-16 — B away: K keeps A's message and hands it over on B's next sync, once (federation phase B.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import { readFileSync } from 'node:fs';
import { restartNodeProcess, startNodeProcess, stopNodeProcess, type NodeProcess } from './helpers/federation-processes.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, test, assert, finish } from './helpers/harness.js';

const stamp = Date.now().toString(36);
const K_ID = `aimeat-hmk-${stamp}`;
const A_ID = `aimeat-hma-${stamp}`;
const B_ID = `aimeat-hmb-${stamp}`;
const D_ID = `aimeat-hmd-${stamp}`;
const NET = `hm-${stamp}`.slice(0, 40);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const flags = (messages: boolean) => ({ shareCatalogue: true, replicateMemory: false, allowRouting: true, allowMessaging: messages, allowBroadcast: false, allowSettlement: false, allowFederatedAuth: false });
const role = (id: string, messages: boolean) => ({ id, name: id, tier: 'member', ttl_days: 30, connects_to: '*', flags: flags(messages) });

let K!: NodeProcess;
let A!: NodeProcess;
let B!: NodeProcess;
let D!: NodeProcess;
const SECRET = `the-secret-word-${stamp}`;

async function joinTo(node: NodeProcess, roleId: string): Promise<void> {
  const code = await K.json(`/v1/federation/networks/${NET}/invites`, { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ role: roleId }) });
  assert(code.status === 201, `invite: ${code.status} ${JSON.stringify(code.body).slice(0, 200)}`);
  const joined = await node.json('/v1/federation/network/join', { method: 'POST', headers: auth(node.operator.token), body: JSON.stringify({ hub_url: K.baseUrl, code: code.body.data.code }) });
  assert(joined.status === 201, `${node.nodeId} joins: ${joined.status} ${JSON.stringify(joined.body).slice(0, 200)}`);
}

const ghii = (n: NodeProcess) => `${n.operator.name}@${n.nodeId}`;
async function send(from: NodeProcess, to: NodeProcess, body: string): Promise<{ id: string; conversationId: string }> {
  const r = await from.json('/v1/messages', { method: 'POST', headers: auth(from.operator.token), body: JSON.stringify({ to: ghii(to), body }) });
  assert(r.status === 201, `${from.nodeId} sends: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
  return { id: r.body.data.message.id, conversationId: r.body.data.message.conversationId };
}
async function sentCopy(from: NodeProcess, m: { id: string; conversationId: string }): Promise<any> {
  const r = await from.json(`/v1/messages/conversations/${encodeURIComponent(m.conversationId)}`, { headers: auth(from.operator.token) });
  return (r.body?.data?.messages ?? []).find((x: { id: string }) => x.id === m.id);
}
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) { await new Promise(r => setTimeout(r, 300)); v = await read(); }
  assert(ok(v), `${what}: ${JSON.stringify(v).slice(0, 400)}`);
  return v;
}

// Port blocks shared with the handover suite: a lane runs one suite at a time (helpers/free-port.ts).
console.log('\n=== A message through the hub between members with no direct link: four real nodes ===\n');

try {
  await test('K runs the network; A, B and D join it, and A and B hold no link to each other', async () => {
    [K, A, B, D] = await Promise.all([
      startNodeProcess({ port: suitePort(32500, RUNNER_BASE), nodeId: K_ID, operatorName: `hmkop${stamp}` }),
      startNodeProcess({ port: suitePort(31500, RUNNER_BASE), nodeId: A_ID, operatorName: `hmaop${stamp}` }),
      startNodeProcess({ port: suitePort(31600, RUNNER_BASE), nodeId: B_ID, operatorName: `hmbop${stamp}` }),
      startNodeProcess({ port: suitePort(31700, RUNNER_BASE), nodeId: D_ID, operatorName: `hmdop${stamp}` }),
    ]);
    const made = await K.json('/v1/federation/networks', { method: 'POST', headers: auth(K.operator.token), body: JSON.stringify({ id: NET, name: NET, roles: [role('jasen', true), role('hiljainen', false)] }) });
    assert(made.status === 201, `network: ${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
    await joinTo(A, 'jasen');
    await joinTo(B, 'jasen');
    await joinTo(D, 'hiljainen');
    const peersOfA = (await A.json('/v1/federation/peers', { headers: auth(A.operator.token) })).body?.data?.peers ?? [];
    assert(!peersOfA.some((p: { node_id?: string; nodeId?: string }) => (p.node_id ?? p.nodeId) === B_ID), `A has no link to B: ${JSON.stringify(peersOfA).slice(0, 300)}`);
  });

  let first!: { id: string; conversationId: string };
  await test('A writes to B: it arrives as a request through K, A\'s copy is delivered, and K holds no word of it', async () => {
    first = await send(A, B, `hello through the hub ${SECRET}`);
    await until(() => sentCopy(A, first), c => c?.status === 'delivered', 'A\'s copy is delivered');
    const asks = await B.json('/v1/messages/requests', { headers: auth(B.operator.token) });
    assert(JSON.stringify(asks.body).includes(SECRET), `B holds the request: ${JSON.stringify(asks.body).slice(0, 300)}`);
    const onK = (await K.json('/v1/federation/networks', { headers: auth(K.operator.token) })).body?.data?.hub?.find((n: { id: string }) => n.id === NET);
    assert(onK?.relayed_today?.relayed >= 1, `K counts the relayed message: ${JSON.stringify(onK?.relayed_today)}`);
    // The count is the operator's: another person signed in on K is refused the networks.
    const person = await registerOwner(K.baseUrl, `hmperson${stamp}`);
    const theirs = await K.json('/v1/federation/networks', { headers: auth(person.token) });
    assert(theirs.status === 403, `a person on K who is not the operator: ${theirs.status} ${JSON.stringify(theirs.body?.error)}`);
    // The sealed box: K's own database has no copy of the words (SQLite file; PostgreSQL has no file to read).
    const file = K.db.sqlitePath;
    if (file) assert(!readFileSync(file).includes(Buffer.from(SECRET)), 'K\'s database holds the message text');
  });

  let second!: { id: string; conversationId: string };
  await test('B accepts; A writes again and it lands in B\'s inbox, from A\'s node', async () => {
    const acc = await B.json(`/v1/messages/requests/${encodeURIComponent(ghii(A))}/accept`, { method: 'POST', headers: auth(B.operator.token) });
    assert(acc.status === 200, `B accepts: ${acc.status} ${JSON.stringify(acc.body).slice(0, 200)}`);
    second = await send(A, B, `second ${SECRET}`);
    await until(() => sentCopy(A, second), c => c?.status === 'delivered', 'A\'s second copy is delivered');
    const inbox = await B.json('/v1/messages/inbox', { headers: auth(B.operator.token) });
    assert(JSON.stringify(inbox.body).includes(`second ${SECRET}`), `B's inbox: ${JSON.stringify(inbox.body).slice(0, 300)}`);
  });

  await test('a file attached to a message through K reaches B: A\'s node grants it to a member of the network', async () => {
    const key = `hm-file-${stamp}.txt`;
    const text = `the attached bytes ${SECRET}`;
    const up = await A.json('/v1/storage', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({ key, data: Buffer.from(text).toString('base64'), mime_type: 'text/plain', visibility: 'private' }) });
    assert(up.status === 201, `A uploads: ${up.status} ${JSON.stringify(up.body).slice(0, 200)}`);
    const r = await A.json('/v1/messages', { method: 'POST', headers: auth(A.operator.token), body: JSON.stringify({
      to: ghii(B), body: 'with a file', attachments: [{ storage_key: key, mime: 'text/plain', size: Buffer.byteLength(text), kind: 'file', name: key }],
    }) });
    assert(r.status === 201, `A sends the file: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const sent = { id: r.body.data.message.id, conversationId: r.body.data.message.conversationId };
    await until(() => sentCopy(A, sent), c => c?.status === 'delivered', 'A\'s copy with the file is delivered');
    const onB = async () => (await B.json(`/v1/messages/conversations/${encodeURIComponent(sent.conversationId)}`, { headers: auth(B.operator.token) }))
      .body?.data?.messages?.find((x: { id: string }) => x.id === sent.id)?.attachments?.[0];
    const att = await until(onB, a => a?.mode === 'duplicate', 'B holds its own copy of the file');
    // B holds the bytes under its own key (localKey), in its person's storage.
    const file = await B.json(`/v1/storage/${encodeURIComponent(att.localKey)}`, { headers: auth(B.operator.token) });
    assert(JSON.stringify(file.body).includes(Buffer.from(text).toString('base64')) || JSON.stringify(file.body).includes(text), `B's copy holds the bytes: ${file.status} ${JSON.stringify(file.body).slice(0, 200)}`);
  });

  await test('B reads it: the read receipt goes back through K, and A\'s copy shows it read', async () => {
    const read = await B.json(`/v1/messages/${second.id}/read`, { method: 'PATCH', headers: auth(B.operator.token), body: '{}' });
    assert(read.status === 200, `B reads: ${read.status} ${JSON.stringify(read.body).slice(0, 200)}`);
    await until(() => sentCopy(A, second), c => !!(c?.readAt ?? c?.read_at), 'A\'s copy shows it read');
  });

  await test('B is away: A\'s message waits at K, reaches B on B\'s next sync, and a second sync brings it no second time', async () => {
    await stopNodeProcess(B);
    const away = await send(A, B, `while you were away ${SECRET}`);
    // A seals it with the key it last read from B's card; K keeps it and answers held.
    await until(() => sentCopy(A, away), c => c?.status === 'delivered', 'A\'s copy counts as delivered once K keeps it');
    await restartNodeProcess(B);
    const inboxHas = async () => {
      const inbox = await B.json(`/v1/messages/conversations/${encodeURIComponent(away.conversationId)}`, { headers: auth(B.operator.token) });
      return (inbox.body?.data?.messages ?? []).filter((x: { body?: string }) => x.body === `while you were away ${SECRET}`).length as number;
    };
    assert(await inboxHas() === 0, 'B holds nothing before it syncs');
    const synced = await B.json('/v1/federation/network/sync', { method: 'POST', headers: auth(B.operator.token), body: '{}' });
    assert(synced.status === 200, `B syncs: ${synced.status} ${JSON.stringify(synced.body).slice(0, 200)}`);
    await until(inboxHas, n => n === 1, `B's person holds the message K kept (sync: ${JSON.stringify(synced.body).slice(0, 300)}; inbox: ${JSON.stringify((await B.json('/v1/messages/inbox', { headers: auth(B.operator.token) })).body).slice(0, 600)})`);
    const again = await B.json('/v1/federation/network/sync', { method: 'POST', headers: auth(B.operator.token), body: '{}' });
    assert(again.status === 200, `B syncs again: ${again.status}`);
    assert(await inboxHas() === 1, 'the second sync brings it no second time');
  });

  await test('refusals: D gets no route to A, an envelope without the hub\'s signature is refused, a blocked sender is undeliverable', async () => {
    const fromD = await send(D, A, 'D should not get through');
    await new Promise(r => setTimeout(r, 1500));
    const dCopy = await sentCopy(D, fromD);
    assert(dCopy?.status === 'queued', `D's copy stays queued: ${JSON.stringify(dCopy).slice(0, 200)}`);
    const inboxA = await A.json('/v1/messages/requests', { headers: auth(A.operator.token) });
    assert(!JSON.stringify(inboxA.body).includes('D should not get through'), 'A holds nothing from D');

    const straight = await B.json('/v1/federation/relayed', { method: 'POST', body: JSON.stringify({ envelope: {
      kind: 'aimeat.relayed/v1', type: 'message', id: '00000000-0000-4000-8000-000000000009', network: NET, hub: K_ID, from_node: A_ID, to_node: B_ID,
      sent_at: new Date().toISOString(), sender_credential: { text: '{}', signature: 'x' }, box: { v: 1, epk: 'a', kct: 'b', iv: 'c', ct: 'd', tag: 'e' }, signature: 'x',
    } }) });
    assert(straight.status === 401 && straight.body?.error?.code === 'UNAUTHORIZED', `no hub signature: ${straight.status} ${JSON.stringify(straight.body?.error)}`);

    const unsigned = await A.json('/v1/federation/network-storage/grant', { method: 'POST', body: JSON.stringify({
      network: NET, hub: K_ID, credential: { text: '{}', signature: 'eA==' }, message_id: '00000000-0000-4000-8000-00000000000a',
      storage_key: 'anything', owner_ghii: ghii(A), recipient_ghii: ghii(B),
    }) });
    assert(unsigned.status === 401 && unsigned.body?.error?.code === 'INVALID_SIGNATURE', `a download with a credential the hub did not sign: ${unsigned.status} ${JSON.stringify(unsigned.body?.error)}`);

    const block = await B.json(`/v1/messages/contacts/${encodeURIComponent(ghii(A))}/block`, { method: 'POST', headers: auth(B.operator.token), body: '{}' });
    assert(block.status === 200 || block.status === 201, `B blocks A: ${block.status} ${JSON.stringify(block.body).slice(0, 200)}`);
    const third = await send(A, B, 'after the block');
    await until(() => sentCopy(A, third), x => x?.status === 'undeliverable', 'A\'s copy after the block is undeliverable');
  });
} finally {
  await Promise.all([K, A, B, D].map(n => stopNodeProcess(n)));
}
finish();
