/**
 * @file federation-support-upstream.ts
 * @description A node started with the support upstream settings (AIMEAT_SUPPORT_UPSTREAM_URL,
 *   _NODE_ID, _PUBLIC_KEY, _INVITE) is linked to that node at start, with no operator step on either
 *   side, and its support reaches the upstream (services/federation/support-upstream.ts).
 *
 *   test/federation-support.ts proves the support path over a link two operators made by hand; this
 *   suite proves the link itself: made from the settings, refused for a card with another key, left
 *   waiting for an invite the upstream did not make for that node, switched off by the buyer and kept
 *   off over a restart, and absent on a node without the settings.
 *
 *   Nodes, all on loopback: V (the upstream, the provider) 28691; C (a place with the settings and an
 *   invite V made for it) 28692; D (settings naming V with another key) 28693; F (V's right key and the
 *   invite C already used) 28694; E (no settings) 28695.
 * @version-history
 *   v1.2.1 — 2026-12-25 — U5b waits for the ticket's message, not only for its conversation.
 *   v1.2.0 — 2026-12-23 — U5b a support message sent while the support server is away waits and arrives (security review portion 46).
 *   v1.1.0 — 2026-12-11 — U11 a node named as its own support node, U12 Support switched off.
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=federation-support-upstream

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import { setupOperator as registerOperator, ownerSignIn, registerOwner } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { bootNode, remintAfterLaterBoot } from './helpers/boot-node.js';
import { test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { makeAgent, mcpRpc, openSession, toolJson } from './helpers/mcp-session.js';
import type { Storage } from '../src/storage/interface.js';
import { runHeartbeatCycle, type PeerInfo } from '../src/services/federation.js';
import { livePeersOf } from '../src/services/peer/registry.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

type Json = (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
/** How a node is started: its port and id, its own database, and its settings. A restart starts the same spec. */
interface NodeSpec { port: number; nodeId: string; db: Partial<AimeatConfig>; settings: Partial<AimeatConfig> }
interface NodeState {
    server: Server; storage: Storage; scheduler: { stop(): void }; baseUrl: string; nodeId: string; port: number; config: AimeatConfig; spec: NodeSpec;
    ownerName: string; ownerGhii: string; ownerToken: string; json: Json;
}
type Upstream = Partial<Pick<AimeatConfig, 'supportUpstreamUrl' | 'supportUpstreamNodeId' | 'supportUpstreamPublicKey' | 'supportUpstreamInvite'>>;

/** The harness's request, aimed at one of this suite's own nodes. */
const makeJson = (baseUrl: string): Json => (path, opts = {}) => json(`${baseUrl}${path}`, opts);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A node on its own database (a file or PostgreSQL, so a restart finds the same data). */
async function nodeConfig(port: number, nodeId: string, upstream: Upstream): Promise<NodeSpec> {
    return {
        port, nodeId, db: (await ownNodeDb(`supup-${port}`)).config,
        settings: { supportUpstreamUrl: '', supportUpstreamNodeId: '', supportUpstreamPublicKey: '', supportUpstreamInvite: '', ...upstream },
    };
}

/** The node each id runs as now; a restart replaces it. */
const live = new Map<string, NodeState>();

/** Start a node through test/helpers/boot-node.ts, on the spec's own database and settings. */
async function start(spec: NodeSpec): Promise<NodeState> {
    const booted = await bootNode({
        port: spec.port, nodeId: spec.nodeId, dbTag: `supup-${spec.port}-boot`,
        // A message that waits is tried again every second here, not every minute.
        configure: c => { Object.assign(c, { messageRetryIntervalMs: 1000 }, spec.db, spec.settings); },
    });
    const node: NodeState = {
        server: booted.server, storage: booted.storage, scheduler: booted.scheduler, baseUrl: booted.baseUrl, nodeId: spec.nodeId, port: spec.port,
        config: booted.config, spec, ownerName: '', ownerGhii: '', ownerToken: '', json: makeJson(booted.baseUrl),
    };
    live.set(spec.nodeId, node);
    return node;
}

async function stop(node: NodeState): Promise<void> {
    node.scheduler.stop();
    await new Promise<void>(resolve => node.server.close(() => resolve()));
}

/** The node's operator account, signed in again after every later boot (the signing key is one per process). */
async function withOperator(node: NodeState, name: string): Promise<void> {
    const op = await registerOperator(node.baseUrl, node.config.adminPassword!, name);
    node.ownerName = name;
    node.ownerGhii = `${name}@${node.nodeId}`;
    node.ownerToken = op.token;
    const id = node.nodeId;
    remintAfterLaterBoot(async () => {
        const now = live.get(id);
        if (!now?.ownerName) return;
        const tok = await ownerSignIn(now.baseUrl, now.ownerName);
        if (tok.body.ok) now.ownerToken = tok.body.data.token;
    });
}

async function peersOf(node: NodeState): Promise<any[]> {
    const r = await node.json('/v1/federation/peers', { headers: auth(node.ownerToken) });
    assert(r.status === 200, `peers of ${node.nodeId}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.data.peers ?? [];
}

/** The link is made at start and not awaited, so a reader waits for it as a person would. */
async function peerWhen(node: NodeState, nodeId: string, ok: (p: any) => boolean, ms = 15_000): Promise<any> {
    const until = Date.now() + ms;
    let last: any;
    while (Date.now() < until) {
        last = (await peersOf(node)).find(p => p.node_id === nodeId);
        if (last && ok(last)) return last;
        await wait(250);
    }
    throw new Error(`${nodeId} on ${node.nodeId} never reached the state; last ${JSON.stringify(last ?? null)}`);
}

async function publishedKey(peerUrl: string): Promise<string> {
    const body = await (await fetch(`${peerUrl}/.well-known/aimeat`)).json() as { data?: { public_key?: string } };
    assert(!!body.data?.public_key, `no published key at ${peerUrl}`);
    return body.data!.public_key!;
}

/** A node stopped and started again on the same database, with `change` to its settings; its operator signs in again. */
async function restart(node: NodeState, change: Partial<AimeatConfig> = {}): Promise<NodeState> {
    const { ownerName, ownerGhii } = node;
    await stop(node);
    const next = await start({ ...node.spec, settings: { ...node.spec.settings, ...change } });
    // The account is in the node's database; this is a sign-in, not a second setup.
    const tok = await ownerSignIn(next.baseUrl, ownerName);
    assert(tok.body.ok === true, `sign in after the restart: ${JSON.stringify(tok.body.error)}`);
    return Object.assign(next, { ownerName, ownerGhii, ownerToken: tok.body.data.token });
}
async function restartC(): Promise<void> { C = await restart(C); }

async function sendSupport(node: NodeState, token: string, subject: string, body: string) {
    return node.json('/v1/messages', { method: 'POST', headers: auth(token), body: JSON.stringify({ to: 'support@operators', subject, body }) });
}

console.log('\n=== AIMEAT Support upstream from settings E2E ===\n');

const ts = Date.now();
const C_ID = 'aimeat-test-001-supupc';
const F_ID = 'aimeat-test-001-supupf';
let V: NodeState; let C: NodeState; let D: NodeState; let F: NodeState; let E: NodeState;
let vKey = '';
let invite = '';
let ticketId = '';

console.log('Setup');
await test('Boot V (the upstream) and make an invite for C', async () => {
    V = await start(await nodeConfig(28691, 'aimeat-test-001-supupv', {}));
    await withOperator(V, `supupv${ts}`);
    vKey = await publishedKey(V.baseUrl);
    const r = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact', node_id: C_ID, label: 'place C' }),
    });
    assert(r.status === 201 && typeof r.body.data?.token === 'string', `invite: ${r.status} ${JSON.stringify(r.body)}`);
    invite = r.body.data.token;
});

console.log('\nPhase 1 — linked at start, no operator step');

await test('U1. C started with the settings is V\'s contact peer with support on, on both sides', async () => {
    C = await start(await nodeConfig(28692, C_ID, {
        supportUpstreamUrl: V.baseUrl, supportUpstreamNodeId: V.nodeId, supportUpstreamPublicKey: vKey, supportUpstreamInvite: invite,
    }));
    // The operator account only reads; nobody adds, activates or points anything.
    await withOperator(C, `supupc${ts}`);
    const onC = await peerWhen(C, V.nodeId, p => p.status === 'active');
    assert(onC.tier === 'contact', `tier on C: ${onC.tier}`);
    assert(onC.support_upstream === true, 'support upstream on, on C');
    const onV = (await peersOf(V)).find(p => p.node_id === C.nodeId);
    assert(onV?.status === 'active' && onV.tier === 'contact', `C on V: ${JSON.stringify(onV ?? null)}`);
    // The header bar's Support item reads this: C's support goes to V.
    const nav = await C.json('/v1/site/header-nav');
    assert(nav.body.data?.support === 'upstream', `C's bar offers Support to V: ${JSON.stringify(nav.body.data?.support)}`);
});

await test('U2. Nothing but messages crosses the link, on either side', async () => {
    for (const [node, other] of [[C, V], [V, C]] as [NodeState, NodeState][]) {
        const p = (await peersOf(node)).find(q => q.node_id === other.nodeId);
        assert(p.allow_messaging === true, `${other.nodeId} may message ${node.nodeId}`);
        for (const flag of ['share_catalogue', 'replicate_memory', 'allow_routing', 'allow_broadcast', 'allow_settlement', 'allow_federated_auth']) {
            assert(p[flag] === false, `${flag} is off for ${other.nodeId} on ${node.nodeId}, got ${p[flag]}`);
        }
        assert(p.peer_mode === 'private', `${other.nodeId} is not listed on ${node.nodeId}`);
    }
});

// The messages run before any other node starts: in one process the last node started holds the
// request signing key every node's outgoing request carries (auth/jwt.ts initNodeKeys), and C and V
// pinned each other's while C was the last.
console.log('\nPhase 2 — support reaches the upstream, the answer comes back');

await test('U3. A person on C writes to support@operators (the Support form, the chat link) and V holds the thread', async () => {
    const r = await sendSupport(C, C.ownerToken, 'Billing question', 'Which plan am I on?');
    assert(r.status === 201, `send: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.addressed_to === `support@${V.nodeId}`, `addressed to V's support, got ${r.body.data.addressed_to}`);
    ticketId = r.body.data.conversation_id;
    const convo = await V.json(`/v1/messages/conversations/${ticketId}`, { headers: auth(V.ownerToken) });
    assert(convo.body.data?.conversation?.alias === 'support@operators', `V's own support thread: ${JSON.stringify(convo.body.data)}`);
});

await test('U4. An agent on C writes to support@operators and reaches V too', async () => {
    const a = await C.json('/v1/agents', {
        method: 'POST', headers: auth(C.ownerToken),
        body: JSON.stringify({ name: `helper${ts}`, owner: C.ownerName, capabilities: ['memory'], scopes: ['messages:send', 'messages:read'] }),
    });
    assert(a.status === 201, `agent: ${a.status} ${JSON.stringify(a.body)}`);
    const gaii = a.body.data.agent.gaii;
    const timestamp = new Date().toISOString();
    const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(gaii + timestamp), Buffer.from(a.body.data.private_key, 'base64'))).toString('base64');
    const tok = await C.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: sig }) });
    const r = await sendSupport(C, tok.body.data.token, 'Storage', 'Writes fail.');
    assert(r.status === 201 && r.body.data.addressed_to === `support@${V.nodeId}`, `agent's support: ${JSON.stringify(r.body)}`);
});

await test('U5. V\'s operator answers and the answer is in the person\'s Messages on C', async () => {
    const reply = await V.json('/v1/messages', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ conversation_id: ticketId, body: 'You are on Solo.' }),
    });
    assert(reply.status === 201, `reply: ${reply.status} ${JSON.stringify(reply.body)}`);
    let got: any;
    for (let i = 0; i < 20 && !got; i++) {
        const inbox = await C.json('/v1/messages/inbox', { headers: auth(C.ownerToken) });
        got = (inbox.body.data?.messages ?? []).find((m: any) => m.conversationId === ticketId && /Solo/.test(m.body ?? ''));
        if (!got) await wait(250);
    }
    assert(!!got, 'the answer is in C\'s inbox, in the thread the person opened');
    assert(got.origin === 'federation', `it came over the wire, got ${got.origin}`);
});

// Jouni, 2026-12-23: a message sent while the support server is away waits in the existing retry, and the
// answer says so. V stops answering on its port and comes back on it, so its keys stay as they were.
await test('U5b. V is away: a support message waits, the answer says so on REST and on MCP, and V gets both when it answers again', async () => {
    const peers = livePeersOf<PeerInfo>(C_ID) as Map<string, PeerInfo>;
    const cycle = () => runHeartbeatCycle(C.config, C.storage, peers, undefined, { everyPeer: true });
    const closed = new Promise<void>(r => V.server.close(() => r()));
    V.server.closeAllConnections();
    await closed;
    for (let i = 0; i < 10; i++) await cycle();
    const away = (await peersOf(C)).find(p => p.node_id === V.nodeId);
    assert(away?.status === 'offline', `C sees that V does not answer: ${away?.status}`);

    const rest = await sendSupport(C, C.ownerToken, 'Outage', 'The page is slow today.');
    assert(rest.status === 201 && rest.body.data.addressed_to === `support@${V.nodeId}`, `it still goes to V's support: ${rest.status} ${JSON.stringify(rest.body)}`);
    assert(/does not answer right now/.test(rest.body.data.delivery_note ?? '') && rest.body.data.delivery_note.includes(V.nodeId), `the sender is told: ${JSON.stringify(rest.body.data)}`);
    assert(Date.parse(rest.body.data.waits_until) > Date.now() + 3600_000, `and until when: ${rest.body.data.waits_until}`);
    const agent = await makeAgent(C.baseUrl, { name: C.ownerName, token: C.ownerToken }, ['messages:send', 'messages:read'], `waits${ts}`);
    const session = await openSession(C.baseUrl, agent.token, 'support-waits');
    const chat = toolJson(await mcpRpc(session, 'tools/call', { name: 'aimeat_dm_send', arguments: { to: 'support@operators', subject: 'Outage in chat', body: 'Writes wait too.' } }));
    assert(/does not answer right now/.test(chat.delivery_note ?? ''), `the agent is told in chat: ${JSON.stringify(chat)}`);
    // Nothing went to C's own operators in the meantime: no ticket of C's own was opened.
    const own = await C.json(`/v1/messages/conversations/${rest.body.data.conversation_id}`, { headers: auth(C.ownerToken) });
    assert(!own.body.data?.conversation?.alias, `no local ticket: ${JSON.stringify(own.body.data?.conversation ?? null)}`);

    await new Promise<void>(r => { V.server.listen(V.port, '127.0.0.1', () => r()); });
    await cycle();
    assert((await peersOf(C)).find(p => p.node_id === V.nodeId)?.status === 'active', 'V answers again');
    for (const id of [rest.body.data.conversation_id, chat.conversation_id]) {
        // V stores the conversation first and its message after it, so the wait ends at the message.
        let onV: any;
        for (let i = 0; i < 40 && !onV?.messages?.length; i++) {
            if (i) await wait(250);
            onV = (await V.json(`/v1/messages/conversations/${id}`, { headers: auth(V.ownerToken) })).body.data;
        }
        assert(onV?.conversation?.alias === 'support@operators' && onV.messages?.length === 1,`V's operators have the ticket ${id}, once: ${JSON.stringify(onV ?? null).slice(0, 400)}`);
    }
    const next = await sendSupport(C, C.ownerToken, 'Later', 'All good now.');
    assert(next.status === 201 && next.body.data.delivery_note === undefined, `with V up the answer is as before: ${JSON.stringify(next.body.data)}`);
});

console.log('\nPhase 3 — a node the upstream should not accept');

await test('U6. REFUSED — a card with another key links nothing, on either side', async () => {
    const otherKey = Buffer.from(await ed.getPublicKeyAsync(ed.utils.randomSecretKey())).toString('base64');
    D = await start(await nodeConfig(28693, 'aimeat-test-001-supupd', {
        supportUpstreamUrl: V.baseUrl, supportUpstreamNodeId: V.nodeId, supportUpstreamPublicKey: otherKey,
    }));
    await withOperator(D, `supupd${ts}`);
    await wait(1500);
    assert(!(await peersOf(D)).some(p => p.node_id === V.nodeId), 'D holds no peer for V');
    assert(!(await peersOf(V)).some(p => p.node_id === D.nodeId), 'V holds no peer for D');
    const r = await sendSupport(D, D.ownerToken, 'Help', 'Is anyone there?');
    assert(r.status === 201 && !r.body.data.addressed_to, `support stays on D: ${JSON.stringify(r.body.data)}`);
});

await test('U7. REFUSED — an invite made for another node, and used, admits nothing: F waits for V\'s operator', async () => {
    F = await start(await nodeConfig(28694, F_ID, {
        supportUpstreamUrl: V.baseUrl, supportUpstreamNodeId: V.nodeId, supportUpstreamPublicKey: vKey, supportUpstreamInvite: invite,
    }));
    await withOperator(F, `supupf${ts}`);
    const onF = await peerWhen(F, V.nodeId, p => p.status === 'approved');
    assert(onF.support_upstream === true, 'F has decided its own side');
    assert(!(await peersOf(V)).some(p => p.node_id === F.nodeId), 'V did not admit F');
    const reqs = await V.json('/v1/admin/peering/requests', { headers: auth(V.ownerToken) });
    const asked = (reqs.body.data?.requests ?? []).find((q: any) => q.from_node_id === F.nodeId || q.fromNodeId === F.nodeId);
    assert(!!asked, `V's operator sees F's request: ${JSON.stringify(reqs.body.data)}`);
    const r = await sendSupport(F, F.ownerToken, 'Help', 'Waiting');
    assert(r.status === 201 && !r.body.data.addressed_to, `support stays on F until V allows it: ${JSON.stringify(r.body.data)}`);
});

console.log('\nPhase 4 — the buyer decides on their own node');

await test('U7b. REFUSED — an account on C that is not its operator cannot switch support off', async () => {
    const other = await registerOwner(C.baseUrl, `supupx${ts}`);
    const r = await C.json(`/v1/federation/peers/${V.nodeId}`, {
        method: 'PUT', headers: auth(other.token), body: JSON.stringify({ support_upstream: false }),
    });
    expectRefusal(r, 403);
    const onC = (await peersOf(C)).find(p => p.node_id === V.nodeId);
    assert(onC?.support_upstream === true, `support still reaches V: ${JSON.stringify(onC ?? null)}`);
});

await test('U8. The buyer switches support to V off, and it stays off over a restart', async () => {
    const off = await C.json(`/v1/federation/peers/${V.nodeId}`, {
        method: 'PUT', headers: auth(C.ownerToken), body: JSON.stringify({ support_upstream: false }),
    });
    assert(off.status === 200 && off.body.data.support_upstream === false, `off: ${JSON.stringify(off.body)}`);
    await restartC();
    await wait(1500);
    const onC = (await peersOf(C)).find(p => p.node_id === V.nodeId);
    assert(onC?.support_upstream === false, `still off after the restart: ${JSON.stringify(onC ?? null)}`);
    const r = await sendSupport(C, C.ownerToken, 'Local', 'To my own operators');
    assert(r.status === 201 && !r.body.data.addressed_to, `support is local: ${JSON.stringify(r.body.data)}`);
});

await test('U9. Removing V is a switch-off too: no link comes back at the next start', async () => {
    const del = await C.json(`/v1/federation/peers/${V.nodeId}`, { method: 'DELETE', headers: auth(C.ownerToken) });
    assert(del.status === 200, `remove: ${del.status} ${JSON.stringify(del.body)}`);
    await restartC();
    await wait(1500);
    // An ordinary removal leaves the row leaving (depeering) for its grace period; start must not
    // bring it back to active or point support at it.
    const onC = (await peersOf(C)).find(p => p.node_id === V.nodeId);
    assert(!onC || (onC.status !== 'active' && onC.support_upstream !== true), `V is not linked again: ${JSON.stringify(onC ?? null)}`);
    const r = await sendSupport(C, C.ownerToken, 'Local again', 'To my own operators');
    assert(r.status === 201 && !r.body.data.addressed_to, `support is local: ${JSON.stringify(r.body.data)}`);
});

console.log('\nPhase 5 — a node without the settings');

await test('U10. E without the settings links nothing and keeps support local, as before', async () => {
    E = await start(await nodeConfig(28695, 'aimeat-test-001-supupe', {}));
    await withOperator(E, `supupe${ts}`);
    await wait(1000);
    assert((await peersOf(E)).length === 0, 'E has no peer');
    const nav = await E.json('/v1/site/header-nav');
    assert(nav.body.data?.support !== 'upstream', `E's bar offers no support server: ${JSON.stringify(nav.body.data?.support)}`);
    const r = await sendSupport(E, E.ownerToken, 'Help', 'Local');
    assert(r.status === 201 && !r.body.data.addressed_to, `support is local on E: ${JSON.stringify(r.body.data)}`);
});

console.log('\nPhase 6 — the operator\'s own choices: this node as its support node, and Support off');

await test('U11. E named as its own support node links nothing, and its bar offers the form to its own operators', async () => {
    E = await restart(E, { supportUpstreamNodeId: E.nodeId });
    await wait(1000);
    assert((await peersOf(E)).length === 0, 'E links to nobody');
    const nav = await E.json('/v1/site/header-nav');
    assert(nav.body.data?.support === 'local', `E's bar offers Support to its own operators: ${JSON.stringify(nav.body.data?.support)}`);
    const r = await sendSupport(E, E.ownerToken, 'Help', 'To my own operators');
    assert(r.status === 201 && !r.body.data.addressed_to, `support is local on E: ${JSON.stringify(r.body.data)}`);
});

await test('U12. With Support switched off the bar offers nothing, and support@operators still works', async () => {
    E = await restart(E, { supportEnabled: false });
    const nav = await E.json('/v1/site/header-nav');
    assert(nav.body.data?.support === null, `no Support item: ${JSON.stringify(nav.body.data?.support)}`);
    const r = await sendSupport(E, E.ownerToken, 'Help', 'Still here');
    assert(r.status === 201, `support@operators still answers: ${r.status} ${JSON.stringify(r.body)}`);
    // C, linked to V and with Support off, keeps the link and loses only the item.
    C = await restart(C, { supportEnabled: false });
    const navC = await C.json('/v1/site/header-nav');
    assert(navC.body.data?.support === null, `no Support item on C: ${JSON.stringify(navC.body.data?.support)}`);
});

for (const n of [V!, C!, D!, F!, E!]) if (n) n.server.close();
finish();
