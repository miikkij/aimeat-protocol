// E2E Tests for the Connector Forward Tunnel — Phase 1 (agent → server)
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=connect-tunnel
//
// Covers: connect/handshake, forward GET+POST under scope, scope-enforcement
// invariant (rejected identically to a direct call), forward-proxy parity
// invariant (same status + envelope as direct HTTP), single-socket invariant
// (exactly one active connection after N calls + replacement on reconnect),
// malformed-frame rejection, heartbeat, reconnect, and upgrade auth (non-agent
// / invalid tokens rejected).
// 2026-10-09: Phase 1b, the single-use socket ticket (POST /v1/ws/ticket): it opens the
// tunnel once as the agent that minted it, with that agent's scopes, and a realtime or
// owner ticket does not open it (secrets audit 2026-10-09, d3).
// 2026-11-15: Audit M182, test 7b: the stats route refuses a non-operator owner and the operator's
// '*' agent. Audit L041: tests 9 and 13 poll the stats route instead of a fixed 150 ms sleep.

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { TunnelClient } from './helpers/tunnel-harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) =>
  new Uint8Array(createHash('sha512').update(m).digest());

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }

async function json(path: string, opts: RequestInit = {}): Promise<{ status: number; body: any }> {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() : { _raw: await res.text() };
  return { status: res.status, body };
}

async function signMsg(privB64: string, message: string): Promise<string> {
  const sig = await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privB64, 'base64'));
  return Buffer.from(sig).toString('base64');
}
async function getToken(gaii: string, priv: string): Promise<string> {
  const ts = new Date().toISOString();
  const signature = await signMsg(priv, gaii + ts);
  const payload = { gaii, timestamp: ts, signature };
  const { body } = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify(payload) });
  assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
  return body.data.token;
}

// ─── State ───
const ownerName = `tunowner${Date.now()}`;
let ownerToken = '';      // first owner → operator role (used for the stats route)
let fullAgentToken = '';  // scopes: '*'
let liteAgentToken = '';  // scopes: ['memory:read'] — for the scope-enforcement invariant
let litePrivKey = '';     // kept so a test can mint a FRESH token after the owner changes its scopes

console.log('\n=== AIMEAT Connector Forward Tunnel E2E (Phase 1) ===\n');

// ─── Setup ───
console.log('Setup — Owner & Agents');
await test('Register owner (operator)', async () => {
  ownerToken = (await registerOwner(BASE, ownerName)).token;
});

await test('Register full-scope agent', async () => {
  const { status, body } = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: 'fullbot', owner: ownerName, capabilities: ['memory'], scopes: ['*'] }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  fullAgentToken = await getToken(body.data.agent.gaii, body.data.private_key);
});

await test('Register read-only agent', async () => {
  const { status, body } = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
    body: JSON.stringify({ name: 'litebot', owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
  });
  assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
  litePrivKey = body.data.private_key;
  liteAgentToken = await getToken(body.data.agent.gaii, litePrivKey);
});

// ─── Phase 1: Connect & handshake ───
console.log('\nPhase 1 — Connect & handshake');

await test('1. Connect → welcome handshake with protocol version + heartbeat hint', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  assert(t.welcome !== null, 'received welcome');
  const p = t.welcome!.payload as any;
  assert(p.protocol_version === '1.0', `protocol_version: ${p?.protocol_version}`);
  assert(typeof p.heartbeat_interval_ms === 'number', 'heartbeat_interval_ms present');
  assert(typeof p.reconnect_hint === 'object', 'reconnect_hint present');
  await t.close();
});

await test('2. Upgrade rejects an owner (non-agent) token', async () => {
  let refusal = 'opened';
  try { await TunnelClient.connect(BASE, ownerToken); } catch (err: any) { refusal = err.message; }
  assert(refusal.startsWith('HTTP 403'), `owner token must be rejected at upgrade with 403: "${refusal}"`);
});

await test('3. Upgrade rejects an invalid token', async () => {
  let refusal = 'opened';
  try { await TunnelClient.connect(BASE, 'not-a-jwt'); } catch (err: any) { refusal = err.message; }
  assert(refusal === 'HTTP 401 INVALID_TOKEN', `invalid token must be rejected at upgrade with 401: "${refusal}"`);
});

// ─── Phase 1b: The socket ticket (secrets audit 2026-10-09, d3) ───
console.log('\nPhase 1b — Socket tickets');

async function mintTicket(token: string, socket = 'connect-tunnel'): Promise<string> {
  const { status, body } = await json('/v1/ws/ticket', {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ socket }),
  });
  assert(status === 200 && typeof body.data?.ticket === 'string', `ticket mint ${status}: ${JSON.stringify(body)}`);
  return body.data.ticket;
}
async function refusal(open: () => Promise<TunnelClient>): Promise<string> {
  try { const t = await open(); await t.close(); return 'opened'; } catch (err: any) { return err.message; }
}

await test('3a. A ticket opens the tunnel as the agent that minted it, and only once', async () => {
  const ticket = await mintTicket(fullAgentToken);
  const t = await TunnelClient.connect(BASE, fullAgentToken, { ticket });
  assert(t.welcome !== null, 'received welcome over a ticket');
  // The pinned identity is the minting agent's, scopes included: a full-scope write goes through.
  const w = await t.request('POST', '/v1/memory', { body: { key: `tunnel.ticket.${Date.now()}`, value: { via: 'ticket' } } });
  // A new key is created: 201.
  assert(w.status === 201, `write over a ticket-opened tunnel: ${w.status} ${JSON.stringify(w.body)}`);
  assert(String(w.body.data?.owner_gaii).startsWith('fullbot#'), `the write must land as the minting agent: ${w.body.data?.owner_gaii}`);
  await t.close();
  const replay = await refusal(() => TunnelClient.connect(BASE, fullAgentToken, { ticket }));
  assert(replay === 'HTTP 401 INVALID_TICKET', `a spent ticket must be refused: "${replay}"`);
});

await test('3b. A ticket carries its own agent\'s scopes, not another agent\'s', async () => {
  // Minted by the read-only agent: the tunnel acts as that agent, so the write is refused exactly as
  // its direct call would be, even though the harness was handed the full agent's token as well.
  const ticket = await mintTicket(liteAgentToken);
  const t = await TunnelClient.connect(BASE, fullAgentToken, { ticket });
  const w = await t.request('POST', '/v1/memory', { body: { key: 'denied.ticket', value: { x: 1 } } });
  assert(w.status === 403 && w.body.error?.code === 'SCOPE_DENIED', `the lite agent's ticket wrote: ${w.status} ${JSON.stringify(w.body)}`);
  await t.close();
});

await test('3c. A realtime ticket does not open the connect tunnel (401 TICKET_WRONG_SOCKET)', async () => {
  const ticket = await mintTicket(fullAgentToken, 'realtime');
  const r = await refusal(() => TunnelClient.connect(BASE, fullAgentToken, { ticket }));
  assert(r === 'HTTP 401 TICKET_WRONG_SOCKET', `a realtime ticket on the connect tunnel: "${r}"`);
});

await test('3d. An owner\'s ticket is refused here as the owner\'s token is (403)', async () => {
  const ticket = await mintTicket(ownerToken);
  const r = await refusal(() => TunnelClient.connect(BASE, ownerToken, { ticket }));
  assert(r.startsWith('HTTP 403'), `an owner ticket must be refused with 403: "${r}"`);
});

// ─── Phase 2: Forward dispatch + parity ───
console.log('\nPhase 2 — Forward dispatch & parity');

await test('4. Forward GET executes under the agent scopes', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  const r = await t.request('GET', '/v1/memory');
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body)}`);
  assert(r.body.ok === true && r.body.protocol === 'aimeat', 'envelope returned over tunnel');
  await t.close();
});

await test('5. Forward-proxy parity — GET /v1/memory == direct HTTP', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  const viaTunnel = await t.request('GET', '/v1/memory');
  const direct = await json('/v1/memory', { headers: { Authorization: `Bearer ${fullAgentToken}` } });
  assert(viaTunnel.status === direct.status, `status parity: tunnel ${viaTunnel.status} vs direct ${direct.status}`);
  assert(viaTunnel.body.ok === direct.body.ok, 'ok parity');
  assert(sameJson(viaTunnel.body.data, direct.body.data), 'data envelope parity');
  await t.close();
});

await test('6. Forward POST writes a key; visible via direct read (round-trip)', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  const key = `tunnel.roundtrip.${Date.now()}`;
  const w = await t.request('POST', '/v1/memory', { body: { key, value: { via: 'tunnel' } } });
  assert(w.status === 200 || w.status === 201, `write status ${w.status}: ${JSON.stringify(w.body)}`);
  const direct = await json(`/v1/memory/${encodeURIComponent(key)}`, { headers: { Authorization: `Bearer ${fullAgentToken}` } });
  assert(direct.status === 200, `direct read status ${direct.status}`);
  assert(direct.body.data?.value?.via === 'tunnel', 'value written via tunnel is readable directly');
  await t.close();
});

await test('7. Scope-enforcement invariant — forward POST rejected identically to direct', async () => {
  const t = await TunnelClient.connect(BASE, liteAgentToken);
  const viaTunnel = await t.request('POST', '/v1/memory', { body: { key: 'denied.key', value: { x: 1 } } });
  const direct = await json('/v1/memory', { method: 'POST', headers: { Authorization: `Bearer ${liteAgentToken}` }, body: JSON.stringify({ key: 'denied.key', value: { x: 1 } }) });
  assert(viaTunnel.status === 403, `tunnel status ${viaTunnel.status} (expected 403)`);
  assert(direct.status === 403, `direct status ${direct.status} (expected 403)`);
  assert(viaTunnel.status === direct.status, 'status parity on scope denial');
  assert(viaTunnel.body.error?.code === direct.body.error?.code, `error code parity: ${viaTunnel.body.error?.code} vs ${direct.body.error?.code}`);
  assert(viaTunnel.body.error?.code === 'SCOPE_DENIED', `expected SCOPE_DENIED, got ${viaTunnel.body.error?.code}`);
  await t.close();
});

// ─── Phase 3: Single-socket invariant ───
console.log('\nPhase 3 — Single-socket invariant');

async function activeConnections(): Promise<number> {
  const { status, body } = await json('/v1/connect/tunnel/stats', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `stats status ${status}: ${JSON.stringify(body)}`);
  return body.data.stats.activeConnections;
}

/** Poll the stats route until the count equals `want` or a 3 s deadline passes; the last count is returned. */
async function activeConnectionsSettled(want: number): Promise<number> {
  const until = Date.now() + 3000;
  let n = await activeConnections();
  while (n !== want && Date.now() < until) {
    await sleep(50);
    n = await activeConnections();
  }
  return n;
}

// ownerToken reads the stats only because it registered first and so became the operator. A second
// owner, and the operator's own agent (whose '*' does not carry operator:admin), are refused.
await test('7b. The tunnel stats route refuses a non-operator owner and an agent without operator:admin', async () => {
  const other = await registerOwner(BASE, `tunother${Date.now()}`);
  const asOwner = await json('/v1/connect/tunnel/stats', { headers: { Authorization: `Bearer ${other.token}` } });
  assert(asOwner.status === 403 && asOwner.body.error?.code === 'ACCESS_DENIED', `second owner read the stats: ${asOwner.status} ${JSON.stringify(asOwner.body.error ?? asOwner.body.data)}`);
  const asAgent = await json('/v1/connect/tunnel/stats', { headers: { Authorization: `Bearer ${fullAgentToken}` } });
  assert(asAgent.status === 403 && asAgent.body.error?.code === 'SCOPE_DENIED', `the '*' agent read the stats: ${asAgent.status} ${JSON.stringify(asAgent.body.error ?? asAgent.body.data)}`);
});

await test('8. Exactly one active connection after N forwarded calls', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  for (let i = 0; i < 8; i++) {
    const r = await t.request('GET', '/v1/memory');
    assert(r.status === 200, `call ${i} status ${r.status}`);
  }
  const active = await activeConnections();
  assert(active === 1, `expected exactly 1 active connection, got ${active}`);
  await t.close();
});

await test('9. A second socket for the same agent replaces the first (still one)', async () => {
  const a = await TunnelClient.connect(BASE, fullAgentToken);
  await a.request('GET', '/v1/memory');
  const b = await TunnelClient.connect(BASE, fullAgentToken);  // replaces a
  await b.request('GET', '/v1/memory');
  const active = await activeConnectionsSettled(1);  // the replaced socket's close propagates
  assert(active === 1, `expected 1 after replacement, got ${active}`);
  await b.close();
});

// ─── Phase 4: Frames — malformed, heartbeat, reconnect ───
console.log('\nPhase 4 — Frame handling');

await test('10. Malformed (non-JSON) frame rejected with an error frame', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  t.sendRaw('this is not json');
  const err = await t.waitForError(1000);
  assert(err !== null, 'received an error frame');
  assert(err!.code === 'BAD_FRAME', `error code: ${err!.code}`);
  // Connection stays usable after a bad frame
  const r = await t.request('GET', '/v1/memory');
  assert(r.status === 200, `still usable after bad frame: ${r.status}`);
  await t.close();
});

await test('11. request frame missing a path rejected with an error frame', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  t.sendRaw(JSON.stringify({ type: 'request', id: 'x1', method: 'GET' }));
  const err = await t.waitForError(1000);
  assert(err !== null, 'received an error frame for bad request');
  assert(err!.code === 'BAD_REQUEST_FRAME', `error code: ${err!.code}`);
  await t.close();
});

await test('11a. SSRF guard — protocol-relative path to an off-host origin rejected', async () => {
  // `//evil.example/...` passes startsWith('/') but resolves off-loopback. The
  // manager must reject it (else it would fetch an arbitrary host WITH the
  // agent's bearer). No error frame leaks the target; it is a BAD_REQUEST_FRAME.
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  for (const p of ['//evil.example/v1/memory', '//169.254.169.254/latest/meta-data']) {
    t.sendRaw(JSON.stringify({ type: 'request', id: `ssrf-${p}`, method: 'GET', path: p }));
    const err = await t.waitForError(1000);
    assert(err !== null, `received an error frame for ${p}`);
    assert(err!.code === 'BAD_REQUEST_FRAME', `error code for ${p}: ${err!.code}`);
  }
  // Socket still usable for a legitimate on-host call afterwards.
  const ok = await t.request('GET', '/v1/memory');
  assert(ok.status === 200, `still usable after SSRF rejection: ${ok.status}`);
  await t.close();
});

await test('11b. Unsupported HTTP method rejected', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  t.sendRaw(JSON.stringify({ type: 'request', id: 'm1', method: 'CONNECT', path: '/v1/memory' }));
  const err = await t.waitForError(1000);
  assert(err !== null, 'received an error frame for bad method');
  assert(err!.code === 'BAD_REQUEST_FRAME', `error code: ${err!.code}`);
  await t.close();
});

await test('12. Heartbeat → heartbeat_ack', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  const ack = await t.heartbeat();
  assert(ack.type === 'heartbeat_ack', `got ${ack.type}`);
  await t.close();
});

await test('13. Reconnect after an abrupt drop; forward still works', async () => {
  const t1 = await TunnelClient.connect(BASE, fullAgentToken);
  await t1.request('GET', '/v1/memory');
  t1.drop();
  await sleep(150);
  const t2 = await TunnelClient.connect(BASE, fullAgentToken);
  assert(t2.welcome !== null, 'reconnect received welcome');
  const r = await t2.request('GET', '/v1/memory');
  assert(r.status === 200, `post-reconnect forward status ${r.status}`);
  const active = await activeConnectionsSettled(1);
  assert(active === 1, `expected 1 active after reconnect, got ${active}`);
  await t2.close();
});

// ─── Phase 4: the ack dedup set is bounded ───
console.log('\nPhase 4 — In-session ack dedup is capped');

async function tunnelStats(): Promise<any> {
  const { status, body } = await json('/v1/connect/tunnel/stats', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `stats status ${status}: ${JSON.stringify(body)}`);
  return body.data.stats;
}

await test('13. A long-lived socket cannot grow its ack set without limit', async () => {
  // The dedup set used to hold every id acked on the socket and clear only on disconnect, so a
  // serve daemon that stays connected for a day grew it forever (memory trace 2026-08-19: this was
  // the node's largest growing structure). 700 acks on ONE socket must leave at most the window.
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  const before = await tunnelStats();
  for (let i = 0; i < 700; i++) t.ack(`fake-delivery-${i}-${Date.now()}`);
  await sleep(1500);   // frames are fire-and-forget; let the server drain them

  const after = await tunnelStats();
  assert(after.acksTotal - before.acksTotal >= 700, `server saw the acks (${before.acksTotal} → ${after.acksTotal})`);
  assert(typeof after.ackDedupEntries === 'number', 'stats report ackDedupEntries');
  // Old code: 700. The cap is 500, and one other socket may hold a few entries of its own.
  assert(after.ackDedupEntries <= 520, `ack dedup set must stay capped, got ${after.ackDedupEntries}`);
  await t.close();
});

await test('14. The dedup set is released when the socket closes', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  for (let i = 0; i < 50; i++) t.ack(`closing-${i}`);
  await sleep(800);
  await t.close();
  await sleep(500);
  const s = await tunnelStats();
  assert(s.ackDedupEntries === 0, `no entries remain once every socket is closed, got ${s.ackDedupEntries}`);
});

// ─── Phase 6: the socket is liveness on the owner's own list ───
console.log('\nPhase 6 — The fleet list reads the socket');

/** The health verdict this owner's agent list gives for one agent. */
async function healthOf(agentName: string): Promise<any> {
  const { status, body } = await json('/v1/agents', { headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `agents status ${status}: ${JSON.stringify(body)}`);
  const row = (body.data.agents as any[]).find(a => a.name === agentName);
  assert(!!row, `${agentName} is in the list`);
  return row.health;
}

await test('15. An agent holding a socket is delivered to down it, not by polling', async () => {
  // The one the workflow fix (3613167ea) also turned on: an agent whose runtime exists only while
  // a worker runs has an old lastSeen and is a second away from working. Nothing else in this
  // response can say so, so the route has to ask the tunnel.
  const before = await healthOf('fullbot');
  assert(before.delivery.channel === 'polling', `unconnected reads as polling, got ${before.delivery.channel}`);

  const t = await TunnelClient.connect(BASE, fullAgentToken);
  await sleep(300);
  const during = await healthOf('fullbot');
  assert(during.delivery.channel === 'socket', `connected reads as socket, got ${during.delivery.channel}`);

  await t.close();
  await sleep(500);
  const after = await healthOf('fullbot');
  assert(after.delivery.channel === 'polling', `the socket is gone, so the claim goes with it, got ${after.delivery.channel}`);
});

await test('16. The socket is read per agent, so a sibling\'s connection says nothing about this one', async () => {
  const t = await TunnelClient.connect(BASE, fullAgentToken);
  await sleep(300);
  const lite = await healthOf('litebot');
  assert(lite.delivery.channel !== 'socket', `litebot holds no socket of its own, got ${lite.delivery.channel}`);
  await t.close();
  await sleep(300);
});

// ─── A permission granted reaches the agent that is already running ───
console.log('\nPhase 8 — a scope change reaches a live socket');
// crewaimeat, 2026-09-06: an owner granted `messages:read` from the dashboard and the running agent
// never got it. A minted token carries the scopes of the moment it was minted and the connector holds
// it for up to an hour, so GET /v1/agents said the agent held the word while every call it made was
// refused for lacking it. The remedy found in the field was restarting the serve daemon.

await test('19. A granted scope does NOT take effect on the pinned credential, and the frame says so', async () => {
    // The shape production has: one socket opened by one identity, with the agent whose permissions
    // change riding it as a passenger. That is the branch the connector's scopes_changed handler
    // takes (identities.get(agent) -> sendAttach), so it is the branch the test has to exercise.
    const gaii = `litebot#${ownerName}@${NODE_ID}`;
    const t = await TunnelClient.connect(BASE, fullAgentToken);
    assert((t.welcome!.payload as any)?.multiplex === true, 'the node must advertise multiplex');
    const joined = await t.attach(gaii, liteAgentToken);
    assert(joined.type === 'attached', `attach: ${joined.type} ${joined.message ?? ''}`);
    const before = t.authRevokeds.length;

    const refusedFirst = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(refusedFirst.status === 403, `expected 403 before the grant, got ${refusedFirst.status}`);

    const patch = await json('/v1/agents/litebot/scopes', {
        method: 'PATCH', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ scopes: ['memory:read', 'messages:read'] }),
    });
    assert(patch.status === 200, `scope patch ${patch.status}: ${JSON.stringify(patch.body)}`);

    const frame = await t.waitForScopesChanged(2000);
    assert(frame !== null, 'the live socket must be told its permissions changed');
    assert(frame!.agent === gaii, `the frame names the identity, got ${frame!.agent}`);
    // A GRANT must never travel on the revocation channel: auth_revoked stops an identity, so
    // gaining a permission would kill the agent that gained it.
    assert(t.authRevokeds.length === before, `a grant must not arrive as auth_revoked (${before} -> ${t.authRevokeds.length})`);

    // THIS IS THE ASSERTION THAT WOULD HAVE CAUGHT THE FIRST ATTEMPT AT THIS FIX. The node
    // authorizes a forwarded call against the token pinned when this identity attached, so the
    // record and the tool list being right changes nothing here: the same call is still refused.
    // Clearing the connector's own mint cache - which is all the first version did - could not have
    // helped, and the test that shipped with it asserted only that a frame had arrived.
    const stillRefused = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(stillRefused.status === 403, `the pinned credential must still refuse, got ${stillRefused.status}`);

    // And this is what the connector does now: mint a fresh token and RE-ATTACH, which is what
    // replaces the node's pinned copy (handleAttach overwrites conn.rawToken).
    const fresh = await getToken(gaii, litePrivKey);
    const reattached = await t.attach(gaii, fresh);
    assert(reattached.type === 'attached', `re-attach refused: ${JSON.stringify(reattached)}`);

    const allowed = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(allowed.status === 200, `after the re-attach the permission must apply, got ${allowed.status}: ${JSON.stringify(allowed.body).slice(0, 160)}`);
    await t.close();
});

// FAILED FIRST: on crew77 the record held 44 words and the connector's calls still carried 5 (agent's
// call refused "exchange:invoke required"): the store place's default said nothing to the live socket.
await test('19b. A store place\'s default reaches a connector that attached before it, and applies once re-attached', async () => {
    const reg = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: 'placebot', owner: ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(reg.status === 201, `agent: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const key = reg.body.data.private_key as string;
    const t = await TunnelClient.connect(BASE, fullAgentToken);
    const narrow = await getToken(gaii, key);
    const joined = await t.attach(gaii, narrow);
    assert(joined.type === 'attached', `attach: ${joined.type} ${joined.message ?? ''}`);
    const refused = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(refused.status === 403, `expected 403 before the default, got ${refused.status}`);

    const setPlan = (value: string) => json('/v1/admin/config', { method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ changes: [{ path: 'site.purchase_plan', value }] }) });
    const on = await setPlan('Solo');
    assert(on.status === 200, `plan: ${on.status} ${JSON.stringify(on.body?.error)}`);
    try {
        // A run's mint is what applies the default: the connector's own token is still the old one.
        const wide = await getToken(gaii, key);
        const frame = await t.waitForScopesChanged(2000);
        assert(frame !== null && frame.agent === gaii, `the live socket must be told, got ${JSON.stringify(frame)}`);
        const still = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
        assert(still.status === 403, `the pinned token still refuses until it is replaced, got ${still.status}`);
        const again = await t.attach(gaii, wide);
        assert(again.type === 'attached', `re-attach: ${again.type} ${again.message ?? ''}`);
        const allowed = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
        assert(allowed.status === 200, `after the re-attach the default must apply, got ${allowed.status}`);
        // The fresh mint adds nothing, so it asks for nothing: a connector does not loop on this frame.
        await getToken(gaii, key);
        assert((await t.waitForScopesChanged(500)) === null, 'a mint that adds no word must send no frame');
    } finally {
        await setPlan('');
        await t.close();
    }
});

await test('20. A REMOVED scope is told the same way, and stops applying once re-attached', async () => {
    // The gap is two-way and this is the serious half: a permission taken away went on being
    // honoured for the rest of the pinned token's life, and nobody reported it.
    const gaii = `litebot#${ownerName}@${NODE_ID}`;
    const granted = await getToken(gaii, litePrivKey);   // minted while it still holds messages:read
    const t = await TunnelClient.connect(BASE, fullAgentToken);
    const joined = await t.attach(gaii, granted);
    assert(joined.type === 'attached', `attach: ${joined.type} ${joined.message ?? ''}`);
    const ok = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(ok.status === 200, `the agent holds the word to begin with, got ${ok.status}`);

    const patch = await json('/v1/agents/litebot/scopes', {
        method: 'PATCH', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ scopes: ['memory:read'] }),
    });
    assert(patch.status === 200, `scope patch ${patch.status}`);
    const frame = await t.waitForScopesChanged(2000);
    assert(frame !== null, 'a revocation of one word is told the same way');
    assert(t.authRevokeds.length === 0, 'still not auth_revoked - the agent keeps running, it re-attaches');

    // The pinned token still carries the removed word until the identity re-attaches. That window is
    // what this frame exists to close, and the re-attach is what closes it.
    const fresh = await getToken(gaii, litePrivKey);
    const reattached = await t.attach(gaii, fresh);
    assert(reattached.type === 'attached', `re-attach refused: ${JSON.stringify(reattached)}`);
    const refused = await t.request('GET', '/v1/messages/agent-inbox', { agent: gaii });
    assert(refused.status === 403, `the removed permission must stop applying, got ${refused.status}`);
    await t.close();
});

// ─── Phase 5: erasing an account ends its live connections ───
// secaudit2026nov08b round 15 (owner-erasure.ts:eraseOwner/tunnel-sockets-not-detached and
// eraseOwner/mcp-sessions-not-closed): the erasure ended the credentials in storage, but the agent's
// open tunnel socket and its open MCP notification stream stayed, keyed by a GAII the released name
// produces again for the next account of that name.
console.log('\nPhase 5 — Erasing an account ends its live connections');

async function newAccountWithHelper(name: string): Promise<{ owner: string; agent: string }> {
  const owner = (await registerOwner(BASE, name)).token;
  const { status, body } = await json('/v1/agents', {
    method: 'POST', headers: { Authorization: `Bearer ${owner}` },
    body: JSON.stringify({ name: 'helper', owner: name, capabilities: ['memory'], scopes: ['*'] }),
  });
  assert(status === 201, `agent status ${status}: ${JSON.stringify(body)}`);
  return { owner, agent: await getToken(body.data.agent.gaii, body.data.private_key) };
}

/** A 2025-era MCP session and its open GET notification stream: whether it ended within `ms`, and a stop. */
async function openMcpStream(agentToken: string): Promise<{ endedWithin: (ms: number) => Promise<boolean>; stop: () => Promise<void> }> {
  const init = await fetch(`${BASE}/v1/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${agentToken}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'erasure probe', version: '1.0.0' } } }),
  });
  await init.body?.cancel().catch(() => { /* the answer is not needed */ });
  const sessionId = init.headers.get('mcp-session-id');
  assert(init.status === 200 && !!sessionId, `mcp initialize ${init.status}`);
  const stream = await fetch(`${BASE}/v1/mcp`, {
    headers: { Accept: 'text/event-stream', 'mcp-session-id': sessionId!, Authorization: `Bearer ${agentToken}` },
  });
  assert(stream.status === 200 && !!stream.body, `mcp GET stream ${stream.status}`);
  const reader = stream.body!.getReader();
  let ended = false;
  const drained = (async () => { for (;;) { const r = await reader.read().catch(() => ({ done: true })); if (r.done) { ended = true; return; } } })();
  return {
    endedWithin: async (ms: number) => { await Promise.race([drained, sleep(ms)]); return ended; },
    stop: async () => { if (!ended) await reader.cancel().catch(() => { /* closed by the test */ }); },
  };
}

await test('21. Erasing an account closes its agent\'s tunnel socket and its open MCP stream; the next holder of the name gets nothing on them', async () => {
  const name = `tunerase${Date.now()}`;
  const first = await newAccountWithHelper(name);
  const t = await TunnelClient.connect(BASE, first.agent);
  const stream = await openMcpStream(first.agent);
  assert(!(await stream.endedWithin(500)), 'the MCP notification stream is open before the erasure');
  const erased = await json(`/v1/owners/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${first.owner}` } });
  assert(erased.status === 200, `erasure status ${erased.status}`);

  const told = await t.waitForAuthRevoked(3000);
  assert(told !== null, 'the erased agent\'s connector must be told its credential is gone');
  assert(told!.message === 'Account deleted', `the connector is told why: ${JSON.stringify(told)}`);
  await sleep(150);
  assert(!t.isOpen, 'the erased agent\'s tunnel socket must be closed');
  const streamEnded = await stream.endedWithin(3000);
  await stream.stop();
  assert(streamEnded, 'the erased agent\'s open MCP notification stream must end');

  // The released name, registered again with an agent of the same name: its task goes to its own
  // connector when one connects, never to the erased person's.
  const second = await newAccountWithHelper(name);
  const delivered = t.delivers.length;
  const task = await json('/v1/agents/helper/tasks', {
    method: 'POST', headers: { Authorization: `Bearer ${second.owner}` },
    body: JSON.stringify({ title: 'for the new helper', description: 'for the new helper', status: 'queued' }),
  });
  assert(task.status === 201, `task status ${task.status}: ${JSON.stringify(task.body)}`);
  await sleep(300);
  assert(t.delivers.length === delivered, 'nothing for the next holder of the name may reach the erased person\'s socket');
  const own = await TunnelClient.connect(BASE, second.agent);
  const backlog = await own.waitForBacklog(3000);
  const ids = ((backlog?.payload as any)?.tasks ?? []).map((x: any) => x.id);
  assert(ids.includes(task.body.data.task.id), 'the new account\'s own connector receives its task');
  await own.close();
  await t.close();
  const cleanup = await json(`/v1/owners/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${second.owner}` } });
  assert(cleanup.status === 200, `cleanup erasure status ${cleanup.status}`);
});

// ─── Cleanup ───
console.log('\nCleanup');
await test('Cascade-delete owner', async () => {
  const { status } = await json(`/v1/owners/${encodeURIComponent(ownerName)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
  assert(status === 200, `status ${status}`);
});

// ─── Summary ───
console.log(`\n${'='.repeat(50)}`);
console.log(`Connector Forward Tunnel E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
