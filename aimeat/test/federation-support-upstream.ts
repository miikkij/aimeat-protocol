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
 *   v1.1.0 — 2026-12-11 — U11 a node named as its own support node, U12 Support switched off.
 *   v1.0.0 — 2026-12-11 — Initial (wish-myyty-paikka-k-ynnistyy-tukiyhteys-valmiina-ja-yl-palkissa-o).
 */

// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=federation-support-upstream

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig, type AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import { setupOperator as registerOperator, ownerSignIn, registerOwner } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { test, assert, json, expectRefusal, finish } from './helpers/harness.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

type Json = (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
interface NodeState {
    server: Server; scheduler: { stop(): void }; baseUrl: string; nodeId: string; port: number; config: AimeatConfig;
    ownerName: string; ownerGhii: string; ownerToken: string; json: Json;
}
type Upstream = Partial<Pick<AimeatConfig, 'supportUpstreamUrl' | 'supportUpstreamNodeId' | 'supportUpstreamPublicKey' | 'supportUpstreamInvite'>>;

/** The harness's request, aimed at one of this suite's own nodes. */
const makeJson = (baseUrl: string): Json => (path, opts = {}) => json(`${baseUrl}${path}`, opts);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));

/** A node's config on its own database (a file or PostgreSQL, so a restart finds the same data). */
async function nodeConfig(port: number, nodeId: string, upstream: Upstream): Promise<AimeatConfig> {
    process.env.AIMEAT_PORT = String(port);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = randomBytes(16).toString('base64url');
    process.env.AIMEAT_NODE_ID = nodeId;
    process.env.AIMEAT_BASE_URL = `http://127.0.0.1:${port}`;
    const { config } = loadConfig({});
    Object.assign(config, {
        port, nodeId, baseUrl: `http://127.0.0.1:${port}`, devMode: true, testMode: true,
        adminPassword: process.env.AIMEAT_ADMIN_PASSWORD,
        supportUpstreamUrl: '', supportUpstreamNodeId: '', supportUpstreamPublicKey: '', supportUpstreamInvite: '',
        ...upstream,
    });
    Object.assign(config, (await ownNodeDb(`supup-${port}`)).config);
    return config;
}

const started: NodeState[] = [];

/**
 * Start a node. The token signing key is one per process (auth/jwt.ts initNodeKeys), so every start
 * ends the tokens minted before it: each operator already signed in signs in again.
 */
async function start(config: AimeatConfig): Promise<NodeState> {
    const { app, scheduler } = await createServer(config);
    const server = await new Promise<Server>(resolve => { const s = app.listen(config.port, '127.0.0.1', () => resolve(s)); });
    const node: NodeState = {
        server, scheduler, baseUrl: config.baseUrl, nodeId: config.nodeId, port: config.port, config,
        ownerName: '', ownerGhii: '', ownerToken: '', json: makeJson(config.baseUrl),
    };
    for (let i = started.length - 1; i >= 0; i--) if (started[i].nodeId === config.nodeId) started.splice(i, 1);
    started.push(node);
    for (const other of started) {
        if (!other.ownerName || other === node) continue;
        const tok = await ownerSignIn(other.baseUrl, other.ownerName);
        assert(tok.body.ok === true, `sign in on ${other.nodeId}: ${JSON.stringify(tok.body.error)}`);
        other.ownerToken = tok.body.data.token;
    }
    return node;
}

async function stop(node: NodeState): Promise<void> {
    node.scheduler.stop();
    await new Promise<void>(resolve => node.server.close(() => resolve()));
}

async function withOperator(node: NodeState, name: string): Promise<void> {
    const op = await registerOperator(node.baseUrl, node.config.adminPassword!, name);
    node.ownerName = name;
    node.ownerGhii = `${name}@${node.nodeId}`;
    node.ownerToken = op.token;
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
    const next = await start({ ...node.config, ...change });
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
