/**
 * @file e2e-docsign-requests.ts
 * @description Signing requests when more than one account uses them, over REST and the MCP tools
 *   (security review portion 51: F-0da93daa62, F-a04381efb3, F-64acf4a30d, coherence C1). Who signed a
 *   document stays findable by its hash whatever another account signs or creates for the same hash,
 *   and the answer says how many there are; one person's requests that wait for signatures stop at the
 *   operator's number, and a cancelled or deleted one gives its place back; an erased account's
 *   unsigned requests go and a signed one stays for whoever signed it; a trusted issuer's credential
 *   types are stored and a wrong list is refused with nothing stored.
 *   The finer cases, the mailed link and the wallet are in test/unit/docsign-*-review.test.ts,
 *   docsign-link-switched-off.test.ts and eudiw-identity-proof.test.ts.
 * @structure Setup · Phase 1: the public lookup · Phase 2: open requests · Phase 3: account deletion ·
 *   Phase 4: a trusted issuer's credential types
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=docsign-requests
 * @version-history
 *   v1.1.0 — 2026-12-23 — Test 5b: the request of an agent removed before the account (change-prover).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createHash } from 'node:crypto';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';
const stamp = Date.now().toString(36);
const sha = (text: string) => createHash('sha256').update(`${stamp} ${text}`).digest('hex');
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (method: Method, path: string, token?: string, body?: unknown) => json(path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data).slice(0, 300)}`;

async function run(): Promise<void> {
    console.log('\n=== Signing requests of several accounts ===\n');
    const op = await registerOwner(BASE, `dsrop${stamp}`);
    const alice = await registerOwner(BASE, `dsralice${stamp}`);
    const bob = await registerOwner(BASE, `dsrbob${stamp}`);
    const erin = await registerOwner(BASE, `dsrerin${stamp}`);
    const agent = await makeAgent(BASE, alice, ['memory:read', 'memory:write']);
    const session = await openSession(BASE, agent.token);
    const ghii = (o: { name: string }) => `${o.name}@${NODE_ID}`;

    const create = (who: { token: string }, text: string, parties: string[]) => call('POST', '/v1/docsign/requests', who.token, {
        title: `about ${text}`, document: { sha256: sha(text), name: 'contract.pdf', size: 10 }, parties,
    });
    const made = async (who: { token: string }, text: string, parties: string[]): Promise<string> => {
        const r = await create(who, text, parties);
        assert(r.status === 201, `create: ${show(r)}`);
        return r.body.data.request.id;
    };
    const sign = async (who: { token: string }, id: string) => {
        const r = await call('POST', `/v1/docsign/requests/${id}/sign`, who.token, { method: 'session' });
        assert(r.status === 200, `sign: ${show(r)}`);
    };
    const openIds = async (who: { token: string }): Promise<string[]> => {
        const r = await call('GET', '/v1/docsign/requests?state=open&limit=200', who.token);
        assert(r.status === 200, `list: ${show(r)}`);
        return (r.body.data.requests as { id: string }[]).map((x) => x.id);
    };
    const maxOpen = async (value: number) => {
        const r = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'docsign.max_open_requests', value }] });
        assert(r.status === 200, `set docsign.max_open_requests: ${show(r)}`);
    };

    console.log('Phase 1: who signed a document');
    await test('1. another account\'s 55 signed requests do not hide the first signature, and the count is told, on REST and MCP', async () => {
        const genuine = await made(alice, 'public contract', [ghii(alice)]);
        await sign(alice, genuine);
        for (let i = 0; i < 55; i++) await sign(erin, await made(erin, 'public contract', [ghii(erin)]));
        const r = await call('GET', `/v1/docsign/lookup/${sha('public contract')}`);
        assert(r.status === 200, `lookup: ${show(r)}`);
        assert(r.body.data.requests.some((x: any) => x.id === genuine), 'the genuine request is in the answer');
        assert(r.body.data.requests.length === 50 && r.body.data.total === 56, `50 shown of 56: ${r.body.data.requests.length} of ${r.body.data.total}`);
        const t = await callTool(session, 'aimeat_docsign_lookup', { sha256: sha('public contract') });
        assert(!t.isError && t.data.total === 56 && t.data.requests.some((x: any) => x.id === genuine), `tool: ${t.text.slice(0, 300)}`);
    });
    await test('2. a document nobody signed has none, also when a request for it waits', async () => {
        await made(erin, 'unsigned contract', [ghii(erin)]);
        const r = await call('GET', `/v1/docsign/lookup/${sha('unsigned contract')}`);
        assert(r.status === 200 && r.body.data.requests.length === 0 && r.body.data.total === 0, `lookup: ${show(r)}`);
    });

    console.log('Phase 2: requests that wait for signatures');
    await test('3. they stop at the operator\'s number, the agent\'s requests counted, and nothing is stored past it', async () => {
        assert((await openIds(alice)).length === 0, 'alice has none open yet');
        await maxOpen(2);
        const first = await made(alice, 'limit one', [ghii(alice), ghii(bob)]);
        const viaTool = await callTool(session, 'aimeat_docsign_request_create', { title: 'by the agent', document: { sha256: sha('limit two'), name: 'b.pdf', size: 4 }, parties: [ghii(alice)] });
        assert(!viaTool.isError, `the agent's request: ${viaTool.text.slice(0, 300)}`);
        expectRefusal(await create(alice, 'limit three', [ghii(alice)]), 429, 'TOO_MANY_OPEN_REQUESTS');
        const refused = await callTool(session, 'aimeat_docsign_request_create', { title: 'past it', document: { sha256: sha('limit four'), name: 'c.pdf', size: 4 }, parties: [ghii(alice)] });
        assert(refused.isError && /TOO_MANY_OPEN_REQUESTS/.test(refused.text), `tool past the number: ${refused.text.slice(0, 300)}`);
        assert((await openIds(alice)).length === 2, 'two are stored');
        // Another person is not affected, and a cancelled request gives its place back.
        await made(bob, 'limit of bob', [ghii(bob)]);
        const cancelled = await call('POST', `/v1/docsign/requests/${first}/cancel`, alice.token, {});
        assert(cancelled.status === 200, `cancel: ${show(cancelled)}`);
        const next = await made(alice, 'limit five', [ghii(alice)]);
        assert((await openIds(alice)).includes(next), 'the new one is stored');
    });
    await test('4. a number that is not one is refused, and the setting stays; 0 is no limit', async () => {
        const bad = await call('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'docsign.max_open_requests', value: -1 }] });
        assert(bad.status === 400, `-1: ${show(bad)}`);
        expectRefusal(await create(alice, 'limit six', [ghii(alice)]), 429, 'TOO_MANY_OPEN_REQUESTS');
        await maxOpen(0);
        await made(alice, 'limit seven', [ghii(alice)]);
    });

    console.log('Phase 3: the account is deleted');
    await test('5. erin\'s unsigned request goes, and one bob signed stays for him and in the lookup', async () => {
        const unsigned = await made(erin, 'erins draft', [ghii(erin), ghii(bob)]);
        const shared = await made(erin, 'erins agreement', [ghii(erin), ghii(bob)]);
        await sign(bob, shared);
        assert((await openIds(bob)).includes(unsigned), 'bob was asked to sign the draft');
        const gone = await call('DELETE', `/v1/owners/${erin.name}`, erin.token);
        assert(gone.status === 200, `erase: ${show(gone)}`);
        expectRefusal(await call('GET', `/v1/docsign/requests/${unsigned}`, bob.token), 404, 'NOT_FOUND');
        const ids = await openIds(bob);
        assert(!ids.includes(unsigned) && ids.includes(shared), `bob's list: ${JSON.stringify(ids)}`);
        const kept = await call('GET', `/v1/docsign/requests/${shared}`, bob.token);
        assert(kept.status === 200, `the signed one: ${show(kept)}`);
        const found = await call('GET', `/v1/docsign/lookup/${sha('erins agreement')}`);
        assert(found.body.data.total === 1 && found.body.data.requests[0].signatures[0].signer === ghii(bob), `lookup: ${show(found)}`);
    });

    await test('5b. what an agent made that was removed earlier is in the export, and goes with the account', async () => {
        const viaTool = await callTool(session, 'aimeat_docsign_request_create', { title: 'the agent\'s draft', document: { sha256: sha('agents draft'), name: 'd.pdf', size: 4 }, parties: [agent.gaii, ghii(bob)] });
        assert(!viaTool.isError, `the agent's request: ${viaTool.text.slice(0, 300)}`);
        const draft = (await openIds(bob)).find((id) => viaTool.text.includes(id)) ?? '';
        assert(draft !== '', 'bob is asked to sign the agent\'s draft');
        const removed = await call('DELETE', `/v1/agents/${agent.name}`, alice.token);
        assert(removed.status === 200, `remove the agent: ${show(removed)}`);
        const exported = await call('GET', `/v1/owners/${alice.name}/export`, alice.token);
        assert(exported.status === 200, `export: ${show(exported)}`);
        assert(JSON.stringify(exported.body).includes(draft), 'the export carries the agent\'s draft');
        const gone = await call('DELETE', `/v1/owners/${alice.name}`, alice.token);
        assert(gone.status === 200, `erase: ${show(gone)}`);
        expectRefusal(await call('GET', `/v1/docsign/requests/${draft}`, bob.token), 404, 'NOT_FOUND');
        assert(!(await openIds(bob)).includes(draft), 'bob is not asked any more');
        const own = await made(bob, 'after alice', [ghii(bob)]);
        await sign(bob, own);
        const found = await call('GET', `/v1/docsign/lookup/${sha('after alice')}`);
        assert(found.body.data.total === 1, `bob still signs and is found: ${show(found)}`);
    });

    console.log('Phase 4: which credentials of an issuer prove identity');
    await test('6. the operator lists the types; a wrong list and another person are refused, and nothing is stored', async () => {
        const url = `https://pid-${stamp}.example`;
        const body = { name: 'PID issuer', url, publicKey: '{"kty":"OKP","crv":"Ed25519","x":"not-a-real-key"}', type: 'eudiw' };
        const listed = async () => {
            const r = await call('GET', '/v1/trusted-issuers?type=eudiw', op.token);
            assert(r.status === 200, `issuers: ${show(r)}`);
            return (r.body.data.issuers as any[]).filter((i) => i.url === url);
        };
        for (const credentialTypes of [[], [''], 'urn:eudi:pid:1']) {
            expectRefusal(await call('POST', '/v1/trusted-issuers', op.token, { ...body, credentialTypes }), 400);
        }
        expectRefusal(await call('POST', '/v1/trusted-issuers', bob.token, { ...body, credentialTypes: ['urn:eudi:pid:1'] }), 403);
        assert((await listed()).length === 0, 'nothing is stored');
        const added = await call('POST', '/v1/trusted-issuers', op.token, { ...body, credentialTypes: ['urn:eudi:pid:1'] });
        assert(added.status === 201, `add: ${show(added)}`);
        assert(JSON.stringify((await listed())[0]?.credentialTypes) === '["urn:eudi:pid:1"]', 'the list reads back');
    });
}

await run();
finish();
