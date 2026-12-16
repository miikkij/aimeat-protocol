/**
 * @file test/e2e-pqc-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two real nodes in this process and the post-quantum half of what they send each other
 *   (auth/pq-request.ts, services/federation/pq-peer.ts).
 *
 *   WHAT THIS PROVES (decisions of 2026-12-03: "A post-quantum signature is Ed25519 and ML-DSA-65 side
 *   by side, both must verify" and "Once a peer has published an ML-DSA key, an Ed25519-only message
 *   from it is refused").
 *   - Each node publishes its ML-DSA-65 key in /.well-known/aimeat beside its Ed25519 key.
 *   - A's real heartbeat reaches B with both signatures, and B pins A's ML-DSA-65 key from it: the
 *     key B stores is the one A publishes.
 *   - After that, a heartbeat with A's good Ed25519 signature and no ML-DSA-65 signature is refused
 *     (PQ_SIGNATURE_REQUIRED), and one whose ML-DSA-65 signature is B's own key is refused
 *     (PQ_SIGNATURE_INVALID). The same heartbeat signed as A sends it passes.
 *   - A node that is not B's peer is refused (403) although both its signatures are valid for its
 *     own keys: the post-quantum signature proves the sender, never that it may speak.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-pqc-federation
 *   - B's operator reads it in the security overview: both node keys, HS512, A counted as pinned.
 *   - A key change of the pinned peer needs signature_pq from its pinned key beside the Ed25519
 *     signature; with both it goes through and the old pin goes with the old key.
 * @version-history
 *   v1.1.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.1.0 — 2026-12-03 — The security overview's post_quantum block (wish-ask-your-ai-whether-the-node-is-post-quantum-safe-crypto-sta).
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import type { Server } from 'node:http';
import { test, assert, expectRefusal, finish, BASE } from './helpers/harness.js';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { sign, generateKeyPair } from '../src/auth/keypair.js';
import { audienceProof } from '../src/services/signed-node-request.js';
import { pqRequestHeaders, setRequestSigningKey, PQ_SIGNATURE_HEADER } from '../src/auth/pq-request.js';
import { deriveNodeMlDsaKey, mlDsaSign } from '../src/auth/node-pq-key.js';
import { runHeartbeatCycle, type PeerInfo } from '../src/services/federation.js';

const stamp = Date.now().toString(36);
const A_ID = `aimeat-pq-a-${stamp}`;
const B_ID = `aimeat-pq-b-${stamp}`;

let A!: NodeState;
let B!: NodeState;
const servers: Server[] = [];

/** A heartbeat from A to B, signed with A's Ed25519 key, and with the ML-DSA-65 headers `pq` gives. */
async function pingAsA(pq: (url: string, body: string) => Record<string, string>): Promise<{ status: number; body: any }> {
  const payload = { node_id: A_ID, timestamp: new Date().toISOString(), version: 'v1', software_version: '4.4.0', stats: { uptime_hours: 1 } };
  const signed = JSON.stringify(payload);
  const body = JSON.stringify({ ...payload, signature: await sign(A.nodeKey.privateKey, signed), ...await audienceProof(A.nodeKey.privateKey, signed, B_ID) });
  const url = `${B.baseUrl}/v1/federation/ping`;
  // A raw fetch, so nothing adds a signature the case does not name.
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...pq(url, body) }, body });
  return { status: res.status, body: await res.json() };
}

/** B's stored record of A. */
async function aOnB(): Promise<PeerInfo | undefined> {
  return (await B.storage.listFederationPeers()).find(p => p.nodeId === A_ID) as PeerInfo | undefined;
}

console.log('\n=== Post-quantum signatures between two real nodes ===\n');

try {
  await test('A and B boot, each publishes its ML-DSA-65 key, and each holds the other as a peer', async () => {
    A = await bootNode(suitePort(31700, BASE), A_ID);
    servers.push(A.server);
    B = await bootNode(suitePort(31800, BASE), B_ID);
    servers.push(B.server);
    await setupOperator(A, `pqa${stamp}`);
    await setupOperator(B, `pqb${stamp}`);
    const tune = { allow_routing: true, share_catalogue: true, replicate_memory: true, tier: 'member' };
    await addPeer(A, B_ID, B.baseUrl, B.nodeKey.publicKey, tune);
    await addPeer(B, A_ID, A.baseUrl, A.nodeKey.publicKey, tune);
    const disc = await (await fetch(`${A.baseUrl}/.well-known/aimeat`)).json() as { data: { public_keys: Array<{ alg: string; public_key: string }> } };
    const pq = disc.data.public_keys.find(k => k.alg === 'ML-DSA-65');
    assert(pq?.public_key === deriveNodeMlDsaKey(A.nodeKey.privateKey).publicKey, `A publishes its ML-DSA-65 key: ${JSON.stringify(disc.data.public_keys?.map(k => k.alg))}`);
    assert((await aOnB())?.pqPublicKey == null, 'B holds no ML-DSA-65 key of A before A has sent anything');
  });

  await test('A\'s real heartbeat pins A\'s ML-DSA-65 key on B: the key A publishes', async () => {
    const peers = new Map<string, PeerInfo>([[B_ID, (await A.storage.listFederationPeers()).find(p => p.nodeId === B_ID) as PeerInfo]]);
    await runHeartbeatCycle(A.config, A.storage, peers, undefined, { everyPeer: true });
    const stored = await aOnB();
    assert(stored?.pqPublicKey === deriveNodeMlDsaKey(A.nodeKey.privateKey).publicKey, `B pinned A's key: ${String(stored?.pqPublicKey).slice(0, 16)}`);
    assert(typeof stored?.pqPinnedAt === 'string', 'B records when it pinned the key');
  });

  await test('B\'s operator asks the security overview: both of B\'s keys, and A counted as pinned', async () => {
    const r = await B.json('/v1/admin/security/overview', { headers: auth(B.ownerToken) });
    assert(r.status === 200, `overview: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const pq = r.body.data.post_quantum as { node_keys: Array<{ alg: string }>; own_tokens: string; peers: { federation: { active: number; pinned: number } }; key_exchange: { hybrid: boolean | null } };
    assert(JSON.stringify(pq.node_keys.map(k => k.alg)) === JSON.stringify(['Ed25519', 'ML-DSA-65']), `node keys: ${JSON.stringify(pq.node_keys)}`);
    assert(pq.own_tokens === 'HS512', `own tokens: ${pq.own_tokens}`);
    assert(pq.peers.federation.active >= 1 && pq.peers.federation.pinned >= 1, `A is counted as pinned: ${JSON.stringify(pq.peers)}`);
    assert(pq.key_exchange.hybrid === null, 'an http test node\'s TLS edge is not asked');
  });

  await test('REFUSED: after the pin, A\'s good Ed25519 heartbeat without the ML-DSA-65 signature', async () => {
    const r = await pingAsA(() => ({}));
    assert(r.status === 401, `an Ed25519-only heartbeat from a pinned peer: ${r.status}`);
    expectRefusal(r, 401, 'PQ_SIGNATURE_REQUIRED');
  });

  await test('REFUSED: an ML-DSA-65 signature made with B\'s own key, not A\'s', async () => {
    setRequestSigningKey(deriveNodeMlDsaKey(B.nodeKey.privateKey), 'aimeat-pq-forger');
    const forged = await pingAsA((url, body) => pqRequestHeaders(url, { method: 'POST', body, headers: { 'x-source-node': 'aimeat-pq-forger' } }));
    assert(forged.status === 401, `a heartbeat with another key's ML-DSA-65 signature: ${forged.status}`);
    expectRefusal(forged, 401, 'PQ_SIGNATURE_INVALID');
  });

  await test('REFUSED: a node that is not B\'s peer, with both signatures valid for its own keys, is not heard', async () => {
    const C_ID = `aimeat-pq-c-${stamp}`;
    const c = await generateKeyPair();
    setRequestSigningKey(deriveNodeMlDsaKey(c.privateKey), C_ID);
    const payload = { source_node: C_ID, message: { id: `m-${stamp}`, senderGhii: `mallory@${C_ID}`, recipientGhii: `x@${B_ID}` }, timestamp: new Date().toISOString() };
    const signed = JSON.stringify(payload);
    const body = JSON.stringify({ ...payload, signature: await sign(c.privateKey, signed), ...await audienceProof(c.privateKey, signed, B_ID) });
    const url = `${B.baseUrl}/v1/federation/message`;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...pqRequestHeaders(url, { method: 'POST', body, headers: { 'x-source-node': C_ID } }), 'x-source-node': C_ID }, body });
    const r = { status: res.status, body: await res.json() as { error?: { code?: string; message?: string } } };
    assert(r.status === 403, `a node that is not a peer: ${r.status} ${JSON.stringify(r.body?.error)}`);
    expectRefusal(r, 403, 'FORBIDDEN');
    assert((await B.storage.listFederationPeers()).every(p => p.nodeId !== C_ID), 'B stored nothing for the stranger');
  });

  await test('the same heartbeat signed as A sends it passes', async () => {
    const r = await pingAsA((url, body) => pqRequestHeaders(url, { method: 'POST', body }));
    assert(r.status === 200, `signed as A: ${r.status} ${JSON.stringify(r.body?.error)}`);
    assert(typeof pqRequestHeaders(`${B.baseUrl}/x`, { method: 'GET', headers: { 'x-source-node': A_ID } })[PQ_SIGNATURE_HEADER] === 'string', 'A signs');
  });

  // A key change of a pinned peer, signed with A's current Ed25519 key. Last, because it moves A to a new key.
  const newKey = await generateKeyPair();
  const changeBody = async (withPq: boolean) => {
    const timestamp = new Date().toISOString();
    const text = `${A_ID}:${newKey.publicKey}:${timestamp}`;
    return JSON.stringify({
      node_id: A_ID, node_url: A.baseUrl, node_public_key: newKey.publicKey, timestamp,
      signature: await sign(A.nodeKey.privateKey, text),
      ...(withPq ? { signature_pq: mlDsaSign(deriveNodeMlDsaKey(A.nodeKey.privateKey), text) } : {}),
    });
  };
  const keyExchange = async (body: string) => {
    const res = await fetch(`${B.baseUrl}/v1/federation/key-exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    return { status: res.status, body: await res.json() as { error?: { code?: string; message?: string } } };
  };

  await test('REFUSED: a key change of a pinned peer signed with its Ed25519 key alone', async () => {
    const r = await keyExchange(await changeBody(false));
    assert(r.status === 409 && /signature_pq/.test(r.body?.error?.message ?? ''), `Ed25519-only key change: ${r.status} ${JSON.stringify(r.body?.error)}`);
    expectRefusal(r, 409, 'KEY_ROTATION_DENIED');
    assert((await aOnB())?.publicKey === A.nodeKey.publicKey, 'B still holds A\'s old key');
  });

  await test('the same key change with signature_pq from the pinned key goes through, and drops the old pin', async () => {
    const r = await keyExchange(await changeBody(true));
    assert(r.status === 200, `key change with signature_pq: ${r.status} ${JSON.stringify(r.body?.error)}`);
    const stored = await aOnB();
    assert(stored?.publicKey === newKey.publicKey, 'B holds A\'s new key');
    assert(stored?.pqPublicKey == null && stored?.pqPinnedAt == null, `the old ML-DSA-65 pin is gone: ${String(stored?.pqPublicKey).slice(0, 12)}`);
  });
} finally {
  for (const s of servers) await new Promise<void>(r => s.close(() => r()));
}

finish();
