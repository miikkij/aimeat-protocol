/**
 * @file test/e2e-federation-publication-holders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publisher takes from the holders of its credentials, and what reaches a follower
 *   (security review portion 47): two nodes of this suite, V with the publisher alice and A with the
 *   followers bob and carol, and a reseller with a key and no node.
 *
 *   WHAT IT PROVES. A stream longer than one document arrives whole (holder-ops.ts); a holder that signed
 *   with its ML-DSA-65 key once is refused without it, and one that never had it reads on (F-251d3ea7b0
 *   group); a caller without a credential learns nothing of which publications exist (F-295a9457fd); a
 *   holder revokes what it narrowed over MCP, after which that credential reads nothing and its address
 *   gets no notice while the follower's own go on (F-02069a4701, F-84c0ee0758); a notice counts once, in
 *   time, and only from its publisher, with one answer for the rest (F-b6cb91b262, F-9bbe8bbb96,
 *   F-a836901aa6); an erased follower's notices stop at the publisher, and an erased publisher's followers
 *   keep their copy, marked as ended.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-federation-publication-holders
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair } from '../src/auth/keypair.js';
import { signRequestWithKey } from '../src/services/signed-node-request.js';
import { publicationRequestFields } from '../src/services/federation/publications/holder-ops.js';
import { holderIdOf, NOTICE_KIND } from '../src/services/federation/publications/documents.js';
import { nodeKeys } from '../src/services/federation/publications/publisher.js';
import { readFollowers } from '../src/services/federation/publications/store.js';
import { retryErasureNotices } from '../src/services/federation/publications/erased.js';
import { signDocument } from '../src/services/federation/network/documents.js';
import { bootNode, setupOperator, auth, sleep, type NodeState } from './helpers/federation-two-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE as RUNNER_BASE, test, assert, expectRefusal, finish } from './helpers/harness.js';

type Answer = { status: number; body: any };

const stamp = Date.now().toString(36);
const V_ID = `aimeat-pubhouse-${stamp}`;
const A_ID = `aimeat-pubreader-${stamp}`;
const LONG = 30;

let V!: NodeState;
let A!: NodeState;
let alice!: RegisteredOwner;
let bob!: RegisteredOwner;
let carol!: RegisteredOwner;
let aliceMcp!: McpSession;
let bobMcp!: McpSession;
let reseller!: { publicKey: string; privateKey: string };
let credentialA: any[] = [];
let credentialR: any[] = [];
const servers: Server[] = [];
/** The notices the reseller's own address received. */
const received: any[] = [];

const routeOf = (id: string, path: string) => `/v1/federation/publications/${encodeURIComponent(alice.name)}/${id}/${path}`;
const send = async (url: string, headers: Record<string, string>, body: unknown): Promise<Answer> => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
};
/** A request as a holder sends it, with the Ed25519 signature only: what an older version sends. */
async function ask(as: { privateKey: string }, holder: string, credential: any[], path: string, body: Record<string, unknown>, id = 'manual'): Promise<Answer> {
    const full = { credential, ...body };
    const route = routeOf(id, path);
    return send(`${V.baseUrl}${route}`, await signRequestWithKey(as.privateKey, holder, V_ID, publicationRequestFields('POST', route, full)), full);
}
const asReseller = (path: string, body: Record<string, unknown>) => ask(reseller, holderIdOf({ key: reseller.publicKey }, true), credentialR, path, body);
const copyOf = async (who: RegisteredOwner, id = 'manual'): Promise<any> =>
    (await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/${id}`, { headers: auth(who.token) })).body?.data?.following;
const post = (title: string, text = '', id = 'manual') => V.json(`/v1/publications/${id}/changes`, { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ title, ...(text ? { text } : {}) }) });
async function until(what: string, ready: () => Promise<boolean> | boolean): Promise<void> {
    for (let i = 0; i < 60; i++) { if (await ready()) return; await sleep(100); }
    throw new Error(`${what}: not within 6 seconds`);
}
async function notice(over: Record<string, unknown> = {}, by: NodeState = V): Promise<Answer> {
    const doc = { kind: NOTICE_KIND, publisher: V_ID, owner: alice.name, publication: 'manual', at: new Date().toISOString(), ...over };
    return { ...await send(`${A.baseUrl}/v1/federation/publication-notice`, {}, { notice: await signDocument(by.storage, doc) }) };
}
let once: any = null;

console.log('\n=== The holders of a publication\'s credentials ===\n');

try {
    await test('V and A boot; alice publishes a manual with a stream longer than one document, and gives A a credential', async () => {
        V = await bootNode(suitePort(32400, RUNNER_BASE), V_ID, {});
        servers.push(V.server);
        A = await bootNode(suitePort(32500, RUNNER_BASE), A_ID, {});
        servers.push(A.server);
        await setupOperator(V, `phvop${stamp}`);
        await setupOperator(A, `phaop${stamp}`);
        alice = await registerOwner(V.baseUrl, `phalice${stamp}`);
        bob = await registerOwner(A.baseUrl, `phbob${stamp}`);
        carol = await registerOwner(A.baseUrl, `phcarol${stamp}`);
        aliceMcp = await openSession(V.baseUrl, (await makeAgent(V.baseUrl, alice, ['memory:read', 'memory:write'], `phwriter${stamp}`.slice(0, 30))).token, 'publisher');
        bobMcp = await openSession(A.baseUrl, (await makeAgent(A.baseUrl, bob, ['memory:read', 'social:write'], `phreader${stamp}`.slice(0, 30))).token, 'follower');
        const made = await callTool(aliceMcp, 'aimeat_publication', { action: 'create', id: 'manual', title: 'Pump manual', narrowing: true });
        assert(!made.isError, `create: ${made.text}`);
        for (let i = 1; i <= LONG; i++) {
            const r = await post(`Section ${i}`, `${i} `.padEnd(3000, 'x'));
            assert(r.status === 201, `change ${i}: ${r.status} ${JSON.stringify(r.body)}`);
        }
        const keys = (await nodeKeys(A.storage))!;
        const given = await callTool(aliceMcp, 'aimeat_publication', { action: 'issue', id: 'manual', holder_key: keys.publicKey, holder_pq_key: keys.pqPublicKey, holder_node: A_ID, label: 'Partner A', may_narrow: true, days: 30 });
        assert(!given.isError && Array.isArray(given.data?.credential), `issue: ${given.text.slice(0, 300)}`);
        credentialA = given.data.credential;
    });

    await test('bob\'s agent follows it on MCP, and every change of the long stream is in his copy', async () => {
        const f = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'follow', publisher_url: V.baseUrl, publication: 'manual', credential: credentialA });
        assert(!f.isError, `follow: ${f.text.slice(0, 300)}`);
        const copy = await copyOf(bob);
        const seqs = (copy.entries as any[]).map(e => e.seq);
        assert(copy.head === LONG && seqs.length === LONG && seqs.every((s, i) => s === i + 1), `all ${LONG} arrived: head ${copy.head}, ${seqs.length} kept`);
        assert((copy.entries as any[])[LONG - 1].text.startsWith(`${LONG} x`), 'with their text');
        assert(!copy.truncated, 'and the copy is not marked as cut');
    });

    await test('A node that signed with its ML-DSA-65 key is refused without it; its own requests and an agent with no such key read on', async () => {
        const weak = await ask(A.nodeKey, A_ID, credentialA, 'query', { what: 'known' });
        expectRefusal(weak, 401, 'PQ_SIGNATURE_REQUIRED');
        const own = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'known', publisher: V_ID, publication: 'manual' });
        assert(!own.isError && Array.isArray(own.data?.known), `designed use: bob's agent asks: ${own.text}`);
        const k = await generateKeyPair();
        const given = await V.json('/v1/publications/manual/credentials', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ holder_key: k.publicKey, label: 'Agent K' }) });
        for (let i = 0; i < 2; i++) {
            const r = await ask(k, holderIdOf({ key: k.publicKey }), given.body.data.credential, 'query', { what: 'changes', since: LONG - 1 });
            assert(r.status === 200 && JSON.parse(r.body.data.changes.text).entries.length === 1, `designed use: K reads with Ed25519 alone: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
        }
    });

    await test('A caller without a credential gets one answer for a publication that is there and one that is not', async () => {
        const x = await generateKeyPair();
        const forged = [{ ...credentialA[0], signature: Buffer.alloc(64, 7).toString('base64') }];
        const there = await ask(x, holderIdOf({ key: x.publicKey }), forged, 'query', { what: 'known' }, 'manual');
        const none = await ask(x, holderIdOf({ key: x.publicKey }), forged, 'query', { what: 'known' }, 'no-such-thing');
        expectRefusal(there, 401, 'INVALID_CREDENTIAL');
        assert(there.status === none.status && there.body.error.code === none.body.error.code && there.body.error.message === none.body.error.message,
            `the same answer: ${JSON.stringify(there.body.error)} and ${JSON.stringify(none.body.error)}`);
    });

    await test('bob\'s agent passes a narrower credential to a reseller and revokes it: it reads nothing and gets no notice, and bob\'s own notices go on', async () => {
        const listener = http.createServer((req, res) => {
            let raw = '';
            req.on('data', c => { raw += c; });
            req.on('end', () => { received.push(JSON.parse(raw)); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
        });
        await new Promise<void>(done => listener.listen(0, '127.0.0.1', done));
        servers.push(listener);
        reseller = await generateKeyPair();
        const n = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'narrow', publisher: V_ID, publication: 'manual', holder_key: reseller.publicKey, label: 'Reseller R', days: 10 });
        assert(!n.isError && n.data?.credential?.length === 2, `narrow: ${n.text.slice(0, 300)}`);
        credentialR = n.data.credential;
        assert((await asReseller('query', { what: 'known' })).status === 200, 'designed use: the reseller reads');
        assert((await asReseller('notify', { url: `http://127.0.0.1:${(listener.address() as AddressInfo).port}/notice` })).status === 200, 'and asks for notices');
        assert((await post('Before the revocation')).status === 201, 'change');
        await until('the reseller\'s notice', () => received.length === 1);
        await until('bob\'s copy', async () => (await copyOf(bob)).head === LONG + 1);

        // Another person of bob's node does not end what bob passed on.
        const carolMcp = await openSession(A.baseUrl, (await makeAgent(A.baseUrl, carol, ['memory:read', 'social:write'], `phother${stamp}`.slice(0, 30))).token, 'another person');
        const no = await callTool(carolMcp, 'aimeat_publication_follow', { action: 'revoke', publisher: V_ID, publication: 'manual', narrowed: credentialR[1] });
        assert(no.isError, `carol's agent revokes bob's: ${no.text.slice(0, 300)}`);
        assert((await asReseller('query', { what: 'known' })).status === 200, 'the reseller reads on after it');

        const rv = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'revoke', publisher: V_ID, publication: 'manual', narrowed: credentialR[1] });
        assert(!rv.isError, `revoke: ${rv.text}`);
        expectRefusal(await asReseller('query', { what: 'known' }), 403, 'CREDENTIAL_REVOKED');
        expectRefusal(await asReseller('notify', { url: null }), 403, 'CREDENTIAL_REVOKED');
        assert((await post('After the revocation')).status === 201, 'change');
        await until('bob\'s copy', async () => (await copyOf(bob)).head === LONG + 2);
        await sleep(500);
        assert(received.length === 1, `the reseller's address got no notice after it: ${received.length}`);
    });

    await test('A notice counts once and in time; one its publisher did not sign and one for a publication nobody follows get the same answer', async () => {
        const doc = { kind: NOTICE_KIND, publisher: V_ID, owner: alice.name, publication: 'manual', at: new Date().toISOString() };
        once = await signDocument(V.storage, doc);
        const first = await send(`${A.baseUrl}/v1/federation/publication-notice`, {}, { notice: once });
        assert(first.status === 200 && first.body.data.pulled === 1, `designed use: ${first.status} ${JSON.stringify(first.body)}`);
        expectRefusal(await send(`${A.baseUrl}/v1/federation/publication-notice`, {}, { notice: once }), 401, 'REPLAYED');
        expectRefusal(await notice({ at: new Date(Date.now() - 600_000).toISOString() }), 400, 'STALE_TIMESTAMP');
        const forged = await notice({}, A);
        const nobody = await notice({ publication: 'no-such-thing' });
        expectRefusal(forged, 404, 'NOT_FOLLOWING');
        expectRefusal(nobody, 404, 'NOT_FOLLOWING');
        assert(forged.body.error.message === nobody.body.error.message, 'word for word');
        expectRefusal(await notice({ gone: true, erased_at: new Date().toISOString() }, A), 404, 'NOT_FOLLOWING');
        assert(!(await copyOf(bob)).ended_at, 'a forged end changes nothing in bob\'s follow');
    });

    await test('An erased follower: the publisher stops its notices', async () => {
        assert((await V.json('/v1/publications', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ id: 'prices', title: 'Price list' }) })).status === 201, 'the second publication');
        const c = await V.json('/v1/publications/prices/credentials', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ holder_key: A.nodeKey.publicKey, holder_node: A_ID }) });
        const f = await A.json('/v1/publications/following', { method: 'POST', headers: auth(carol.token), body: JSON.stringify({ publisher_url: V.baseUrl, publication: 'prices', credential: c.body.data.credential }) });
        assert(f.status === 201, `carol follows: ${f.status} ${JSON.stringify(f.body)}`);
        const addresses = async () => Object.keys((await readFollowers(V.storage, alice.name, 'prices')).notify).length;
        assert(await addresses() === 1, 'V has her address');
        const del = await A.json(`/v1/owners/${carol.name}`, { method: 'DELETE', headers: auth(carol.token) });
        assert(del.status === 200, `carol's erasure: ${del.status} ${JSON.stringify(del.body)}`);
        await retryErasureNotices({ storage: A.storage, config: A.config });
        await until('V drops the address', async () => await addresses() === 0);
        assert((await copyOf(bob)).head === LONG + 2, 'bob\'s own follow is as it was');
    });

    await test('An erased publisher: bob\'s follow is marked as ended, his copy stays, and he can stop following', async () => {
        const del = await V.json(`/v1/owners/${alice.name}`, { method: 'DELETE', headers: auth(alice.token) });
        assert(del.status === 200, `alice's erasure: ${del.status} ${JSON.stringify(del.body)}`);
        await retryErasureNotices({ storage: V.storage, config: V.config });
        await until('the follow is ended', async () => typeof (await copyOf(bob)).ended_at === 'string');
        assert(((await copyOf(bob)).entries as any[]).length === LONG + 2, 'the copy stays whole');
        expectRefusal(await A.json(`/v1/publications/following/${encodeURIComponent(V_ID)}/manual/pull`, { method: 'POST', headers: auth(bob.token) }), 409, 'PUBLICATION_ENDED');
        const listed = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'list' });
        assert(typeof (listed.data?.following as any[])?.[0]?.ended_at === 'string', `his agent reads that it ended: ${listed.text.slice(0, 300)}`);
        const un = await callTool(bobMcp, 'aimeat_publication_follow', { action: 'unfollow', publisher: V_ID, publication: 'manual' });
        assert(!un.isError && !(await copyOf(bob)), `and stops following: ${un.text}`);
    });
} finally {
    for (const s of servers) s.close();
}

finish();
