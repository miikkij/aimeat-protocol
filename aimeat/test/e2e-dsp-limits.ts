/**
 * @file e2e-dsp-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for what a data space participant cannot do to an owner or to the other participants
 *   (security review portion 48). The participants prove a did:web of their own: this process serves
 *   their DID documents, takes the callbacks, and answers 500 to a callback under /fail. One more
 *   participant has a static token.
 *     Tokens. One self-issued token opens one request; the same token again, a token past this server's
 *       own maximum lifetime and a malformed DID or kid are 401, and the next good token works.
 *     Transfer. Before the FINALIZED event a transfer is refused; after it the same request reads the
 *       rows, and a priced agreement has exactly one sale.
 *     The owner's list. A request whose agreement message did not reach the participant waits on the
 *       list, whether the owner approved it or the package agrees on its own.
 *     Ending. A second decline changes nothing, and of two declines at once one ends the agreement.
 *     A stopped participant. No agreement and no new request; the request still waits, REST and MCP say
 *       why, and the approval goes through when the owner resumes the access.
 *     The room. The ids of one host share one participant's places; a participant of another method and
 *       an id the owner approved still get in.
 *     The issuers setting. A value the server cannot read is not saved, and what was in force stays.
 *     Revocation. With the operator's setting on, a member its issuer revoked is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=dsp-limits
 * @version-history
 *   v1.1.0 — 2026-12-24 — The revocation test (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 48).
 */
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, test } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
interface Answer { status: number; body: Body; text: string }
async function call(path: string, opts: { token?: string; body?: unknown; method?: string } = {}): Promise<Answer> {
    const method = opts.method ?? (opts.body === undefined ? 'GET' : 'POST');
    const res = await fetch(path.startsWith('http') ? path : BASE + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* a non-JSON body stays raw */ }
    return { status: res.status, body, text };
}
const show = (r: { status: number; text: string }) => `${r.status} ${r.text.slice(0, 400)}`;
const stamp = Date.now() % 10_000_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── This process: the participants' DID documents, and their callbacks (500 under /fail) ──
interface Received { path: string; body: Body }
const received: Received[] = [];
const didDocs = new Map<string, unknown>();
let cb: Server | null = null;
let cbBase = '';
async function startServer(): Promise<void> {
    cb = createServer((req, res) => {
        const path = req.url ?? '';
        if (req.method === 'GET') {
            const doc = didDocs.get(path);
            res.writeHead(doc ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(doc ?? {}));
            return;
        }
        let raw = '';
        req.on('data', c => { raw += c; });
        req.on('end', () => {
            let body: Body = {};
            try { body = JSON.parse(raw || '{}') as Body; } catch { /* kept empty */ }
            received.push({ path, body });
            res.writeHead(path.startsWith('/fail') ? 500 : 200, { 'Content-Type': 'application/json' }).end('{}');
        });
    });
    await new Promise<void>(r => cb!.listen(0, '127.0.0.1', () => r()));
    const addr = cb.address();
    cbBase = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}
async function waitFor(pred: (r: Received) => boolean, what: string, ms = 15_000): Promise<Received> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const hit = received.find(pred);
        if (hit) return hit;
        await sleep(100);
    }
    throw new Error(`no callback ${what} within ${ms} ms`);
}

// ── Participants: each asks for a token per request, as a connector does ──
interface Who { id: string; token: () => Promise<string> }
let nodeDid = '';
type Signer = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
interface DidWho extends Who { key: Signer; sign: (claims?: Record<string, unknown>, header?: Record<string, unknown>) => Promise<string> }
/** A participant of this process's host: its document is served, and it signs its own tokens. */
async function didParticipant(name: string): Promise<DidWho> {
    const id = `did:web:${encodeURIComponent(new URL(cbBase).host)}:${name}`;
    const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
    const vm = { id: `${id}#key-1`, type: 'JsonWebKey2020', controller: id, publicKeyJwk: await exportJWK(publicKey) };
    didDocs.set(`/${name}/did.json`, { '@context': ['https://www.w3.org/ns/did/v1'], id, verificationMethod: [vm], capabilityInvocation: [vm.id], assertionMethod: [vm.id] });
    const now = () => Math.floor(Date.now() / 1000);
    const sign = (claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}) =>
        new SignJWT({ iss: id, sub: id, aud: nodeDid, jti: randomUUID(), iat: now(), exp: now() + 300, ...claims })
            .setProtectedHeader({ alg: 'EdDSA', kid: vm.id, ...header } as { alg: string }).sign(privateKey);
    return { id, key: privateKey, sign, token: () => sign() };
}

const CTX = ['https://w3id.org/dspace/2025/1/context.jsonld'];
const DSP = '/dsp/2025-1';
const dsp = async (path: string, who: Who, body?: unknown) => call(`${DSP}${path}`, { token: await who.token(), ...(body !== undefined ? { body } : {}) });
const catalogBody = { '@context': CTX, '@type': 'CatalogRequestMessage', filter: [] };
const catalogOf = (who: Who) => dsp('/catalog/request', who, catalogBody);
const catalogWith = (token: string) => call(`${DSP}/catalog/request`, { token, body: catalogBody });

let OP = { name: '', token: '' }, A = { name: '', token: '' }, B = { name: '', token: '' };
let mcp: McpSession;
const FREE = `limfree${stamp}`, PAID = `limpaid${stamp}`, SOLD = `limsold${stamp}`, ROOM = `limroom${stamp}`;
const setConfig = (changes: Array<{ path: string; value: unknown }>) => call('/v1/admin/config', { token: OP.token, method: 'PUT', body: { changes } });
const publish = (token: string, name: string, visibility: string) => call('/v1/datapackages', {
    token, body: { name, changes: 'first', visibility, title: `Package ${name}`, resources: [{ name: 'items', rows: [{ id: 1, label: 'one' }, { id: 2, label: 'two' }] }] },
});
const sell = (name: string) => call(`/v1/datapackages/${A.name}/${name}/exchange`, { token: A.token, method: 'PUT', body: {
    model: 'per_month', prices_money: [{ amount: 5_000_000, currency: 'EUR' }], usage_terms: { derivatives: true, resale: false, attribution: true },
} });
const autoAgree = (name: string, on: boolean) => call('/v1/dataspace/settings', { token: A.token, method: 'PUT', body: { package: name, auto_agree: on } });
const datasetId = (owner: string, name: string) => `urn:aimeat:dataset:${owner}:${name}`;

async function offerOf(who: Who, id: string, kind: 'open' | 'exchange'): Promise<string> {
    const r = await catalogOf(who);
    assert(r.status === 200, `catalog: ${show(r)}`);
    const ds = (r.body.dataset ?? []).find((d: Body) => d['@id'] === id);
    const offer = ds?.hasPolicy?.find((o: Body) => String(o['@id']).includes(`:${kind}`));
    assert(typeof offer?.['@id'] === 'string', `a ${kind} offer of ${id}: ${show(r)}`);
    return offer['@id'];
}
const request = (who: Who, offerId: string, target: string, consumerPid: string, cbPath = '/cb') => dsp('/negotiations/request', who, {
    '@context': CTX, '@type': 'ContractRequestMessage', consumerPid, callbackAddress: `${cbBase}${cbPath}`,
    offer: { '@type': 'Offer', '@id': offerId, target, permission: [{ action: 'use', constraint: [] }] },
});
const verify = (who: Who, pid: string, consumerPid: string) => dsp(`/negotiations/${encodeURIComponent(pid)}/agreement/verification`, who, {
    '@context': CTX, '@type': 'ContractAgreementVerificationMessage', providerPid: pid, consumerPid,
});
const transfer = (who: Who, agreementId: string, consumerPid: string) => dsp('/transfers/request', who, {
    '@context': CTX, '@type': 'TransferRequestMessage', consumerPid, agreementId, format: 'HttpData-PULL', callbackAddress: `${cbBase}/cb`,
});
const agreementMessage = async (consumerPid: string): Promise<string> =>
    (await waitFor(m => m.path === `/cb/negotiations/${consumerPid}/agreement`, `agreement ${consumerPid}`)).body.agreement['@id'];
const finalEvent = (consumerPid: string) => waitFor(m => m.path === `/cb/negotiations/${consumerPid}/events` && m.body.eventType === 'FINALIZED', `FINALIZED ${consumerPid}`);
/** Read the rows through a started transfer's data address. */
async function rowsOf(consumerPid: string): Promise<Answer> {
    const da = (await waitFor(m => m.path === `/cb/transfers/${consumerPid}/start`, `start ${consumerPid}`)).body.dataAddress;
    return call(`${da.endpoint}/items`, { token: da.endpointProperties.find((p: Body) => p.name === 'authorization').value });
}

const pidPath = (pid: string) => `/v1/dataspace/negotiations/${encodeURIComponent(pid)}`;
const approve = (pid: string) => call(`${pidPath(pid)}/approve`, { token: A.token, body: {} });
const decline = (pid: string, reason: string) => call(`${pidPath(pid)}/decline`, { token: A.token, body: { reason } });
async function negotiation(pid: string): Promise<Body> {
    const r = await call(pidPath(pid), { token: A.token });
    assert(r.status === 200, `the negotiation: ${show(r)}`);
    return r.body.data.negotiation;
}
async function waitingPids(): Promise<string[]> {
    const r = await call('/v1/dataspace/negotiations?waiting=true', { token: A.token });
    assert(r.status === 200, `the waiting list: ${show(r)}`);
    return r.body.data.negotiations.map((n: Body) => n.provider_pid);
}
/** Wait until the owner's list shows the request: the step after a request runs after its answer. */
async function untilWaiting(pid: string): Promise<void> {
    for (let i = 0; i < 100; i++) { if ((await waitingPids()).includes(pid)) return; await sleep(100); }
    throw new Error(`the request is not on the owner's waiting list: ${JSON.stringify(await negotiation(pid)).slice(0, 400)}`);
}
/** The operator's platform-fee records of one agreement: one per booked sale. */
async function salesOf(pid: string): Promise<number> {
    const r = await call('/v1/memory?prefix=commerce.platform-fee.&limit=200', { token: OP.token });
    assert(r.status === 200, `fee records: ${show(r)}`);
    const code = `inv_${pid.replace(':dsp:cn:', ':dsp:agreement:')}_`;
    return ((r.body.data?.memories ?? r.body.data?.items ?? []) as Body[]).filter(m => String(m.value?.trackingCode ?? '').startsWith(code)).length;
}

async function run(): Promise<void> {
    await startServer();
    console.log('\n=== AIMEAT Dataspace Protocol: tokens, finality, fair room ===\n');
    let X!: DidWho, Y!: DidWho;
    const S: Who = { id: 'did:web:limits-static.example', token: async () => `tok-ls-${stamp}` };

    await test('Setup: an operator, owners A and B with packages, an agent of A, and participants with a DID and with a static token', async () => {
        const op = await setupOperator(BASE, ADMIN_PW, `limop${stamp}`); OP = { name: op.name, token: op.token };
        const a = await registerOwner(BASE, `lima${stamp}`); A = { name: a.name, token: a.token };
        const b = await registerOwner(BASE, `limb${stamp}`); B = { name: b.name, token: b.token };
        const r = await setConfig([
            { path: 'dataspace.enabled', value: true }, { path: 'dataspace.auth', value: 'dcp,static' },
            { path: 'dataspace.static_tokens', value: `${S.id}=${await S.token()}` }, { path: 'dataspace.callback_origins', value: cbBase },
            { path: 'commerce.fee_percent', value: 10 }, { path: 'commerce.operator_fee_account', value: OP.name },
        ]);
        assert(r.status === 200 && !(r.body.data?.errors ?? []).length, `config: ${show(r)}`);
        nodeDid = (await call('/v1/admin/dataspace', { token: OP.token })).body.data.participant_id;
        assert(nodeDid.startsWith('did:web:'), `the node's participant id: ${nodeDid}`);
        X = await didParticipant(`x${stamp}`); Y = await didParticipant(`y${stamp}`);
        for (const [t, n, v] of [[A.token, FREE, 'public'], [A.token, PAID, 'private'], [A.token, SOLD, 'private'], [B.token, ROOM, 'public']] as const) {
            const p = await publish(t, n, v);
            assert(p.status === 201, `publish ${n}: ${show(p)}`);
        }
        for (const n of [PAID, SOLD]) { const s = await sell(n); assert(s.status === 200, `list ${n} on EXCHANGE: ${show(s)}`); }
        assert((await autoAgree(FREE, true)).status === 200, 'the free package agrees on its own');
        mcp = await openSession(BASE, (await makeAgent(BASE, A, ['party:manage'])).token, 'dsp-limits-mcp');
    });

    // ── Tokens ──
    await test('One self-issued token opens one request: it reads the catalogue, and the same token again is 401', async () => {
        const token = await X.token();
        const first = await catalogWith(token);
        assert(first.status === 200 && (first.body.dataset ?? []).some((d: Body) => d['@id'] === datasetId(A.name, FREE)), `the first use: ${show(first)}`);
        const again = await catalogWith(token);
        assert(again.status === 401 && again.text.includes('used before'), `the same token again: ${show(again)}`);
        assert((await catalogOf(X)).status === 200, 'a new token of the same participant works');
    });

    await test('The same token sent ten times at once is taken once', async () => {
        const token = await X.token();
        const all = await Promise.all(Array.from({ length: 10 }, () => catalogWith(token)));
        const taken = all.filter(r => r.status === 200).length;
        assert(taken === 1 && all.filter(r => r.status === 401).length === 9, `taken ${taken} times: ${all.map(r => r.status).join(' ')}`);
    });

    await test('A token valid for 30 days is taken for one hour after its iat only', async () => {
        const now = Math.floor(Date.now() / 1000);
        const fresh = await catalogWith(await X.sign({ iat: now - 60, exp: now + 30 * 86_400 }));
        assert(fresh.status === 200, `a fresh token with a long exp: ${show(fresh)}`);
        const old = await catalogWith(await X.sign({ iat: now - 2 * 3600, exp: now + 30 * 86_400 }));
        assert(old.status === 401 && old.text.includes('one hour'), `two hours after its iat: ${show(old)}`);
    });

    await test('A malformed DID, a DID with no document and a kid that is no text are 401, never a server error', async () => {
        for (const [what, token] of [
            ['a percent sign with no digits', await X.sign({ iss: 'did:web:bad%zz.example', sub: 'did:web:bad%zz.example' })],
            ['no host', await X.sign({ iss: 'did:web:', sub: 'did:web:' })],
            ['another DID method', await X.sign({ iss: 'did:key:z6Mk', sub: 'did:key:z6Mk' })],
            ['no document', await X.sign({ iss: `${X.id}-none`, sub: `${X.id}-none` })],
            ['a kid that is a number', await X.sign({}, { kid: 7 })],
        ] as const) {
            const r = await catalogWith(token);
            assert(r.status === 401 && r.body['@type'] === 'CatalogError', `${what}: ${show(r)}`);
        }
    });

    // ── A transfer needs a finalised agreement ──
    await test('A priced agreement: a transfer before the FINALIZED event is refused, and after it the same request reads the rows with one sale booked', async () => {
        const consumer = `urn:uuid:paid-${stamp}`, tp = `urn:uuid:paidt-${stamp}`;
        const r = await request(X, await offerOf(X, datasetId(A.name, PAID), 'exchange'), datasetId(A.name, PAID), consumer);
        assert(r.status === 201, show(r));
        const pid = r.body.providerPid;
        await untilWaiting(pid);
        const ap = await approve(pid);
        assert(ap.status === 200 && ap.body.data.negotiation.state === 'AGREED', `approve: ${show(ap)}`);
        const agreement = await agreementMessage(consumer);
        const early = await transfer(X, agreement, tp);
        expectRefusal(early, 400, 'AGREEMENT_NOT_FINALIZED');
        assert(!((await negotiation(pid)).transfers ?? []).length, 'the refused transfer left a record');
        assert(!received.some(m => m.path === `/cb/transfers/${tp}/start`), 'the refused transfer was started');
        assert((await verify(X, pid, consumer)).status === 200, 'the verification');
        await finalEvent(consumer);
        const t = await transfer(X, agreement, tp);
        assert(t.status === 201, `the transfer after FINALIZED: ${show(t)}`);
        const rows = await rowsOf(tp);
        assert(rows.status === 200 && rows.body.value?.length === 2, `the rows: ${show(rows)}`);
        assert(await salesOf(pid) === 1, `sales of the agreement: ${await salesOf(pid)}`);
    });

    const freePids: Record<string, string> = {};
    await test('Usage: a free package that agrees on its own goes from request to rows with no owner in between', async () => {
        for (const tag of ['a', 'b']) {
            const consumer = `urn:uuid:free${tag}-${stamp}`, tp = `urn:uuid:free${tag}t-${stamp}`;
            const r = await request(X, await offerOf(X, datasetId(A.name, FREE), 'open'), datasetId(A.name, FREE), consumer);
            assert(r.status === 201, show(r));
            freePids[tag] = r.body.providerPid;
            const agreement = await agreementMessage(consumer);
            assert((await verify(X, freePids[tag]!, consumer)).status === 200, 'the verification');
            await finalEvent(consumer);
            const t = await transfer(X, agreement, tp);
            assert(t.status === 201, `transfer: ${show(t)}`);
            const rows = await rowsOf(tp);
            assert(rows.status === 200 && rows.body.value?.length === 2, `the rows: ${show(rows)}`);
        }
    });

    // ── The owner's waiting list after a failed agreement message ──
    await test('A package that agrees on its own: when the agreement message does not arrive, the request is on the waiting list with the reason', async () => {
        const consumer = `urn:uuid:failauto-${stamp}`;
        const r = await request(X, await offerOf(X, datasetId(A.name, FREE), 'open'), datasetId(A.name, FREE), consumer, '/fail');
        assert(r.status === 201, show(r));
        await waitFor(m => m.path === `/fail/negotiations/${consumer}/agreement`, 'the agreement message that fails');
        await untilWaiting(r.body.providerPid);
        const n = await negotiation(r.body.providerPid);
        assert(n.state === 'REQUESTED' && n.waiting_for_you === true && n.callback_error, `the request as the owner reads it: ${JSON.stringify(n).slice(0, 400)}`);
        const d = await decline(r.body.providerPid, 'Not now.');
        assert(d.status === 200 && d.body.data.negotiation.state === 'TERMINATED', `decline: ${show(d)}`);
        assert(!(await waitingPids()).includes(r.body.providerPid), 'a declined request still waits');
    });

    await test('An approval whose message does not arrive: 502, the request still waits, REST and MCP list it, and no sale is booked', async () => {
        const consumer = `urn:uuid:failpaid-${stamp}`;
        const r = await request(Y, await offerOf(Y, datasetId(A.name, SOLD), 'exchange'), datasetId(A.name, SOLD), consumer, '/fail');
        assert(r.status === 201, show(r));
        const pid = r.body.providerPid;
        await untilWaiting(pid);
        const ap = await approve(pid);
        assert(ap.status === 502 && ap.text.includes('CALLBACK_FAILED'), `approve: ${show(ap)}`);
        assert((await waitingPids()).includes(pid), 'the answer says that the request waits, and the waiting list does not have it');
        const list = await callTool(mcp, 'aimeat_dataspace', { action: 'list', waiting: true });
        assert(!list.isError && (list.data?.negotiations ?? []).some((n: Body) => n.provider_pid === pid), `the waiting list over MCP: ${list.text?.slice(0, 300)}`);
        assert(await salesOf(pid) === 0, 'a sale of an agreement that was never made');
        assert((await decline(pid, 'The address does not answer.')).status === 200, 'decline');
    });

    // ── Ending twice ──
    await test('Ending an agreement twice: the second time is 409 ALREADY_ENDED and changes nothing', async () => {
        const first = await decline(freePids.a!, 'The first end.');
        assert(first.status === 200 && first.body.data.negotiation.agreement_ended_at, `the first: ${show(first)}`);
        const before = await negotiation(freePids.a!);
        const second = await decline(freePids.a!, 'The second end.');
        expectRefusal(second, 409, 'ALREADY_ENDED');
        const after = await negotiation(freePids.a!);
        assert(after.agreement_ended_at === before.agreement_ended_at && after.ended_reason === 'The first end.' && after.history.length === before.history.length,
            `the record changed: ${JSON.stringify(after).slice(0, 400)}`);
        const rows = await rowsOf(`urn:uuid:freebt-${stamp}`);
        assert(rows.status === 200, `the other agreement on the same package still reads: ${show(rows)}`);
    });

    await test('Two ends of one agreement at the same time: one ends it, the other is ALREADY_ENDED, and the participant hears it once', async () => {
        const both = await Promise.all(['One.', 'Two.'].map(why => decline(freePids.b!, why)));
        assert(both.map(r => r.status).sort().join(' ') === '200 409', `the answers: ${both.map(show).join(' | ')}`);
        assert((await negotiation(freePids.b!)).agreement_ended_at, 'the agreement ended');
        await waitFor(m => m.path === `/cb/transfers/urn:uuid:freebt-${stamp}/termination`, 'the transfer termination');
        await sleep(500);
        const told = received.filter(m => m.path === `/cb/transfers/urn:uuid:freebt-${stamp}/termination`).length;
        assert(told === 1, `transfer terminations sent: ${told}`);
        const rows = await rowsOf(`urn:uuid:freebt-${stamp}`);
        // The transfer's key ended with the agreement, so its token names no key any more.
        expectRefusal(rows, 401, 'INVALID_PARTY_CREDENTIAL');
    });

    // ── A stopped participant ──
    await test('A participant whose access is stopped: the approval is 409 PARTY_STOPPED over REST and MCP, the request still waits, and a new request is refused', async () => {
        const parties = await call('/v1/parties', { token: A.token });
        const party = parties.body.data.parties.find((p: Body) => p.did === X.id);
        assert(party?.kind === 'dataspace', `X's party: ${show(parties)}`);
        const consumer = `urn:uuid:stopped-${stamp}`;
        const offer = await offerOf(X, datasetId(A.name, SOLD), 'exchange');
        const r = await request(X, offer, datasetId(A.name, SOLD), consumer);
        assert(r.status === 201, show(r));
        const pid = r.body.providerPid;
        await untilWaiting(pid);
        const stop = await call(`/v1/parties/${encodeURIComponent(party.name)}/stop`, { token: A.token, body: {} });
        assert(stop.status === 200, `stop: ${show(stop)}`);

        const ap = await approve(pid);
        expectRefusal(ap, 409, 'PARTY_STOPPED');
        const over = await callTool(mcp, 'aimeat_dataspace', { action: 'approve', provider_pid: pid });
        assert(over.isError && over.text?.includes('PARTY_STOPPED'), `approve over MCP: ${over.text?.slice(0, 300)}`);
        const n = await negotiation(pid);
        assert(n.state === 'REQUESTED' && n.waiting_for_you === true && n.party_stopped === true && !n.agreement_id, `the request after the refusals: ${JSON.stringify(n).slice(0, 400)}`);
        assert(!received.some(m => m.path === `/cb/negotiations/${consumer}/agreement`), 'an agreement was sent to a stopped participant');
        assert(await salesOf(pid) === 0, 'a sale was booked for a stopped participant');

        const total = (await call('/v1/dataspace/negotiations', { token: A.token })).body.data.total;
        const again = await request(X, offer, datasetId(A.name, SOLD), `${consumer}-again`);
        expectRefusal(again, 400, 'PARTY_STOPPED');
        assert((await call('/v1/dataspace/negotiations', { token: A.token })).body.data.total === total, 'the refused request left a record');

        const resume = await call(`/v1/parties/${encodeURIComponent(party.name)}/resume`, { token: A.token, body: {} });
        assert(resume.status === 200, `resume: ${show(resume)}`);
        const ok = await callTool(mcp, 'aimeat_dataspace', { action: 'approve', provider_pid: pid });
        assert(!ok.isError, `approve over MCP after the resume: ${ok.text?.slice(0, 300)}`);
        const agreement = await agreementMessage(consumer);
        assert((await verify(X, pid, consumer)).status === 200, 'the verification');
        await finalEvent(consumer);
        assert((await transfer(X, agreement, `${consumer}-t`)).status === 201, 'the transfer');
        const rows = await rowsOf(`${consumer}-t`);
        assert(rows.status === 200 && await salesOf(pid) === 1, `the resumed participant reads, with one sale: ${show(rows)}`);
    });

    // ── The room ──
    await test('One host with many ids holds one participant\'s places, and the others still get in', async () => {
        assert((await setConfig([{ path: 'dataspace.max_processes_per_participant', value: 3 }])).status === 200, 'three places per participant');
        const target = datasetId(B.name, ROOM);
        const ids = await Promise.all([0, 1, 2, 3, 4].map(i => didParticipant(`many${i}${stamp}`)));
        const offer = await offerOf(ids[0]!, target, 'open');
        const pids: string[] = [];
        for (const [i, who] of ids.slice(0, 3).entries()) {
            const r = await request(who, offer, target, `urn:uuid:many${i}-${stamp}`);
            assert(r.status === 201, `id ${i}: ${show(r)}`);
            pids.push(r.body.providerPid);
        }
        const full = await request(ids[3]!, offer, target, `urn:uuid:many3-${stamp}`);
        assert(full.status === 400 && full.body.code === 'HOST_BUSY' && String(full.body.reason?.[0]).includes('AIMEAT_DATASPACE_MAX_PROCESSES_PER_PARTICIPANT'), `the fourth id of the host: ${show(full)}`);
        const listOf = () => call('/v1/dataspace/negotiations', { token: B.token });
        assert((await listOf()).body.data.total === 3, 'the refused request left a record');

        const other = await request(S, offer, target, `urn:uuid:manys-${stamp}`);
        assert(other.status === 201, `a participant with a token of its own: ${show(other)}`);
        // The owner's approval makes an id its own participant, and its place leaves the host's share.
        await sleep(800);
        const ap = await call(`${pidPath(pids[0]!)}/approve`, { token: B.token, body: {} });
        assert(ap.status === 200, `B approves the first id: ${show(ap)}`);
        const next = await request(ids[3]!, offer, target, `urn:uuid:many3b-${stamp}`);
        assert(next.status === 201, `the fourth id once one of the host is approved: ${show(next)}`);
        // Two ids at once for a host with no place left: neither gets in, and nothing is left behind.
        const total = (await listOf()).body.data.total;
        const late = await Promise.all([3, 4].map(i => request(ids[i]!, offer, target, `urn:uuid:late${i}-${stamp}`)));
        for (const r of late) expectRefusal(r, 400, 'HOST_BUSY');
        assert((await listOf()).body.data.total === total, 'a refused request left a record');
        assert((await setConfig([{ path: 'dataspace.max_processes_per_participant', value: 100 }])).status === 200, 'back to 100');
    });

    // ── The trusted issuers setting ──
    await test('A trusted issuers value the server cannot read is not saved, and what was in force stays', async () => {
        const status = async () => (await call('/v1/admin/dataspace', { token: OP.token })).body.data;
        for (const value of ['catena-x=issuer.example', 'catena-x=', ';;']) {
            const r = await setConfig([{ path: 'dataspace.trusted_issuers', value }]);
            expectRefusal(r, 400, 'INVALID_INPUT');
            assert(String(r.body.error.details?.errors?.[0]?.reason).includes('An issuer is its DID'), `saving "${value}": ${show(r)}`);
        }
        const s = await status();
        assert(s.trusted_issuers.length === 0 && !s.trusted_issuers_problem, `the setting after the refusals: ${JSON.stringify(s).slice(0, 400)}`);
        assert((await catalogOf(Y)).status === 200, 'a participant that proves its DID still reads: empty asks for no credential');
        assert((await call('/v1/admin/dataspace', { token: A.token })).status === 403, 'an owner does not read the status');
    });

    await test('Usage: a readable issuer is saved, and a participant with no membership credential is then refused', async () => {
        assert((await setConfig([{ path: 'dataspace.trusted_issuers', value: 'catena-x=did:web:issuer.example' }])).status === 200, 'save');
        const s = (await call('/v1/admin/dataspace', { token: OP.token })).body.data;
        assert(s.trusted_issuers?.[0]?.dataspace === 'catena-x' && !s.trusted_issuers_problem, `the status: ${JSON.stringify(s).slice(0, 400)}`);
        const r = await catalogOf(Y);
        assert(r.status === 401 && r.text.includes('membership credential'), `a DID alone: ${show(r)}`);
        assert((await catalogOf(S)).status === 200, 'the static participant is not asked for a credential');
        assert((await setConfig([{ path: 'dataspace.trusted_issuers', value: '' }])).status === 200, 'empty again');
        assert((await catalogOf(Y)).status === 200, 'empty: the DID is enough');
    });

    await test('Revocation: off, a revoked membership still reads; on, it is refused, its neighbour in the list reads, and a list that does not answer refuses with the reason', async () => {
        // A host of its own: an issuer, its revocation list, and two members with their credential services.
        const kv = new Map<string, string>();
        const presents = new Map<string, () => Promise<string>>();
        const host = createServer((req, res) => {
            const path = req.url ?? '';
            if (req.method === 'POST' && presents.has(path)) {
                req.resume();
                void presents.get(path)!().then(vp => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'PresentationResponseMessage', presentation: [vp] })));
                return;
            }
            const text = kv.get(path);
            res.writeHead(text === undefined ? 503 : 200, { 'Content-Type': path.startsWith('/status') ? 'application/vc+jwt' : 'application/json' }).end(text ?? '');
        });
        await new Promise<void>(r => host.listen(0, '127.0.0.1', () => r()));
        const at = host.address();
        const base = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}`;
        const signer = async (name: string, service?: string) => {
            const id = `did:web:${encodeURIComponent(new URL(base).host)}:${name}`;
            const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
            const vm = { id: `${id}#key-1`, type: 'JsonWebKey2020', controller: id, publicKeyJwk: await exportJWK(publicKey) };
            kv.set(`/${name}/did.json`, JSON.stringify({ id, verificationMethod: [vm], capabilityInvocation: [vm.id], authentication: [vm.id], assertionMethod: [vm.id], ...(service ? { service: [{ id: `${id}#cs`, type: 'CredentialService', serviceEndpoint: `${base}${service}` }] } : {}) }));
            const sign = (claims: Record<string, unknown>, exp = '1h') => new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', kid: vm.id }).setIssuedAt().setExpirationTime(exp).sign(privateKey);
            return { id, sign };
        };
        const issuer = await signer('issuer');
        const listOfIssuer = (revoked: number) => {
            const bits = Buffer.alloc(16 * 1024);
            bits[revoked >> 3]! |= 0x80 >> (revoked & 7);
            return issuer.sign({ issuer: issuer.id, type: ['VerifiableCredential', 'BitstringStatusListCredential'], credentialSubject: { type: 'BitstringStatusList', statusPurpose: 'revocation', encodedList: `u${gzipSync(bits).toString('base64url')}` } });
        };
        kv.set('/status/1', await listOfIssuer(41));
        const member = async (name: string, index: number, list: string): Promise<Who> => {
            const who = await signer(name, `/${name}/cs`);
            const vc = await issuer.sign({ issuer: issuer.id, type: ['VerifiableCredential', 'MembershipCredential'], credentialSubject: { id: who.id }, credentialStatus: { type: 'BitstringStatusListEntry', statusPurpose: 'revocation', statusListIndex: String(index), statusListCredential: `${base}${list}` } });
            presents.set(`/${name}/cs/presentations/query`, () => who.sign({ iss: who.id, type: 'VerifiablePresentation', verifiableCredential: [{ type: 'EnvelopedVerifiableCredential', id: `data:application/vc+jwt,${vc}` }] }));
            return { id: who.id, token: () => who.sign({ iss: who.id, sub: who.id, aud: nodeDid, jti: randomUUID(), token: 'access-1' }, '5m') };
        };
        const [revoked, good, unread] = [await member('revoked', 41, '/status/1'), await member('good', 42, '/status/1'), await member('unread', 42, '/status/gone')];
        const saved = async (changes: Array<{ path: string; value: unknown }>, what: string) => { const r = await setConfig(changes); assert(r.status === 200, `${what}: ${show(r)}`); };
        try {
            await saved([{ path: 'dataspace.trusted_issuers', value: `catena-x=${issuer.id}` }, { path: 'dataspace.callback_origins', value: `${cbBase},${base}` }], 'the issuer');
            const state = async () => (await call('/v1/admin/dataspace', { token: OP.token })).body.data.revocation_check;
            assert(sameJson(await state(), { set: false, in_force: false }), `off by default: ${JSON.stringify(await state())}`);
            for (const who of [revoked, good, unread]) { const r = await catalogOf(who); assert(r.status === 200, `off, a membership inside its validity reads: ${show(r)}`); }

            await saved([{ path: 'dataspace.check_revocation', value: true }], 'turn the check on');
            assert(sameJson(await state(), { set: true, in_force: true }), `the operator reads that it is on: ${JSON.stringify(await state())}`);
            const no = await catalogOf(revoked);
            assert(no.status === 401 && no.text.includes('revoked at its issuer'), `the revoked member: ${show(no)}`);
            const yes = await catalogOf(good);
            assert(yes.status === 200 && Boolean(yes.body['@type'] ?? yes.body.dataset), `its neighbour in the list reads the catalogue: ${show(yes)}`);
            const gone = await catalogOf(unread);
            assert(gone.status === 401 && gone.text.includes('could not be read') && gone.text.includes('503'), `a list that does not answer: ${show(gone)}`);
            // The list was read once and is served from the copy while the issuer is away.
            kv.delete('/status/1');
            assert((await catalogOf(good)).status === 200, 'the issuer\'s outage does not stop a member whose list was read');
        } finally {
            await setConfig([{ path: 'dataspace.check_revocation', value: false }, { path: 'dataspace.trusted_issuers', value: '' }, { path: 'dataspace.callback_origins', value: cbBase }]);
            host.closeAllConnections();
            host.close();
        }
        assert((await catalogOf(Y)).status === 200, 'with the setting off and no issuer, a DID is enough again');
    });

    await setConfig([
        { path: 'dataspace.enabled', value: false }, { path: 'dataspace.auth', value: 'dcp' }, { path: 'dataspace.static_tokens', value: '' }, { path: 'dataspace.callback_origins', value: '' },
        { path: 'commerce.fee_percent', value: null }, { path: 'commerce.operator_fee_account', value: null },
    ]);
    cb?.close();
    finish();
}

run().catch(err => { console.error(err); process.exit(1); });
