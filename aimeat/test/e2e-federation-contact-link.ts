/**
 * @file e2e-federation-contact-link.ts
 * @description The `contact` tier promises a customer one sentence: messages cross this link and
 *   nothing else does. This suite is that sentence, asserted one door at a time.
 *
 *   Every refusal below is sent with a CORRECTLY SIGNED, otherwise-valid payload from a genuinely
 *   active peer, because the interesting failure is not "an unsigned request is rejected" — that was
 *   already true — but "an entitled-looking peer is refused a capability its tier does not carry".
 *   And every refusal is followed by a read-back, because a 403 returned AFTER the effect looks
 *   identical from the outside to one returned before it.
 *
 *   The positive control runs FIRST and is not optional. A suite that only asserts 403s passes just
 *   as happily when the peer is broken, the signature helper is wrong, or the node is refusing
 *   everything for an unrelated reason, and it would then certify a link that cannot carry the one
 *   thing it exists for.
 *
 *   Node V (vendor) 28287. Peer C is a keypair, not a running server: nothing here needs it to
 *   answer, only to sign.
 * @version-history
 *   2026-12-15 -- Rule 2b: P5/P6 read the owner's inbox total, I5 the stored peer's tier, I6 that no
 *     peer was stored for an unknown or revoked token.
 *   2026-10-25 -- I11: an unsigned key exchange leaves a degraded peer's status and the operator's
 *     narrowing as they were, with its own key and with another one (secaudit2026oct22).
 *   2026-10-23 -- I9 is pinned: a removed peer's key exchange is refused and its approvals read revoked
 *     (Core FED-15; secaudit2026oct22). I10: a new invitation lets it back in. setupOwner uses
 *     setupOperator (a password and the password sign-in): POST /v1/admin/setup/token answers 410.
 *   2026-10-16 -- The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.6.0 -- 2026-10-12 -- Node 4.0.0 refuses a federation message without the audience or delivery
 *     proof (401 AUDIENCE_REQUIRED, UNPROVEN_FORMAT_REMOVED_IN). asPeer and the introduces of node I
 *     add the proof a node of this version sends (delivery proof for receipt, replicate and catalogue
 *     sync; audience proof for the rest), so P1 to P4 and I3 to I9 prove their own subject again.
 *     P8b and P12b send without it through asPeerWithoutProof, which is their subject. P8 and P12,
 *     whose subject is the setting, ask the node its release: before 4.0.0 the older node is heard
 *     with the setting off, as before; from 4.0.0 it is refused 401 AUDIENCE_REQUIRED either way, and
 *     P8 reads the inbox total to show the refused message did not land (and, before 4.0.0, that the
 *     heard one did).
 *   v1.5.0 — 2026-10-10 — P8b, P12b: a peer that has sent an audience or delivery proof is refused a
 *     message or receipt without one while AIMEAT_FEDERATION_AUDIENCE_REQUIRED is off; peer D, which
 *     never sent one, is the older node P8 and P12 hear. R9 signs the grant's audience (secaudit
 *     2026-10-10 I21).
 *   v1.4.0 — 2026-10-06 — P9–P12: a read receipt names the node it is for and its send time, and is
 *     heard once inside five minutes (secaudit 2026-10 last items, D3).
 *   v1.3.0 — 2026-10-06 — P5–P8: a message names the node it is for (secaudit 2026-10 follow-up, A7):
 *     delivered when it names this node, refused when it names another or its audience is not signed,
 *     and an older node's message is refused only while AIMEAT_FEDERATION_AUDIENCE_REQUIRED is on.
 *   v1.1.0 — 2026-09-17 — I9: an unsigned key exchange re-admits a purged peer at its approved address only.
 *   v1.0.0 — 2026-08-23 — Initial, with the contact tier.
 */

// Run: cd aimeat && pnpm exec tsx test/e2e-federation-contact-link.ts

import * as ed from '@noble/ed25519';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { audienceProof, deliveryProof } from '../src/services/signed-node-request.js';
import { UNPROVEN_FORMAT_REMOVED_IN } from '../src/config/federation.js';
import { removedOn } from './helpers/node-release.js';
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

type Json = (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
interface NodeState { server: Server; baseUrl: string; nodeId: string; adminPw: string; ownerName: string; ownerGhii: string; ownerToken: string; json: Json; config: { federationAudienceRequired: boolean } }

function makeJson(baseUrl: string): Json {
    return async (path, opts: RequestInit = {}) => {
        const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
        return { status: res.status, body };
    };
}

async function bootNode(port: number, nodeId: string): Promise<NodeState> {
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
    config.packageFederationEnabled = true;  // so /templates answers rather than 403-ing on a config flag

    const { app } = await createServer(config);
    const server = await new Promise<Server>(resolve => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
    return { server, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, ownerName: '', ownerGhii: '', ownerToken: '', json: makeJson(`http://127.0.0.1:${port}`), config };
}

async function setupOwner(node: NodeState, ownerName: string): Promise<void> {
    const op = await setupOperator(node.baseUrl, node.adminPw, ownerName);
    node.ownerName = ownerName;
    node.ownerGhii = `${ownerName}@${node.nodeId}`;
    node.ownerToken = op.token;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

console.log('\n=== AIMEAT Federation Contact-Link E2E (messages only) ===\n');

let V: NodeState;
const ts = Date.now();
const C_NODE = 'aimeat-peer-001-contactc';
const C_URL = 'http://localhost:49997';   // a keypair, not a server: nothing here needs it to answer
let cKeys: { publicKey: string; privateKey: string };

/**
 * The four messages that sign no send time of their own carry the delivery proof; every other signed
 * message carries the audience proof (signed-node-request.ts). Node 4.0.0 refuses either without it.
 */
const DELIVERY_PATHS = new Set(['/v1/federation/message/receipt', '/v1/federation/replicate', '/v1/federation/catalogue-sync']);

/** Sign a body the way the route will canonicalise it, and post it as peer C, with the proof a node of this version adds. */
async function asPeer(path: string, payload: Record<string, unknown>, signOver?: string) {
    const signed = signOver ?? JSON.stringify(payload);
    const proof = DELIVERY_PATHS.has(path)
        ? await deliveryProof(cKeys.privateKey, signed, V.nodeId)
        : await audienceProof(cKeys.privateKey, signed, V.nodeId);
    return asPeerWithoutProof(path, payload, signOver, proof);
}

/** Post as peer C with its own signature only: a message whose audience or delivery proof was stripped. */
async function asPeerWithoutProof(path: string, payload: Record<string, unknown>, signOver?: string, proof: Record<string, string> = {}) {
    const signature = await sign(cKeys.privateKey, signOver ?? JSON.stringify(payload));
    return V.json(path, {
        method: 'POST',
        headers: { 'x-source-node': C_NODE },
        body: JSON.stringify({ ...payload, signature, ...proof }),
    });
}

// Peer D is a node on an older version: it signs its messages but never adds the audience or
// delivery proof. It is what AIMEAT_FEDERATION_AUDIENCE_REQUIRED off exists for (secaudit
// 2026-10-10 I21: C, once it has sent a proof, is held to it; D, which never has, is still heard).
const D_NODE = 'aimeat-peer-001-contactd';
let dKeys: { publicKey: string; privateKey: string };
async function asOlderPeer(path: string, payload: Record<string, unknown>) {
    const signature = await sign(dKeys.privateKey, JSON.stringify(payload));
    return V.json(path, { method: 'POST', headers: { 'x-source-node': D_NODE }, body: JSON.stringify({ ...payload, signature }) });
}

/** Every boolean permission the peer row carries, as V reports it. */
async function peerRow(): Promise<any> {
    const r = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
    return (r.body.data.peers as any[]).find(p => p.node_id === C_NODE);
}

console.log('Setup');
await test('Boot V, one operator, peer C admitted at tier contact', async () => {
    V = await bootNode(28287, 'aimeat-test-001-contactv');
    await setupOwner(V, `clv${ts}`);
    cKeys = await generateKeyPair();

    const add = await V.json('/v1/federation/peers', {
        method: 'POST', headers: auth(V.ownerToken),
        body: JSON.stringify({ node_id: C_NODE, url: C_URL, public_key: cKeys.publicKey }),
    });
    assert(add.status === 201, `add peer: ${add.status} ${JSON.stringify(add.body)}`);

    const demote = await V.json(`/v1/federation/peers/${C_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken),
        body: JSON.stringify({ status: 'active', tier: 'contact' }),
    });
    assert(demote.status === 200, `demote: ${demote.status} ${JSON.stringify(demote.body)}`);
    assert(demote.body.data.tier === 'contact', `tier is contact, got ${demote.body.data.tier}`);

    dKeys = await generateKeyPair();
    const addD = await V.json('/v1/federation/peers', {
        method: 'POST', headers: auth(V.ownerToken),
        body: JSON.stringify({ node_id: D_NODE, url: 'http://localhost:49996', public_key: dKeys.publicKey }),
    });
    assert(addD.status === 201, `add peer D: ${addD.status} ${JSON.stringify(addD.body)}`);
    const actD = await V.json(`/v1/federation/peers/${D_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ status: 'active', tier: 'contact' }),
    });
    assert(actD.status === 200, `activate peer D: ${actD.status} ${JSON.stringify(actD.body)}`);
});

// ── The positive control. Runs first, so a node refusing everything cannot pass this suite. ──
console.log('\nPhase 1 — the one thing a contact link IS for');

let deliveredMessageId = '';
await test('P1. A contact peer CAN deliver a direct message', async () => {
    deliveredMessageId = randomUUID();
    const message = {
        id: deliveredMessageId,
        conversationId: randomUUID(),
        subject: 'Hello from the floor',
        senderGhii: `someone@${C_NODE}`,
        recipientGhii: V.ownerGhii,
        deliveryGhii: V.ownerGhii,
        body: 'A message is the whole point of this link.',
        createdAt: new Date().toISOString(),
    };
    const r = await asPeer('/v1/federation/message', { source_node: C_NODE, message, timestamp: new Date().toISOString() });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.data.delivered === true, `delivered, got ${JSON.stringify(r.body.data)}`);
});

await test('P1b. A message with NO conversationId is delivered, not 500', async () => {
    // Measured against a real second node on 2026-09-02. `conversationId` is NOT NULL in storage
    // but is not in this route's required list, so a message that passed every check — an active
    // peer, a valid signature, an accepted contact — died on the insert with
    // "NOT NULL constraint failed: direct_messages.conversationId" and the PEER got a 500. A door
    // that accepts a payload and then cannot store it tells the far side the wrong thing about
    // whose fault it is. The id is derived from the two identities, the same way the local send
    // path computes it, so the message lands in the thread it belongs to.
    const message = {
        id: randomUUID(),
        // conversationId deliberately absent — this is the whole test.
        senderGhii: `someone@${C_NODE}`,
        recipientGhii: V.ownerGhii,
        deliveryGhii: V.ownerGhii,
        body: 'No conversation id on this one.',
        createdAt: new Date().toISOString(),
    };
    const r = await asPeer('/v1/federation/message', { source_node: C_NODE, message, timestamp: new Date().toISOString() });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.data.delivered === true, `delivered, got ${JSON.stringify(r.body.data)}`);
});

await test('P2. A contact peer CAN send a read receipt', async () => {
    const r = await asPeer('/v1/federation/message/receipt', {
        source_node: C_NODE, message_id: deliveredMessageId, kind: 'read', timestamp: new Date().toISOString(),
    });
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
});

// Secaudit 2026-10 follow-up, A7. The node-to-node messages that predate signed-node-request.ts carry
// no nonce, and several receivers did not check the signed time at all: a captured broadcast, message,
// ping or storage grant could be sent again for ever. Each now passes only inside the five-minute
// window and only once. Both tests below failed on the old code (200, delivered).
const freshMessage = () => ({
    id: randomUUID(), conversationId: randomUUID(), senderGhii: `someone@${C_NODE}`,
    recipientGhii: V.ownerGhii, deliveryGhii: V.ownerGhii, body: 'replay probe', createdAt: new Date().toISOString(),
});
await test('P3. A message signed more than five minutes ago is refused', async () => {
    const r = await asPeer('/v1/federation/message', { source_node: C_NODE, message: freshMessage(), timestamp: new Date(Date.now() - 10 * 60_000).toISOString() });
    assert(r.status === 400 && r.body.error?.code === 'STALE_TIMESTAMP', `expected 400 STALE_TIMESTAMP, got ${r.status}: ${JSON.stringify(r.body)}`);
});
await test('P4. The same signed message sent twice is refused the second time', async () => {
    const payload = { source_node: C_NODE, message: freshMessage(), timestamp: new Date().toISOString() };
    const first = await asPeer('/v1/federation/message', payload);
    assert(first.status === 200, `first: ${first.status} ${JSON.stringify(first.body)}`);
    const again = await asPeer('/v1/federation/message', payload);
    assert(again.status === 401 && again.body.error?.code === 'REPLAYED', `expected 401 REPLAYED, got ${again.status}: ${JSON.stringify(again.body)}`);
});

// A message names the node it is for, with a second signature, so one node cannot pass on what it
// received to a third (secaudit 2026-10 follow-up, A7). The peer here signs as a node of this version.
const withAudience = async (payload: Record<string, unknown>, audience: string, signOver?: string) => {
    const signed = JSON.stringify(payload);
    const proof = await audienceProof(cKeys.privateKey, signOver ?? signed, audience);
    const signature = await sign(cKeys.privateKey, signed);
    return V.json('/v1/federation/message', {
        method: 'POST', headers: { 'x-source-node': C_NODE },
        body: JSON.stringify({ ...payload, signature, ...proof }),
    });
};
// Rule 2b read twin: the owner's inbox total counts every delivered message.
const ownerInboxTotal = async () => (await V.json('/v1/messages/inbox', { headers: auth(V.ownerToken) })).body.data?.total as number;
await test('P5. A message that names this node as its audience is delivered', async () => {
    const before = await ownerInboxTotal();
    const r = await withAudience({ source_node: C_NODE, message: freshMessage(), timestamp: new Date().toISOString() }, V.nodeId);
    assert(r.status === 200, `expected 200, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(await ownerInboxTotal() === before + 1, 'the delivered message is in the owner\'s inbox');
});
await test('P6. A message signed for another node is refused here (401 WRONG_AUDIENCE)', async () => {
    const before = await ownerInboxTotal();
    const r = await withAudience({ source_node: C_NODE, message: freshMessage(), timestamp: new Date().toISOString() }, 'aimeat-test-001-elsewhere');
    assert(r.status === 401 && r.body.error?.code === 'WRONG_AUDIENCE', `expected 401 WRONG_AUDIENCE, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(await ownerInboxTotal() === before, 'the refused message is not in the owner\'s inbox');
});
await test('P7. An audience the sending node did not sign is refused (401)', async () => {
    const r = await withAudience({ source_node: C_NODE, message: freshMessage(), timestamp: new Date().toISOString() }, V.nodeId, 'something else');
    assert(r.status === 401 && r.body.error?.code === 'UNAUTHORIZED', `expected 401 UNAUTHORIZED, got ${r.status}: ${JSON.stringify(r.body)}`);
});
const olderMessage = () => ({
    source_node: D_NODE, message: { ...freshMessage(), senderGhii: `someone@${D_NODE}` }, timestamp: new Date().toISOString(),
});
await test('P8. With the audience required, a message from an older node that names none is refused; off, it is heard before 4.0.0 and refused from 4.0.0', async () => {
    const legacy = olderMessage();
    V.config.federationAudienceRequired = true;
    try {
        const r = await asOlderPeer('/v1/federation/message', legacy);
        assert(r.status === 401 && r.body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${r.status}: ${JSON.stringify(r.body)}`);
    } finally {
        V.config.federationAudienceRequired = false;
    }
    // The inbox total counts every message delivered to the owner, so it shows whether this one landed.
    const inboxTotal = async () => (await V.json('/v1/messages/inbox', { headers: auth(V.ownerToken) })).body.data?.total as number;
    const totalBefore = await inboxTotal();
    const heard = await asOlderPeer('/v1/federation/message', { ...legacy, timestamp: new Date(Date.now() + 1).toISOString() });
    if (await removedOn(V.baseUrl, UNPROVEN_FORMAT_REMOVED_IN)) {
        // From 4.0.0 a message without the proof is no format at all, whatever the setting says.
        assert(heard.status === 401 && heard.body.error?.code === 'AUDIENCE_REQUIRED',
            `from ${UNPROVEN_FORMAT_REMOVED_IN} an older node is refused with the setting off: expected 401 AUDIENCE_REQUIRED, got ${heard.status} ${JSON.stringify(heard.body)}`);
        assert(await inboxTotal() === totalBefore, 'the refused message must not land in the inbox');
    } else {
        assert(heard.status === 200, `with the setting off an older node is heard: ${heard.status} ${JSON.stringify(heard.body)}`);
        // The positive half of the count above: a heard message is counted, so an unchanged count means something.
        assert(await inboxTotal() === totalBefore + 1, `the heard message lands in the inbox: ${totalBefore} before`);
    }
});
// Secaudit 2026-10-10 I21. C signed an audience in P5, so it runs a version that always does: a
// message from it without one is a captured message with the proof stripped, and is refused with the
// setting off. Failed on the old code (200, delivered).
await test('P8b. A peer that has sent an audience proof is refused a message without one, with the setting off', async () => {
    assert(V.config.federationAudienceRequired === false, 'the setting is off');
    const r = await asPeerWithoutProof('/v1/federation/message', { source_node: C_NODE, message: freshMessage(), timestamp: new Date().toISOString() });
    assert(r.status === 401 && r.body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${r.status}: ${JSON.stringify(r.body)}`);
});

// The read receipt is one of the four messages that sign no send time of their own (with memory
// replicate, catalogue sync and the genesis catalogue ingest): its timestamp is when the message was
// READ, so a captured receipt passed for ever. A sender of this version adds the audience and the send
// time under a second signature (deliveryProof), and the receiver holds that to the five-minute window
// and to one use (secaudit 2026-10 last items, D3; Jouni 2026-10-06). P9 to P12 failed on the old code
// (200 each time: the proof was ignored).
const receipt = () => ({ source_node: C_NODE, message_id: deliveredMessageId, kind: 'read', timestamp: new Date(Date.now() - 3 * 86_400_000).toISOString() });
const withDelivery = async (payload: Record<string, unknown>, audience: string, sentAt?: string) => {
    const signed = JSON.stringify(payload);
    const proof = await deliveryProof(cKeys.privateKey, signed, audience, sentAt);
    return V.json('/v1/federation/message/receipt', {
        method: 'POST', headers: { 'x-source-node': C_NODE },
        body: JSON.stringify({ ...payload, signature: await sign(cKeys.privateKey, signed), ...proof }),
    });
};
await test('P9. A read receipt that names this node and its send time is heard once, and refused the second time', async () => {
    // Read three days ago and sent now: the read time is not the send time, and only the send time is held to the window.
    const sentAt = new Date().toISOString();
    const once = receipt();
    const first = await withDelivery(once, V.nodeId, sentAt);
    assert(first.status === 200, `first: ${first.status} ${JSON.stringify(first.body)}`);
    const again = await withDelivery(once, V.nodeId, sentAt);
    assert(again.status === 401 && again.body.error?.code === 'REPLAYED', `expected 401 REPLAYED, got ${again.status}: ${JSON.stringify(again.body)}`);
});
await test('P10. A read receipt sent more than five minutes ago is refused', async () => {
    const r = await withDelivery(receipt(), V.nodeId, new Date(Date.now() - 10 * 60_000).toISOString());
    assert(r.status === 400 && r.body.error?.code === 'STALE_TIMESTAMP', `expected 400 STALE_TIMESTAMP, got ${r.status}: ${JSON.stringify(r.body)}`);
});
await test('P11. A read receipt signed for another node is refused here (401 WRONG_AUDIENCE)', async () => {
    const r = await withDelivery(receipt(), 'aimeat-test-001-elsewhere');
    assert(r.status === 401 && r.body.error?.code === 'WRONG_AUDIENCE', `expected 401 WRONG_AUDIENCE, got ${r.status}: ${JSON.stringify(r.body)}`);
});
await test('P12. With the audience required, a read receipt from an older node is refused; off, it is heard before 4.0.0 and refused from 4.0.0', async () => {
    const olderReceipt = () => ({ ...receipt(), source_node: D_NODE });
    V.config.federationAudienceRequired = true;
    try {
        const r = await asOlderPeer('/v1/federation/message/receipt', olderReceipt());
        assert(r.status === 401 && r.body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${r.status}: ${JSON.stringify(r.body)}`);
    } finally {
        V.config.federationAudienceRequired = false;
    }
    const heard = await asOlderPeer('/v1/federation/message/receipt', olderReceipt());
    if (await removedOn(V.baseUrl, UNPROVEN_FORMAT_REMOVED_IN)) {
        // From 4.0.0 a receipt without the proof is no format at all, whatever the setting says.
        assert(heard.status === 401 && heard.body.error?.code === 'AUDIENCE_REQUIRED',
            `from ${UNPROVEN_FORMAT_REMOVED_IN} an older node's receipt is refused with the setting off: expected 401 AUDIENCE_REQUIRED, got ${heard.status} ${JSON.stringify(heard.body)}`);
    } else {
        assert(heard.status === 200, `with the setting off an older node is heard: ${heard.status} ${JSON.stringify(heard.body)}`);
    }
});
// Secaudit 2026-10-10 I21. C sent a delivery proof in P9: a receipt from it with the three proof
// fields stripped (its own signature still verifies) is refused with the setting off. Failed on the
// old code (200).
await test('P12b. A peer that has sent a delivery proof is refused a read receipt without one, with the setting off', async () => {
    assert(V.config.federationAudienceRequired === false, 'the setting is off');
    const r = await asPeerWithoutProof('/v1/federation/message/receipt', receipt());
    assert(r.status === 401 && r.body.error?.code === 'AUDIENCE_REQUIRED', `expected 401 AUDIENCE_REQUIRED, got ${r.status}: ${JSON.stringify(r.body)}`);
});

// ── The promise. Each one signed correctly, each one read back. ──
console.log('\nPhase 2 — and nothing else crosses');

await test('R1. REFUSED — memory replication, and no replica is written', async () => {
    const key = `contact-probe-${ts}`;
    const payload = {
        source_node: C_NODE, gaii: V.ownerGhii, key, value: { smuggled: true },
        visibility: 'public', version: 1, timestamp: new Date().toISOString(),
    };
    const r = await asPeer('/v1/federation/replicate', payload);
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code === 'POLICY_DENIED', `expected POLICY_DENIED, got ${r.body.error?.code}`);

    // Refuse before you write: the key must not exist, under either name.
    for (const probe of [key, `replica:${C_NODE}:${key}`]) {
        const read = await V.json(`/v1/memory/${encodeURIComponent(probe)}`, { headers: auth(V.ownerToken) });
        assert(read.status === 404, `${probe} must not exist, got ${read.status}`);
    }
});

await test('R2. REFUSED — catalogue sync, and no action is created', async () => {
    const actions = [{ id: 'smuggled', provider_gaii: `someone@${C_NODE}`, display_name: 'Smuggled action' }];
    const before = await V.json('/v1/catalogue/actions');
    const r = await asPeer('/v1/federation/catalogue-sync',
        { source_node: C_NODE, actions, since_timestamp: null, catalogue_hash: 'x' },
        JSON.stringify({ source_node: C_NODE, actions, since_timestamp: null, catalogue_hash: 'x' }));
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);

    const after = await V.json('/v1/catalogue/actions');
    const beforeN = (before.body.data?.actions ?? []).length;
    const afterN = (after.body.data?.actions ?? []).length;
    assert(afterN === beforeN, `catalogue grew from ${beforeN} to ${afterN}`);
});

await test('R3. REFUSED — reading the service summary', async () => {
    const r = await V.json('/v1/federation/service-summary', { headers: { 'x-source-node': C_NODE } });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('R4. REFUSED — listing a person\'s whole memory key inventory', async () => {
    const timestamp = new Date().toISOString();
    const r = await asPeer('/v1/federation/memory/list', { requesting_node: C_NODE, gaii: V.ownerGhii, timestamp },
        JSON.stringify({ requesting_node: C_NODE, gaii: V.ownerGhii, timestamp }));
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(!r.body.data?.entries, 'no inventory may come back with the refusal');
});

await test('R5. REFUSED — pulling the template catalogue', async () => {
    const r = await V.json('/v1/federation/templates', { headers: { 'x-source-node': C_NODE } });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('R6. REFUSED — pushing presence, and nobody\'s status is learned', async () => {
    const timestamp = new Date().toISOString();
    const updates = [{ ghii: `someone@${C_NODE}`, status: 'online' }];
    const signOver = `${C_NODE}|${timestamp}|${JSON.stringify(updates)}`;
    const r = await asPeer('/v1/federation/presence', { from_node_id: C_NODE, timestamp, updates }, signOver);
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('R7. REFUSED — broadcasting to every human on the node', async () => {
    const broadcast = { id: randomUUID(), senderGhii: `someone@${C_NODE}`, subject: 'Everyone', body: 'Reaching all of you.' };
    const timestamp = new Date().toISOString();
    const r = await asPeer('/v1/federation/broadcast', { source_node: C_NODE, broadcast, timestamp });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code === 'POLICY_DENIED', `expected POLICY_DENIED, got ${r.body.error?.code}`);

    const inbox = await V.json('/v1/messages/inbox', { headers: auth(V.ownerToken) });
    const got = (inbox.body.data?.messages ?? []).find((m: any) => m.body === 'Reaching all of you.');
    assert(!got, 'the announcement must not have landed in anyone\'s inbox');
});

await test('R8. REFUSED — settling a balance, and the balance is byte-identical', async () => {
    const balanceOf = async () => {
        const r = await V.json('/v1/wallet/balance', { headers: auth(V.ownerToken) });
        return JSON.stringify(r.body.data);
    };
    const before = await balanceOf();

    const payload = {
        from_node: C_NODE, to_node: V.nodeId, gaii: V.ownerGhii, amount: 5000,
        tracking_code: `contact-probe-${ts}`, reason: 'smuggled', timestamp: new Date().toISOString(),
    };
    const signature = await sign(cKeys.privateKey, JSON.stringify(payload));
    const r = await V.json('/v1/federation/settle', {
        method: 'POST', headers: { 'x-source-node': C_NODE }, body: JSON.stringify({ ...payload, signature }),
    });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code === 'POLICY_DENIED', `expected POLICY_DENIED, got ${r.body.error?.code}`);
    assert(await balanceOf() === before, 'the balance changed on a refused settlement');
});

await test('R9. An attachment download is MESSAGING, so the door opens — and the relationship still decides', async () => {
    // Deliberately not a POLICY_DENIED case. Attachments are part of a message, so a contact link
    // carries them and this door is gated by the same word. What refuses here is the authority check:
    // no message on this node matches that id, storage key and recipient. Asserting POLICY_DENIED
    // would have written down the opposite of the design and passed only while it was broken.
    const payload = {
        source_node: C_NODE, message_id: deliveredMessageId, conversation_id: randomUUID(),
        storage_key: 'anything', owner_ghii: V.ownerGhii, recipient_ghii: `someone@${C_NODE}`,
        timestamp: new Date().toISOString(),
    };
    // C has signed an audience since P5, so it is held to it (secaudit 2026-10-10 I21): the grant
    // carries one, as a node of this version sends it.
    const signed = JSON.stringify(payload);
    const r = await V.json('/v1/federation/storage/grant', {
        method: 'POST', headers: { 'x-source-node': C_NODE },
        body: JSON.stringify({ ...payload, signature: await sign(cKeys.privateKey, signed), ...await audienceProof(cKeys.privateKey, signed, V.nodeId) }),
    });
    assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code !== 'POLICY_DENIED', 'a contact peer is entitled to this door; the relationship is what refuses');
    assert(!r.body.data?.download_url, 'no download capability may be issued');
});

await test('R11. A key exchange hands over no roster of who lives here', async () => {
    // agent_keys is every agent's GAII and public key on this node: every person here, and how many
    // AIs each of them runs. Cross-node delivery signs with the NODE key alone, so a messages-only
    // link needs none of it.
    const agent = await V.json('/v1/agents', {
        method: 'POST', headers: auth(V.ownerToken),
        body: JSON.stringify({ name: `roster${ts}`, owner: V.ownerName, capabilities: ['memory'], scopes: ['memory:read'] }),
    });
    assert(agent.status === 201, `create agent: ${agent.status} ${JSON.stringify(agent.body)}`);

    const timestamp = new Date().toISOString();
    const r = await V.json('/v1/federation/key-exchange', {
        method: 'POST', headers: { 'x-source-node': C_NODE },
        body: JSON.stringify({ node_id: C_NODE, node_url: C_URL, node_public_key: cKeys.publicKey, agent_keys: [], timestamp }),
    });
    assert(r.status === 200, `key-exchange: ${r.status} ${JSON.stringify(r.body)}`);
    assert(Array.isArray(r.body.data.agent_keys) && r.body.data.agent_keys.length === 0,
        `no roster may cross, got ${JSON.stringify(r.body.data.agent_keys)}`);
    assert(typeof r.body.data.node_public_key === 'string' && r.body.data.node_public_key.length > 0,
        'the NODE key is still exchanged — that is what signs a message');
});

await test('R12. This node does not PUSH its catalogue to a peer it refuses to share one with', async () => {
    // The promise is symmetric or it is not a promise. Peer C's URL is not served by anything, so a
    // sync that tried would surface as a failed result; a filtered peer produces no result at all.
    const r = await V.json('/v1/federation/templates/sync', { method: 'POST', headers: auth(V.ownerToken) });
    assert(r.status === 200, `sync: ${r.status} ${JSON.stringify(r.body)}`);
    const touched = (r.body.data.syncResults ?? []).map((s: any) => s.node);
    assert(!touched.includes(C_NODE), `a contact peer must not be contacted at all, got ${JSON.stringify(touched)}`);
});

await test('R10. A contact link is absent from the public directory, so it is nobody\'s customer list', async () => {
    const r = await V.json('/v1/federation/directory');
    assert(r.status === 200, `directory: ${r.status}`);
    const listed = (r.body.data.peers ?? []).map((p: any) => p.node_id);
    assert(!listed.includes(C_NODE), `contact peer must not be listed, got ${JSON.stringify(listed)}`);
});

// ── The tier itself: it must not drift upward by any door an operator or a peer can reach. ──
console.log('\nPhase 3 — the floor stays the floor');

await test('T1. An operator turning every flag on gets none of them', async () => {
    const r = await V.json(`/v1/federation/peers/${C_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken),
        body: JSON.stringify({
            share_catalogue: true, replicate_memory: true, allow_routing: true,
            allow_broadcast: true, allow_settlement: true, allow_federated_auth: true,
            peer_mode: 'federation',
        }),
    });
    assert(r.status === 200, `PUT: ${r.status} ${JSON.stringify(r.body)}`);

    const row = await peerRow();
    assert(row.tier === 'contact', `tier stayed contact, got ${row.tier}`);
    for (const flag of ['share_catalogue', 'replicate_memory', 'allow_routing', 'allow_broadcast', 'allow_settlement', 'allow_federated_auth']) {
        assert(row[flag] === false, `${flag} must stay false, got ${row[flag]}`);
    }
    assert(row.allow_messaging === true, `allow_messaging stays on, got ${row.allow_messaging}`);
    assert(row.peer_mode === 'private', `peer_mode stays private, got ${row.peer_mode}`);
});

await test('T2. REFUSED — promoting a contact link with one click', async () => {
    const r = await V.json(`/v1/federation/peers/${C_NODE}/promote`, {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ force: true }),
    });
    assert(r.status === 409, `expected 409, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert(r.body.error?.code === 'TIER_NOT_PROMOTABLE', `got ${r.body.error?.code}`);
    assert((await peerRow()).tier === 'contact', 'the tier must be unchanged after a refused promotion');
});

await test('T3. A suspend advisory does not PROMOTE the least-trusted peer there is', async () => {
    const r = await V.json('/v1/federation/trust-advisory', {
        method: 'POST', headers: auth(V.ownerToken),
        body: JSON.stringify({ target_node: C_NODE, advisory_type: 'suspend', reason: 'probing the demotion path' }),
    });
    assert(r.status === 201, `advisory: ${r.status} ${JSON.stringify(r.body)}`);

    const row = await peerRow();
    assert(row.tier === 'contact', `a punishment must not raise the tier, got ${row.tier}`);
    assert(row.share_catalogue === false, 'and must not hand over catalogue read');
});

await test('T4. Messaging can still be turned OFF — a clamp holds a ceiling, not a floor', async () => {
    const off = await V.json(`/v1/federation/peers/${C_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ allow_messaging: false }),
    });
    assert(off.status === 200, `PUT: ${off.status}`);
    assert((await peerRow()).allow_messaging === false, 'the operator may always withdraw a capability');

    const message = {
        id: randomUUID(), conversationId: randomUUID(), senderGhii: `someone@${C_NODE}`,
        recipientGhii: V.ownerGhii, deliveryGhii: V.ownerGhii, body: 'After the link was muted.',
        createdAt: new Date().toISOString(),
    };
    const r = await asPeer('/v1/federation/message', { source_node: C_NODE, message, timestamp: new Date().toISOString() });
    assert(r.status === 403, `a muted link refuses messages too, got ${r.status}`);
    assert(r.body.error?.code === 'POLICY_DENIED', `expected POLICY_DENIED, got ${r.body.error?.code}`);

    // The attachment door is the same word, so muting closes it too — this is the POLICY_DENIED that
    // R9 could not assert, because there the capability was genuinely present.
    const grant = await asPeer('/v1/federation/storage/grant', {
        source_node: C_NODE, message_id: deliveredMessageId, conversation_id: randomUUID(),
        storage_key: 'anything', owner_ghii: V.ownerGhii, recipient_ghii: `someone@${C_NODE}`,
        timestamp: new Date().toISOString(),
    });
    assert(grant.status === 403 && grant.body.error?.code === 'POLICY_DENIED',
        `a muted link closes the attachment door, got ${grant.status} ${grant.body.error?.code}`);

    // Put it back, so the suite leaves the peer as it found it.
    await V.json(`/v1/federation/peers/${C_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ allow_messaging: true }),
    });
});

// ── The invite: how a node you provision becomes a link before its operator ever logs in. ──
console.log('\nPhase 4 — one-time invitations');

let inviteToken = '';
const I_NODE = 'aimeat-peer-001-invited';
const I_URL = 'http://localhost:49994';
let iKeys: { publicKey: string; privateKey: string };

/** The signature and audience proof node I puts on an introduce to V for `url` (the proof is required from 4.0.0). */
async function introduceSigned(url: string) {
    const timestamp = new Date().toISOString();
    const signed = `${I_NODE}${url}${timestamp}`;
    return { timestamp, signature: await sign(iKeys.privateKey, signed), ...await audienceProof(iKeys.privateKey, signed, V.nodeId) };
}

/** Introduce as node I, signed the way the door requires. */
async function introduce(token?: string) {
    return V.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({
            node_id: I_NODE, node_url: I_URL, public_key: iKeys.publicKey,
            role: 'contributor', ...await introduceSigned(I_URL),
            ...(token ? { invite_token: token } : {}),
        }),
    });
}

async function dropPeer(nodeId: string) {
    await V.json(`/v1/federation/peers/${nodeId}?emergency=true`, { method: 'DELETE', headers: auth(V.ownerToken) });
}

await test('I1. An operator mints an invite, and the token is shown exactly once', async () => {
    iKeys = await generateKeyPair();
    const r = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken),
        body: JSON.stringify({ tier: 'contact', label: 'Provisioning for a customer' }),
    });
    assert(r.status === 201, `mint: ${r.status} ${JSON.stringify(r.body)}`);
    inviteToken = r.body.data.token;
    assert(typeof inviteToken === 'string' && inviteToken.length > 20, 'a token comes back');
    assert(r.body.data.tier === 'contact', `at the tier asked for, got ${r.body.data.tier}`);

    // Only its hash is stored, so listing must never hand it out again.
    const list = await V.json('/v1/federation/link-invites', { headers: auth(V.ownerToken) });
    const mine = (list.body.data.invites ?? []).find((i: any) => i.id === r.body.data.id);
    assert(!!mine && mine.state === 'open', `it is listed as open, got ${JSON.stringify(mine)}`);
    assert(!JSON.stringify(list.body).includes(inviteToken), 'and the token is not in the listing');
});

await test('I2. REFUSED — an invite cannot name a tier fuller than the ladder allows', async () => {
    const r = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'member' }),
    });
    assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('I3. Presenting the invite admits the node at the tier the INVITE names', async () => {
    const r = await introduce(inviteToken);
    assert(r.status === 200, `introduce: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.tier === 'contact', `admitted at contact, got ${r.body.data.tier}`);

    const list = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
    const row = (list.body.data.peers as any[]).find(p => p.node_id === I_NODE);
    assert(!!row && row.tier === 'contact', `the stored peer is contact, got ${JSON.stringify(row?.tier)}`);
    assert(row.share_catalogue === false && row.allow_broadcast === false, 'with the floor\'s flags');
});

await test('I4. The token is spent: a second use is not a second link', async () => {
    await dropPeer(I_NODE);
    const r = await introduce(inviteToken);
    // Falls through to the ordinary path, which never auto-approves.
    assert(r.status === 202, `expected a pending request, got ${r.status}: ${JSON.stringify(r.body)}`);

    const list = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
    assert(!(list.body.data.peers as any[]).some(p => p.node_id === I_NODE), 'and no peer was created');
});

await test('I5. A body that ASKS for a tier gets the invite\'s tier, not the one it asked for', async () => {
    // Taking a trust level from what the caller sent is the whole class of mistake this avoids.
    await dropPeer(I_NODE);
    const mint = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact' }),
    });
    const token = mint.body.data.token;

    const r = await V.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({
            node_id: I_NODE, node_url: I_URL, public_key: iKeys.publicKey, role: 'operator',
            ...await introduceSigned(I_URL), invite_token: token,
            tier: 'member', tier_request: 'genesis',   // ignored: not where the tier comes from
        }),
    });
    assert(r.status === 200, `introduce: ${r.status} ${JSON.stringify(r.body)}`);
    assert(r.body.data.tier === 'contact', `the invite decides, got ${r.body.data.tier}`);
    const row = ((await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) })).body.data.peers as any[]).find(p => p.node_id === I_NODE);
    assert(row?.tier === 'contact', `the stored peer is contact, got ${JSON.stringify(row?.tier)}`);
});

await test('I6. An unknown or revoked token is a pending request, never a link', async () => {
    await dropPeer(I_NODE);
    const bogus = await introduce('not-a-real-token-at-all');
    assert(bogus.status === 202, `expected 202, got ${bogus.status}: ${JSON.stringify(bogus.body)}`);

    const mint = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact' }),
    });
    const del = await V.json(`/v1/federation/link-invites/${mint.body.data.id}`, { method: 'DELETE', headers: auth(V.ownerToken) });
    assert(del.status === 200, `revoke: ${del.status}`);

    const revoked = await introduce(mint.body.data.token);
    assert(revoked.status === 202, `a revoked token admits nobody, got ${revoked.status}`);
    const row = ((await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) })).body.data.peers as any[]).find(p => p.node_id === I_NODE);
    assert(!row, `neither token stored a peer: ${JSON.stringify(row)}`);
});

await test('I7. A refused URL does not burn the invite (refuse before you write)', async () => {
    // Invariant 14 (audit AI-triage 2026-08-23): consumeLinkInvite used to run before the URL
    // check, so a 400 INVALID_URL left the one-time token spent with no link to show for it.
    // Against the pre-fix source the second half fails: the retry falls through to 202 pending.
    await dropPeer(I_NODE);
    const mint = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact' }),
    });
    const token = mint.body.data.token;

    const badUrl = 'http://169.254.169.254:49994'; // link-local: refused whatever the egress profile
    const bad = await V.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({
            node_id: I_NODE, node_url: badUrl, public_key: iKeys.publicKey,
            role: 'contributor', ...await introduceSigned(badUrl), invite_token: token,
        }),
    });
    assert(bad.status === 400, `expected 400 INVALID_URL, got ${bad.status}: ${JSON.stringify(bad.body)}`);

    // The same token, now with a valid URL: it must still admit — the refusal did not consume it.
    const good = await introduce(token);
    assert(good.status === 200, `the invite was burned by the refused attempt: ${good.status} ${JSON.stringify(good.body)}`);
    assert(good.body.data.tier === 'contact', `admitted at contact, got ${good.body.data.tier}`);
});

await test('I8. A refused re-introduction does not destroy the existing (depeering) link', async () => {
    // Invariant 14 (audit AI-triage 2026-08-23): a re-introducible peer row was DELETED before the
    // hook and URL checks, so a rejected re-introduction wiped the link it was refused for. The
    // delete is now deferred past every refusal. Node I is a live contact peer here (from I7).
    const iRow = async () => {
        const r = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
        return (r.body.data.peers as any[]).find(p => p.node_id === I_NODE);
    };
    assert(!!(await iRow()), 'precondition: node I is a peer');

    // Normal de-peer (no emergency) → status 'depeering', which is re-introducible.
    const del = await V.json(`/v1/federation/peers/${I_NODE}`, { method: 'DELETE', headers: auth(V.ownerToken) });
    assert(del.status === 200, `normal de-peer: ${del.status} ${JSON.stringify(del.body)}`);
    const depeering = await iRow();
    assert(depeering?.status === 'depeering', `node I should be depeering, got ${JSON.stringify(depeering?.status)}`);

    // Re-introduce with a bad URL: refused 400, and the depeering row must survive.
    const badUrl = 'http://169.254.169.254:49994';
    const bad = await V.json('/v1/federation/peer/introduce', {
        method: 'POST',
        body: JSON.stringify({ node_id: I_NODE, node_url: badUrl, public_key: iKeys.publicKey, role: 'contributor', ...await introduceSigned(badUrl) }),
    });
    assert(bad.status === 400, `expected 400 INVALID_URL, got ${bad.status}: ${JSON.stringify(bad.body)}`);
    assert(!!(await iRow()), 'the refused re-introduction must not have deleted the existing peer row');
});

await test('I9. THE LEAK: an unsigned key exchange cannot bring a removed peer back, at its own address or one it chose', async () => {
    // A purged peer with an approved request is re-admitted by POST /v1/federation/key-exchange, which
    // is unauthenticated. It took the address from the REQUEST BODY, so anyone who knew the node id
    // and its published key pointed the peer at their own server and received what this node sends
    // that peer: attached MCP credentials, relayed messages, sign-in passwords under all_peers.
    await dropPeer(I_NODE);
    const mint = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact' }),
    });
    assert(mint.status === 201, `mint: ${mint.status}`);
    const admitted = await introduce(mint.body.data.token);
    assert(admitted.status === 200, `introduce: ${admitted.status} ${JSON.stringify(admitted.body)}`);
    await dropPeer(I_NODE);

    // secaudit2026oct22 (Core FED-15): the removal revokes the approval, so the exchange is refused,
    // with an address of the caller's choosing and with the approved one alike. Until 2026-10-23 this
    // test accepted either a re-admission at the approved address or a refusal.
    for (const nodeUrl of ['http://attacker.invalid:49990', I_URL]) {
        const r = await V.json('/v1/federation/key-exchange', {
            method: 'POST',
            body: JSON.stringify({ node_id: I_NODE, node_url: nodeUrl, node_public_key: iKeys.publicKey, timestamp: new Date().toISOString() }),
        });
        // 403 FORBIDDEN, or 400 INVALID_URL first for an address this node does not send to.
        assert(r.status === 403 || r.status === 400, `a key exchange re-admitted a removed peer from ${nodeUrl}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    const list = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
    const row = (list.body.data.peers as any[]).find(p => p.node_id === I_NODE);
    assert(!row, `a removed peer is listed again: ${JSON.stringify(row)}`);
    const reqs = await V.json('/v1/admin/peering/requests', { headers: auth(V.ownerToken) });
    const mine = (reqs.body.data.requests as any[]).filter(q => q.from_node_id === I_NODE);
    assert(mine.length > 0 && mine.every(q => q.status === 'revoked' || q.status === 'pending' || q.status === 'rejected'),
        `the removed peer's approvals are not revoked: ${JSON.stringify(mine.map(q => q.status))}`);
});

await test('I10. The operator lets a removed peer back in with a new invitation', async () => {
    const mint = await V.json('/v1/federation/link-invites', {
        method: 'POST', headers: auth(V.ownerToken), body: JSON.stringify({ tier: 'contact' }),
    });
    assert(mint.status === 201, `mint: ${mint.status}`);
    const back = await introduce(mint.body.data.token);
    assert(back.status === 200, `introduce with a new invitation: ${back.status} ${JSON.stringify(back.body)}`);
    const list = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
    const row = (list.body.data.peers as any[]).find(p => p.node_id === I_NODE);
    assert(row?.status === 'active' && row.url === I_URL, `the invited peer is not active at its address: ${JSON.stringify(row)}`);
    const exchange = await V.json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({ node_id: I_NODE, node_url: I_URL, node_public_key: iKeys.publicKey, timestamp: new Date().toISOString() }),
    });
    assert(exchange.status === 200, `the admitted peer's own key exchange: ${exchange.status} ${JSON.stringify(exchange.body)}`);
});

await test('I11. An unsigned key exchange leaves a degraded peer\'s row as the operator set it (secaudit2026oct22)', async () => {
    // A peer that stopped answering heartbeats is degraded. The key exchange takes no signature, and
    // it rebuilt such a row from the old peering request: status active, the tier's flags, the
    // request's key and address, whatever the operator had narrowed. Only a signed liveness signal
    // (ping or heartbeat) lifts the status, and only an operator changes the settings.
    const iRow = async () => {
        const r = await V.json('/v1/federation/peers', { headers: auth(V.ownerToken) });
        return (r.body.data.peers as any[]).find(p => p.node_id === I_NODE);
    };
    const put = await V.json(`/v1/federation/peers/${I_NODE}`, {
        method: 'PUT', headers: auth(V.ownerToken), body: JSON.stringify({ allow_messaging: false, status: 'degraded' }),
    });
    assert(put.status === 200, `operator narrowing: ${put.status} ${JSON.stringify(put.body)}`);
    const before = await iRow();
    assert(before?.status === 'degraded' && before.allow_messaging === false, `precondition: ${JSON.stringify(before)}`);

    const same = await V.json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({ node_id: I_NODE, node_url: I_URL, node_public_key: iKeys.publicKey, timestamp: new Date().toISOString() }),
    });
    assert(same.status === 200, `the peer's own key exchange still answers: ${same.status} ${JSON.stringify(same.body)}`);
    const other = await generateKeyPair();
    const foreign = await V.json('/v1/federation/key-exchange', {
        method: 'POST',
        body: JSON.stringify({ node_id: I_NODE, node_url: I_URL, node_public_key: other.publicKey, timestamp: new Date().toISOString() }),
    });
    assert(foreign.status === 409, `a different key without a signature: ${foreign.status} ${JSON.stringify(foreign.body)}`);

    const after = await iRow();
    assert(after?.status === 'degraded', `a key exchange lifted the degraded status: ${JSON.stringify(after?.status)}`);
    assert(after.allow_messaging === false, 'a key exchange reset the operator\'s narrowing to the tier defaults');
    assert(after.public_key === iKeys.publicKey, 'the peer key changed');
});

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total\n`);
V!.server.close();
process.exit(failed > 0 ? 1 : 0);
