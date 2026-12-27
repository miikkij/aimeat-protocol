/**
 * @file test/e2e-federation-peer-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a linked node's own data becomes here: its actions, its replicated records, its
 *   broadcasts, its messages and read receipts, and the requests it relays (security review portion 48).
 *
 *     - Actions: a whole catalogue also takes back what the peer withdrew; a malformed action is named
 *       and costs itself only; the source of a listed action is the node that signed it; one server
 *       fills the catalogue to a maximum and no further; the end of the link takes the copies.
 *     - Removal: open work of every status ends with its morsels returned, and a removal that stopped
 *       part way is finished by a second call.
 *     - Replicas: shape, size, number and pace; one conflict copy per record.
 *     - Broadcast: the size of an ordinary message, and a pace.
 *     - Read receipt: counted from the node the message went to, once, never ahead of the clock.
 *     - Relay: this node's own maximum of hops always holds, a manifest is checked before the request
 *       goes out, and an identity of an unknown node is not asked of the peers.
 *     - A message with a malformed optional field arrives without that field.
 *
 *   One node H boots in this process (test/helpers/federation-two-node.ts) in port block 30200. Its
 *   peers P and Q are listening sockets whose Ed25519 keys this suite holds, so every request below is
 *   signed the way a node signs it.
 * @structure Setup · 1 actions · 2 replicas · 3 broadcast · 4 receipts · 5 relay and resolve ·
 *   6 malformed fields · 7 small reads · 8 the end of a link
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-peer-intake
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import { enqueueCatalogueSync } from '../src/services/federation-sync/catalogue-sync.js';
import { audienceProof, deliveryProof } from '../src/services/signed-node-request.js';
import type { PeerInfo } from '../src/services/federation.js';
import { drainSyncQueue } from '../src/services/federation-sync/sync-scheduler.js';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { assert, BASE as RUNNER_BASE, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-intake-h-${stamp}`;

interface Heard { method: string; path: string; hops?: string; body: any }
interface PeerNode { id: string; url: string; server: Server; keys: { publicKey: string; privateKey: string }; heard: Heard[]; answer?: Record<string, unknown> }

/** A peer this suite signs as. It takes every message and says of every identity that it hosts it. */
async function startPeer(id: string): Promise<PeerNode> {
    const heard: Heard[] = [];
    const keys = await generateKeyPair();
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', c => { raw += String(c); });
        req.on('end', () => {
            const path = (req.url ?? '').split('?')[0]!;
            heard.push({ method: req.method ?? '', path, hops: req.headers['x-relay-hops'] as string | undefined, body: raw ? JSON.parse(raw) : null });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { echo: path, ...peer.answer } }));
        });
    });
    const peer: PeerNode = { id, url: '', server, keys, heard };
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    peer.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return peer;
}

let H!: NodeState;
let P!: PeerNode;
let Q!: PeerNode;
let pat!: RegisteredOwner;
let mia!: RegisteredOwner;

let tick = 0;
/** Each signed request gets a time of its own, so no two share a signature. */
const freshTs = () => new Date(Date.now() + tick++).toISOString();
const iso = (fromNowMs: number) => new Date(Date.now() + fromNowMs).toISOString();

const post = (path: string, body: unknown) => H.json(path, { method: 'POST', body: JSON.stringify(body) });

async function syncAs(from: PeerNode, actions: unknown[], since?: string) {
    const payload = { source_node: from.id, actions, since_timestamp: since, catalogue_hash: 'h' };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/catalogue-sync', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await deliveryProof(from.keys.privateKey, signed, H_ID) });
}
async function replicateAs(from: PeerNode, key: string, value: unknown, extra: Record<string, unknown> = {}, gaii = `ann@${from.id}`) {
    const payload = { source_node: from.id, gaii, key, value, visibility: 'public', version: 1, timestamp: freshTs(), ...extra };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/replicate', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await deliveryProof(from.keys.privateKey, signed, H_ID) });
}
async function broadcastAs(from: PeerNode, broadcast: Record<string, unknown>) {
    const payload = { source_node: from.id, broadcast: { senderGhii: `ann@${from.id}`, ...broadcast }, timestamp: freshTs() };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/broadcast', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await audienceProof(from.keys.privateKey, signed, H_ID) });
}
async function messageAs(from: PeerNode, message: Record<string, unknown>) {
    const payload = { source_node: from.id, message, timestamp: freshTs() };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/message', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await audienceProof(from.keys.privateKey, signed, H_ID) });
}
async function receiptAs(from: PeerNode, messageId: string, readAt: string) {
    const payload = { source_node: from.id, message_id: messageId, kind: 'read', timestamp: readAt };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/message/receipt', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await deliveryProof(from.keys.privateKey, signed, H_ID) });
}
async function retractAs(from: PeerNode, key: string, gaii = `ann@${from.id}`) {
    const payload = { source_node: from.id, gaii, key, reason: 'deleted', timestamp: freshTs() };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/retract', { ...payload, signature: await sign(from.keys.privateKey, signed), ...await audienceProof(from.keys.privateKey, signed, H_ID) });
}

const action = (from: PeerNode, id: string, extra: Record<string, unknown> = {}) => ({
    id, provider_gaii: `tool#ann@${from.id}`, display_name: `Action ${id}`, description: 'one', category: 'data',
    input_schema: { type: 'object' }, output_schema: {}, pricing: { toll_morsels: 0 }, tags: ['x'], ...extra,
});
/** The federated part of the public catalogue: what a visitor reads. */
async function listed(from: PeerNode): Promise<any[]> {
    const r = await H.json('/v1/federation/cross-catalogue?source=federated');
    assert(r.status === 200, `the public catalogue answers: ${r.status} ${JSON.stringify(r.body.error)}`);
    return (r.body.data.entries as any[]).filter(e => String(e.id).startsWith(`${from.id}:`));
}
const names = (entries: any[]) => entries.map(e => String(e.id).split(':').pop()).sort().join(',');
async function peerRow(id: string): Promise<any> {
    const r = await H.json('/v1/federation/peers', { headers: auth(H.ownerToken) });
    return (r.body.data?.peers ?? []).find((p: any) => p.node_id === id);
}
async function balance(token: string): Promise<number> {
    const w = await H.json('/v1/wallet', { headers: auth(token) });
    assert(w.status === 200, `wallet: ${w.status}`);
    return w.body.data.balance;
}

console.log('\n=== Federation: what a linked node\'s data becomes here ===\n');

const servers: Server[] = [];
try {
    console.log('Setup');
    await test('H boots with P and Q as active member peers whose keys this suite holds', async () => {
        H = await bootNode(suitePort(30200, RUNNER_BASE), H_ID, { packageFederationEnabled: true });
        servers.push(H.server);
        P = await startPeer(`aimeat-intake-p-${stamp}`);
        Q = await startPeer(`aimeat-intake-q-${stamp}`);
        servers.push(P.server, Q.server);
        await setupOperator(H, `itkh${stamp}`);
        await addPeer(H, P.id, P.url, P.keys.publicKey, { tier: 'member', replicate_memory: true });
        await addPeer(H, Q.id, Q.url, Q.keys.publicKey, { tier: 'member', replicate_memory: true });
        pat = await registerOwner(H.baseUrl, `itkpat${stamp}`);
        mia = await registerOwner(H.baseUrl, `itkmia${stamp}`);
        assert((await peerRow(P.id))?.status === 'active' && (await peerRow(Q.id))?.status === 'active', 'both peers are active');
    });

    // ── 1. The actions a peer offers ──
    console.log('\nPhase 1 — a peer\'s actions');

    await test('A1. KEPT — a peer\'s whole catalogue is listed in public under the peer, and a second one renews it', async () => {
        const r = await syncAs(P, [action(P, 'one'), action(P, 'two')]);
        assert(r.status === 200 && r.body.data.synced === 2 && r.body.data.updated === 0, `sync: ${r.status} ${JSON.stringify(r.body)}`);
        for (const extra of ['rejected', 'removed', 'resync_required']) assert(!(extra in r.body.data), `an ordinary sync answers as before, without ${extra}`);
        const entries = await listed(P);
        assert(names(entries) === 'one,two' && entries.every(e => e.source_node === P.id), `listed: ${JSON.stringify(entries)}`);
        const again = await syncAs(P, [action(P, 'one', { description: 'renewed' }), action(P, 'two')]);
        assert(again.body.data.updated === 2 && again.body.data.synced === 0, `renewed: ${JSON.stringify(again.body.data)}`);
        assert((await listed(P)).some(e => e.description === 'renewed'), 'the renewed text is what a visitor reads');
    });

    await test('A2. FIXED — an action the peer withdrew is gone after its next whole catalogue; an incremental sync takes nothing away', async () => {
        const inc = await syncAs(P, [action(P, 'three')], iso(-1000));
        assert(inc.status === 200 && inc.body.data.incremental === true, `incremental: ${JSON.stringify(inc.body)}`);
        assert(names(await listed(P)) === 'one,three,two', `an incremental sync says nothing of the rest: ${names(await listed(P))}`);
        const whole = await syncAs(P, [action(P, 'one'), action(P, 'three')]);
        assert(whole.status === 200, `whole: ${whole.status}`);
        assert(names(await listed(P)) === 'one,three', `the withdrawn action is still listed: ${names(await listed(P))}`);
        assert(whole.body.data.removed === 1, `the answer says so: ${JSON.stringify(whole.body.data)}`);
    });

    await test('A3. REFUSED — a malformed action is named and costs itself only, and the public catalogue still answers', async () => {
        const r = await syncAs(P, [
            action(P, 'one'), action(P, 'three'), action(P, 'bad-text', { description: { nested: true } }),
            action(P, 'bad-tags', { tags: 'x' }), null, action(P, 'big', { input_schema: { d: 'x'.repeat(300_000) } }),
        ], iso(-1000));
        assert(r.status === 200, `the rest of the catalogue is taken: ${r.status} ${JSON.stringify(r.body)}`);
        const rejected = (r.body.data.rejected ?? []).map((x: any) => x.id).sort().join(',');
        assert(rejected === ',bad-tags,bad-text,big', `the four are named: ${JSON.stringify(r.body.data.rejected)?.slice(0, 600)}`);
        assert(names(await listed(P)) === 'one,three', `none of them is listed: ${names(await listed(P))}`);
        const search = await H.json('/v1/federation/cross-catalogue?keyword=action');
        assert(search.status === 200 && search.body.data.entries.length >= 2, `a search over the list: ${search.status}`);
    });

    await test('A4. FIXED — a tag the peer wrote does not list its action as another node\'s, nor as one of this node\'s to send on', async () => {
        const r = await syncAs(P, [action(P, 'one'), action(P, 'three'), action(P, 'posing', { tags: [`federated:${Q.id}`, 'federate:all', 'plain'] })], iso(-1000));
        assert(r.status === 200, `sync: ${r.status}`);
        const posing = (await listed(P)).find(e => String(e.id).endsWith(':posing'));
        assert(posing?.source_node === P.id, `the source is the node that signed it: ${JSON.stringify(posing)}`);
        assert(posing.tags.includes('plain') && !posing.tags.includes('federate:all') && !posing.tags.includes(`federated:${Q.id}`), `tags: ${JSON.stringify(posing.tags)}`);
        const local = await H.json('/v1/federation/cross-catalogue?source=local');
        assert(!JSON.stringify(local.body.data.entries).includes('posing'), 'this node does not offer a peer\'s action as its own');
    });

    await test('A5. LIMITED — past the maximum per server a new action is named as not stored, one that is here is renewed, and the other peer has its own room', async () => {
        H.config.federationCatalogueMaxPerPeer = 3;
        try {
            const r = await syncAs(P, [action(P, 'four'), action(P, 'one', { description: 'at the limit' })], iso(-1000));
            assert(r.status === 200 && r.body.data.updated === 1 && r.body.data.synced === 0, `at the limit: ${JSON.stringify(r.body.data)}`);
            assert(r.body.data.rejected?.[0]?.id === 'four' && String(r.body.data.rejected[0].reason).includes('catalogue_max_per_peer'), `named with the setting: ${JSON.stringify(r.body.data.rejected)}`);
            assert(names(await listed(P)) === 'one,posing,three', `held: ${names(await listed(P))}`);
            assert((await listed(P)).some(e => e.description === 'at the limit'), 'what is here is renewed at the limit');
            const whole = await syncAs(P, [action(P, 'one'), action(P, 'four'), action(P, 'five')]);
            assert(whole.body.data.synced === 2 && names(await listed(P)) === 'five,four,one', `a whole catalogue frees its own room first: ${JSON.stringify(whole.body.data)}`);
            const other = await syncAs(Q, [action(Q, 'q1')]);
            assert(other.body.data.synced === 1 && names(await listed(Q)) === 'q1', `Q is counted by itself: ${JSON.stringify(other.body.data)}`);
        } finally { H.config.federationCatalogueMaxPerPeer = 5000; }
    });

    await test('A6. FIXED — a scheduled sync that is asked for the whole catalogue sends it the next time, and is incremental after that', async () => {
        const link = await H.storage.getFederationPeer(P.id);
        assert(!!link, 'H holds the link to P');
        const round = async (): Promise<unknown> => {
            await enqueueCatalogueSync(P.id, H.config, H.storage);
            await drainSyncQueue(H.config, H.storage, new Map([[P.id, link as PeerInfo]]));
            return P.heard.filter(h => h.path === '/v1/federation/catalogue-sync').at(-1)?.body?.since_timestamp;
        };
        assert(await round() === null, 'the first sync is whole');
        assert(typeof await round() === 'string', 'the second is incremental');
        P.answer = { resync_required: true };
        try { assert(typeof await round() === 'string', 'the third is incremental, and P asks for the whole'); } finally { P.answer = undefined; }
        assert(await round() === null, 'the fourth is whole');
        assert(typeof await round() === 'string', 'and then it is incremental again');
    });

    // ── 2. The records a peer replicates ──
    console.log('\nPhase 2 — replicated records');

    const replica = (key: string) => H.storage.getMemory(`ann@${P.id}`, `replica:${P.id}:${key}`);

    await test('R1. KEPT — a peer\'s record is stored and anyone reads it', async () => {
        const r = await replicateAs(P, 'note.a', { n: 1 });
        assert(r.status === 200 && r.body.data.replicated === true, `replicate: ${r.status} ${JSON.stringify(r.body)}`);
        const read = await H.json(`/v1/memory/${encodeURIComponent(`ann@${P.id}`)}/${encodeURIComponent(`replica:${P.id}:note.a`)}`);
        assert(read.status === 200 && read.body.data.value.n === 1, `read back: ${read.status} ${JSON.stringify(read.body)}`);
    });

    await test('R2. REFUSED — a value over this node\'s size for one record is 413, and a malformed field 400; nothing is stored', async () => {
        const over = await replicateAs(P, 'note.big', { d: 'x'.repeat(H.config.memoryMaxValueSizeKb * 1024 + 10) });
        assert(over.status === 413 && over.body.error?.code === 'QUOTA_EXCEEDED', `size: ${over.status} ${JSON.stringify(over.body).slice(0, 300)}`);
        assert(!await replica('note.big'), 'the large record is not stored');
        for (const [key, extra] of [['bad.version', { version: 'seven' }], ['bad.visibility', { visibility: 'everyone' }]] as const) {
            const r = await replicateAs(P, key, 1, extra);
            assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `${key}: ${r.status} ${JSON.stringify(r.body)}`);
            assert(!await replica(key), `${key} is not stored`);
        }
    });

    await test('R3. FIXED — a record written again and again keeps one conflict copy, the version replaced last, and one notice', async () => {
        for (const n of [2, 3, 4]) {
            const r = await replicateAs(P, 'note.a', { n });
            assert(r.status === 200 && r.body.data.conflict === true, `write ${n}: ${r.status} ${JSON.stringify(r.body)}`);
        }
        assert(((await replica('note.a'))?.value as any).n === 4, 'the newest is the record');
        const copies = await H.storage.listMemory(`ann@${P.id}`, { prefix: `replica:${P.id}:note.a._conflict_` });
        assert(copies.length === 1, `${copies.length} copies of one record`);
        assert((copies[0]!.value as any).n === 3 && copies[0]!.visibility === 'private', `the one replaced last, private: ${JSON.stringify(copies[0])}`);
        const notices = (await H.storage.listMailboxItems('', { type: 'federation_sync' })).filter(i => i.toGaii === `ann@${P.id}` && i.payload.includes('note.a'));
        assert(notices.length === 1, `${notices.length} notices`);
        assert(JSON.parse(notices[0]!.payload).loser_key === copies[0]!.key, 'the notice names the copy that is there');
    });

    await test('R4. LIMITED — past the number of records per server a new one is 413, one that is here is renewed, and room returns', async () => {
        // P holds two rows now (the record and its conflict copy), so the third takes the last room.
        H.config.federationReplicasMaxPerPeer = 3;
        try {
            assert((await replicateAs(P, 'note.b', 1)).status === 200, 'the last room');
            const over = await replicateAs(P, 'note.c', 1);
            assert(over.status === 413 && over.body.error?.code === 'QUOTA_EXCEEDED' && over.body.error.message.includes('replicas_max_per_peer'), `over: ${over.status} ${JSON.stringify(over.body)}`);
            assert(!await replica('note.c'), 'it is not stored');
            const renew = await replicateAs(P, 'note.b', 2);
            assert(renew.status === 200 && (await replica('note.b'))?.value === 2, `renewed at the limit: ${renew.status} ${JSON.stringify(renew.body)}`);
            const other = await replicateAs(Q, 'note.q', 1);
            assert(other.status === 200, `Q is counted by itself: ${other.status}`);
            H.config.federationReplicasMaxPerPeer = 0;
            assert((await replicateAs(P, 'note.c', 1)).status === 200 && !!await replica('note.c'), 'zero is no limit');
        } finally { H.config.federationReplicasMaxPerPeer = 50_000; }
    });

    await test('R5. LIMITED — past the pace a replicate is 429 with Retry-After and nothing is stored; the other peer goes on', async () => {
        H.config.federationReplicatesPerMinute = 1;
        try {
            const r = await replicateAs(P, 'note.fast', 1);
            assert(r.status === 429 && r.body.error?.code === 'RATE_LIMITED', `pace: ${r.status} ${JSON.stringify(r.body)}`);
            assert(!await replica('note.fast'), 'not stored');
            H.config.federationReplicatesPerMinute = 6000;
            assert((await replicateAs(P, 'note.fast', 1)).status === 200 && !!await replica('note.fast'), 'the same record is taken later');
        } finally { H.config.federationReplicatesPerMinute = 6000; }
    });

    await test('R6. FIXED — a peer whose replication was turned off still takes back what it sent, and has no other use of the endpoint', async () => {
        const replicate = (on: boolean) => H.json(`/v1/federation/peers/${P.id}`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ replicate_memory: on }) });
        assert((await replicateAs(P, 'note.back', 1)).status === 200 && !!await replica('note.back'), 'the record is here');
        assert((await replicate(false)).status === 200, 'the operator turns replication off');
        try {
            const gone = await retractAs(P, 'note.back');
            assert(gone.status === 200 && gone.body.data.removed === 1, `taken back: ${gone.status} ${JSON.stringify(gone.body)}`);
            assert(!await replica('note.back'), 'and it is gone here');
            const nothing = await retractAs(P, 'note.back');
            assert(nothing.status === 403 && nothing.body.error?.code === 'POLICY_DENIED', `with nothing here the permission answers: ${nothing.status}`);
            const other = await retractAs(Q, 'note.fast', `ann@${P.id}`);
            assert(other.status === 200 && other.body.data.removed === 0 && !!await replica('note.fast'), `Q takes back nothing of P's: ${other.status}`);
        } finally { assert((await replicate(true)).status === 200, 'replication is on again'); }
    });

    // ── 3. Broadcast ──
    console.log('\nPhase 3 — a peer\'s broadcast');

    const mailOf = async (who: RegisteredOwner): Promise<any[]> => {
        const { messages } = await H.storage.listInbox(who.ghii, { page: 1, perPage: 100 }) as { messages: any[] };
        const requests = await H.json('/v1/messages/requests', { headers: auth(who.token) });
        assert(requests.status === 200, `requests: ${requests.status}`);
        return [...messages, ...(requests.body.data.requests ?? [])];
    };
    const heldBy = async (who: RegisteredOwner, text: string): Promise<any[]> => (await mailOf(who)).filter(m => JSON.stringify(m).includes(text));

    await test('B1. KEPT — a broadcast reaches every person here', async () => {
        const text = `planned break ${stamp}`;
        const r = await broadcastAs(P, { subject: 'Break', body: text, broadcastId: randomUUID() });
        assert(r.status === 200 && r.body.data.delivered >= 3, `delivered: ${r.status} ${JSON.stringify(r.body)}`);
        assert((await heldBy(pat, text)).length > 0 && (await heldBy(mia, text)).length > 0, 'pat and mia both have it');
    });

    await test('B2. REFUSED — a text over the size of one message is 400 and reaches nobody', async () => {
        const marker = `too-long-${stamp}`;
        const r = await broadcastAs(P, { body: marker + 'x'.repeat(250_000) });
        assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `size: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        assert((await heldBy(pat, marker)).length === 0, 'pat has nothing');
    });

    await test('B3. LIMITED — past the pace a broadcast is 429 with nothing delivered; without a limit it goes', async () => {
        const text = `second notice ${stamp}`;
        H.config.federationBroadcastsPerHour = 1;
        try {
            const r = await broadcastAs(P, { body: text });
            assert(r.status === 429 && r.body.error?.code === 'RATE_LIMITED', `pace: ${r.status} ${JSON.stringify(r.body)}`);
            assert((await heldBy(pat, text)).length === 0, 'nothing is delivered');
            H.config.federationBroadcastsPerHour = 0;
            assert((await broadcastAs(P, { body: text })).status === 200 && (await heldBy(pat, text)).length > 0, 'zero is no limit');
        } finally { H.config.federationBroadcastsPerHour = 60; }
    });

    // ── 4. Read receipts ──
    console.log('\nPhase 4 — read receipts');

    /** pat writes to a person of P, and P takes the message. */
    async function sendToP(): Promise<string> {
        const r = await H.json('/v1/messages', { method: 'POST', headers: auth(pat.token), body: JSON.stringify({ to: `ann@${P.id}`, body: `hello ${randomUUID()}` }) });
        assert(r.status === 201, `send:${r.status} ${JSON.stringify(r.body)}`);
        const id = r.body.data.message?.id ?? r.body.data.id;
        assert(typeof id === 'string', `the message id: ${JSON.stringify(r.body.data)}`);
        for (let i = 0; i < 50 && !P.heard.some(h => h.path === '/v1/federation/message' && h.body?.message?.id === id); i++) await new Promise(x => setTimeout(x, 100));
        assert(P.heard.some(h => h.body?.message?.id === id), 'P took the message');
        return id;
    }
    const readAtOf = async (id: string): Promise<string | null> => (await H.storage.getDirectMessage(id, pat.ghii))?.readAt ?? null;

    await test('M1. KEPT — a receipt from the recipient\'s node marks the message read at the time it says', async () => {
        const id = await sendToP();
        const at = iso(0);
        const r = await receiptAs(P, id, at);
        assert(r.status === 200, `receipt: ${r.status} ${JSON.stringify(r.body)}`);
        const seen = await readAtOf(id);
        assert(!!seen && Math.abs(Date.parse(seen) - Date.parse(at)) < 2000, `read at ${seen}, said ${at}`);
    });

    await test('M2. REFUSED — a receipt from a node the message did not go to changes nothing, and the answer says nothing', async () => {
        const id = await sendToP();
        const r = await receiptAs(Q, id, iso(0));
        assert(r.status === 200 && r.body.data.ok === true, `the same answer as ever: ${r.status} ${JSON.stringify(r.body)}`);
        assert(await readAtOf(id) === null, `the sender reads it as unread, not read at ${await readAtOf(id)}`);
        assert((await receiptAs(P, id, iso(0))).status === 200 && !!await readAtOf(id), 'the right node\'s receipt still counts after it');
    });

    await test('M3. FIXED — the first read stays, and a time ahead of the clock becomes the time it arrived', async () => {
        const id = await sendToP();
        assert((await receiptAs(P, id, iso(30 * 24 * 3_600_000))).status === 200, 'receipt');
        const first = await readAtOf(id);
        assert(!!first && Date.parse(first) <= Date.now() + 1000, `read at ${first}, which is ahead of this node's clock`);
        await new Promise(x => setTimeout(x, 30));
        assert((await receiptAs(P, id, iso(0))).status === 200, 'a second receipt');
        assert(await readAtOf(id) === first, `the first read stays: ${first} then ${await readAtOf(id)}`);
    });

    // ── 5. Relayed requests ──
    console.log('\nPhase 5 — a relayed request, and which node hosts an identity');

    const route = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
        H.json('/v1/federation/route', { method: 'POST', headers: { ...auth(H.ownerToken), ...headers }, body: JSON.stringify({ target_node: P.id, ...body }) });

    await test('T1. KEPT — a request is relayed to the peer, and the manifest has this node\'s signed hop at its end', async () => {
        const r = await route({ path: `/v1/health/${stamp}` });
        assert(r.status === 200 && r.body.data.response_data?.data?.echo === `/v1/health/${stamp}`, `route: ${r.status} ${JSON.stringify(r.body)}`);
        const hop = r.body.data.route_manifest?.hops?.at(-1);
        assert(hop?.node_id === H_ID && hop.forwarded_to === P.id && hop.signature.length > 0, `the hop: ${JSON.stringify(r.body.data.route_manifest)}`);
        const longer = await route({ path: `/v1/health/${stamp}`, route_manifest: r.body.data.route_manifest });
        assert(longer.status === 200 && longer.body.data.route_manifest.hops.length === 2, `a manifest is carried on: ${longer.status} ${JSON.stringify(longer.body.data?.route_manifest)}`);
    });

    await test('T2. FIXED — a caller\'s hop count can only shorten the walk; this node\'s maximum holds', async () => {
        const own = H.config.maxRelayHops;
        for (const [headers, body] of [[{ 'X-Relay-Hops': '500' }, {}], [{ 'X-Relay-Hops': 'Infinity' }, {}], [{}, { max_hops: 500 }]] as const) {
            const path = `/v1/hops/${randomUUID()}`;
            const r = await route({ path, ...body }, headers);
            assert(r.status === 200, `route: ${r.status} ${JSON.stringify(r.body)}`);
            const got = Number(P.heard.find(h => h.path === path)?.hops);
            assert(got === own - 1, `${JSON.stringify({ headers, body })}: P was told ${got} hops, this node's maximum is ${own}`);
        }
        const path = `/v1/hops/${randomUUID()}`;
        const shorter = await route({ path, max_hops: 1 });
        assert(shorter.status === 200 && P.heard.find(h => h.path === path)?.hops === '0', 'a smaller number is kept');
        const none = await route({ path: '/v1/hops/none', max_hops: 0 });
        assert(none.status === 400 && none.body.error?.code === 'FEDERATION_ERROR' && !P.heard.some(h => h.path === '/v1/hops/none'), `zero is the end: ${none.status}`);
    });

    await test('T3. FIXED — a malformed manifest is refused before the request goes out and before the fee', async () => {
        for (const bad of [{ hops: 'x' }, { hops: [null] }, { hops: Array.from({ length: 500 }, () => ({ node_id: 'a', received_at: 'b', forwarded_to: null, signature: '' })) }, 'x']) {
            const path = `/v1/manifest/${randomUUID()}`;
            const before = await balance(H.ownerToken);
            const r = await route({ path, route_manifest: bad });
            assert(r.status === 400 && r.body.error?.code === 'INVALID_INPUT', `${JSON.stringify(bad).slice(0, 40)}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
            assert(!P.heard.some(h => h.path === path), 'P was asked nothing');
            assert(await balance(H.ownerToken) === before, 'no fee');
        }
    });

    await test('T4. FIXED — an identity of a node this one does not know is 404 with no peer asked, though a peer says it hosts everyone', async () => {
        const who = `stranger${stamp}@aimeat-unknown-${stamp}`;
        const r = await H.json(`/v1/federation/resolve/${encodeURIComponent(who)}`);
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `resolve: ${r.status} ${JSON.stringify(r.body)}`);
        assert(![...P.heard, ...Q.heard].some(h => decodeURIComponent(h.path).includes(who)), 'no peer was asked about it');
    });

    await test('T5. KEPT — an identity of a listed peer is that peer\'s, and one that names no node is asked of the peers', async () => {
        const at = await H.json(`/v1/federation/resolve/${encodeURIComponent(`ann@${P.id}`)}`);
        assert(at.status === 200 && at.body.data.node_id === P.id && at.body.data.local === false, `of a peer: ${at.status} ${JSON.stringify(at.body)}`);
        const bare = `bareagent${stamp}`;
        const asked = await H.json(`/v1/federation/resolve/${bare}`);
        assert(asked.status === 200 && [P.id, Q.id].includes(asked.body.data.node_id), `names no node: ${asked.status} ${JSON.stringify(asked.body)}`);
        assert([...P.heard, ...Q.heard].some(h => h.path === `/v1/agents/${bare}`), 'a peer was asked');
    });

    // ── 6. The optional fields of a message ──
    console.log('\nPhase 6 — a message with a malformed optional field');

    const questions = { role: 'questions', v: 1, questions: [{ id: 'q1', header: 'Day', prompt: 'Which day?', options: [{ id: 'a', label: 'Monday' }] }] };
    const received = async (id: string): Promise<any> => H.storage.getDirectMessage(id, mia.ghii);

    await test('I1. KEPT — a question form, the broadcast id, the reply id and the time of a peer\'s message arrive whole', async () => {
        const id = randomUUID();
        const at = iso(-60_000);
        const ids = { broadcastId: randomUUID(), replyToId: randomUUID() };
        const r = await messageAs(P, { id, senderGhii: `ann@${P.id}`, recipientGhii: mia.ghii, body: 'form', interactive: questions, createdAt: at, ...ids });
        assert(r.status === 200, `message: ${r.status} ${JSON.stringify(r.body)}`);
        const got = await received(id);
        assert(got?.interactive?.questions?.[0]?.options?.[0]?.label === 'Monday', `the form: ${JSON.stringify(got?.interactive)}`);
        assert(got.createdAt === at && got.broadcastId === ids.broadcastId && got.replyToId === ids.replyToId, `time and ids: ${JSON.stringify(got)}`);
        const accept = await H.json(`/v1/messages/requests/${encodeURIComponent(`ann@${P.id}`)}/accept`, { method: 'POST', headers: auth(mia.token), body: '{}' });
        assert(accept.status === 200, `mia accepts ann: ${accept.status} ${JSON.stringify(accept.body)}`);
    });

    await test('I2. FIXED — a field without its shape is left out, the message arrives, and the person\'s thread and inbox still open', async () => {
        const id = randomUUID();
        const body = `kept text ${stamp}`;
        const r = await messageAs(P, {
            id, senderGhii: `ann@${P.id}`, recipientGhii: mia.ghii, body,
            interactive: { role: 'questions', questions: { not: 'a list' } }, broadcastId: { a: 1 }, replyToId: 'x'.repeat(5000), respondable: 'yes', createdAt: iso(365 * 24 * 3_600_000),
        });
        assert(r.status === 200, `the message is taken: ${r.status} ${JSON.stringify(r.body)}`);
        const got = await received(id);
        assert(got?.body === body, `the text is there: ${JSON.stringify(got)?.slice(0, 300)}`);
        assert(got.interactive == null && got.broadcastId == null && got.replyToId == null && got.respondable == null, `the fields are not: ${JSON.stringify(got).slice(0, 400)}`);
        assert(Date.parse(got.createdAt) <= Date.now() + 1000, `its time is this node's: ${got.createdAt}`);
        const overview = await H.json('/v1/messages/overview', { headers: auth(mia.token) });
        assert(overview.status === 200, `the inbox page opens: ${overview.status}`);
        const thread = await H.json(`/v1/messages/conversations/${got.conversationId}`, { headers: auth(mia.token) });
        assert(thread.status === 200 && (thread.body.data.messages as any[]).some(m => m.body === body), `the thread opens with it: ${thread.status}`);
    });

    await test('I3. FIXED — the same fields of a broadcast are read the same way', async () => {
        const text = `broadcast fields ${stamp}`;
        const r = await broadcastAs(P, { body: text, interactive: [1, 2], broadcastId: 7, createdAt: 'not a time' });
        assert(r.status === 200, `broadcast: ${r.status} ${JSON.stringify(r.body)}`);
        const [got] = await heldBy(mia, text);
        assert(!!got, 'mia has it');
        const id = got.id ?? got.messageId;
        const row = id ? await received(id) : got;
        const m = row ?? got;
        assert(m.interactive == null && m.broadcastId == null, `the fields are left out: ${JSON.stringify(m).slice(0, 400)}`);
        assert(!Number.isNaN(Date.parse(m.createdAt)),`the time is a time: ${m.createdAt}`);
    });

    // ── 7. Two reads ──
    console.log('\nPhase 7 — a template page, and a private organism\'s reputation');

    await test('S1. FIXED — the template listing a peer reads is at most one gallery page, whatever limit it names', async () => {
        const list = async (query: string) => {
            const timestamp = freshTs();
            const signed = JSON.stringify({ source_node: P.id, timestamp });
            const proof = await audienceProof(P.keys.privateKey, signed, H_ID);
            return H.json(`/v1/federation/templates${query}`, { headers: {
                'x-source-node': P.id, 'x-timestamp': timestamp, 'x-signature': await sign(P.keys.privateKey, signed),
                'x-audience': proof.audience!, 'x-audience-signature': proof.audience_signature!,
            } });
        };
        const now = iso(0);
        for (let i = 0; i < 105; i++) {
            await H.storage.createTemplateListing({
                id: randomUUID(), packageGroupId: `itk-${stamp}-${i}`, packageName: `itk-${i}`, packageAuthor: H.ownerName,
                publishedBy: H.ownerName, publishedByGhii: H.ownerGhii, title: `T ${i}`, description: 'one', screenshots: [],
                category: 'other', tags: [], featured: false, installCount: 0, rating: 0, reviewCount: 0, status: 'listed', createdAt: now, updatedAt: now,
            });
        }
        for (const query of ['?limit=-1', '?limit=100000', '?limit=100&offset=-5']) {
            const r = await list(query);
            assert(r.status === 200, `${query}: ${r.status} ${JSON.stringify(r.body)}`);
            assert(r.body.data.templates.length <= 100 && r.body.data.templates.length > 0, `${query} answered ${r.body.data.templates.length} listings`);
        }
        const page = await list('?limit=5&offset=3');
        assert(page.status === 200 && page.body.data.templates.length === 5, `KEPT, a page of five: ${page.body.data?.templates?.length}`);
    });

    await test('S2. FIXED — a private organism\'s reputation answers a stranger as a missing one, and its member as before', async () => {
        const made = await H.json('/v1/organisms', { method: 'POST', headers: auth(pat.token), body: JSON.stringify({ name: `Closed ${stamp}`, type: 'team', join_policy: 'invite_only', visibility: 'private' }) });
        assert(made.status === 201, `organism: ${made.status} ${JSON.stringify(made.body)}`);
        const at = `/v1/organisms/${made.body.data.organism.id}/reputation`;
        const nobody = await H.json(at);
        const stranger = await H.json(at, { headers: auth(mia.token) });
        const missing = await H.json(`/v1/organisms/${randomUUID()}/reputation`);
        assert(nobody.status === 404 && stranger.status === 404 && missing.status === 404, `signed out ${nobody.status}, stranger ${stranger.status}, missing ${missing.status}`);
        assert(nobody.body.error.code === missing.body.error.code, 'the same code as a missing one');
        const member = await H.json(at, { headers: auth(pat.token) });
        assert(member.status === 200 && typeof member.body.data.reputation.score === 'number', `its member: ${member.status} ${JSON.stringify(member.body)}`);
        const open = await H.json('/v1/organisms', { method: 'POST', headers: auth(pat.token), body: JSON.stringify({ name: `Open ${stamp}`, type: 'team', join_policy: 'open', visibility: 'public' }) });
        const seen = await H.json(`/v1/organisms/${open.body.data.organism.id}/reputation`);
        assert(seen.status === 200, `KEPT, a public one answers anyone: ${seen.status}`);
    });

    // ── 8. The end of a link ──
    console.log('\nPhase 8 — the end of a link');

    /** Work a person of H asked of a provider on `from`, with five morsels held for it. */
    async function openWork(from: PeerNode, status: string): Promise<string> {
        const now = iso(0);
        const code = `itk-${status}-${randomUUID()}`;
        await H.storage.createWork({
            trackingCode: code, status, actionId: 'itk', providerGaii: `tool#ann@${from.id}`, requesterGaii: pat.ghii, input: {},
            cost: { basePrice: 5, networkFee: 0, total: 5, inEscrow: 5 }, ttlExpiresAt: iso(3_600_000), createdAt: now, updatedAt: now,
        } as never);
        return code;
    }

    await test('E1. KEPT — after a peer\'s copies are here, an ordinary removal keeps what it promised: the grace, with the actions out of the list', async () => {
        const X = await startPeer(`aimeat-intake-x-${stamp}`);
        servers.push(X.server);
        await addPeer(H, X.id, X.url, X.keys.publicKey, { tier: 'member', replicate_memory: true });
        assert((await syncAs(X, [action(X, 'x1')])).body.data.synced === 1 && names(await listed(X)) === 'x1', 'X has an action here');
        assert((await replicateAs(X, 'note.x', 1)).status === 200, 'X has a record here');
        const del = await H.json(`/v1/federation/peers/${X.id}`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(del.status === 200 && del.body.data.status === 'depeering' && del.body.data.expiring_actions === 1, `removal: ${del.status} ${JSON.stringify(del.body)}`);
        assert((await listed(X)).length === 0, 'its action is out of the list');
        assert((await H.storage.listActions()).some(a => a.id === `${X.id}:x1` && a.tags.includes(`expiring:${X.id}`)), 'and kept through the grace');
    });

    await test('E1a. FIXED — a peer in its grace takes back a record it sent', async () => {
        const Z = await startPeer(`aimeat-intake-z-${stamp}`);
        servers.push(Z.server);
        await addPeer(H, Z.id, Z.url, Z.keys.publicKey, { tier: 'member', replicate_memory: true });
        assert((await replicateAs(Z, 'note.z', 1)).status === 200, 'Z has a record here');
        assert((await H.json(`/v1/federation/peers/${Z.id}`, { method: 'DELETE', headers: auth(H.ownerToken) })).status === 200, 'removed with grace');
        const held = () => H.storage.getMemory(`ann@${Z.id}`, `expiring:${Z.id}:note.z`);
        assert(!!await held(), 'the record is kept through the grace');
        const r = await retractAs(Z, 'note.z');
        assert(r.status === 200 && r.body.data.removed === 1 && !await held(), `taken back: ${r.status} ${JSON.stringify(r.body)}`);
        assert((await replicateAs(Z, 'note.z', 2)).status === 403 && !await held(), 'and it sends nothing new');
    });

    await test('E1b. FIXED — an emergency removal ends work in progress too, returns what was held for it, and deletes the peer\'s actions', async () => {
        const Y = await startPeer(`aimeat-intake-y-${stamp}`);
        servers.push(Y.server);
        await addPeer(H, Y.id, Y.url, Y.keys.publicKey, { tier: 'member', replicate_memory: true });
        assert((await syncAs(Y, [action(Y, 'y1')])).body.data.synced === 1, 'Y has an action here');
        const code = await openWork(Y, 'in_progress');
        const before = await balance(pat.token);
        const del = await H.json(`/v1/federation/peers/${Y.id}?emergency=true`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(del.status === 200, `removal: ${del.status}`);
        assert((await H.storage.getWork(code))?.status === 'cancelled', `the work is ${(await H.storage.getWork(code))?.status}`);
        assert(await balance(pat.token) === before + 5, `what was held is back: ${before} then ${await balance(pat.token)}`);
        assert(!(await H.storage.listActions()).some(a => a.id === `${Y.id}:y1`), 'its action is deleted');
        assert(del.body.data.cancelled_work_items === 1 && del.body.data.removed_actions === 1, `the answer counts them: ${JSON.stringify(del.body.data)}`);
    });

    await test('E2. FIXED — an emergency removal that stopped part way keeps the peer refused and listed, and a second call finishes it', async () => {
        assert((await listed(P)).length > 0, 'P has actions here');
        const codes = [await openWork(P, 'pending'), await openWork(P, 'accepted'), await openWork(P, 'in_progress')];
        const done = await openWork(P, 'delivered');
        const others = await openWork(Q, 'in_progress');
        const before = await balance(pat.token);
        // The removal stops part way the first time, as a storage failure makes it.
        const store = H.storage as { deleteFederationPeer: (id: string) => Promise<boolean> };
        const real = store.deleteFederationPeer;
        store.deleteFederationPeer = async () => { store.deleteFederationPeer = real; throw new Error('storage stopped'); };
        const first = await H.json(`/v1/federation/peers/${P.id}?emergency=true`, { method: 'DELETE', headers: auth(H.ownerToken) });
        store.deleteFederationPeer = real;
        assert(first.status === 500, `the first call stops: ${first.status} ${JSON.stringify(first.body)}`);
        assert(!JSON.stringify(first.body).includes('storage stopped'), 'the answer does not carry the storage\'s own text');
        const refused = await replicateAs(P, 'note.after', 1);
        assert(refused.status === 403, `P is refused though the removal stopped: ${refused.status} ${JSON.stringify(refused.body)}`);
        assert((await peerRow(P.id))?.status === 'depeering', `P is still listed, as leaving: ${JSON.stringify(await peerRow(P.id))}`);
        const second = await H.json(`/v1/federation/peers/${P.id}?emergency=true`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(second.status === 200 && second.body.data.emergency === true, `the second call finishes: ${second.status} ${JSON.stringify(second.body)}`);
        assert(!await peerRow(P.id), 'P is gone from the list');
        for (const code of codes) assert((await H.storage.getWork(code))?.status === 'cancelled', `${code}: ${(await H.storage.getWork(code))?.status}`);
        assert((await H.storage.getWork(done))?.status === 'delivered' && (await H.storage.getWork(others))?.status === 'in_progress', 'finished work and another peer\'s work stay');
        assert(await balance(pat.token) === before + 15, `held morsels are back once: ${before} then ${await balance(pat.token)}`);
        assert((await listed(P)).length === 0 && !(await H.storage.listActions()).some(a => a.id.startsWith(`${P.id}:`)), 'its actions are deleted');
        assert(names(await listed(Q)) === 'q1', 'Q\'s action stays');
        const third = await H.json(`/v1/federation/peers/${P.id}?emergency=true`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(third.status === 404, `there is nothing left to remove: ${third.status}`);
    });

    await test('E3. FIXED — a peer linked again is asked for its whole catalogue at its first sync, because its copies went', async () => {
        await addPeer(H, P.id, P.url, P.keys.publicKey, { tier: 'member', replicate_memory: true });
        const r = await syncAs(P, [action(P, 'new')], iso(-1000));
        assert(r.status === 200 && r.body.data.resync_required === true, `asked for the whole: ${r.status} ${JSON.stringify(r.body)}`);
        const whole = await syncAs(P, [action(P, 'new'), action(P, 'one')]);
        assert(whole.status === 200 && !('resync_required' in whole.body.data) && names(await listed(P)) === 'new,one', `and then it is whole: ${JSON.stringify(whole.body.data)}`);
    });

    await test('E4. FIXED — the operator\'s ban ends the link as the emergency removal does', async () => {
        const code = await openWork(Q, 'in_progress');
        assert((await syncAs(Q, [action(Q, 'q1')])).status === 200 && (await replicateAs(Q, 'note.q', 2)).status === 200, 'Q sends both');
        assert(names(await listed(Q)) === 'q1' && !!await H.storage.getMemory(`ann@${Q.id}`, `replica:${Q.id}:note.q`), 'Q has an action and a record here');
        const ban = await H.json('/v1/federation/trust-advisory', { method: 'POST', headers: auth(H.ownerToken), body: JSON.stringify({ target_node: Q.id, advisory_type: 'ban', reason: 'spam' }) });
        assert(ban.status === 201 && ban.body.data.acted === 'removed', `ban: ${ban.status} ${JSON.stringify(ban.body)}`);
        assert(!await peerRow(Q.id), 'Q is gone from the list');
        assert((await listed(Q)).length === 0, 'its action is gone from the public list');
        assert(!await H.storage.getMemory(`ann@${Q.id}`, `replica:${Q.id}:note.q`), 'its record is gone');
        assert((await H.storage.getWork(code))?.status === 'cancelled', 'its open work is ended');
        const refused = await replicateAs(Q, 'note.after', 1);
        assert(refused.status === 403 && !await H.storage.getMemory(`ann@${Q.id}`, `replica:${Q.id}:note.after`), `Q is refused: ${refused.status}`);
    });
} finally {
    for (const s of servers) await new Promise<void>(r => { s.close(() => r()); s.closeAllConnections(); });
}

finish();
