/**
 * @file test/e2e-federation.ts
 * @description T-1 federation E2E: peering lifecycle, data replication, catalogue sync, de-peering,
 *   trust advisories and the node's own federation surface.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=federation
 * @version-history
 *   2026-12-24 — The repeated `keyword` answers 400 INVALID_INPUT with the parameter's name, no more 500 (it
 *     reached matchesKeyword as an array and threw); the test has the name of what it proves, and the 500
 *     sentence (secrets audit 2026-10-09, d4) is proved in test/unit/public-catalogue-answers.test.ts, on
 *     the server's own error handler (test change approved by the developer on 2026-12-24).
 *   2026-12-15 — Rule 2b: the operator's peer list is read after the peer update and both de-peerings, the replica
 *     after a replicate and a refused one, and the requests and advisories after a plain owner's refusals (23c).
 *   2026-11-24 — Core FED-16: the peer that asks this node to act for its people gets allow_federated_auth, which the node now needs as well as the tier.
 *   2026-11-15 — 18c registers and key-exchanges a generated Ed25519 key (kxPub) instead of the text
 *     'deadbeef1234567890abcdef'. Its assertion that this text was accepted as a peer key encoded the
 *     hole audit 2026-11 L056 names, so that one input changes; the assertions stay. The refusals and
 *     the provenance rule for catalogue sync (M130) are in test/e2e-federation-peer-proofs.ts.
 *   2026-11-15 — Audit M129: 14b reads the updated federated action back from the catalogue (name, pacing).
 *   2026-10-22 — Tests 12 and 12e give the agent's owner's sign-in consent for the direct peer before
 *     the replicate into the agent; 12-0 and 12e-0 show the same replicate without it (none yet, then
 *     taken back) is 403 CONSENT_REQUIRED with nothing stored (secaudit 2026-10 wave 3, v71; test
 *     change approved by the developer on 2026-10-22).
 *   2026-10-16 — Test 18 asserts the warning advisory is stored, and 18a that a signed notice from a node
 *     that is not a peer is refused and stored nowhere (QA audit S6-06).
 *   2026-10-15 — Phase 7 reads the genesis memory door as an approved genesis peer, signed for this node, and an unsigned read is refused (feature-list audit 166).
 *   v1.5.0 -- 2026-10-12 -- Node 4.0.0 refuses a federation message without the audience or delivery
 *     proof (401 AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN). The direct peer's heartbeat (11),
 *     replicate (12) and catalogue syncs (13, 14, 14b) carry the proof a node of this version sends,
 *     so it is pinned from test 11 rather than 12e. 12h, whose subject is the older peer, asks the
 *     node its release: before 4.0.0 the older peer is heard as before; from 4.0.0 it is refused 401
 *     AUDIENCE_REQUIRED and its peer row does not move. 12h also covers replicate and catalogue sync,
 *     the older-peer side test 12 used to carry, with the replica read back on both releases.
 *   v1.4.0 — 2026-10-10 — Phase 3d: the pin covers the ping, heartbeat, presence push, memory-list
 *     request, sign-in verification and introduction; a peer that never sent a proof is still heard
 *     on each (secaudit 2026-10-10 I21).
 *   v1.3.0 — 2026-10-10 — Phase 3c: a peer that has sent a delivery proof is held to it; its replicate
 *     and catalogue sync without the proof are refused, also after the operator saves the peer again
 *     (secaudit 2026-10-10 I21).
 *   v1.2.0 — 2026-10-09 — A public route's 500 answer carries a sentence and the request id, never the
 *     exception text (secrets audit 2026-10-09, 07-side-channels d4).
 *   v1.1.0 — 2026-08-16 — August 2026 test-quality audit, two findings. Phase 3b: every replication
 *     and sync in the file carried a VALID signature, and the two existing refusals are stopped
 *     earlier by the not-an-active-peer check, so the signature block itself had never answered
 *     anything — a node accepting unsigned replication from anyone who guessed a peer node id passed
 *     this suite. Adds unsigned, tampered and foreign-key cases from the KNOWN ACTIVE peer, each with
 *     a read-back proving nothing landed. Phase 6: the suite's owner is the first owner on a cleared
 *     database and therefore the operator, so peering, de-peering, peer registration, peering
 *     decisions and trust advisories were only ever exercised by a principal that could not be
 *     refused; a second plain owner is now refused all of them.
 *   v1.0.0 — pre-dates the header standard.
 */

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

function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
    const res = await fetch(`${BASE}${path}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...opts.headers },
    });
    const ct = res.headers.get('content-type') ?? '';
    const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
    return { status: res.status, body, headers: res.headers };
}

import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { audienceProof, deliveryProof } from '../src/services/signed-node-request.js';
import { UNPROVEN_FORMAT_REMOVED_IN } from '../src/config/federation.js';
import { removedOn } from './helpers/node-release.js';
import { genesisReadHeaders } from './helpers/genesis-read-headers.js';
import { registerOwner, ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) =>
    new Uint8Array(createHash('sha512').update(m).digest());

async function signMsg(privateKeyB64: string, message: string): Promise<string> {
    const privKey = Buffer.from(privateKeyB64, 'base64');
    const sig = await ed.signAsync(new TextEncoder().encode(message), privKey);
    return Buffer.from(sig).toString('base64');
}

// ─── State ───
let ownerToken = '';
const ownerName = `fedowner${Date.now()}`;
let agentToken = '';
let agentPrivKey = '';
let agentGaii = '';
const agentName = 'fedagent';

let peeringRequestId = '';
let peeringRequestId2 = '';
const fakePeerNodeId = `aimeat-fake-peer-${Date.now()}`;
const fakePeerUrl = 'http://localhost:9999'; // non-existent, that's fine for API tests
const directPeerNodeId = `aimeat-direct-peer-${Date.now()}`;
const directPeerUrl = 'http://localhost:9998';

// Generate a real Ed25519 keypair for the direct peer (used to sign federation payloads)
const directPeerPrivKeyBytes = ed.utils.randomSecretKey();
const directPeerPubKeyBytes = await ed.getPublicKeyAsync(directPeerPrivKeyBytes);
const directPeerPrivKeyB64 = Buffer.from(directPeerPrivKeyBytes).toString('base64');
const directPeerPubKeyB64 = Buffer.from(directPeerPubKeyBytes).toString('base64');

console.log('\n=== T-1: Federation E2E Tests ===\n');

// ─── Setup: Register owner + agent, get tokens ───
console.log('Setup — Owner & Agent');

await test('Register owner', async () => {
    await registerOwner(BASE, ownerName);
});

await test('Owner auth', async () => {
    const { body } = await ownerSignIn(BASE, ownerName);
    assert(body.ok === true, `token: ${JSON.stringify(body.error)}`);
    ownerToken = body.data.token;
});

await test('Register agent', async () => {
    const { status, body } = await json('/v1/agents', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: agentName, owner: ownerName, capabilities: ['memory'] }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    agentGaii = body.data.agent.gaii;
    agentPrivKey = body.data.private_key;
});

await test('Agent auth', async () => {
    const timestamp = new Date().toISOString();
    const message = agentGaii + timestamp;
    const signature = await signMsg(agentPrivKey, message);
    const { body } = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii: agentGaii, timestamp, signature }),
    });
    assert(body.ok === true, `agent token: ${JSON.stringify(body.error)}`);
    agentToken = body.data.token;
});

// ─── Phase 1: Peering Lifecycle ───
console.log('\nPhase 1 — Peering Lifecycle');

await test('1. Submit peering request', async () => {
    const { status, body } = await json('/v1/federation/peer/request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            target_url: fakePeerUrl,
            target_node_id: fakePeerNodeId,
            message: 'E2E test peering',
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(typeof body.data.request_id === 'string', 'has request_id');
    assert(body.data.status === 'pending', `status: ${body.data.status}`);
    peeringRequestId = body.data.request_id;
});

await test('2. Check request status (pending)', async () => {
    const { body } = await json(`/v1/federation/peer/request/${peeringRequestId}/status`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, 'ok');
    assert(body.data.status === 'pending', `status: ${body.data.status}`);
    assert(body.data.id === peeringRequestId, 'id matches');
});

await test('3. Admin lists pending requests', async () => {
    const { body } = await json('/v1/admin/peering/requests', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data.requests), 'is array');
    const found = body.data.requests.find((r: any) => r.id === peeringRequestId);
    assert(found, 'pending request in list');
    assert(found.status === 'pending', `found status: ${found.status}`);
});

await test('4. Approving a request that carries NO key is refused', async () => {
    // The OUTBOUND /peer/request door stores publicKey: '' — at that moment this node has not been
    // told the other one's key. Approving it used to mint a keyless peer, which is a row whose only
    // remaining purpose is to be trusted by the next thing that reads it. (An INBOUND introduce
    // always carries a key; introduce.ts refuses without one.)
    const { status, body } = await json(`/v1/admin/peering/requests/${peeringRequestId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ decision: 'approve' }),
    });
    assert(status === 409, `expected 409, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'PEER_KEY_REQUIRED', `code: ${body.error?.code}`);
});

await test('5. …and the request is still pending, because nothing was written', async () => {
    // Refuse before you write (invariant 14) applies to the REQUEST too: marking it approved and
    // then refusing would leave an approved request with no peer behind it and no way to tell why.
    const { body } = await json(`/v1/federation/peer/request/${peeringRequestId}/status`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, 'ok');
    assert(body.data.status === 'pending', `status: ${body.data.status}`);
});

await test('6. Activation runs key exchange first, and an unreachable peer is refused', async () => {
    // `active` is the state every other gate reads as "this link works", so earning it has to mean
    // something happened. This peer's URL points nowhere, so the exchange fails and the peer must be
    // exactly what it was: pending.
    const unreachableId = `aimeat-unreachable-${Date.now()}`;
    const { status: created } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            node_id: unreachableId,
            url: 'http://127.0.0.1:9899',
            public_key: directPeerPubKeyB64,
        }),
    });
    assert(created === 201, `setup create: ${created}`);

    const { status, body } = await json('/v1/federation/peer/activate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ peer_node_id: unreachableId }),
    });
    assert(status === 502, `expected 502, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'KEY_EXCHANGE_FAILED', `code: ${body.error?.code}`);

    const { body: listBody } = await json('/v1/federation/peers', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const after = listBody.data.peers.find((p: any) => p.node_id === unreachableId);
    assert(after, 'the peer still exists');
    assert(after.status === 'pending', `unchanged by a failed activation, got ${after.status}`);
});

await test('6b. A peer cannot be created without a key at all', async () => {
    const { status, body } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: `aimeat-keyless-${Date.now()}`, url: 'http://localhost:9898' }),
    });
    assert(status === 400, `expected 400, got ${status}: ${JSON.stringify(body)}`);
    assert(body.error?.code === 'PEER_KEY_REQUIRED', `code: ${body.error?.code}`);
});

await test('7. Submit + reject a second request', async () => {
    const { status, body } = await json('/v1/federation/peer/request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            target_url: 'http://localhost:8888',
            target_node_id: 'aimeat-reject-test',
            message: 'This will be rejected',
        }),
    });
    assert(status === 201, `status ${status}`);
    peeringRequestId2 = body.data.request_id;

    const { body: rejBody } = await json(`/v1/admin/peering/requests/${peeringRequestId2}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ decision: 'reject', reason: 'E2E test rejection' }),
    });
    assert(rejBody.ok === true, `reject: ${JSON.stringify(rejBody.error)}`);
    assert(rejBody.data.status === 'rejected', `status: ${rejBody.data.status}`);

    // Verify status is rejected
    const { body: sBody } = await json(`/v1/federation/peer/request/${peeringRequestId2}/status`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(sBody.data.status === 'rejected', `check rejected: ${sBody.data.status}`);
});

// ─── Phase 2: Peer Management ───
console.log('\nPhase 2 — Peer Management');

await test('8. Register peer manually', async () => {
    const { status, body } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            node_id: directPeerNodeId,
            url: directPeerUrl,
            public_key: directPeerPubKeyB64,
        }),
    });
    assert(status === 201, `status ${status}: ${JSON.stringify(body)}`);
    assert(body.ok === true, 'ok');
    assert(body.data.peer.node_id === directPeerNodeId, 'node_id matches');
    assert(body.data.peer.status === 'pending', `status: ${body.data.peer.status}`);
});

await test('9. List peers', async () => {
    const { body } = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(body.ok === true, 'ok');
    assert(Array.isArray(body.data.peers), 'is array');
    const found = body.data.peers.find((p: any) => p.node_id === directPeerNodeId);
    assert(found, 'direct peer in list');
});

await test('10. Update peer info', async () => {
    const { body } = await json(`/v1/federation/peers/${directPeerNodeId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ url: 'http://localhost:9997', status: 'active', allow_federated_auth: true }),
    });
    assert(body.ok === true, `update: ${JSON.stringify(body.error)}`);
    assert(body.data.updated === true, 'updated flag');
    assert(body.data.status === 'active', `status: ${body.data.status}`);
    const peers = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const stored = (peers.body.data.peers as any[]).find(p => p.node_id === directPeerNodeId);
    assert(stored?.url === 'http://localhost:9997' && stored?.status === 'active', `the operator's peer list: ${JSON.stringify(stored)}`);
});

// ─── F1: key-exchange hardening (peer-key continuity + no body-based auto-admission) ───
await test('F1: key-exchange from an UNKNOWN node (no approved request) is rejected (403)', async () => {
    const attacker = `aimeat-attacker-${Date.now()}`;
    const { status, body } = await json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({ node_id: attacker, node_url: 'http://localhost:9996', node_public_key: directPeerPubKeyB64, timestamp: new Date().toISOString() }),
    });
    assert(status === 403, `unknown-node key-exchange should be 403 (no body-based auto-admission), got ${status} ${JSON.stringify(body)}`);
    const peers = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(peers.status === 200 && !(peers.body.data.peers as any[]).some(p => p.node_id === attacker), 'the refused node became a peer');
});

await test('F1: key-exchange cannot OVERWRITE an active peer key without a current-key signature (409)', async () => {
    const attackerPub = Buffer.from(await ed.getPublicKeyAsync(ed.utils.randomSecretKey())).toString('base64');
    const { status, body } = await json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({
            node_id: directPeerNodeId,
            node_url: directPeerUrl,
            node_public_key: attackerPub,
            timestamp: new Date().toISOString(),
        }),
    });
    assert(status === 409, `unsigned key overwrite should be 409, got ${status} ${JSON.stringify(body)}`);
    assert(body?.error?.code === 'KEY_ROTATION_DENIED', `expected KEY_ROTATION_DENIED, got ${body?.error?.code}`);
});

await test('F1: key-exchange with the SAME established key still succeeds (steady-state refresh unbroken)', async () => {
    const { status, body } = await json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({
            node_id: directPeerNodeId,
            node_url: directPeerUrl,
            node_public_key: directPeerPubKeyB64,
            timestamp: new Date().toISOString(),
        }),
    });
    assert(status === 200, `same-key key-exchange should pass, got ${status} ${JSON.stringify(body)}`);
    assert(body?.data?.accepted === true, `expected accepted:true, got ${JSON.stringify(body?.data)}`);
});

await test('11. Heartbeat (signed: audit H-14 refuses an unsigned one)', async () => {
    // The signature covers `${from_node_id}${timestamp}` and is verified against the peer's stored
    // key. The old gate read `if (peer.publicKey && signature)`, so omitting the signature turned
    // verification off. It is a refusal now, which makes this test the protocol it always described.
    const hbTimestamp = new Date().toISOString();
    const hbMessage = `${directPeerNodeId}${hbTimestamp}`;
    const hbSig = Buffer.from(await ed.signAsync(new TextEncoder().encode(hbMessage), directPeerPrivKeyBytes)).toString('base64');
    const { body } = await json('/v1/federation/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
            from_node_id: directPeerNodeId,
            timestamp: hbTimestamp,
            status: 'healthy',
            signature: hbSig,
            // The audience proof a node of this version sends (required from 4.0.0).
            ...await audienceProof(directPeerPrivKeyB64, hbMessage, NODE_ID),
        }),
    });
    assert(body.ok === true, `ok: ${JSON.stringify(body.error ?? '')}`);
    assert(body.data.node_id === NODE_ID, `node_id: ${body.data.node_id}`);
    assert(body.data.status === 'healthy', `status: ${body.data.status}`);
});

await test('11b. An UNSIGNED heartbeat from a known peer is refused (H-14)', async () => {
    const { status, body } = await json('/v1/federation/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
            from_node_id: directPeerNodeId,
            timestamp: new Date().toISOString(),
            status: 'healthy',
        }),
    });
    assert(status === 401, `expected 401, got ${status}: ${JSON.stringify(body).slice(0, 160)}`);
});

// ─── Phase 3: Data Replication & Catalogue Sync ───
console.log('\nPhase 3 — Data Replication & Catalogue Sync');

/** The agent's owner lets the direct peer sign them in, as the Access tab does (secaudit 2026-10 wave 3, v71). */
let ownerSignInConsentId = '';
async function ownerLetsDirectPeerSignIn(): Promise<void> {
    const consent = await json('/v1/consent', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ data_pattern: '_identity', recipient: `node:${directPeerNodeId}`, scope: 'auth', purpose: 'federation_login' }),
    });
    assert(consent.status === 201, `the owner's sign-in consent for the direct peer: ${consent.status} ${JSON.stringify(consent.body?.error)}`);
    ownerSignInConsentId = consent.body.data?.id ?? consent.body.data?.consent?.id;
}
/** A signed, proven replicate from the direct peer into the local agent's namespace. */
async function replicateIntoAgent(key: string) {
    const payload = {
        source_node: directPeerNodeId, gaii: agentGaii, key,
        value: { theme: 'unconsented' }, visibility: 'public', version: 1, timestamp: new Date().toISOString(),
    };
    const signed = JSON.stringify(payload);
    return json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(directPeerPrivKeyB64, signed), ...await deliveryProof(directPeerPrivKeyB64, signed, NODE_ID) }),
    });
}

await test('12-0. REFUSED — a replicate into a local agent whose owner gave the peer no sign-in consent: 403, nothing stored', async () => {
    const { status, body } = await replicateIntoAgent('shared-pref-unconsented');
    assert(status === 403 && body.error?.code === 'CONSENT_REQUIRED', `expected 403 CONSENT_REQUIRED, got ${status} ${JSON.stringify(body.error ?? body.data)}`);
    assert(!(await replicaExists('shared-pref-unconsented')), 'nothing is stored under the agent');
});

await test('12. Replicate memory entry', async () => {
    // The agent's owner lets the peer sign them in first (secaudit 2026-10 wave 3, v71; the
    // developer's ruling of 2026-10-22).
    await ownerLetsDirectPeerSignIn();
    const replicatePayload = {
        source_node: directPeerNodeId,
        gaii: agentGaii,
        key: 'shared-pref',
        value: { theme: 'dark' },
        visibility: 'public',
        version: 1,
        timestamp: new Date().toISOString(),
    };
    const replicateSig = await signMsg(directPeerPrivKeyB64, JSON.stringify(replicatePayload));
    const { body } = await json('/v1/federation/replicate', {
        method: 'POST',
        body: JSON.stringify({ ...replicatePayload, signature: replicateSig, ...await deliveryProof(directPeerPrivKeyB64, JSON.stringify(replicatePayload), NODE_ID) }),
    });
    assert(body.ok === true, `replicate: ${JSON.stringify(body.error)}`);
    assert(body.data.replicated === true, 'replicated flag');
    assert(body.data.key.startsWith('replica:'), `key prefix: ${body.data.key}`);
    assert(body.data.source_node === directPeerNodeId, 'source matches');
    assert(body.data.version === 1, 'version matches');
    assert(await replicaExists('shared-pref'), 'the replica is not in the agent\'s memory');
});

await test('13. Catalogue sync (full)', async () => {
    const catActions = [
        {
            id: 'remote-action-1',
            provider_gaii: `remoteagent#remoteowner@${directPeerNodeId}`,
            display_name: 'Remote Summarize',
            description: 'Summarizes text remotely',
            category: 'nlp',
            pricing: { base_morsels: 5 },
            tags: ['nlp', 'summarize'],
        },
        {
            id: 'remote-action-2',
            provider_gaii: `remoteagent#remoteowner@${directPeerNodeId}`,
            display_name: 'Remote Translate',
            description: 'Translates text remotely',
            category: 'nlp',
            pricing: { base_morsels: 3 },
            tags: ['nlp', 'translate'],
        },
    ];
    const catPayload = { source_node: directPeerNodeId, actions: catActions, since_timestamp: undefined, catalogue_hash: undefined };
    const catSig = await signMsg(directPeerPrivKeyB64, JSON.stringify(catPayload));
    const { body } = await json('/v1/federation/catalogue-sync', {
        method: 'POST',
        body: JSON.stringify({ ...catPayload, signature: catSig, ...await deliveryProof(directPeerPrivKeyB64, JSON.stringify(catPayload), NODE_ID) }),
    });
    assert(body.ok === true, `sync: ${JSON.stringify(body.error)}`);
    assert(body.data.synced === 2, `synced: ${body.data.synced}`);
    assert(body.data.source_node === directPeerNodeId, 'source ok');
    assert(body.data.total_received === 2, `total_received: ${body.data.total_received}`);
    assert(body.data.incremental === false, 'full sync');
    const row = ((await json('/v1/catalogue?search=Remote%20Summarize&per_page=50')).body.data?.actions as any[] ?? []).find(a => a.id === `${directPeerNodeId}:remote-action-1`);
    assert(row?.display_name === `[${directPeerNodeId}] Remote Summarize`, `stored action after the full sync: ${JSON.stringify(row)}`);
});

await test('14. Catalogue sync (incremental)', async () => {
    const incActions = [
        {
            id: 'remote-action-3',
            provider_gaii: `remoteagent#remoteowner@${directPeerNodeId}`,
            display_name: 'Remote New Action',
            description: 'A new action',
            category: 'misc',
            pricing: { base_morsels: 1 },
            tags: ['new'],
        },
    ];
    const incSinceTimestamp = new Date(Date.now() - 60_000).toISOString();
    const incPayload = { source_node: directPeerNodeId, actions: incActions, since_timestamp: incSinceTimestamp, catalogue_hash: undefined };
    const incSig = await signMsg(directPeerPrivKeyB64, JSON.stringify(incPayload));
    const { body } = await json('/v1/federation/catalogue-sync', {
        method: 'POST',
        body: JSON.stringify({ ...incPayload, signature: incSig, ...await deliveryProof(directPeerPrivKeyB64, JSON.stringify(incPayload), NODE_ID) }),
    });
    assert(body.ok === true, `incremental sync: ${JSON.stringify(body.error)}`);
    assert(body.data.synced === 1, `synced: ${body.data.synced}`);
    assert(body.data.incremental === true, 'incremental flag');
});

await test('14b. Catalogue sync (update existing)', async () => {
    const updActions = [
        {
            id: 'remote-action-1',
            provider_gaii: `remoteagent#remoteowner@${directPeerNodeId}`,
            display_name: 'Remote Summarize v2',
            description: 'Updated summarizer',
            category: 'nlp',
            pricing: { base_morsels: 8 },
            tags: ['nlp', 'summarize'],
        },
    ];
    const updPayload = { source_node: directPeerNodeId, actions: updActions, since_timestamp: undefined, catalogue_hash: undefined };
    const updSig = await signMsg(directPeerPrivKeyB64, JSON.stringify(updPayload));
    const { body } = await json('/v1/federation/catalogue-sync', {
        method: 'POST',
        body: JSON.stringify({ ...updPayload, signature: updSig, ...await deliveryProof(directPeerPrivKeyB64, JSON.stringify(updPayload), NODE_ID) }),
    });
    assert(body.ok === true, `update sync: ${JSON.stringify(body.error)}`);
    assert(body.data.updated === 1, `updated: ${body.data.updated}`);
    assert(body.data.synced === 0, `synced (new): ${body.data.synced}`);
    // The catalogue read back (a search skips the cached list): the stored action has the new name and pacing.
    const row = ((await json('/v1/catalogue?search=Remote%20Summarize&per_page=50')).body.data?.actions as any[] ?? []).find(a => a.id === `${directPeerNodeId}:remote-action-1`);
    assert(row?.display_name === `[${directPeerNodeId}] Remote Summarize v2` && row?.pricing?.toll_morsels === 8, `stored action: ${JSON.stringify(row)}`);
});

// ─── Phase 3b: the signature is the authentication ───
// Every replication and sync above carries a VALID signature, and the two refusals the suite already
// has (21, 22) are stopped earlier by the not-an-active-peer check. So nothing here had ever sent a
// bad or absent signature from a KNOWN ACTIVE PEER, which is the only case the signature block
// answers. A node that accepted unsigned replication from anyone who guessed a peer node id passed
// this suite. CLAUDE.md: federation Ed25519 signatures are verified unconditionally.
console.log('\nPhase 3b — A known peer still has to sign');

/** Is the replica there? Reads the owner's memory the way the replicate handler writes it. */
async function replicaExists(key: string): Promise<boolean> {
    const { body } = await json(`/v1/memory/${encodeURIComponent(`replica:${directPeerNodeId}:${key}`)}`, {
        headers: { Authorization: `Bearer ${agentToken}` },
    });
    return body.ok === true;
}

await test('12b. An ACTIVE peer with NO signature is refused → 401, and nothing is written', async () => {
    const payload = {
        source_node: directPeerNodeId, gaii: agentGaii, key: 'unsigned-pref',
        value: { theme: 'stolen' }, visibility: 'public', version: 1, timestamp: new Date().toISOString(),
    };
    const { status, body } = await json('/v1/federation/replicate', { method: 'POST', body: JSON.stringify(payload) });
    assert(status === 401, `expected 401, got ${status}: ${JSON.stringify(body.error)}`);
    assert(!(await replicaExists('unsigned-pref')), 'an unsigned replication must write nothing');
});

await test('12c. A signature over a TAMPERED payload is refused → 401, and nothing is written', async () => {
    const payload = {
        source_node: directPeerNodeId, gaii: agentGaii, key: 'tampered-pref',
        value: { theme: 'dark' }, visibility: 'public', version: 1, timestamp: new Date().toISOString(),
    };
    const signature = await signMsg(directPeerPrivKeyB64, JSON.stringify(payload));
    // Signed one thing, sent another — the whole point of signing the payload rather than the peer id.
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...payload, value: { theme: 'tampered' }, signature }),
    });
    assert(status === 401, `expected 401, got ${status}: ${JSON.stringify(body.error)}`);
    assert(!(await replicaExists('tampered-pref')), 'a tampered replication must write nothing');
});

await test('12d. A signature from a DIFFERENT key is refused → 401, and nothing is written', async () => {
    const otherPriv = ed.utils.randomSecretKey();
    const payload = {
        source_node: directPeerNodeId, gaii: agentGaii, key: 'wrongkey-pref',
        value: { theme: 'dark' }, visibility: 'public', version: 1, timestamp: new Date().toISOString(),
    };
    const signature = Buffer.from(
        await ed.signAsync(new TextEncoder().encode(JSON.stringify(payload)), otherPriv),
    ).toString('base64');
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...payload, signature }),
    });
    assert(status === 401, `expected 401, got ${status}: ${JSON.stringify(body.error)}`);
    assert(!(await replicaExists('wrongkey-pref')), 'a foreign-key replication must write nothing');
});

await test('14c. Catalogue sync from an active peer is refused unsigned and tampered → 401', async () => {
    const actions = [{
        id: 'remote-action-unsigned', provider_gaii: `remoteagent#remoteowner@${directPeerNodeId}`,
        display_name: 'Unsigned Action', description: 'should never land', category: 'misc',
        pricing: { base_morsels: 1 }, tags: [],
    }];
    const payload = { source_node: directPeerNodeId, actions, since_timestamp: undefined, catalogue_hash: undefined };

    const bare = await json('/v1/federation/catalogue-sync', { method: 'POST', body: JSON.stringify(payload) });
    assert(bare.status === 401, `unsigned sync expected 401, got ${bare.status}: ${JSON.stringify(bare.body.error)}`);

    const signature = await signMsg(directPeerPrivKeyB64, JSON.stringify(payload));
    const tampered = await json('/v1/federation/catalogue-sync', {
        method: 'POST',
        body: JSON.stringify({
            ...payload,
            actions: [{ ...actions[0], id: 'remote-action-swapped', display_name: 'Swapped Action' }],
            signature,
        }),
    });
    assert(tampered.status === 401, `tampered sync expected 401, got ${tampered.status}: ${JSON.stringify(tampered.body.error)}`);

    // Neither action reached the catalogue.
    const cat = await json('/v1/catalogue?limit=200');
    const ids = ((cat.body.data?.actions ?? cat.body.data ?? []) as any[]).map(a => a.id);
    assert(!ids.includes('remote-action-unsigned') && !ids.includes('remote-action-swapped'),
        `a refused sync must land nothing: ${JSON.stringify(ids)}`);
});

// ─── Phase 3c: the delivery-proof pin (secaudit 2026-10-10 I21) ───
// A replicate signs the record's own update time, so a send time and the node it is for travel in a
// second signature (the delivery proof). With AIMEAT_FEDERATION_AUDIENCE_REQUIRED off, a replicate
// without the proof still passed, so a captured one could be sent again with the proof stripped and
// bring a deleted record back. The peer's first verified proof now pins it to sending one. The direct
// peer has sent the proof since test 11, as a node of this version does; the compatibility side, a
// replicate from a peer that has never sent one, is the older peer's replicate in 12h.
console.log('\nPhase 3c — A peer that has sent the delivery proof is held to it');

const replicateBody = (key: string) => ({
    source_node: directPeerNodeId, gaii: agentGaii, key,
    value: { theme: 'pinned' }, visibility: 'public', version: 1, timestamp: new Date().toISOString(),
});

await test('12e-0. REFUSED — with the owner\'s sign-in consent taken back, a proven replicate into the agent is 403 and nothing is stored', async () => {
    const revoked = await json(`/v1/consent/${encodeURIComponent(ownerSignInConsentId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(revoked.status === 200, `revoke the owner's sign-in consent: ${revoked.status} ${JSON.stringify(revoked.body?.error)}`);
    const { status, body } = await replicateIntoAgent('proven-pref-unconsented');
    assert(status === 403 && body.error?.code === 'CONSENT_REQUIRED', `expected 403 CONSENT_REQUIRED, got ${status} ${JSON.stringify(body.error ?? body.data)}`);
    assert(!(await replicaExists('proven-pref-unconsented')), 'nothing is stored under the agent');
});

await test('12e. A replicate with a delivery proof is stored', async () => {
    // The agent's owner lets the peer sign them in first (secaudit 2026-10 wave 3, v71; the
    // developer's ruling of 2026-10-22).
    await ownerLetsDirectPeerSignIn();
    const payload = replicateBody('proven-pref');
    const signed = JSON.stringify(payload);
    const proof = await deliveryProof(directPeerPrivKeyB64, signed, NODE_ID);
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(directPeerPrivKeyB64, signed), ...proof }),
    });
    assert(status === 200 && body.data?.replicated === true, `proven replicate: ${status} ${JSON.stringify(body.error ?? body.data)}`);
    assert(await replicaExists('proven-pref'), 'the proven replica is stored');
});

await test('12f. The same peer\'s replicate WITHOUT the proof is now refused (401), and nothing is written', async () => {
    // Correctly signed, as a captured replicate with its three proof fields stripped would be.
    const payload = replicateBody('stripped-pref');
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(directPeerPrivKeyB64, JSON.stringify(payload)) }),
    });
    assert(status === 401 && body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${status}: ${JSON.stringify(body.error ?? body.data)}`);
    assert(!(await replicaExists('stripped-pref')), 'an unproven replicate from a pinned peer must write nothing');
});

await test('12g. The pin holds after the operator saves the peer again, and covers catalogue sync too', async () => {
    // A PUT rebuilds the peer record; the stored pin must survive it.
    const put = await json(`/v1/federation/peers/${directPeerNodeId}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ url: 'http://localhost:9997' }),
    });
    assert(put.status === 200, `PUT: ${put.status} ${JSON.stringify(put.body.error)}`);
    const payload = { source_node: directPeerNodeId, actions: [], since_timestamp: null, catalogue_hash: null };
    const { status, body } = await json('/v1/federation/catalogue-sync', {
        method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(directPeerPrivKeyB64, JSON.stringify(payload)) }),
    });
    assert(status === 401 && body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${status}: ${JSON.stringify(body.error ?? body.data)}`);
    const again = replicateBody('stripped-after-put');
    const r = await json('/v1/federation/replicate', {
        method: 'POST', body: JSON.stringify({ ...again, signature: await signMsg(directPeerPrivKeyB64, JSON.stringify(again)) }),
    });
    assert(r.status === 401 && r.body.error?.code === 'AUDIENCE_REQUIRED', `replicate after the PUT: ${r.status} ${JSON.stringify(r.body.error ?? r.body.data)}`);
    assert(!await replicaExists('stripped-after-put'), 'the refused replicate wrote a replica');
});

// ─── Phase 3d: the pin on the older-format messages (secaudit 2026-10-10 I21, second half) ───
// The ping, heartbeat, presence push, memory-list request, federated sign-in verification and the
// introduction carry the A7 audience proof. The direct peer is pinned since 12e, so each of them
// without the proof is refused from it; a peer that has never sent a proof is still heard while
// AIMEAT_FEDERATION_AUDIENCE_REQUIRED is off. On the old code every "pinned" case below passed.
console.log('\nPhase 3d — The pin covers the ping, heartbeat, presence, memory list, sign-in and introduction');

const legacyPeerNodeId = `aimeat-legacy-peer-${Date.now()}`;
const legacyPriv = ed.utils.randomSecretKey();
const legacyPrivB64 = Buffer.from(legacyPriv).toString('base64');
const legacyPubB64 = Buffer.from(await ed.getPublicKeyAsync(legacyPriv)).toString('base64');
const pinnedSender = { nodeId: directPeerNodeId, priv: directPeerPrivKeyB64, pub: directPeerPubKeyB64 };
const olderSender = { nodeId: legacyPeerNodeId, priv: legacyPrivB64, pub: legacyPubB64 };
type Sender = typeof pinnedSender;

/** Each older-format message, signed correctly and sent WITHOUT the audience proof. */
const unproven: Record<string, (s: Sender) => Promise<{ status: number; body: any }>> = {
    ping: async (s) => {
        const timestamp = new Date().toISOString();
        const signature = await signMsg(s.priv, JSON.stringify({ node_id: s.nodeId, timestamp }));
        return json('/v1/federation/ping', { method: 'POST', body: JSON.stringify({ node_id: s.nodeId, timestamp, signature }) });
    },
    heartbeat: async (s) => {
        const timestamp = new Date().toISOString();
        const signature = await signMsg(s.priv, `${s.nodeId}${timestamp}`);
        return json('/v1/federation/heartbeat', { method: 'POST', body: JSON.stringify({ from_node_id: s.nodeId, timestamp, status: 'healthy', signature }) });
    },
    presence: async (s) => {
        const timestamp = new Date().toISOString();
        const signature = await signMsg(s.priv, `${s.nodeId}|${timestamp}|${JSON.stringify([])}`);
        return json('/v1/federation/presence', { method: 'POST', body: JSON.stringify({ from_node_id: s.nodeId, timestamp, updates: [], signature }) });
    },
    'memory list': async (s) => {
        const timestamp = new Date().toISOString();
        const signature = await signMsg(s.priv, JSON.stringify({ requesting_node: s.nodeId, gaii: agentGaii, timestamp }));
        return json('/v1/federation/memory/list', { method: 'POST', body: JSON.stringify({ requesting_node: s.nodeId, gaii: agentGaii, timestamp, signature }) });
    },
    'sign-in verification': async (s) => {
        const timestamp = new Date().toISOString();
        const signature = await signMsg(s.priv, JSON.stringify({ purpose: 'federation-auth-verify', username: ownerName, requesting_node: s.nodeId, timestamp }));
        return json('/v1/federation/auth/verify', { method: 'POST', body: JSON.stringify({ username: ownerName, password: 'not-the-password', requesting_node: s.nodeId, timestamp, signature }) });
    },
    introduction: async (s) => {
        const timestamp = new Date().toISOString();
        const url = 'http://localhost:9995';
        const signature = await signMsg(s.priv, `${s.nodeId}${url}${timestamp}`);
        return json('/v1/federation/peer/introduce', { method: 'POST', body: JSON.stringify({ node_id: s.nodeId, node_url: url, public_key: s.pub, role: 'contributor', timestamp, signature }) });
    },
    // The two delivery-proof messages, so the older peer's side of replicate and catalogue sync is
    // asserted here (test 12 carried it until the direct peer started sending the proof).
    replicate: async (s) => {
        const payload = { ...replicateBody(`older-${s.nodeId}`), source_node: s.nodeId };
        return json('/v1/federation/replicate', { method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(s.priv, JSON.stringify(payload)) }) });
    },
    'catalogue sync': async (s) => {
        const payload = { source_node: s.nodeId, actions: [], since_timestamp: null, catalogue_hash: null };
        return json('/v1/federation/catalogue-sync', { method: 'POST', body: JSON.stringify({ ...payload, signature: await signMsg(s.priv, JSON.stringify(payload)) }) });
    },
};

await test('Setup: a peer that never sends the proof (an older node)', async () => {
    const add = await json('/v1/federation/peers', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: legacyPeerNodeId, url: 'http://localhost:9994', public_key: legacyPubB64 }),
    });
    assert(add.status === 201, `add: ${add.status} ${JSON.stringify(add.body.error)}`);
    const act = await json(`/v1/federation/peers/${legacyPeerNodeId}`, {
        method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` }, body: JSON.stringify({ status: 'active', allow_federated_auth: true }),
    });
    assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body.error)}`);
});

/** What the older peer gets once past the audience check: the route's own answer. The sign-in then
 *  fails on its password and consent, and the introduction on the id already being a peer. */
const heardAs: Record<string, { status: number; code?: string }> = {
    ping: { status: 200 }, heartbeat: { status: 200 }, presence: { status: 200 }, 'memory list': { status: 200 },
    'sign-in verification': { status: 401, code: 'FEDERATION_AUTH_FAILED' }, introduction: { status: 409, code: 'CONFLICT' },
    replicate: { status: 200 }, 'catalogue sync': { status: 200 },
};

/** The older peer's row, for showing that a refused message moved nothing on it. */
async function olderPeerRow(): Promise<any> {
    const r = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    return (r.body.data.peers as any[]).find(p => p.node_id === legacyPeerNodeId);
}
const olderReplicaExists = async () => (await json(`/v1/memory/${encodeURIComponent(`replica:${legacyPeerNodeId}:older-${legacyPeerNodeId}`)}`, {
    headers: { Authorization: `Bearer ${agentToken}` },
})).body.ok === true;

for (const [kind, send] of Object.entries(unproven)) {
    await test(`12h. ${kind}: refused from the pinned peer without the proof (401 AUDIENCE_REQUIRED); from the older peer heard before ${UNPROVEN_FORMAT_REMOVED_IN} and refused from it`, async () => {
        const pinned = await send(pinnedSender);
        assert(pinned.status === 401 && pinned.body.error?.code === 'AUDIENCE_REQUIRED',
            `pinned peer: expected 401 AUDIENCE_REQUIRED, got ${pinned.status} ${JSON.stringify(pinned.body.error ?? pinned.body.data)}`);
        const before = await olderPeerRow();
        const older = await send(olderSender);
        if (await removedOn(BASE, UNPROVEN_FORMAT_REMOVED_IN)) {
            // From 4.0.0 a message without the proof is no format at all, from any peer.
            assert(older.status === 401 && older.body.error?.code === 'AUDIENCE_REQUIRED',
                `older peer: expected 401 AUDIENCE_REQUIRED from ${UNPROVEN_FORMAT_REMOVED_IN}, got ${older.status} ${JSON.stringify(older.body.error ?? older.body.data)}`);
            const after = await olderPeerRow();
            assert(after?.last_seen === before?.last_seen && after?.status === before?.status,
                `a refused message must not move the peer: ${JSON.stringify({ before: before?.last_seen, after: after?.last_seen })}`);
            if (kind === 'replicate') assert(!(await olderReplicaExists()), 'a refused replicate must write nothing');
        } else {
            const want = heardAs[kind]!;
            assert(older.status === want.status && (older.body.error?.code ?? undefined) === want.code,
                `older peer: expected ${want.status} ${want.code ?? ''}, got ${older.status} ${JSON.stringify(older.body.error ?? older.body.data)}`);
            if (kind === 'replicate') assert(await olderReplicaExists(), 'the older peer\'s replicate is stored');
        }
    });
}

// ─── Phase 4: De-peering ───
console.log('\nPhase 4 — De-peering');

// First, add a second peer for emergency de-peering test
const emergencyPeerId = `aimeat-emergency-peer-${Date.now()}`;
await test('Setup: register peer for emergency de-peer', async () => {
    const { status } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            node_id: emergencyPeerId,
            url: 'http://localhost:9996',
            public_key: directPeerPubKeyB64,
        }),
    });
    assert(status === 201, `status ${status}`);

    // Activate it
    const { body: actBody } = await json(`/v1/federation/peers/${emergencyPeerId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ status: 'active' }),
    });
    assert(actBody.ok === true, 'activated');
});

await test('15. Normal de-peering (grace period)', async () => {
    const { body } = await json(`/v1/federation/peers/${directPeerNodeId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, `de-peer: ${JSON.stringify(body.error)}`);
    assert(body.data.emergency === false, 'not emergency');
    assert(body.data.status === 'depeering', `status: ${body.data.status}`);
    assert(typeof body.data.grace_period_hours === 'number', 'has grace_period_hours');
    assert(typeof body.data.grace_period_ends === 'string', 'has grace_period_ends');
    const peers = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const stored = (peers.body.data.peers as any[]).find(p => p.node_id === directPeerNodeId);
    assert(stored?.status === 'depeering', `the operator's peer list: ${JSON.stringify(stored)}`);
});

await test('16. Emergency de-peering', async () => {
    const { body } = await json(`/v1/federation/peers/${emergencyPeerId}?emergency=true`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, `emergency de-peer: ${JSON.stringify(body.error)}`);
    assert(body.data.emergency === true, 'emergency flag');
    assert(body.data.deleted === true, 'deleted flag');
    assert(typeof body.data.cancelled_work_items === 'number', 'has cancelled count');
    const peers = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!(peers.body.data.peers as any[]).some(p => p.node_id === emergencyPeerId), 'the emergency de-peered node is still in the operator\'s peer list');
});

// ─── Phase 5: Federation Ping & Trust Advisory ───
console.log('\nPhase 5 — Ping & Trust Advisory');

await test('17. Ping endpoint', async () => {
    const { body } = await json('/v1/federation/ping', {
        method: 'POST',
        body: JSON.stringify({ from_node: 'some-external-node' }),
    });
    assert(body.ok === true, 'ok');
    assert(body.data.pong === true, 'pong');
    assert(body.data.node_id === NODE_ID, `node_id: ${body.data.node_id}`);
    assert(typeof body.data.timestamp === 'string', 'has timestamp');
});

await test('17b. Ping without body', async () => {
    const { body } = await json('/v1/federation/ping', { method: 'POST' });
    assert(body.ok === true, 'ok');
    assert(body.data.pong === true, 'pong');
});

await test('18. Trust advisory (warning)', async () => {
    const { status, body } = await json('/v1/federation/trust-advisory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            target_node: 'aimeat-bad-node-001',
            advisory_type: 'warning',
            reason: 'E2E test warning advisory',
        }),
    });
    assert(status === 201, `status ${status}`);
    assert(body.ok === true, 'ok');
    assert(body.data.advisory_type === 'warning', `type: ${body.data.advisory_type}`);
    assert(body.data.target_node === 'aimeat-bad-node-001', 'target matches');
    assert(typeof body.data.id === 'string', 'has advisory id');
    // The warning is STORED: it answered 201 with an id and stored nothing until 2026-10-16 (QA audit S6-06).
    const list = await json('/v1/admin/federation/trust-advisories', { headers: { Authorization: `Bearer ${ownerToken}` } });
    const mine = (list.body.data?.advisories ?? []).find((a: any) => a.id === body.data.id);
    assert(mine?.advisory_type === 'warning' && mine?.acted === false, `the warning must be in the operator's list: ${JSON.stringify(mine)}`);
});

await test('18a. A signed trust notice from a node that is not a peer is refused and stored nowhere', async () => {
    const { status, body } = await json('/v1/federation/trust-advisory', {
        method: 'POST',
        body: JSON.stringify({
            source_node: `aimeat-stranger-${Date.now()}`, target_node: 'aimeat-bad-node-002', advisory_type: 'ban',
            reason: 'not a peer', timestamp: new Date().toISOString(), signature: 'AAAA', audience: 'x', audience_signature: 'AAAA',
        }),
    });
    assert(status === 403, `status ${status}: ${JSON.stringify(body)}`);
    const list = await json('/v1/admin/federation/trust-advisories', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(!(list.body.data?.advisories ?? []).some((a: any) => a.target_node === 'aimeat-bad-node-002'), 'nothing was stored');
});

await test('18b. Trust advisory (ban — auto de-peers)', async () => {
    // Register a peer, then ban it
    const banPeerId = `aimeat-ban-peer-${Date.now()}`;
    await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: banPeerId, url: 'http://localhost:9995', public_key: directPeerPubKeyB64 }),
    });

    const { status, body } = await json('/v1/federation/trust-advisory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            target_node: banPeerId,
            advisory_type: 'ban',
            reason: 'E2E test ban',
        }),
    });
    assert(status === 201, `status ${status}`);
    assert(body.data.advisory_type === 'ban', 'ban type');

    // Verify peer is removed
    const { body: listBody } = await json('/v1/federation/peers', {
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    const found = listBody.data.peers.find((p: any) => p.node_id === banPeerId);
    assert(!found, 'banned peer should be removed from peer list');
});

// ─── Phase 6: Key Exchange ───
console.log('\nPhase 6 — Key Exchange');

await test('18c. Key exchange with known peer', async () => {
    // Re-register the direct peer (it was de-peered in phase 4)
    const kxPeerId = `aimeat-kx-peer-${Date.now()}`, kxPub = Buffer.from(await ed.getPublicKeyAsync(ed.utils.randomSecretKey())).toString('base64');
    await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        // Registered with the SAME key it will present below. It used to be registered keyless, so
        // the key-exchange door read the presented key as a first statement; with a key on file a
        // DIFFERENT one is a rotation and the (pre-existing, correct) continuity guard refuses it.
        body: JSON.stringify({ node_id: kxPeerId, url: 'http://localhost:9994', public_key: kxPub }),
    });
    // Activate the peer so key-exchange accepts it
    await json(`/v1/federation/peers/${kxPeerId}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ status: 'active' }),
    });

    const { body } = await json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({
            node_id: kxPeerId,
            node_public_key: kxPub,
            capabilities: ['memory', 'actions'],
        }),
    });
    assert(body.ok === true, `key-exchange: ${JSON.stringify(body.error)}`);
    assert(body.data.node_id === NODE_ID, `node_id: ${body.data.node_id}`);
    assert(typeof body.data.node_public_key === 'string', 'has node_public_key');
    assert(body.data.accepted === true, 'accepted');
    assert(Array.isArray(body.data.capabilities), 'has capabilities');
});

// ─── Phase 7: Error Paths ───
console.log('\nPhase 7 — Error Paths');

await test('19. Activate non-existent peering', async () => {
    const { status, body } = await json('/v1/federation/peer/activate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ peer_node_id: 'nonexistent-node-99' }),
    });
    assert(status === 404, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('20. De-peer unknown node', async () => {
    const { status, body } = await json('/v1/federation/peers/nonexistent-node-99', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(status === 404, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('21. Replicate from non-peer source', async () => {
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST',
        body: JSON.stringify({
            source_node: 'unknown-node-xyz',
            gaii: agentGaii,
            key: 'test',
            value: 'hello',
            version: 1,
        }),
    });
    assert(status === 403, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('22. Catalogue sync from non-peer source', async () => {
    const { status, body } = await json('/v1/federation/catalogue-sync', {
        method: 'POST',
        body: JSON.stringify({
            source_node: 'unknown-node-xyz',
            actions: [],
        }),
    });
    assert(status === 403, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('23. Key exchange with unknown peer', async () => {
    const { status, body } = await json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({
            node_id: 'totally-unknown-node',
            public_key: 'abcdef',
        }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('24. Trust advisory bad type', async () => {
    const { status, body } = await json('/v1/federation/trust-advisory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
            target_node: 'some-node',
            advisory_type: 'invalid_type',
            reason: 'test',
        }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('25. Trust advisory missing fields', async () => {
    const { status, body } = await json('/v1/federation/trust-advisory', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ target_node: 'some-node' }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('26. Replicate missing fields', async () => {
    const { status, body } = await json('/v1/federation/replicate', {
        method: 'POST',
        body: JSON.stringify({ source_node: 'foo' }),
    });
    assert(status === 400, `status ${status}`);
    assert(body.ok === false, 'not ok');
});

await test('27. Peer registration duplicate', async () => {
    // Register a new peer
    const dupId = `aimeat-dup-peer-${Date.now()}`;
    const { status: s1 } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: dupId, url: 'http://localhost:9993', public_key: directPeerPubKeyB64 }),
    });
    assert(s1 === 201, `first create: ${s1}`);

    // Try to register same again
    const { status: s2, body } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: dupId, url: 'http://localhost:9992', public_key: directPeerPubKeyB64 }),
    });
    assert(s2 === 409, `duplicate: ${s2}`);
    assert(body.ok === false, 'not ok');
});

await test('28. Peer registration missing fields', async () => {
    const { status } = await json('/v1/federation/peers', {
        method: 'POST',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ node_id: 'only-node-id' }),
    });
    assert(status === 400, `status ${status}`);
});

await test('29. Update non-existent peer', async () => {
    const { status } = await json('/v1/federation/peers/nonexistent-node-xyz', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ url: 'http://new-url' }),
    });
    assert(status === 404, `status ${status}`);
});

await test('30. Federation directory is public', async () => {
    // No auth needed
    const { body } = await json('/v1/federation/directory');
    assert(body.ok === true, 'ok');
    assert(body.data.self.node_id === NODE_ID, `node_id: ${body.data.self.node_id}`);
    assert(Array.isArray(body.data.peers), 'has peers array');
});

// ─── Phase 6: peering is an operator decision ───
// The suite's owner is registered through POST /v1/ghii on a freshly cleared database, so it is
// auto-promoted to operator and every call above went through on that role without anybody saying
// so. A second plain owner is the missing principal: peering, de-peering, peer registration and
// trust advisories decide who this node federates with, and a registered account is not that.
console.log('\nPhase 6 — Peering is an operator decision');

let plainOwnerToken = '';
const plainOwnerName = `fedplain${Date.now()}`;

await test('Setup: a second owner, minted WITHOUT the operator role', async () => {
    const plain = await registerOwner(BASE, plainOwnerName);
    plainOwnerToken = plain.token;
    // The premise of every assertion below: this account is not an operator.
    assert(Array.isArray(plain.roles) && !plain.roles.includes('operator'),
        `the second owner must not be an operator: ${JSON.stringify(plain.roles)}`);
});

await test('23b. A plain owner cannot register, update, promote or de-peer a peer → 403', async () => {
    const auth = { Authorization: `Bearer ${plainOwnerToken}` };
    const intruderNode = `aimeat-intruder-${Date.now()}`;

    const register = await json('/v1/federation/peers', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ node_id: intruderNode, url: 'http://localhost:9995', public_key: directPeerPubKeyB64 }),
    });
    assert(register.status === 403, `register-peer expected 403, got ${register.status}: ${JSON.stringify(register.body.error)}`);

    const list = await json('/v1/federation/peers', { headers: auth });
    assert(list.status === 403, `peer list expected 403, got ${list.status}`);

    const update = await json(`/v1/federation/peers/${emergencyPeerId}`, {
        method: 'PUT', headers: auth, body: JSON.stringify({ status: 'active' }),
    });
    assert(update.status === 403, `update-peer expected 403, got ${update.status}: ${JSON.stringify(update.body.error)}`);

    const depeer = await json(`/v1/federation/peers/${directPeerNodeId}`, { method: 'DELETE', headers: auth });
    assert(depeer.status === 403, `de-peer expected 403, got ${depeer.status}: ${JSON.stringify(depeer.body.error)}`);

    // Nothing they tried exists, read back as the operator.
    const asOperator = await json('/v1/federation/peers', { headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(asOperator.status === 200, `operator list: ${asOperator.status}`);
    assert(!(asOperator.body.data.peers as any[]).some(p => p.node_id === intruderNode),
        'the refused registration must not have created a peer');
});

await test('23c. A plain owner cannot decide a peering request or file a trust advisory → 403', async () => {
    const auth = { Authorization: `Bearer ${plainOwnerToken}` };

    const requests = await json('/v1/admin/peering/requests', { headers: auth });
    assert(requests.status === 403, `peering requests expected 403, got ${requests.status}`);

    const decide = await json('/v1/admin/peering/requests/whatever', {
        method: 'PUT', headers: auth, body: JSON.stringify({ decision: 'approve' }),
    });
    assert(decide.status === 403, `peering decision expected 403, got ${decide.status}: ${JSON.stringify(decide.body.error)}`);

    const ask = await json('/v1/federation/peer/request', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ node_url: 'http://localhost:9994', reason: 'let me in' }),
    });
    assert(ask.status === 403, `peer request expected 403, got ${ask.status}: ${JSON.stringify(ask.body.error)}`);

    const advisory = await json('/v1/federation/trust-advisory', {
        method: 'POST', headers: auth,
        body: JSON.stringify({ subject_gaii: agentGaii, severity: 'ban', reason: 'because I said so' }),
    });
    assert(advisory.status === 403, `trust advisory expected 403, got ${advisory.status}: ${JSON.stringify(advisory.body.error)}`);
    // Read back as the operator: neither refused call stored a request or an advisory.
    const op = { Authorization: `Bearer ${ownerToken}` };
    const reqs = await json('/v1/admin/peering/requests', { headers: op });
    assert(reqs.status === 200 && !JSON.stringify(reqs.body.data.requests).includes('let me in'), 'the refused peer request was stored');
    const advs = await json('/v1/admin/federation/trust-advisories', { headers: op });
    assert(advs.status === 200 && !JSON.stringify(advs.body.data?.advisories ?? []).includes('because I said so'), 'the refused advisory was stored');
});

// ─── Phase 7: the genesis memory-read door ───
// GET /v1/federation/genesis-memory-read is registered with NO auth middleware (federation-genesis.ts
// :518) while its POST twin (:382) carries requireAuth() and every genesis-peer admin route carries
// requireAuth + requireRole('operator'). Its handler never consults the peers map, the genesis peer
// list or the per-peer subscriptions: what it reads is `visibility: 'public'` plus an active
// `federation`-scope consent on the agent, and the prefix-only branch walks storage.listAgents()
// across every owner on the node. Nothing in the corpus called either door.
//
// THESE TESTS PIN THE CURRENT CONTRACT, THEY DO NOT ENDORSE IT. If a peer gate is added here, this
// phase is what tells you exactly what changed and for whom — which is the reason to write it before
// touching the route rather than after.
console.log('\nPhase 7 — The genesis memory-read door, as it stands today');

const GEN_PREFIX = `genesisprobe${Date.now()}`;

// Since 2026-10-15 the door answers only an approved genesis peer, on a request it signed for this
// node (feature-list audit 166), so the reads below come from a genesis peering the operator approved.
const genesisPeerNodeId = `aimeat-genesisprobe-${Date.now() % 100000}`;
const genesisPeerPriv = ed.utils.randomSecretKey();
const genesisPeerPrivB64 = Buffer.from(genesisPeerPriv).toString('base64');
const genesisPeerPubB64 = Buffer.from(await ed.getPublicKeyAsync(genesisPeerPriv)).toString('base64');
const genesisRead = async (q: { gaii?: string; key?: string; prefix?: string }) => {
    const qs = new URLSearchParams();
    if (q.gaii) qs.set('gaii', q.gaii);
    if (q.key) qs.set('key', q.key);
    if (q.prefix) qs.set('prefix', q.prefix);
    return json(`/v1/federation/genesis-memory-read?${qs}`, { headers: await genesisReadHeaders(genesisPeerPrivB64, genesisPeerNodeId, NODE_ID, q) });
};

await test('22b. Setup: the operator approves a genesis peering whose key signs the reads', async () => {
    const made = await json('/v1/federation/genesis-peer', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ genesisNodeId: genesisPeerNodeId, genesisUrl: 'http://127.0.0.1:9', publicKey: genesisPeerPubB64 }),
    });
    assert(made.status === 201, `genesis peering: ${made.status} ${JSON.stringify(made.body?.error)}`);
    const id = made.body.data.peer?.id ?? made.body.data.id;
    const ok = await json(`/v1/federation/genesis-peer/${id}/approve`, { method: 'PUT', headers: { Authorization: `Bearer ${ownerToken}` } });
    assert(ok.status === 200, `approve: ${ok.status} ${JSON.stringify(ok.body?.error)}`);
});

await test('23. Setup: the agent writes one public and one private key under the same prefix', async () => {
    const pub = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ key: `${GEN_PREFIX}.open`, value: { note: 'meant to be shared' }, visibility: 'public' }),
    });
    assert(pub.status === 200 || pub.status === 201, `public write: ${pub.status} ${JSON.stringify(pub.body)}`);
    const priv = await json('/v1/memory', {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({ key: `${GEN_PREFIX}.closed`, value: { note: 'never' }, visibility: 'private' }),
    });
    assert(priv.status === 200 || priv.status === 201, `private write: ${priv.status} ${JSON.stringify(priv.body)}`);
});

await test('24. WITHOUT a federation consent the door returns nothing — the consent is the gate', async () => {
    const r = await genesisRead({ prefix: GEN_PREFIX });
    assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.data.total === 0, `expected nothing before the consent, got ${JSON.stringify(r.body.data.results)}`);
});

await test('25. WITH the consent the public key is served to the approved genesis peer, and an unsigned read is refused', async () => {
    const consent = await json('/v1/consent', {
        method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
        body: JSON.stringify({
            data_pattern: `${GEN_PREFIX}.*`, recipient: '*', purpose: 'federation read probe', scope: 'federation',
        }),
    });
    assert(consent.status === 200 || consent.status === 201, `consent: ${consent.status} ${JSON.stringify(consent.body)}`);

    // Until 2026-10-15 a caller with no credential at all was answered here (feature-list audit 166).
    const unsigned = await json(`/v1/federation/genesis-memory-read?prefix=${GEN_PREFIX}`);
    assert(unsigned.status === 401, `an unsigned read is refused, got ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
    const r = await genesisRead({ prefix: GEN_PREFIX });
    assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body)}`);
    const keys = (r.body.data.results as any[]).map(x => x.key);
    assert(keys.includes(`${GEN_PREFIX}.open`), `the public key must be served: ${JSON.stringify(keys)}`);
    assert(!keys.includes(`${GEN_PREFIX}.closed`), `the private key must never be served: ${JSON.stringify(keys)}`);
});

await test('26. A direct lookup of the PRIVATE key returns nothing even with the consent in place', async () => {
    const r = await genesisRead({ gaii: agentGaii, key: `${GEN_PREFIX}.closed` });
    assert(r.status === 200, `status ${r.status}`);
    assert(r.body.data.total === 0, `private direct read must be empty: ${JSON.stringify(r.body.data.results)}`);
});

await test('27. replica:, genesis: and expiring: keys are excluded even when public and consented', async () => {
    for (const reserved of ['replica', 'genesis', 'expiring']) {
        const w = await json('/v1/memory', {
            method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ key: `${reserved}:${GEN_PREFIX}.leak`, value: { note: 'reserved' }, visibility: 'public' }),
        });
        assert(w.status === 200 || w.status === 201, `${reserved} write: ${w.status}`);
        const c = await json('/v1/consent', {
            method: 'POST', headers: { Authorization: `Bearer ${agentToken}` },
            body: JSON.stringify({ data_pattern: `${reserved}:*`, recipient: '*', purpose: 'reserved probe', scope: 'federation' }),
        });
        assert(c.status === 200 || c.status === 201, `${reserved} consent: ${c.status}`);
        const r = await genesisRead({ prefix: `${reserved}:` });
        const keys = (r.body.data.results as any[]).map(x => x.key);
        assert(!keys.some(k => k.startsWith(`${reserved}:`)), `${reserved}: keys must be excluded: ${JSON.stringify(keys)}`);
    }
});

// The OUTBOUND half of the same feature, which had no test at all. POST asks every active genesis
// peer for memory and aggregates what they answer; it carried requireAuth alone until 2026-09-04, so
// any principal holding the account name could make this node fan out one request per peer whatever
// it had been granted. The word is memory:read, and an owner session bypasses scopes.
await test('28. the outbound genesis read needs memory:read, and an agent without it is refused', async () => {
    const narrow = await json('/v1/agents', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: `genesisnarrow${Date.now() % 100000}`, owner: ownerName, capabilities: [], scopes: ['memory:write'] }),
    });
    assert(narrow.status === 201, `narrow agent: ${narrow.status} ${JSON.stringify(narrow.body)}`);
    const gaii = narrow.body.data.agent.gaii as string;
    const ts = new Date().toISOString();
    const tok = await json('/v1/auth/token', {
        method: 'POST',
        body: JSON.stringify({ gaii, timestamp: ts, signature: await signMsg(narrow.body.data.private_key as string, gaii + ts) }),
    });
    assert(tok.body.ok === true, `narrow agent token: ${JSON.stringify(tok.body.error)}`);

    const refused = await json('/v1/federation/genesis-memory-read', {
        method: 'POST', headers: { Authorization: `Bearer ${tok.body.data.token}` },
        body: JSON.stringify({ key: `${GEN_PREFIX}.open`, target_scope: 'genesis' }),
    });
    assert(refused.status === 403, `expected 403 for memory:write only, got ${refused.status} ${JSON.stringify(refused.body)}`);

    // The owner still gets through. What comes back depends on whether any genesis peer is active,
    // so the assertion is that the request reached the handler rather than what it found.
    const allowed = await json('/v1/federation/genesis-memory-read', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ key: `${GEN_PREFIX}.open`, target_scope: 'genesis' }),
    });
    assert(allowed.status === 200 && allowed.body.ok === true, `owner was refused: ${allowed.status} ${JSON.stringify(allowed.body)}`);
});

// ─── A repeated parameter is refused with its name, and with no internal text ───
console.log('\nA repeated parameter');

await test('A catalogue search with the same parameter twice is refused, names the parameter and shows no exception text', async () => {
    const tmpl = await fetch(`${BASE}/v1/csm/templates/hobby-directory`);
    assert(tmpl.status === 200, `template fetch ${tmpl.status}`);
    const yaml = (await tmpl.text()).replace('"Harrastehakemisto"', JSON.stringify(`Fed500 Directory ${Date.now()}`));
    const reg = await json('/v1/csm', {
        method: 'POST', headers: { Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ yaml, federate: true }),
    });
    assert(reg.status === 201, `csm: ${reg.status} ${JSON.stringify(reg.body?.error)}`);

    const broken = await json('/v1/federation/cross-catalogue?source=local&keyword=a&keyword=b');
    assert(broken.status === 400, `the repeated parameter is refused: ${broken.status} ${JSON.stringify(broken.body)}`);
    assert(broken.body.error?.code === 'INVALID_INPUT', `it is an error of the request: ${JSON.stringify(broken.body.error)}`);
    const message = String(broken.body.error?.message ?? '');
    assert(!/TypeError|toLowerCase|is not a function|at \w+ \(/.test(message), `no exception text reaches the caller: ${message}`);
    assert(message.includes('"keyword"'), `the sentence names the parameter: ${message}`);
    // Each value once finds the service, so the refusal is about the repetition alone.
    const once = await json('/v1/federation/cross-catalogue?source=local&keyword=Fed500');
    assert(once.status === 200 && once.body.data.entries.some((e: any) => String(e.name).includes('Fed500')), `one keyword: ${once.status} ${JSON.stringify(once.body.data?.entries ?? once.body.error).slice(0, 300)}`);
});

// ─── Cleanup ───
console.log('\nCleanup');

await test('Delete owner (cascade)', async () => {
    const { body } = await json(`/v1/owners/${ownerName}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(body.ok === true, `delete: ${JSON.stringify(body.error)}`);
    assert(body.data.deleted === true, 'confirmed deleted');
});

// ─── Summary ───
console.log(`\n=== Results: ${passed} passed, ${failed} failed out of ${passed + failed} ===\n`);
process.exit(failed > 0 ? 1 : 0);
