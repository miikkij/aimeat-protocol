/**
 * @file test/e2e-genesis-intake.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What another federation's catalogue and memory become here, and what of this node's goes
 *   to it (security review portion 48). The routes themselves are test/e2e-genesis-federation.ts; this
 *   suite is the rules they hold:
 *
 *     - Catalogue: a peer lists its own entries and its members', never a third federation's or this
 *       node's; one bad entry costs itself; a maximum per peer is a cut the answer names; a suspended or
 *       removed peer is not listed, and a removed one leaves nothing behind.
 *     - The off switch of cross-federation holds when it is set, not at the next start.
 *     - Memory read, answering: this node's own people only, by a consent that names the asking node and
 *       has not expired, never a copy, in pages. Asking: a peer is believed about its own people only,
 *       and about what was asked.
 *     - The scheduled push takes a record back when it may not stay at the peer.
 *
 *   One node H boots in this process in port block 30400. Its two genesis peers are the fake federations
 *   of test/helpers/fake-genesis-peer.ts.
 * @structure Setup · 1 the peering · 2 the catalogue · 3 answering a memory read · 4 asking ·
 *   5 the push · 6 the off switch · 7 the end of a peering
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-genesis-intake
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { bootNode, setupOperator, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { startFakeGenesisPeer, type FakeGenesisPeer } from './helpers/fake-genesis-peer.js';
import { assert, BASE as RUNNER_BASE, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { createGenesisSyncService } from '../src/services/genesis/sync.js';
import { deliveryProof } from '../src/services/signed-node-request.js';

const stamp = Date.now().toString(36);
const H_ID = `aimeat-genin-h-${stamp}`;
const THIRD = `aimeat-genin-third-${stamp}`;

let H!: NodeState;
let G!: FakeGenesisPeer;       // the approved federation
let K!: FakeGenesisPeer;       // a second approved federation
let pat!: RegisteredOwner;
const peerIds: Record<string, string> = {};

const post = (path: string, body: unknown, token = '') => H.json(path, { method: 'POST', headers: token ? auth(token) : {}, body: JSON.stringify(body) });

async function link(peer: FakeGenesisPeer): Promise<void> {
    const made = await post('/v1/federation/genesis-peer', { genesisNodeId: peer.nodeId, genesisUrl: peer.url, publicKey: peer.publicKey }, H.ownerToken);
    assert(made.status === 201, `peering ${peer.nodeId}: ${made.status} ${JSON.stringify(made.body)}`);
    peerIds[peer.nodeId] = made.body.data.peer.id;
    const ok = await H.json(`/v1/federation/genesis-peer/${peerIds[peer.nodeId]}/approve`, { method: 'PUT', headers: auth(H.ownerToken) });
    assert(ok.status === 200 && ok.body.data.peer.status === 'active', `approve: ${ok.status}`);
}
/** The peer's signed push of its own catalogue. */
async function push(peer: FakeGenesisPeer, entries: unknown, csms: unknown = []) {
    const payload = { source_node: peer.nodeId, entries, csms, catalogue_hash: 'h' };
    const signed = JSON.stringify(payload);
    return post('/v1/federation/genesis-catalogue-ingest', { ...payload, signature: await peer.sign(signed), ...await deliveryProof(peer.privateKey, signed, H_ID) });
}
async function genesisList(query = ''): Promise<any[]> {
    const r = await H.json(`/v1/federation/cross-catalogue?source=genesis${query}`);
    assert(r.status === 200, `the public catalogue answers: ${r.status} ${JSON.stringify(r.body.error)}`);
    return r.body.data.entries as any[];
}
const names = (entries: any[]) => entries.map(e => e.name ?? e.display_name).sort().join(',');
const rowsOf = async (peer: FakeGenesisPeer): Promise<string[]> =>
    (await H.storage.listMemory('__genesis__', { prefix: `genesis:${peer.nodeId}:` })).map(r => r.key.slice(`genesis:${peer.nodeId}:`.length)).sort();
async function sync() {
    const service = createGenesisSyncService(H.config, H.storage);
    assert(!!service, 'the sync service exists while cross-federation is on');
    return service!.syncNow();
}
async function peerReads(peer: FakeGenesisPeer, q: { gaii?: string; key?: string; prefix?: string }, offset = 0) {
    const qs = new URLSearchParams(q as Record<string, string>);
    if (offset) qs.set('offset', String(offset));
    return H.json(`/v1/federation/genesis-memory-read?${qs}`, { headers: await peer.memoryReadHeaders(H_ID, q) });
}
async function write(key: string, value: unknown, visibility = 'public'): Promise<void> {
    const r = await post('/v1/memory', { key, value, visibility }, pat.token);
    assert(r.status === 201 || r.status === 200, `write ${key}: ${r.status} ${JSON.stringify(r.body?.error)}`);
}
async function consent(pattern: string, recipient: string, expires?: string): Promise<void> {
    const r = await post('/v1/consent', { data_pattern: pattern, recipient, purpose: 'genesis intake e2e', scope: 'federation', ...(expires ? { expires } : {}) }, pat.token);
    assert(r.status === 201, `consent ${pattern}: ${r.status} ${JSON.stringify(r.body?.error)}`);
}

console.log('\n=== Genesis federation: what another federation\'s data becomes here ===\n');

try {
    console.log('Setup');
    await test('H boots with cross-federation on and two other federations answering on loopback', async () => {
        // Off at boot, so the scheduled round does not run beside the rounds this suite asks for.
        H = await bootNode(suitePort(30400, RUNNER_BASE), H_ID, { crossFederationEnabled: false });
        H.config.crossFederationEnabled = true;
        H.config.genesisMemoryCache = true;
        await setupOperator(H, `genh${stamp}`);
        pat = await registerOwner(H.baseUrl, `genpat${stamp}`);
        G = await startFakeGenesisPeer(`aimeat-genin-g-${stamp}`);
        K = await startFakeGenesisPeer(`aimeat-genin-k-${stamp}`);
        await link(G);
        await link(K);
    });

    // ── 1. The peering ──
    console.log('\nPhase 1 — the peering');

    await test('P1. REFUSED — a genesis peering under this node\'s own id is 400 and nothing is stored', async () => {
        const r = await post('/v1/federation/genesis-peer', { genesisNodeId: H_ID, genesisUrl: G.url, publicKey: G.publicKey }, H.ownerToken);
        assert(r.status === 400 && r.body.error?.code === 'SELF_NODE_ID', `own id: ${r.status} ${JSON.stringify(r.body)}`);
        const list = await H.json('/v1/federation/genesis-peers', { headers: auth(H.ownerToken) });
        assert(list.body.data.total === 2, `only G and K: ${JSON.stringify(list.body.data.peers.map((p: any) => p.genesisNodeId))}`);
    });

    // ── 2. The catalogue ──
    console.log('\nPhase 2 — the catalogue');

    await test('C1. KEPT — a pull lists the peer\'s own entries and those of its federation\'s members', async () => {
        G.catalogueEntries = [
            { id: 'own', type: 'action', name: 'Own', source_node: G.nodeId, source_type: 'local' },
            { id: `member-${stamp}:tide`, type: 'action', name: 'Member', source_node: `member-${stamp}`, source_type: 'federated' },
            { name: 'Bare', service_type: 'weather' },
        ];
        const r = await sync();
        assert(r.peersFailed === 0 && r.entriesStored === 3, `sync: ${JSON.stringify(r)}`);
        const list = await genesisList();
        assert(names(list) === 'Bare,Member,Own', `listed: ${names(list)}`);
        assert(list.every(e => e.source_genesis === G.nodeId && String(e.id).startsWith(`genesis:${G.nodeId}:`)), 'each names the federation it came from');
        assert(names(await genesisList('&service_type=weather')) === 'Bare', 'the filters still work');
    });

    await test('C2. FIXED — what the peer copied from a third federation or from this node is not stored', async () => {
        G.catalogueEntries = [
            { id: 'own', type: 'action', name: 'Own' },
            { id: `genesis:${THIRD}:x`, type: 'action', name: 'Copied', source_type: 'genesis', source_genesis: THIRD },
            { id: `${H_ID}:mine`, type: 'action', name: 'Ours', source_node: H_ID, source_type: 'federated' },
        ];
        await sync();
        assert((await rowsOf(G)).join(',') === 'own', `kept rows: ${(await rowsOf(G)).join(',')}`);
        assert(names(await genesisList()) === 'Own', `listed: ${names(await genesisList())}`);
    });

    await test('C3. FIXED — one malformed entry costs itself only: the round, the rest and the public list go on', async () => {
        G.catalogueEntries = [
            null as never, 'text' as never, { type: 'action' }, { id: { nested: true }, name: 'Bad id' }, { id: 'large', name: 'Large', description: 'x'.repeat(100_000) },
            { id: 'own', name: 'Own', pricing: 'free' }, { id: 'after', name: 'After', description: 7, location: 3, tags: 'none' },
        ];
        try {
            const r = await sync();
            assert(r.peersFailed === 0, `the round succeeds: ${JSON.stringify(r)}`);
            assert((await rowsOf(G)).join(',') === 'after,own', `kept rows: ${(await rowsOf(G)).join(',')}`);
            for (const q of ['', '&keyword=after', '&location=turku', '&service_type=data']) await genesisList(q);
            assert(names(await genesisList()) === 'After,Own', `listed: ${names(await genesisList())}`);
            G.catalogueEntries = { not: 'a list' } as never;
            const broken = await sync();
            assert(broken.peersFailed === 1 && (await rowsOf(G)).length === 2, `an answer that is no list fails that peer and deletes nothing: ${JSON.stringify(broken)}`);
        } finally { G.catalogueEntries = []; }
    });

    await test('C4. LIMITED — a push past the maximum per peer stores what fits and says how many were left out; what is here is renewed', async () => {
        const many = (from: number, n: number, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `k${from + i}`, type: 'action', name: `K${from + i}`, provider_gaii: `tool#ann@${K.nodeId}`, ...extra }));
        const plain = await push(K, many(1, 2));
        assert(plain.status === 200 && plain.body.data.stored === 2 && !('left_out' in plain.body.data), `KEPT, an ordinary push: ${plain.status} ${JSON.stringify(plain.body)}`);
        H.config.federationCatalogueMaxPerPeer = 3;
        try {
            const r = await push(K, [...many(3, 4), ...many(1, 1, { description: 'renewed' })]);
            assert(r.status === 200 && r.body.data.left_out === 3 && r.body.data.stored === 2, `at the limit: ${r.status} ${JSON.stringify(r.body)}`);
            const held = (await genesisList()).filter(e => e.source_genesis === K.nodeId);
            assert(names(held) === 'K1,K2,K3', `held: ${names(held)}`);
            assert(held.some(e => e.description === 'renewed'), 'an entry that is here is renewed at the limit');
        } finally { H.config.federationCatalogueMaxPerPeer = 5000; }
    });

    await test('C5. REFUSED — a push may name the peer\'s own entries only, and its lists are lists', async () => {
        const r = await push(K, [
            { id: 'posed', name: 'Posed', provider_gaii: `tool#ann@${THIRD}` }, { id: 'copy', name: 'Copy', source_node: THIRD },
            { id: 'tagged', name: 'Tagged', tags: [`federated:${THIRD}`] }, { id: 'k1', name: 'K1' },
        ]);
        assert(r.status === 200 && r.body.data.stored === 1 && r.body.data.left_out === 3, `push: ${r.status} ${JSON.stringify(r.body)}`);
        assert(!/Posed|Copy|Tagged/.test(names(await genesisList())), `listed: ${names(await genesisList())}`);
        // The rounds below pull K too, and a pull is the whole catalogue: K lists what it pushed.
        K.catalogueEntries = ['K1', 'K2', 'K3'].map(name => ({ id: name.toLowerCase(), type: 'action', name }));
        const bad = await push(K, 'everything');
        assert(bad.status === 400 && bad.body.error?.code === 'INVALID_INPUT', `no list: ${bad.status} ${JSON.stringify(bad.body)}`);
        assert(names((await genesisList()).filter(e => e.source_genesis === K.nodeId)) === 'K1,K2,K3', 'nothing changed');
    });

    // ── 3. Answering a memory read ──
    console.log('\nPhase 3 — a genesis peer reads memory here');

    await test('M1. KEPT — a consent for everyone, and one naming the asking node, open the record to it', async () => {
        await write('pub.note', { n: 1 });
        await consent('pub.*', '*');
        await write('forg.note', { n: 2 });
        await consent('forg.*', `node:${G.nodeId}`);
        for (const key of ['pub.note', 'forg.note']) {
            const r = await peerReads(G, { gaii: pat.ghii, key });
            assert(r.status === 200 && r.body.data.total === 1 && r.body.data.results[0].gaii === pat.ghii, `${key}: ${r.status} ${JSON.stringify(r.body)}`);
        }
        const all = await peerReads(G, { gaii: pat.ghii, prefix: 'pub.' });
        assert(all.body.data.total === 1 && !('truncated' in all.body.data), `a short answer is as before: ${JSON.stringify(all.body.data)}`);
    });

    await test('M2. FIXED — a consent that names another node, or whose time has passed, opens nothing', async () => {
        const other = await peerReads(K, { gaii: pat.ghii, key: 'forg.note' });
        assert(other.status === 200 && other.body.data.total === 0, `K reads what was opened to G: ${JSON.stringify(other.body.data)}`);
        assert((await peerReads(K, { gaii: pat.ghii, prefix: 'forg.' })).body.data.total === 0, 'nor through a prefix');
        await write('brief.note', { n: 3 });
        await consent('brief.*', '*', new Date(Date.now() + 2500).toISOString());
        assert((await peerReads(G, { gaii: pat.ghii, key: 'brief.note' })).body.data.total === 1, 'KEPT, while the time runs it is open');
        await sleep(2700);
        const late = await peerReads(G, { gaii: pat.ghii, key: 'brief.note' });
        assert(late.body.data.total === 0, `after its time it is closed: ${JSON.stringify(late.body.data)}`);
    });

    await test('M3. FIXED — a copy this node holds of another node\'s record is not answered, whichever way it is asked for', async () => {
        const now = new Date().toISOString();
        const row = (ownerGaii: string, key: string) => H.storage.setMemory({ key, ownerGaii, value: { copy: true }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
        await consent('*', '*');
        for (const key of [`replica:${THIRD}:pub.note`, `expiring:${THIRD}:pub.note`]) {
            await row(pat.ghii, key);
            const r = await peerReads(G, { gaii: pat.ghii, key });
            assert(r.status === 200 && r.body.data.total === 0, `${key}: ${JSON.stringify(r.body.data)}`);
        }
        const foreign = await peerReads(G, { gaii: '__genesis__', prefix: 'genesis:' });
        assert(foreign.body.data.total === 0, `the genesis copies: ${JSON.stringify(foreign.body.data)}`);
        assert((await peerReads(G, { gaii: pat.ghii, key: 'pub.note' })).body.data.total === 1, 'KEPT, the person\'s own record is answered');
    });

    await test('M4. LIMITED — a long answer comes in pages that say where the next one starts, and the pages hold everything once', async () => {
        const now = new Date().toISOString();
        for (let i = 0; i < 620; i++) {
            await H.storage.setMemory({ key: `many.${String(i).padStart(4, '0')}`, ownerGaii: pat.ghii, value: { i }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
        }
        const first = await peerReads(G, { gaii: pat.ghii, prefix: 'many.' });
        assert(first.status === 200 && first.body.data.total === 500 && first.body.data.truncated === true && first.body.data.next_offset === 500, `first page: ${first.status} ${JSON.stringify({ ...first.body.data, results: undefined })}`);
        const second = await peerReads(G, { gaii: pat.ghii, prefix: 'many.' }, 500);
        assert(second.body.data.total === 120 && !('truncated' in second.body.data), `second page: ${JSON.stringify({ ...second.body.data, results: undefined })}`);
        const keys = new Set([...first.body.data.results, ...second.body.data.results].map((r: any) => r.key));
        assert(keys.size === 620, `every record once: ${keys.size}`);
    });

    // ── 4. Asking a peer ──
    console.log('\nPhase 4 — a person here reads across');

    const ask = (body: Record<string, unknown>) => post('/v1/federation/genesis-memory-read', { target_scope: 'genesis', ...body }, pat.token);

    await test('Q1. KEPT — a peer\'s answer about its own person is what the reader gets, and the next read comes from the cache', async () => {
        G.memoryResults = [{ key: 'depth', gaii: `ann@${G.nodeId}`, value: { m: 12 }, visibility: 'public', version: 1, source_node: G.nodeId }];
        const r = await ask({ target_gaii: `ann@${G.nodeId}`, key: 'depth' });
        assert(r.status === 200 && r.body.data.total === 1 && r.body.data.results[0].value.m === 12 && r.body.data.results[0].source_genesis === G.nodeId, `read: ${r.status} ${JSON.stringify(r.body)}`);
        const again = await ask({ target_gaii: `ann@${G.nodeId}`, key: 'depth' });
        assert(again.body.data.from_cache === true && again.body.data.results[0].value.m === 12, `cache: ${JSON.stringify(again.body.data)}`);
    });

    await test('Q2. FIXED — a record of somebody else\'s, or one that was not asked for, is left out and never cached', async () => {
        G.memoryResults = [
            { key: 'posed', gaii: `carol@${K.nodeId}`, value: { fake: true }, visibility: 'public', version: 1 },
            { key: 'posed', gaii: pat.ghii, value: { fake: true }, visibility: 'public', version: 1 },
            { key: 'unasked', gaii: `ann@${G.nodeId}`, value: { fake: true }, visibility: 'public', version: 1 },
            null as never, { key: 5, gaii: 6 } as never,
        ];
        const r = await ask({ key: 'posed' });
        assert(r.status === 200 && r.body.data.total === 0, `answer: ${r.status} ${JSON.stringify(r.body)}`);
        assert(!(await rowsOf(G)).some(k => k.includes('posed') || k.includes('unasked')), `cached: ${(await rowsOf(G)).join(',')}`);
        const again = await ask({ target_gaii: `carol@${K.nodeId}`, key: 'posed' });
        assert(again.body.data.total === 0, `the second reader gets nothing of it: ${JSON.stringify(again.body.data)}`);
        G.memoryResults = [];
    });

    await test('Q3. FIXED — a cross-genesis read of this node\'s own person never takes a peer\'s word for it', async () => {
        G.memoryResults = [{ key: 'pub.note', gaii: pat.ghii, value: { n: 999 }, visibility: 'public', version: 9 }];
        const r = await ask({ target_gaii: pat.ghii, key: 'pub.note' });
        assert(!JSON.stringify(r.body.data.results).includes('999'), `answer: ${JSON.stringify(r.body.data)}`);
        G.memoryResults = [];
    });

    // ── 5. The scheduled push ──
    console.log('\nPhase 5 — the push of subscribed memory');

    const sentTo = (peer: FakeGenesisPeer, path: string) => peer.seen('POST', path).map(r => (r.body as any)?.key as string);

    await test('S1. FIXED — a subscribed prefix sends the consented record to the node its consent names, and to no other', async () => {
        for (const peer of [G, K]) {
            const put = await H.json(`/v1/federation/genesis-peer/${peerIds[peer.nodeId]}/subscriptions`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ prefixes: ['forg.'] }) });
            assert(put.status === 200, `subscription: ${put.status}`);
        }
        // The wide consent of phase 3 ends first, so the one naming G decides.
        const list = await H.json('/v1/consent', { headers: auth(pat.token) });
        for (const c of (list.body.data.consents as any[]).filter(x => x.data_pattern === '*')) {
            const del = await H.json(`/v1/consent/${c.id ?? c.consent_id}`, { method: 'DELETE', headers: auth(pat.token) });
            assert(del.status === 200, `revoke: ${del.status} ${JSON.stringify(del.body)}`);
        }
        await registerAgentRow();
        const r = await sync();
        assert(sentTo(G, '/v1/federation/replicate').includes('forg.shared'), `G has it: ${sentTo(G, '/v1/federation/replicate').join(',')}`);
        assert(!sentTo(K, '/v1/federation/replicate').includes('forg.shared'), 'K, which the consent does not name, does not');
        assert(r.memorySubscriptionsSent === 1, `sent: ${JSON.stringify(r)}`);
        assert(sentTo(G, '/v1/federation/retract').length === 0, 'nothing is taken back while it may stay');
    });

    await test('S2. FIXED — a record that may not stay at the peer is taken back at the next round, also when the subscription is gone', async () => {
        const agent = `genpush#${pat.ghii}`;
        const row = await H.storage.getMemory(agent, 'forg.shared');
        assert(!!row, 'the record is here');
        await H.storage.setMemory({ ...row!, visibility: 'private', updatedAt: new Date().toISOString() });
        const off = await H.json(`/v1/federation/genesis-peer/${peerIds[G.nodeId]}/subscriptions`, { method: 'PUT', headers: auth(H.ownerToken), body: JSON.stringify({ prefixes: [] }) });
        assert(off.status === 200, `subscription off: ${off.status}`);
        await sync();
        const taken = G.seen('POST', '/v1/federation/retract');
        assert(taken.length === 1 && (taken[0]!.body as any).key === 'forg.shared' && (taken[0]!.body as any).gaii === agent, `the retraction: ${JSON.stringify(taken.map(t => t.body))}`);
        assert(typeof (taken[0]!.body as any).signature === 'string', 'it is signed');
    });

    // ── 6. The off switch ──
    console.log('\nPhase 6 — cross-federation switched off while the node runs');

    await test('O1. FIXED — switched off, the ingest, both memory reads and a new peering are refused, the genesis entries are not listed, and a round asks nobody', async () => {
        const service = createGenesisSyncService(H.config, H.storage)!;
        assert((await genesisList()).length > 0, 'before it: entries are listed');
        const pulls = G.count('GET', '/v1/federation/cross-catalogue');
        H.config.crossFederationEnabled = false;
        try {
            const answers = {
                ingest: await push(K, [{ id: 'k9', name: 'K9' }]),
                answering: await peerReads(G, { gaii: pat.ghii, key: 'pub.note' }),
                asking: await ask({ key: 'depth' }),
                peering: await post('/v1/federation/genesis-peer', { genesisNodeId: THIRD, genesisUrl: G.url, publicKey: G.publicKey }, H.ownerToken),
            };
            for (const [what, r] of Object.entries(answers)) assert(r.status === 403 && r.body.error?.code === 'CROSS_FEDERATION_OFF', `${what}: ${r.status} ${JSON.stringify(r.body.error)}`);
            assert((await genesisList()).length === 0, 'no genesis entry is listed');
            const whole = await H.json('/v1/federation/cross-catalogue');
            assert(whole.status === 200 && whole.body.data.genesis_peers.length === 0, `KEPT, the catalogue itself answers: ${whole.status}`);
            await service.syncNow();
            assert(G.count('GET', '/v1/federation/cross-catalogue') === pulls, 'the running scheduler asks nobody');
            const seen = await H.json('/v1/federation/genesis-peers', { headers: auth(H.ownerToken) });
            assert(seen.status === 200 && seen.body.data.total === 2, `KEPT, the operator still sees and manages the peerings: ${seen.status}`);
        } finally { H.config.crossFederationEnabled = true; }
        assert(!(await rowsOf(K)).includes('k9'), 'the refused push stored nothing');
        assert((await genesisList()).length > 0, 'switched on again, the entries are listed');
    });

    // ── 7. The end of a peering ──
    console.log('\nPhase 7 — the end of a peering');

    await test('E1. FIXED — a suspended peer\'s entries are not listed, and approving it brings them back', async () => {
        const at = `/v1/federation/genesis-peer/${peerIds[K.nodeId]}`;
        assert((await H.json(`${at}/suspend`, { method: 'PUT', headers: auth(H.ownerToken) })).status === 200, 'suspend');
        assert(!(await genesisList()).some(e => e.source_genesis === K.nodeId), `listed: ${names(await genesisList())}`);
        assert((await H.json(`${at}/approve`, { method: 'PUT', headers: auth(H.ownerToken) })).status === 200, 'approve');
        assert((await genesisList()).some(e => e.source_genesis === K.nodeId), 'KEPT, they are listed again');
    });

    await test('E2. FIXED — a removed peering takes its entries, its cached answers and its subscription, and the other peer keeps its own', async () => {
        const kept = await rowsOf(K);
        assert((await rowsOf(G)).includes('subscriptions') && kept.length > 0, `before: ${(await rowsOf(G)).join(',')}`);
        const del = await H.json(`/v1/federation/genesis-peer/${peerIds[G.nodeId]}`, { method: 'DELETE', headers: auth(H.ownerToken) });
        assert(del.status === 200, `remove: ${del.status}`);
        assert((await rowsOf(G)).length === 0, `left behind: ${(await rowsOf(G)).join(',')}`);
        assert((await rowsOf(K)).join(',') === kept.join(','), 'K keeps its rows');
        await link(G);
        const subs = await H.json(`/v1/federation/genesis-peer/${peerIds[G.nodeId]}/subscriptions`, { headers: auth(H.ownerToken) });
        assert(subs.status === 200 && subs.body.data.subscribed_prefixes.length === 0, `a new peering under the name starts empty: ${JSON.stringify(subs.body.data)}`);
    });
} finally {
    if (G) await G.close();
    if (K) await K.close();
    if (H) await new Promise<void>(r => { H.server.close(() => r()); H.server.closeAllConnections(); });
}

/** An agent of pat's with one public record under the subscribed prefix; the push reads agents' records. */
async function registerAgentRow(): Promise<void> {
    const now = new Date().toISOString();
    const gaii = `genpush#${pat.ghii}`;
    await H.storage.createAgent({
        name: 'genpush', owner: pat.name, gaii, publicKey: '', displayName: 'Push', capabilities: [], createdAt: now, lastSeen: now, trustScore: 50, morselBalance: 0,
    });
    await H.storage.setMemory({ key: 'forg.shared', ownerGaii: gaii, value: { shared: true }, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now });
    await H.storage.createConsent({
        id: `genin-${stamp}`, ownerGaii: gaii, recipient: `node:${G.nodeId}`, dataPattern: 'forg.*', purpose: 'push', scope: 'federation',
        expires: null, status: 'active', grantedAt: now, revokedAt: null,
    });
}

finish();
