/**
 * @file e2e-federation-nodeinfo.ts
 * @description Federation version/settings visibility (Phase 1 of the federation-book work).
 *   Verifies the node self-descriptor on /.well-known/aimeat (software_version + features_enabled +
 *   federation_settings) and that a peer's advertised software version (sent on the heartbeat ping)
 *   is stamped onto the peer record and surfaced via GET /v1/federation/peers.
 *
 *   Node: 28277 aimeat-test-001-nodeinfo.
 * @version-history
 *   2026-12-15 — Rule 2b: the operator's peer list after test 6 holds no added peer and no suspension.
 *   v1.1.3 -- 2026-11-15 -- Audit M113: test 6 also lists the peers as a plain owner (403 ACCESS_DENIED).
 *   v1.1.2 -- 2026-10-23 -- The operator comes from setupOperator (a password and the password
 *     sign-in); POST /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22). Test 6: an
 *     owner who is not an operator cannot add or change a peer (403).
 *   v1.1.1 -- 2026-10-16 -- The node this suite starts follows the run's backend
 *     (test/helpers/own-node-db.ts); it was SQLite in memory on both runs (QA audit P1-02).
 *   v1.1.0 -- 2026-10-12 -- Test 3's ping carries the audience proof (audienceProof). Node 4.0.0 refuses
 *     a ping without it (401 AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN), and the proof is not this
 *     suite's subject; tests 4 and 5 had failed only because test 3 stamped nothing.
 *   v1.0.0 — 2026-06-19 — Initial node-info / version-visibility tests.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-federation-nodeinfo.ts

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import type { Server } from 'node:http';
import { ownNodeDb } from './helpers/own-node-db.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0, failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(c: boolean, m: string) { if (!c) throw new Error(m); }

const PORT = 28277, NODE_ID = 'aimeat-test-001-nodeinfo', BASE = `http://127.0.0.1:${PORT}`;
const adminPw = randomBytes(16).toString('base64url');
async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, body: ct.includes('json') ? await res.json() as any : { _raw: await res.text() } };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

let server: Server;
let ownerToken = '';

console.log('\n=== AIMEAT Federation Node-Info E2E ===\n');

await test('Boot node + register operator', async () => {
  process.env.AIMEAT_PORT = String(PORT); process.env.AIMEAT_DEV_MODE = 'true'; process.env.AIMEAT_TEST_MODE = 'true';
  process.env.AIMEAT_ADMIN_PASSWORD = adminPw; process.env.AIMEAT_NODE_ID = NODE_ID; process.env.AIMEAT_BASE_URL = BASE;
  const { config } = loadConfig({});
  Object.assign(config, (await ownNodeDb(String(PORT), { memory: true })).config);
  config.port = PORT; config.nodeId = NODE_ID; config.baseUrl = BASE; config.devMode = true; config.testMode = true; config.adminPassword = adminPw;
  const { app } = await createServer(config);
  server = await new Promise<Server>(r => { const s = app.listen(PORT, '127.0.0.1', () => r(s)); });
  const opName = `niop${Date.now()}`;
  ownerToken = (await setupOperator(BASE, adminPw, opName)).token;
});

console.log('\nPhase 1 — Well-known descriptor');
await test('1. /.well-known/aimeat carries software_version + features_enabled + federation_settings', async () => {
  const r = await json('/.well-known/aimeat');
  const d = r.body.data;
  assert(typeof d.software_version === 'string' && d.software_version !== 'unknown' && d.software_version.length > 0, `software_version: ${d.software_version}`);
  assert(Array.isArray(d.features_enabled) && d.features_enabled.includes('federation'), `features_enabled: ${JSON.stringify(d.features_enabled)}`);
  assert(d.federation_settings && typeof d.federation_settings.open_join === 'boolean' && typeof d.federation_settings.auth_policy === 'string', `federation_settings: ${JSON.stringify(d.federation_settings)}`);
});

console.log('\nPhase 1 — Peer version stamped from heartbeat ping');
const PEER = 'aimeat-peer-001-niremote';
// The ping is signed by the peer (audit H-14), so the peer record needs its public key and the
// test needs the private half. Without this the ping is refused, which is the point of the fix.
const peerPrivBytes = ed.utils.randomSecretKey();
const peerPubB64 = Buffer.from(await ed.getPublicKeyAsync(peerPrivBytes)).toString('base64');
await test('2. add a peer + activate', async () => {
  const add = await json('/v1/federation/peers', { method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ node_id: PEER, url: 'http://localhost:49980', public_key: peerPubB64 }) });
  assert(add.status === 201, `add: ${add.status} ${JSON.stringify(add.body)}`);
  const act = await json(`/v1/federation/peers/${PEER}`, { method: 'PUT', headers: auth(ownerToken), body: JSON.stringify({ status: 'active' }) });
  assert(act.body.ok, `activate: ${JSON.stringify(act.body)}`);
});

await test('3. a ping advertising software_version stamps the peer record', async () => {
  const pingPayload = { node_id: PEER, timestamp: new Date().toISOString(), version: 'v1', software_version: '9.9.9', stats: { agents_active: 0 } };
  const pingSig = Buffer.from(await ed.signAsync(new TextEncoder().encode(JSON.stringify(pingPayload)), peerPrivBytes)).toString('base64');
  // The audience proof names this node, as the heartbeat client sends it (required from 4.0.0).
  const proof = await audienceProof(Buffer.from(peerPrivBytes).toString('base64'), JSON.stringify(pingPayload), NODE_ID);
  const ping = await json('/v1/federation/ping', { method: 'POST', body: JSON.stringify({ ...pingPayload, signature: pingSig, ...proof }) });
  assert(ping.body.ok === true || ping.body.data?.pong, `ping: ${JSON.stringify(ping.body)}`);
  const peers = await json('/v1/federation/peers', { headers: auth(ownerToken) });
  const p = peers.body.data.peers.find((x: any) => x.node_id === PEER);
  assert(p?.software_version === '9.9.9', `expected stamped version 9.9.9, got ${p?.software_version}`);
});

await test('4. directory exposes peer software_version too', async () => {
  const dir = await json('/v1/federation/directory');
  const p = (dir.body.data.peers || []).find((x: any) => x.node_id === PEER);
  assert(p?.software_version === '9.9.9', `directory version: ${JSON.stringify(p)}`);
});

// Tests 3 and 4 send a VALID signature, so the ping's signature check has answered nothing here.
// The stamp it writes is peer-controlled data on a record the operator reads, and the refusal has to
// happen BEFORE the write: a 401 that has already moved software_version and last_seen is not a
// refusal. Both halves are driven from the KNOWN ACTIVE peer, which is the only principal that
// reaches the signature check at all — an unknown node id is stopped one step earlier.
await test('5. the ping is refused unsigned and tampered, and the peer record does not move', async () => {
  const before = await json('/v1/federation/peers', { headers: auth(ownerToken) });
  const beforeRow = before.body.data.peers.find((x: any) => x.node_id === PEER);
  assert(beforeRow?.software_version === '9.9.9', `precondition: ${JSON.stringify(beforeRow)}`);
  assert(beforeRow?.status === 'active', `precondition status: ${beforeRow?.status}`);
  const beforeSeen = beforeRow.last_seen;

  const payload = { node_id: PEER, timestamp: new Date().toISOString(), version: 'v1', software_version: '6.6.6', stats: { agents_active: 0 } };

  const unsigned = await json('/v1/federation/ping', { method: 'POST', body: JSON.stringify(payload) });
  assert(unsigned.status === 401, `unsigned ping: expected 401, got ${unsigned.status}: ${JSON.stringify(unsigned.body)}`);

  // Signed over one payload, sent as another — the point of signing the body rather than the node id.
  const honest = { ...payload, software_version: '9.9.9' };
  const sig = Buffer.from(await ed.signAsync(new TextEncoder().encode(JSON.stringify(honest)), peerPrivBytes)).toString('base64');
  const tampered = await json('/v1/federation/ping', { method: 'POST', body: JSON.stringify({ ...payload, signature: sig }) });
  assert(tampered.status === 401, `tampered ping: expected 401, got ${tampered.status}: ${JSON.stringify(tampered.body)}`);

  const after = await json('/v1/federation/peers', { headers: auth(ownerToken) });
  const afterRow = after.body.data.peers.find((x: any) => x.node_id === PEER);
  assert(afterRow?.software_version === '9.9.9', `a refused ping must not stamp the record: ${afterRow?.software_version}`);
  assert(afterRow?.last_seen === beforeSeen, `a refused ping must not move last_seen: ${beforeSeen} → ${afterRow?.last_seen}`);
  assert(afterRow?.status === 'active', `and must not change status: ${afterRow?.status}`);
});

await test('6. an owner who is not an operator cannot add a peer or change one (403)', async () => {
  const plain = await registerOwner(BASE, `niplain${Date.now()}`);
  const add = await json('/v1/federation/peers', { method: 'POST', headers: auth(plain.token), body: JSON.stringify({ node_id: 'aimeat-test-001-niother', url: 'http://localhost:49981', public_key: peerPubB64 }) });
  assert(add.status === 403, `add a peer as a plain owner: expected 403, got ${add.status}: ${JSON.stringify(add.body)}`);
  const put = await json(`/v1/federation/peers/${PEER}`, { method: 'PUT', headers: auth(plain.token), body: JSON.stringify({ status: 'suspended' }) });
  assert(put.status === 403, `change a peer as a plain owner: expected 403, got ${put.status}: ${JSON.stringify(put.body)}`);
  const list = await json('/v1/federation/peers', { headers: auth(plain.token) });
  assert(list.status === 403 && list.body?.error?.code === 'ACCESS_DENIED',
    `list peers as a plain owner: expected 403 ACCESS_DENIED, got ${list.status}: ${JSON.stringify(list.body)}`);
  const peers = (await json('/v1/federation/peers', { headers: auth(ownerToken) })).body.data.peers as any[];
  assert(!peers.some(x => x.node_id === 'aimeat-test-001-niother'), 'the refused add made no peer');
  assert(peers.find(x => x.node_id === PEER)?.status !== 'suspended', `the refused change left the peer's status: ${peers.find(x => x.node_id === PEER)?.status}`);
});

console.log(`\n${'═'.repeat(50)}`);
console.log(`Node-Info E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('═'.repeat(50));
try { server!.close(); } catch { /* noop */ }
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
