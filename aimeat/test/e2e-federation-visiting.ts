/**
 * @file e2e-federation-visiting.ts
 * @description E2E for the lightweight "visiting node" federation tier. Boots two host nodes —
 *   A with open-join ON, C with open-join OFF — and a virtual joiner B (a node keypair). Verifies:
 *   a signed introduce self-admits as an active `visiting` peer on A (restricted flags +
 *   `auto_approved` request); the visiting cap actually bites (A refuses to route work to B);
 *   the directory shows the tier; open-join OFF still returns a pending request; a direct-added
 *   peer defaults to `member`; and an operator PUT { tier:'member' } promotes (re-derives full flags).
 *
 *   Nodes: A 28273 aimeat-test-001-fedvisa (open join on); C 28274 aimeat-test-001-fedvisc (off).
 *   Virtual joiner B: aimeat-peer-001-visitb (keypair only; not a running server).
 * @version-history
 *   2026-12-15 -- Rule 2b: the peer list is read after the promotion and after the refused routing flip.
 *   2026-11-15 -- Test 6 adds the direct peer with a generated Ed25519 key instead of placeholder
 *     text: a peer key must be one since audit 2026-11 L056. No assertion changed.
 *   v1.2.1 -- 2026-10-23 -- setupOwner uses setupOperator (a password and the password sign-in); POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-16 --The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 -- 2026-10-12 -- The introduces of tests 1, 5 and 8 carry the audience proof for the node
 *     they knock on (introduceProof). Node 4.0.0 refuses an introduce without it (401
 *     AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN), and the proof is not this suite's subject. The
 *     three refusals of 1b are checked before the audience and keep their codes.
 *   v1.1.0 — 2026-08-17 — E2E quality, federation-visiting:106. The introduce door is unauthenticated by
 *     design — a node that has never met this one has no credential — so the Ed25519 signature IS the
 *     authentication, and on a node with open-join ON, passing it means self-admission as an active
 *     peer. Its three refusals had zero executions in the corpus: every introduce everywhere signs
 *     correctly. Test 1b sends a signature over different bytes (401), no signature (400) and a
 *     ten-minute-old timestamp (400), and reads the peer list back after each, since these gates run
 *     before the write.
 *   v1.0.0 — 2026-06-19 — Initial visiting-tier tests (auto-join, caps, directory, promotion).
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-federation-visiting.ts

import * as ed from '@noble/ed25519';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { setupOperator } from './helpers/owner-login.js';
import type { Server } from 'node:http';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }

interface NodeState { server: Server; baseUrl: string; nodeId: string; adminPw: string; ownerName: string; ownerToken: string; json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>; }

function makeJson(baseUrl: string) {
  return async (path: string, opts: RequestInit = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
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
  config.port = port;
  config.nodeId = nodeId;
  config.baseUrl = `http://127.0.0.1:${port}`;
  config.devMode = true;
  config.testMode = true;
  config.adminPassword = adminPw;
  Object.assign(config, (await ownNodeDb(String(port), { memory: true })).config);
  config.federationOpenJoin = openJoin;

  const { app } = await createServer(config);
  const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return { server, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, ownerName: '', ownerToken: '', json: makeJson(`http://127.0.0.1:${port}`) };
}

async function setupOwner(node: NodeState, ownerName: string): Promise<void> {
  const op = await setupOperator(node.baseUrl, node.adminPw, ownerName);
  node.ownerName = ownerName;
  node.ownerToken = op.token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function signIntroduce(privKey: string, node_id: string, node_url: string, timestamp: string): Promise<string> {
  return sign(privKey, `${node_id}${node_url}${timestamp}`);
}

/** The audience proof an introduce carries for the node it knocks on (required from 4.0.0). */
async function introduceProof(privKey: string, node_id: string, node_url: string, timestamp: string, audience: string) {
  return audienceProof(privKey, `${node_id}${node_url}${timestamp}`, audience);
}

console.log('\n=== AIMEAT Federation Visiting-Tier E2E ===\n');

let A: NodeState;
let C: NodeState;
const ts = Date.now();
const B_NODE = 'aimeat-peer-001-visitb';
const B_URL = 'http://localhost:49998'; // virtual joiner; not running
let bKeys: { publicKey: string; privateKey: string };

console.log('Setup');
await test('Boot A (open-join ON) + C (open-join OFF) + operators', async () => {
  A = await bootNode(28273, 'aimeat-test-001-fedvisa', true);
  C = await bootNode(28274, 'aimeat-test-001-fedvisc', false);
  await setupOwner(A, `fva${ts}`);
  await setupOwner(C, `fvc${ts}`);
  bKeys = await generateKeyPair();
});

console.log('\nPhase 1 — Auto-join as visiting');
await test('1. signed introduce self-admits as active visiting peer on A', async () => {
  const timestamp = new Date().toISOString();
  const signature = await signIntroduce(bKeys.privateKey, B_NODE, B_URL, timestamp);
  const proof = await introduceProof(bKeys.privateKey, B_NODE, B_URL, timestamp, A.nodeId);
  const r = await A.json('/v1/federation/peer/introduce', {
    method: 'POST',
    body: JSON.stringify({ node_id: B_NODE, node_url: B_URL, public_key: bKeys.publicKey, role: 'contributor', signature, timestamp, ...proof }),
  });
  assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert(r.body.data.status === 'active' && r.body.data.tier === 'visiting', `expected active/visiting, got ${JSON.stringify(r.body.data)}`);
});

/**
 * The introduce door is unauthenticated by design: a node that has never met this one has no
 * credential to present, and the Ed25519 signature over node_id + node_url + timestamp IS the
 * authentication. Its three refusals — no signature, a stale timestamp, a signature over different
 * bytes — have zero executions in the whole corpus. Every introduce in every suite signs correctly.
 *
 * On a node with open-join ON, passing this door is self-admission as an active peer, so a signature
 * check that had quietly stopped working would let anyone name themselves a peer of this node.
 *
 * The read-back after each refusal is the other half: these gates run BEFORE the peer is written, and
 * a 4xx returned after the write would look identical from the outside.
 */
await test('1b. The introduce signature is the credential: three ways of getting it wrong are refused', async () => {
    const listPeerIds = async () => {
        const r = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
        return (r.body.data.peers as any[]).map(p => p.node_id);
    };

    // (a) A signature over a DIFFERENT node_url than the one being posted.
    const forgedId = `${B_NODE}-forged`;
    const t1 = new Date().toISOString();
    const wrongBytes = await signIntroduce(bKeys.privateKey, forgedId, 'http://localhost:49997', t1);
    const forged = await A.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({ node_id: forgedId, node_url: B_URL, public_key: bKeys.publicKey, role: 'contributor', signature: wrongBytes, timestamp: t1 }),
    });
    assert(forged.status === 401, `a signature over different bytes must be refused, got ${forged.status}: ${JSON.stringify(forged.body)}`);
    assert(forged.body.error?.code === 'INVALID_SIGNATURE', `expected INVALID_SIGNATURE, got ${forged.body.error?.code}`);

    // (b) No signature at all.
    const unsignedId = `${B_NODE}-unsigned`;
    const unsigned = await A.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({ node_id: unsignedId, node_url: B_URL, public_key: bKeys.publicKey, role: 'contributor', timestamp: new Date().toISOString() }),
    });
    assert(unsigned.status === 400, `an unsigned introduce must be refused, got ${unsigned.status}`);
    assert(unsigned.body.error?.code === 'MISSING_SIGNATURE', `expected MISSING_SIGNATURE, got ${unsigned.body.error?.code}`);

    // (c) Correctly signed, but ten minutes old: a replayed introduce is not a fresh one.
    const staleId = `${B_NODE}-stale`;
    const staleTs = new Date(Date.now() - 600_000).toISOString();
    const staleSig = await signIntroduce(bKeys.privateKey, staleId, B_URL, staleTs);
    const stale = await A.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({ node_id: staleId, node_url: B_URL, public_key: bKeys.publicKey, role: 'contributor', signature: staleSig, timestamp: staleTs }),
    });
    assert(stale.status === 400, `a stale introduce must be refused, got ${stale.status}`);
    assert(stale.body.error?.code === 'STALE_TIMESTAMP', `expected STALE_TIMESTAMP, got ${stale.body.error?.code}`);

    // None of the three left a peer behind.
    const ids = await listPeerIds();
    for (const id of [forgedId, unsignedId, staleId]) {
        assert(!ids.includes(id), `a refused introduce still registered ${id}: ${JSON.stringify(ids)}`);
    }
});

await test('2. peer is listed as visiting with restricted flags', async () => {
  const r = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const b = r.body.data.peers.find((p: any) => p.node_id === B_NODE);
  assert(b !== undefined, 'B present in peers list');
  assert(b.tier === 'visiting', `tier visiting, got ${b.tier}`);
  assert(b.allow_routing === false, `allow_routing false, got ${b.allow_routing}`);
  assert(b.replicate_memory === false, `replicate_memory false, got ${b.replicate_memory}`);
  assert(b.allow_federated_auth === false, `allow_federated_auth false, got ${b.allow_federated_auth}`);
  assert(b.share_catalogue === true, `share_catalogue true, got ${b.share_catalogue}`);
});

console.log('\nPhase 2 — Visiting cap bites (no work routed to a visiting provider)');
await test('3. A refuses to route work to the visiting peer B', async () => {
  // Requester is A's operator (owner). Provider lives on visiting node B → must be refused.
  const r = await A.json('/v1/work', {
    method: 'POST',
    headers: auth(A.ownerToken),
    body: JSON.stringify({ action_id: 'noop', provider_gaii: `prov#carol@${B_NODE}`, input: {} }),
  });
  assert(r.status === 403 && r.body.error?.code === 'POLICY_DENIED', `expected 403 POLICY_DENIED, got ${r.status}: ${JSON.stringify(r.body)}`);
});

console.log('\nPhase 3 — Federation book + open-join OFF + member default');
await test('4. directory shows B with tier visiting', async () => {
  const r = await A.json('/v1/federation/directory');
  const b = (r.body.data.peers || []).find((p: any) => p.node_id === B_NODE);
  assert(b !== undefined && b.tier === 'visiting', `B visiting in directory, got ${JSON.stringify(b)}`);
});

await test('5. open-join OFF (node C) → introduce stays pending, no peer created', async () => {
  const timestamp = new Date().toISOString();
  const signature = await signIntroduce(bKeys.privateKey, B_NODE, B_URL, timestamp);
  const proof = await introduceProof(bKeys.privateKey, B_NODE, B_URL, timestamp, C.nodeId);
  const r = await C.json('/v1/federation/peer/introduce', {
    method: 'POST',
    body: JSON.stringify({ node_id: B_NODE, node_url: B_URL, public_key: bKeys.publicKey, role: 'contributor', signature, timestamp, ...proof }),
  });
  assert(r.status === 202 && r.body.data.status === 'pending', `expected 202 pending, got ${r.status}: ${JSON.stringify(r.body)}`);
  const peers = await C.json('/v1/federation/peers', { headers: auth(C.ownerToken) });
  assert(!peers.body.data.peers.some((p: any) => p.node_id === B_NODE), 'no peer created on C');
});

await test('6. directly added peer defaults to member tier', async () => {
  const r = await A.json('/v1/federation/peers', { method: 'POST', headers: auth(A.ownerToken), body: JSON.stringify({ node_id: 'aimeat-test-001-direct', url: 'http://localhost:49997', public_key: (await generateKeyPair()).publicKey }) });
  assert(r.status === 201, `add peer: ${r.status} ${JSON.stringify(r.body)}`);
  const list = await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) });
  const d = list.body.data.peers.find((p: any) => p.node_id === 'aimeat-test-001-direct');
  assert(d?.tier === 'member', `direct peer tier member, got ${d?.tier}`);
});

console.log('\nPhase 4 — Promotion (local operator vouch)');
await test('7. PUT { tier:member } promotes B → full member flags', async () => {
  const r = await A.json(`/v1/federation/peers/${B_NODE}`, { method: 'PUT', headers: auth(A.ownerToken), body: JSON.stringify({ tier: 'member' }) });
  assert(r.body.ok === true && r.body.data.tier === 'member', `promote: ${JSON.stringify(r.body)}`);
  assert(r.body.data.allow_routing === true && r.body.data.replicate_memory === true, `member flags re-derived, got ${JSON.stringify(r.body.data)}`);
  const row = ((await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) })).body.data.peers as any[]).find(p => p.node_id === B_NODE);
  assert(row?.tier === 'member' && row?.allow_routing === true, `the stored peer: ${JSON.stringify({ tier: row?.tier, routing: row?.allow_routing })}`);
});

await test('8. visiting peer cannot be silently granted routing without promotion', async () => {
  // Re-add a fresh visiting peer, then try to flip allow_routing via PUT without changing tier.
  const timestamp = new Date().toISOString();
  const k = await generateKeyPair();
  const vNode = 'aimeat-peer-001-visitd';
  const signature = await signIntroduce(k.privateKey, vNode, 'http://localhost:49996', timestamp);
  const proof = await introduceProof(k.privateKey, vNode, 'http://localhost:49996', timestamp, A.nodeId);
  await A.json('/v1/federation/peer/introduce', { method: 'POST', body: JSON.stringify({ node_id: vNode, node_url: 'http://localhost:49996', public_key: k.publicKey, role: 'contributor', signature, timestamp, ...proof }) });
  const r = await A.json(`/v1/federation/peers/${vNode}`, { method: 'PUT', headers: auth(A.ownerToken), body: JSON.stringify({ allow_routing: true }) });
  assert(r.body.data.allow_routing === false, `routing must stay false for visiting, got ${r.body.data.allow_routing}`);
  const row = ((await A.json('/v1/federation/peers', { headers: auth(A.ownerToken) })).body.data.peers as any[]).find(p => p.node_id === vNode);
  assert(row?.allow_routing === false, `the stored peer keeps routing off: ${JSON.stringify(row?.allow_routing)}`);
});

// ─── Summary ───
console.log(`\n${'═'.repeat(50)}`);
console.log(`Federation Visiting E2E: ${passed} passed, ${failed} failed (${passed + failed} total)`);
console.log('═'.repeat(50));
try { A!.server.close(); C!.server.close(); } catch { /* noop */ }
await new Promise<void>(r => process.stdout.write('', r));
process.exit(failed > 0 ? 1 : 0);
