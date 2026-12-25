/**
 * @file e2e-federation-policy.ts
 * @description Phase B governance E2E: uptime/availability measurement, network-policy doc
 *   (author → sign → GET → cross-node pull + verify), promotion eligibility + operator vouch
 *   (incl. forced override), and advisory-driven demotion. Mixes a unit check of the availability
 *   helper with two in-process nodes (A = authoring genesis, P = puller/peer).
 *
 *   Nodes: A 28275 aimeat-test-001-pola; P 28276 aimeat-test-001-polp.
 * @version-history
 *   2026-12-16 -- Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-11-15 -- Audit M175: test 5b sends an ordinary second owner on A to the policy PUT, the pull
 *     and both promotes (403 each) and reads the policy version and the peer tier back unchanged.
 *   v1.2.1 -- 2026-10-23 -- setupOwner uses setupOperator (a password and the password sign-in); POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 --The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 -- 2026-10-12 -- introduce() adds the audience proof for the node it knocks on. Node 4.0.0
 *     refuses an introduce without it (401 AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN), which left
 *     no visiting peer for tests 2 to 5; the proof is not this suite's subject.
 *   v1.1.0 — 2026-08-16 — August 2026 test-quality audit (e2e-federation-policy:168): test 7 pulls A's
 *     GENUINE policy, so the signature check had never refused anything. A policy decides what a
 *     visiting node may do here, so an unverified one is a stranger writing our permissions. Test 8
 *     serves the document from a local stub — the only way to present one A never signed — with the
 *     genuine doc as the positive control first (it reaches the version gate, which sits BELOW the
 *     signature check). Measured with the sigOk gate removed: a tampered policy applies at version 7.
 *   v1.0.0 — 2026-06-19 — Initial Phase B tests (uptime, policy distribution, promotion, demotion).
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-federation-policy.ts

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import * as http from 'node:http';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { recordHeartbeatOutcome } from '../src/services/federation/availability.js';
import type { PeerInfo } from '../src/services/federation.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { setupOperator, registerOwner } from './helpers/owner-login.js';
import type { Server } from 'node:http';
import { sameJson } from './helpers/same-json.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

interface NodeState { server: Server; baseUrl: string; nodeId: string; adminPw: string; ownerToken: string; json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>; }

function makeJson(baseUrl: string) {
  return async (path: string, opts: RequestInit = {}) => {
    // `fetch failed` on its own names nothing. undici puts the reason in `cause`, and without it
    // three nightly sweeps reported this suite with no way to tell a refused connection from a
    // name that would not resolve.
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } })
      .catch((err: unknown) => {
        const cause = (err as { cause?: { code?: string; message?: string } }).cause;
        throw new Error(`${(err as Error).message} — ${baseUrl}${path}`
          + `${cause ? ` (${cause.code ?? ''} ${cause.message ?? ''})`.trimEnd() : ''}`);
      });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
    return { status: res.status, body };
  };
}

async function bootNode(port: number, nodeId: string, openJoin: boolean): Promise<NodeState> {
  const adminPw = randomBytes(16).toString('base64url');
  process.env.AIMEAT_PORT = String(port);
  process.env.AIMEAT_DEV_MODE = 'true';
  process.env.AIMEAT_TEST_MODE = 'true';
  process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
  process.env.AIMEAT_NODE_ID = nodeId;
  process.env.AIMEAT_BASE_URL = `http://127.0.0.1:${port}`;
  const { config } = loadConfig({});
  config.port = port; config.nodeId = nodeId; config.baseUrl = `http://127.0.0.1:${port}`;
  config.devMode = true; config.testMode = true; config.adminPassword = adminPw;
  Object.assign(config, (await ownNodeDb(String(port), { memory: true })).config);
  config.federationOpenJoin = openJoin;
  const { app } = await createServer(config);
  // Bound to the loopback ADDRESS, and talked to by the same address. `listen(port)` binds every
  // interface and the suite then asked for `localhost`, which is a name: it needs resolution and a
  // choice between ::1 and 127.0.0.1, and on a loaded CI runner that choice is where `fetch failed`
  // came from — the message this suite printed on three nightly sweeps with nothing else to read.
  const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return { server, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, ownerToken: '', json: makeJson(`http://127.0.0.1:${port}`) };
}
async function setupOwner(node: NodeState, ownerName: string): Promise<void> {
  node.ownerToken = (await setupOperator(node.baseUrl, node.adminPw, ownerName)).token;
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function introduce(node: NodeState, nodeId: string, url: string, keys: { publicKey: string; privateKey: string }) {
  const timestamp = new Date().toISOString();
  const signature = await sign(keys.privateKey, `${nodeId}${url}${timestamp}`);
  // The audience proof names the node knocked on (required from 4.0.0; not this suite's subject).
  const proof = await audienceProof(keys.privateKey, `${nodeId}${url}${timestamp}`, node.nodeId);
  return node.json('/v1/federation/peer/introduce', { method: 'POST', body: JSON.stringify({ node_id: nodeId, node_url: url, public_key: keys.publicKey, role: 'contributor', signature, timestamp, ...proof }) });
}

console.log('\n=== AIMEAT Federation Policy / Phase B E2E ===\n');

const ts = Date.now();
let A: NodeState;
let P: NodeState;

console.log('Phase 0 — Availability helper (unit)');
await test('0. recordHeartbeatOutcome label transitions', async () => {
  const opts = { windowDays: 30, permanentThreshold: 90, minSamples: 10 };
  const peer = { nodeId: 'x', url: 'http://x', addedAt: new Date().toISOString() } as unknown as PeerInfo;
  const now = new Date('2026-06-19T12:00:00Z');
  recordHeartbeatOutcome(peer, true, now, opts);
  assert(String(peer.availability) === 'unknown', `below min samples → unknown, got ${peer.availability}`);
  for (let i = 0; i < 11; i++) recordHeartbeatOutcome(peer, true, now, opts);
  assert(peer.availability === 'permanent' && (peer.availabilityPct ?? 0) >= 90, `all ok → permanent, got ${peer.availability}/${peer.availabilityPct}`);
  for (let i = 0; i < 12; i++) recordHeartbeatOutcome(peer, false, now, opts);
  assert(String(peer.availability) === 'temporary', `mixed below threshold → temporary, got ${peer.availability} (${peer.availabilityPct}%)`);
  assert((peer.heartbeatTotal ?? 0) === 24, `total counted, got ${peer.heartbeatTotal}`);
});

console.log('\nSetup nodes');
await test('Boot A (genesis author, open-join) + P (puller)', async () => {
  A = await bootNode(28410, 'aimeat-test-001-pola', true);
  P = await bootNode(28276, 'aimeat-test-001-polp', true);
  await setupOwner(A, `pola${ts}`);
  await setupOwner(P, `polp${ts}`);
});

console.log('\nPhase 1 — Policy author + sign + public GET');
await test('1. operator authors a permissive policy; GET returns it signed', async () => {
  const put = await A.json('/v1/federation/network-policy', { method: 'PUT', headers: auth(A.ownerToken), body: JSON.stringify({ promotion_criteria: { min_availability_pct: 0, min_days_active: 0, min_successful_work: 0 } }) });
  assert(put.body.ok && put.body.data.policy.policy_version >= 1, `author: ${JSON.stringify(put.body)}`);
  const get = await A.json('/v1/federation/network-policy');
  assert(get.body.data.policy.signature && get.body.data.policy.issued_by === A.nodeId, `GET signed doc: ${JSON.stringify(get.body.data.policy)}`);
});

console.log('\nPhase 2 — Promotion eligibility + vouch');
let bKeys: { publicKey: string; privateKey: string };
await test('2. visiting peer is eligible under the permissive policy', async () => {
  bKeys = await generateKeyPair();
  const r = await introduce(A, 'aimeat-peer-001-polb', 'http://localhost:49990', bKeys);
  assert(r.body.data?.tier === 'visiting', `introduce visiting: ${JSON.stringify(r.body)}`);
  const peers = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const b = peers.body.data.peers.find((p: any) => p.node_id === 'aimeat-peer-001-polb');
  assert(b?.promotion_eligible === true, `expected eligible, got ${JSON.stringify(b)}`);
});

await test('3. operator promotes the eligible visiting peer', async () => {
  const r = await A.json('/v1/federation/peers/aimeat-peer-001-polb/promote', { method: 'POST', headers: auth(A.ownerToken), body: '{}' });
  assert(r.body.ok && r.body.data.tier === 'member' && r.body.data.was_eligible === true, `promote: ${JSON.stringify(r.body)}`);
});

await test('4. strict policy makes a fresh peer ineligible → promote 409 → force succeeds', async () => {
  await A.json('/v1/federation/network-policy', { method: 'PUT', headers: auth(A.ownerToken), body: JSON.stringify({ promotion_criteria: { min_days_active: 7, min_availability_pct: 90, min_successful_work: 3 } }) });
  const cKeys = await generateKeyPair();
  await introduce(A, 'aimeat-peer-001-polc', 'http://localhost:49991', cKeys);
  const peers = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const c = peers.body.data.peers.find((p: any) => p.node_id === 'aimeat-peer-001-polc');
  assert(c?.promotion_eligible === false && (c.promotion_failing || []).length > 0, `expected ineligible, got ${JSON.stringify(c)}`);
  const reject = await A.json('/v1/federation/peers/aimeat-peer-001-polc/promote', { method: 'POST', headers: auth(A.ownerToken), body: '{}' });
  assert(reject.status === 409 && reject.body.error?.code === 'NOT_ELIGIBLE', `expected 409, got ${reject.status}: ${JSON.stringify(reject.body)}`);
  const forced = await A.json('/v1/federation/peers/aimeat-peer-001-polc/promote', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ force: true }) });
  assert(forced.body.ok && forced.body.data.tier === 'member' && forced.body.data.forced === true, `force: ${JSON.stringify(forced.body)}`);
});

console.log('\nPhase 3 — Advisory demotion');
await test('5. a suspend advisory demotes a member back to visiting', async () => {
  // aimeat-peer-001-polb is currently a member (promoted in test 3).
  const adv = await A.json('/v1/federation/trust-advisory', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ target_node: 'aimeat-peer-001-polb', advisory_type: 'suspend', reason: 'test' }) });
  assert(adv.status === 201, `advisory: ${adv.status} ${JSON.stringify(adv.body)}`);
  const peers = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const b = peers.body.data.peers.find((p: any) => p.node_id === 'aimeat-peer-001-polb');
  assert(b?.tier === 'visiting' && b.allow_routing === false, `expected demoted to visiting, got ${JSON.stringify(b)}`);
});

await test('5b. an ordinary owner on A cannot author or pull the policy, or promote a peer (403 each); nothing moves', async () => {
  const plain = (await registerOwner(A.baseUrl, `polx${ts}`)).token;
  const versionBefore = (await A.json('/v1/federation/network-policy')).body.data.policy.policy_version;
  const calls: Array<[string, string, unknown]> = [
    ['PUT', '/v1/federation/network-policy', { promotion_criteria: { min_availability_pct: 0, min_days_active: 0, min_successful_work: 0 } }],
    ['POST', '/v1/federation/network-policy/pull', { source_url: P.baseUrl }],
    ['POST', '/v1/federation/peers/aimeat-peer-001-polb/promote', {}],
    ['POST', '/v1/federation/peers/aimeat-peer-001-polb/promote', { force: true }],
  ];
  for (const [method, path, body] of calls) {
    const r = await A.json(path, { method, headers: auth(plain), body: JSON.stringify(body) });
    assert(r.status === 403 && r.body.error?.code === 'ACCESS_DENIED', `${method} ${path} ${JSON.stringify(body)}: expected 403 ACCESS_DENIED, got ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
  }
  const versionAfter = (await A.json('/v1/federation/network-policy')).body.data.policy.policy_version;
  assert(versionAfter === versionBefore, `the policy moved: ${versionBefore} → ${versionAfter}`);
  const peers = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const b = peers.body.data.peers.find((p: any) => p.node_id === 'aimeat-peer-001-polb');
  assert(b?.tier === 'visiting', `the peer's tier moved: ${b?.tier}`);
});

console.log('\nPhase 4 — Cross-node policy pull + verify');
await test('6. pull from an unknown issuer is rejected (403)', async () => {
  // P has no peer A yet → cannot verify A's signature.
  const r = await P.json('/v1/federation/network-policy/pull', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ source_url: A.baseUrl }) });
  assert(r.status === 403 && r.body.error?.code === 'UNKNOWN_ISSUER', `expected 403 UNKNOWN_ISSUER, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('7. peer A↔P, then P pulls + applies A\'s signed policy', async () => {
  // Bidirectional peering to exchange node public keys.
  for (const [from, to] of [[A, P], [P, A]] as [NodeState, NodeState][]) {
    // The far node's own published key: a peer record with no verification key can no longer be
    // written, which is the point — nothing could ever be checked against it.
    const wk = await (await fetch(`${to.baseUrl}/.well-known/aimeat`)).json() as { public_key?: string; data?: { public_key?: string } };
    const peerKey = wk.public_key ?? wk.data?.public_key ?? '';
    assert(!!peerKey, `no published key for ${to.nodeId}: ${JSON.stringify(wk).slice(0, 200)}`);
    const add = await from.json('/v1/federation/peers', {
      method: 'POST', headers: auth(from.ownerToken),
      body: JSON.stringify({ node_id: to.nodeId, url: to.baseUrl, public_key: peerKey }),
    });
    assert(add.status === 201, `add ${to.nodeId} on ${from.nodeId}: ${add.status} ${JSON.stringify(add.body)}`);
    await from.json(`/v1/federation/peers/${to.nodeId}`, { method: 'PUT', headers: auth(from.ownerToken), body: JSON.stringify({ status: 'active' }) });
  }
  // activate P→A performs key exchange, caching A's node public key on P (peerKeyCache).
  const act = await P.json('/v1/federation/peer/activate', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ peer_node_id: A.nodeId }) });
  assert(act.body.ok && act.body.data.key_exchange === 'completed', `key exchange: ${JSON.stringify(act.body)}`);
  const pull = await P.json('/v1/federation/network-policy/pull', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ source_url: A.baseUrl }) });
  assert(pull.body.ok && pull.body.data.applied === true, `pull applied: ${JSON.stringify(pull.body)}`);
  const again = await P.json('/v1/federation/network-policy/pull', { method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ source_url: A.baseUrl }) });
  assert(again.body.data.applied === false && again.body.data.reason === 'not_newer', `second pull not_newer: ${JSON.stringify(again.body)}`);
});

// Test 7 pulls A's GENUINE policy, so the signature check has never been asked to refuse anything.
// A policy document decides what a visiting node may do here — replicate memory, route through us —
// so an unverified one is a stranger writing our own permissions. The pull is driven from a stub
// that serves whatever we hand it, which is the only way to present a document A never signed.
await test('8. a policy that is unsigned or tampered is refused, and the local caps do not move', async () => {
  const genuine = (await A.json('/v1/federation/network-policy')).body.data.policy;
  assert(typeof genuine?.policy_version === 'number', `A must serve a policy: ${JSON.stringify(genuine)}`);

  let served: unknown = genuine;
  const stub = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, node_id: 'stub', data: { policy: served } }));
  });
  await new Promise<void>(r => stub.listen(28284, r));
  const STUB = 'http://localhost:28284';
  const pullFromStub = () => P.json('/v1/federation/network-policy/pull', {
    method: 'POST', headers: auth(P.ownerToken), body: JSON.stringify({ source_url: STUB }),
  });
  const capsNow = async () => (await P.json('/v1/federation/network-policy')).body.data.policy?.visiting_permission_caps ?? {};

  try {
    // POSITIVE CONTROL FIRST: the genuine document reaches the version gate, which proves the stub is
    // reachable, the issuer is known and the SIGNATURE VERIFIED — the signature check runs before it.
    served = genuine;
    const ok = await pullFromStub();
    assert(ok.status === 200, `control status ${ok.status}: ${JSON.stringify(ok.body)}`);
    assert(ok.body.data?.reason === 'not_newer',
      `the genuine doc must reach the version gate, got ${JSON.stringify(ok.body.data)}`);

    const before = await capsNow();

    // TAMPERED: newer version, widened caps, A's original signature still attached.
    served = {
      ...genuine,
      policy_version: genuine.policy_version + 5,
      visiting_permission_caps: { ...(genuine.visiting_permission_caps ?? {}), replicate_memory: true, allow_routing: true },
    };
    const tampered = await pullFromStub();
    assert(tampered.body?.data?.applied !== true,
      `a tampered policy must not apply: ${JSON.stringify(tampered.body?.data ?? tampered.body)}`);

    // UNSIGNED: same widened document with the signature stripped.
    const bare = Object.fromEntries(Object.entries(served as Record<string, unknown>).filter(([k]) => k !== 'signature'));
    served = bare;
    const unsigned = await pullFromStub();
    assert(unsigned.body?.data?.applied !== true,
      `an unsigned policy must not apply: ${JSON.stringify(unsigned.body?.data ?? unsigned.body)}`);

    // The caps this node grants a visitor are exactly what they were.
    const after = await capsNow();
    assert(sameJson(after, before),
      `the refused pulls must not widen our caps: ${JSON.stringify(before)} → ${JSON.stringify(after)}`);
  } finally {
    stub.close();
  }
});

console.log(`\n${'═'.repeat(50)}`);
console.log(`Federation Policy E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('═'.repeat(50));
try { A!.server.close(); P!.server.close(); } catch { /* noop */ }
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
