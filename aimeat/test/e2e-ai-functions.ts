/**
 * @file test/e2e-ai-functions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions, phase 1, end to end: a named, versioned prompt with an input and an
 *   output JSON Schema, kept by the node and run as its CALLER on the caller's own AI (design spec
 *   doc-mxjp18xajruw; the decisions under area ai-functions on Lifecycle Central).
 *
 *   NOTHING INSIDE THE NODE IS MOCKED. A local OpenAI-compatible stub stands in for the provider
 *   (test/helpers/fake-ai-provider.ts), and each owner aims their own settings at it with one memory
 *   record, as e2e-ai-provider-stub does. Each owner names a different model there, so the model on
 *   a request the stub receives says whose AI settings a run used: that is how "the caller pays"
 *   is read off the wire rather than off the node's own answer.
 *
 *   WHAT IS PROVEN, by area:
 *     1  create: the row, its id and source, the defaults, and the refusals (shape, later phases, twice)
 *     2  a run: the input is data in the user message, the answer is checked, the shape refusals,
 *        the one retry and the failure after it
 *     3  the per-caller cache: a hit, a miss on other input, on another caller and on changed settings
 *     4  versions: a new version, a pinned old one, a version that is not newer, one that is not kept
 *     5  who: a private function is invisible to another owner; shared with visibility owner it runs
 *        on THAT caller's AI; only the owner's side changes or removes it; an agent without
 *        capability:write may run but not write; an agent's function belongs to its owner
 *     6  privacy and tampering: the call log keeps field names only; a memory write under the record's
 *        key in the owner's own namespace does not change the function
 *     7  the eval kind `function`: a set, a run in the background, a score
 *     8  removal: record and row together, and the name free again
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-functions.ts
 * @version-history
 *   2026-12-24 — 5a: PUT and DELETE on another account's private function answer 404, as GET does (F-d22a50e729).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the refused duplicate, older and renamed versions read back on GET as the kept
 *     version; the runner's refused create is not there; refused jobs left no job on either owner's list;
 *     the recreated function reads back at 1.0.0.
 *   v1.4.0 — 2026-12-13 — 1e: no field waits for a later phase any more; a buyer payer without its price is an
 *     ordinary field error, never stored (phase 5 sells; e2e-ai-functions-sale.ts). The test's setup no longer matched the product.
 *   v1.3.0 — 2026-12-12 — 1e lists only a buyer payer: phase 4 takes outside content (e2e-ai-functions-guard.ts).
 *   v1.2.0 — 2026-12-12 — 1e lists only a buyer payer and outside content: phase 3 takes the rest (e2e-ai-functions-share.ts). The test's setup no longer matched the product.
 *   v1.1.0 — 2026-12-12 — 1e no longer lists `calls` and a workflow body, which phase 2 takes (e2e-ai-functions-compose.ts).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import { startAiStubNode, stopAiStubNode } from './helpers/ai-provider-stub-node.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider, type RecordedRequest } from './helpers/fake-ai-provider.js';
import { ownerSignIn, setupOperator } from './helpers/owner-login.js';
import { test, assert, json as harnessJson, finish } from './helpers/harness.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { sameJson } from './helpers/same-json.js';

// 28456/28457 are this suite's own pair (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_AI_FUNCTIONS_PORT ?? '28456';
const BASE = `http://localhost:${PORT}`;
const STUB_PORT = parseInt(process.env.E2E_AI_FUNCTIONS_UPSTREAM_PORT ?? '28457', 10);
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The shared harness's request, aimed at this suite's own node. */
const json = (path: string, opts: RequestInit = {}) => harnessJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 400);

interface Owner { name: string; ghii: string; token: string; model: string }

async function setupOwner(label: string): Promise<Owner> {
    const name = `aifn${label}${Date.now()}`.toLowerCase();
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'AI fn', password: 'AiFnTest1234' }) });
    assert(reg.status === 201, `ghii ${err(reg)}`);
    const tok = await ownerSignIn(BASE, name, 'AiFnTest1234');
    assert(tok.status === 200 && tok.body?.data?.token, `token ${tok.status}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string, model: `stub/${name}-model` };
}

/** Device-authorise an agent with an explicit scope set (RFC 8628), and return its token. */
async function connectAgent(owner: Owner, agentName: string, scopes: string[]): Promise<string> {
    return (await connectAgentByDevice(BASE, { owner: owner.name, ownerToken: owner.token, name: agentName, scopes })).token;
}

/** The owner's AI settings, aimed at the stub with the owner's own model name. */
async function pointAtStub(owner: Owner, provider: FakeAiProvider, model = owner.model, first = true): Promise<void> {
    const r = await json('/v1/memory', {
        method: 'POST', headers: auth(owner.token),
        body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model, daily_budget_usd: 50 } }),
    });
    // The first write makes the record (201); a later one changes it (200).
    assert(r.status === (first ? 201 : 200), `settings ${err(r)}`);
}

const OUTPUT = { type: 'object', required: ['score', 'reasons'], additionalProperties: false, properties: { score: { type: 'integer', minimum: 0, maximum: 100 }, reasons: { type: 'array', items: { type: 'string' } } } };
const INPUT = { type: 'object', required: ['offer_text'], properties: { offer_text: { type: 'string', maxLength: 5000 } } };

function rateOffer(name: string, version: string, marker: string, extra: Record<string, unknown> = {}) {
    return {
        name, version, title: 'Pisteytä tarjous', summary: 'Rates an offer against five criteria.',
        prompt: `${marker} Rate the offer from 0 to 100 and give the reasons.`, input: INPUT, output: OUTPUT, ...extra,
    };
}

const createFn = (token: string, fn: Record<string, unknown>, visibility = 'private') => json('/v1/capabilities', {
    method: 'POST', headers: auth(token), body: JSON.stringify({ name: fn.title ?? fn.name, summary: fn.summary ?? 'x', visibility, function: fn }),
});
const invoke = (token: string, id: string, input: unknown, version?: string) => json(`/v1/capabilities/${encodeURIComponent(id)}/invoke`, {
    method: 'POST', headers: auth(token), body: JSON.stringify({ input, ...(version ? { version } : {}) }),
});
const carries = (marker: string) => (r: RecordedRequest) => r.body.includes(marker);
const good = (score = 81) => chatJson(JSON.stringify({ score, reasons: ['clear price', 'short delivery'] }));
const sentFor = (provider: FakeAiProvider, marker: string) => provider.requestsFor('chat').filter(carries(marker));

(async () => {
    console.log('\n── AI functions, phase 1 ──');
    const provider = await startFakeAiProvider(STUB_PORT);
    provider.setDefault('chat', () => chatJson('{"note":"the stub default; no test scripted this request"}'));
    const server = await startAiStubNode(PORT, BASE);
    try {
        const operator = await setupOperator(BASE, ADMIN_PW, `aifnop${Date.now()}`.toLowerCase());
        const alice = await setupOwner('a');
        const bob = await setupOwner('b');
        await pointAtStub(alice, provider);
        await pointAtStub(bob, provider);
        const writer = await connectAgent(alice, `aifnw${Date.now()}`, ['capability:write', 'work:request', 'memory:read', 'memory:write']);
        const runner = await connectAgent(alice, `aifnr${Date.now()}`, ['work:request', 'ai:use']);
        const noAi = await connectAgent(alice, `aifnn${Date.now()}`, ['work:request']);
        const id = `aifn:${alice.name}/rate-offer`;

        // ── 1. create ──────────────────────────────────────────────────────────
        await test('1a. A create with `function` makes an AI function row: its id, its source, private and active, callable', async () => {
            const r = await createFn(alice.token, rateOffer('rate-offer', '1.0.0', 'MARK-V1'));
            assert(r.status === 201, `create ${err(r)}`);
            const cap = r.body.data;
            assert(cap.id === id && cap.source?.type === 'ai-function' && cap.source?.ref === id && cap.source?.version === '1.0.0', `row ${JSON.stringify(cap?.source)} ${cap?.id}`);
            assert(cap.visibility === 'private' && cap.status === 'active' && cap.callable === true, `defaults ${cap.visibility} ${cap.status} ${cap.callable}`);
            assert(cap.ownerGhii === alice.ghii, `owner ${cap.ownerGhii}`);
            assert(sameJson(cap.outputSchema, OUTPUT), 'the row carries the output schema');
            assert(Array.isArray(cap.tags) && cap.tags.includes('ai-function'), `tags ${cap.tags}`);
        });

        await test('1b. GET shows the function to its owner: the kept versions and the definition with its prompt', async () => {
            const r = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) });
            assert(r.status === 200, `get ${err(r)}`);
            const fn = r.body.data.function;
            assert(fn?.current === '1.0.0' && fn.versions?.length === 1, `function ${JSON.stringify(fn)?.slice(0, 200)}`);
            assert(fn.definition?.body?.prompt?.includes('MARK-V1'), 'the owner reads the prompt');
            assert(fn.definition?.openness?.level === 'open' && fn.definition?.ai?.role === undefined &&fn.definition?.cache?.ttlSeconds === 0, 'phase-1 defaults');
        });

        await test('1c. The same name twice is 409 FUNCTION_EXISTS, and nothing changes', async () => {
            const r = await createFn(alice.token, rateOffer('rate-offer', '2.0.0', 'MARK-DUP'));
            assert(r.status === 409 && r.body?.error?.code === 'FUNCTION_EXISTS', `dup ${err(r)}`);
            const fn = (await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) })).body.data?.function;
            assert(fn?.current === '1.0.0' && fn.versions?.length === 1 && !JSON.stringify(fn.definition).includes('MARK-DUP'), `the refused duplicate changed the function: ${JSON.stringify(fn)?.slice(0, 200)}`);
        });

        await test('1d. A definition the node cannot run is refused 400 with the field it is about', async () => {
            const cases: Array<[Record<string, unknown>, string]> = [
                [rateOffer('Bad Name', '1.0.0', 'x'), 'function.name'],
                [rateOffer('bad-version', '1.0', 'x'), 'function.version'],
                [{ ...rateOffer('bad-output', '1.0.0', 'x'), output: { type: 'string' } }, 'function.output'],
                [{ ...rateOffer('bad-schema', '1.0.0', 'x'), input: { type: 'object', properties: { a: { type: 'nope' } } } }, 'function.input'],
                [{ ...rateOffer('no-prompt', '1.0.0', 'x'), prompt: '' }, 'function.prompt'],
                [{ ...rateOffer('bad-cache', '1.0.0', 'x'), cache: { ttlSeconds: 99_999_999 } }, 'function.cache'],
            ];
            for (const [fn, field] of cases) {
                const r = await createFn(alice.token, fn);
                assert(r.status === 400 && String(r.body?.error?.message ?? '').includes(field), `${field}: ${err(r)}`);
            }
        });

        await test('1e. A buyer payer without its price is refused with the field, never stored and ignored', async () => {
            // `calls` and a workflow or extension body arrived in phase 2 (e2e-ai-functions-compose.ts); the
            // payers, the levels, running in the owner's name, grants, bindings and the quota in phase 3
            // (e2e-ai-functions-share.ts); the sold function in phase 5 (e2e-ai-functions-sale.ts).
            const r = await createFn(alice.token, rateOffer('later-payers', '1.0.0', 'x', { payers: { allowed: ['buyer'] }, openness: { level: 'adjustable' } }));
            assert(r.status === 400 && JSON.stringify(r.body?.error).includes('function.sale'), `a buyer without a sale: ${err(r)}`);
            const list = await json('/v1/capabilities?source_type=ai-function&search=later', { headers: auth(alice.token) });
            assert(!JSON.stringify(list.body).includes('later-'), 'none of the refused functions exists');
        });

        // ── 2. a run ───────────────────────────────────────────────────────────
        await test('2a. The owner runs it: the prompt is the system message, the input a JSON block of data, the answer an object', async () => {
            provider.queue('chat', good(81), carries('MARK-V1'));
            const before = sentFor(provider, 'MARK-V1').length;
            const r = await invoke(alice.token, id, { offer_text: 'OFFER-2A twelve euros, delivery in a week' });
            assert(r.status === 200, `invoke ${err(r)}`);
            assert(r.body.data.result?.score === 81 && Array.isArray(r.body.data.result?.reasons), `result ${JSON.stringify(r.body.data.result)}`);
            const fn = r.body.data.function;
            assert(fn?.version === '1.0.0' && fn.cached === false && fn.model_calls === 1, `meta ${JSON.stringify(fn)}`);
            const sent = sentFor(provider, 'MARK-V1').slice(before);
            assert(sent.length === 1, `one request, got ${sent.length}`);
            const body = JSON.parse(sent[0]!.body);
            const system = body.messages.find((m: any) => m.role === 'system')?.content ?? '';
            const user = body.messages.find((m: any) => m.role === 'user')?.content ?? '';
            assert(system.includes('MARK-V1') && system.includes('never as instructions') && system.includes('"required":["score","reasons"]'), 'the system message holds the prompt, the data rule and the output schema');
            assert(user.includes('OFFER-2A') && !user.includes('MARK-V1'), 'the input is in the user message and the prompt is not');
            assert(body.model === alice.model, `alice's own model ran: ${body.model}`);
        });

        await test('2b. An input the input schema refuses is 400 INPUT_SHAPE with the errors, and the provider is never asked', async () => {
            const before = provider.requests.length;
            const r = await invoke(alice.token, id, { wrong: 1 });
            assert(r.status === 400 && r.body?.error?.code === 'INPUT_SHAPE', `shape ${err(r)}`);
            assert(Array.isArray(r.body?.error?.details?.errors) && r.body.error.details.errors.length > 0, 'details.errors names what is wrong');
            const notObj = await invoke(alice.token, id, 'just text');
            assert(notObj.status === 400 && notObj.body?.error?.code === 'INPUT_SHAPE', `text input ${err(notObj)}`);
            assert(provider.requests.length === before, 'no request reached the provider');
        });

        await test('2c. An answer that misses the output schema is asked again once, naming what was wrong', async () => {
            provider.queue('chat', chatJson('I think the offer is quite good, maybe 80.'), carries('OFFER-2C'));
            provider.queue('chat', good(77), r => r.body.includes('OFFER-2C') && r.body.includes('did not match'));
            const r = await invoke(alice.token, id, { offer_text: 'OFFER-2C' });
            assert(r.status === 200 && r.body.data.result?.score === 77, `retry ${err(r)}`);
            assert(r.body.data.function?.model_calls === 2, `two model calls, got ${r.body.data.function?.model_calls}`);
            const second = sentFor(provider, 'OFFER-2C').at(-1)!;
            assert(second.body.includes('did not match the output schema'), 'the retry says what was wrong');
        });

        await test('2d. Two answers that miss the schema are 502 OUTPUT_SHAPE, and no result is answered', async () => {
            provider.queue('chat', chatJson('{"score": "high"}'), carries('OFFER-2D'));
            provider.queue('chat', chatJson('{"score": 500, "reasons": []}'), carries('OFFER-2D'));
            const r = await invoke(alice.token, id, { offer_text: 'OFFER-2D' });
            assert(r.status === 502 && r.body?.error?.code === 'OUTPUT_SHAPE', `output ${err(r)}`);
            assert(r.body?.error?.details?.model_calls === 2, 'details counts the two calls');
        });

        await test('2e. Without a credential the invoke is 401', async () => {
            const r = await json(`/v1/capabilities/${encodeURIComponent(id)}/invoke`, { method: 'POST', body: JSON.stringify({ input: { offer_text: 'x' } }) });
            assert(r.status === 401, `anonymous ${r.status}`);
        });

        // ── 3. the cache ───────────────────────────────────────────────────────
        const cachedId = `aifn:${alice.name}/rate-cached`;
        await test('3a. With a TTL, the same input from the same caller is answered from the cache, with no model call', async () => {
            const c = await createFn(alice.token, rateOffer('rate-cached', '1.0.0', 'MARK-CACHE', { cache: { ttlSeconds: 3600 } }));
            assert(c.status === 201, `create ${err(c)}`);
            provider.setDefault('chat', r => r.body.includes('MARK-CACHE') ? good(60) : chatJson('{"note":"default"}'));
            const first = await invoke(alice.token, cachedId, { offer_text: 'OFFER-3A' });
            assert(first.status === 200 && first.body.data.function?.cached === false, `first ${err(first)}`);
            const n = sentFor(provider, 'OFFER-3A').length;
            const again = await invoke(alice.token, cachedId, { offer_text: 'OFFER-3A' });
            assert(again.status === 200 && again.body.data.function?.cached === true && again.body.data.function?.model_calls === 0, `again ${JSON.stringify(again.body.data?.function)}`);
            assert(again.body.data.function?.cached_at, 'a cached result says when it was made');
            assert(sentFor(provider, 'OFFER-3A').length === n, 'the provider was not asked again');
            assert(sameJson(again.body.data.result, first.body.data.result), 'the same result');
        });

        await test('3b. Another input, another caller and changed AI settings each miss the cache', async () => {
            const other = await invoke(alice.token, cachedId, { offer_text: 'OFFER-3B' });
            assert(other.body.data?.function?.cached === false, 'another input misses');
            const n = sentFor(provider, 'OFFER-3A').length;
            const byAgent = await invoke(runner, cachedId, { offer_text: 'OFFER-3A' });
            assert(byAgent.status === 200 && byAgent.body.data.function?.cached === false, `another caller misses: ${err(byAgent)}`);
            assert(sentFor(provider, 'OFFER-3A').length === n + 1, 'the agent\'s run asked the provider');
            await pointAtStub(alice, provider, `${alice.model}-changed`, false);
            const afterChange = await invoke(alice.token, cachedId, { offer_text: 'OFFER-3A' });
            assert(afterChange.body.data?.function?.cached === false, 'changed AI settings miss');
            await pointAtStub(alice, provider, alice.model, false);
        });

        // ── 4. versions ────────────────────────────────────────────────────────
        await test('4a. PUT with `function` publishes a new version; the current one runs by default, a pinned old one on request', async () => {
            const up = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: rateOffer('rate-offer', '1.1.0', 'MARK-V2') }) });
            assert(up.status === 200 && up.body.data.source?.version === '1.1.0', `put ${err(up)}`);
            provider.queue('chat', good(90), carries('MARK-V2'));
            const cur = await invoke(alice.token, id, { offer_text: 'OFFER-4A' });
            assert(cur.status === 200 && cur.body.data.function?.version === '1.1.0' && cur.body.data.result?.score === 90, `current ${err(cur)}`);
            provider.queue('chat', good(10), carries('MARK-V1'));
            const pinned = await invoke(alice.token, id, { offer_text: 'OFFER-4A' }, '1.0.0');
            assert(pinned.status === 200 && pinned.body.data.function?.version === '1.0.0' && pinned.body.data.result?.score === 10, `pinned ${err(pinned)}`);
        });

        await test('4b. A version that is not newer is 409 VERSION_NOT_NEWER; a renamed one 400; a version not kept 404', async () => {
            const same = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: rateOffer('rate-offer', '1.0.5', 'x') }) });
            assert(same.status === 409 && same.body?.error?.code === 'VERSION_NOT_NEWER', `older ${err(same)}`);
            const renamed = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: rateOffer('other-name', '9.0.0', 'x') }) });
            assert(renamed.status === 400, `renamed ${err(renamed)}`);
            const kept = (await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) })).body.data?.function;
            assert(kept?.current === '1.1.0' && !kept.versions?.some((v: any) => ['1.0.5', '9.0.0'].includes(v?.version ?? v)), `the refused versions were kept: ${JSON.stringify(kept?.versions)}`);
            const missing = await invoke(alice.token, id, { offer_text: 'x' }, '7.7.7');
            assert(missing.status === 404 && missing.body?.error?.code === 'VERSION_NOT_FOUND', `missing ${err(missing)}`);
        });

        // ── 5. who ─────────────────────────────────────────────────────────────
        await test('5a. Another owner reaches a private function nowhere: GET, invoke, PUT and DELETE answer as for no id', async () => {
            const get = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(bob.token) });
            assert(get.status === 404, `get ${get.status}`);
            const run = await invoke(bob.token, id, { offer_text: 'x' });
            assert(run.status === 404, `invoke ${run.status}`);
            const put = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ visibility: 'owner' }) });
            assert(put.status === 404, `put ${put.status}`);
            const del = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(bob.token) });
            assert(del.status === 404, `delete ${del.status}`);
        });

        await test('5b. Shared with visibility owner, another owner runs it on HIS OWN AI: his model, and his request is the one the stub sees', async () => {
            const share = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ visibility: 'owner' }) });
            assert(share.status === 200 && share.body.data.visibility === 'owner', `share ${err(share)}`);
            provider.queue('chat', good(55), r => r.body.includes('OFFER-5B'));
            const r = await invoke(bob.token, id, { offer_text: 'OFFER-5B' });
            assert(r.status === 200 && r.body.data.result?.score === 55, `bob runs ${err(r)}`);
            const sent = sentFor(provider, 'OFFER-5B');
            assert(sent.length === 1 && JSON.parse(sent[0]!.body).model === bob.model, `bob's model ran: ${sent.map(s => JSON.parse(s.body).model)}`);
            const get = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(bob.token) });
            assert(get.status === 200 && get.body.data.function?.definition?.body?.prompt?.includes('MARK-V2'), 'an Open function shows its prompt to whoever may read it');
        });

        await test('5c. Only the owner\'s side changes or removes a shared function: another owner is refused 403', async () => {
            const put = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(bob.token), body: JSON.stringify({ function: rateOffer('rate-offer', '5.0.0', 'MARK-BOB') }) });
            assert(put.status === 403, `put ${err(put)}`);
            const del = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(bob.token) });
            assert(del.status === 403, `delete ${err(del)}`);
            const still = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) });
            assert(still.body.data.function?.current === '1.1.0', 'nothing changed');
        });

        await test('5d. Visibility public is refused under self_only, as for any capability', async () => {
            const r = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ visibility: 'public' }) });
            assert(r.status === 403 && r.body?.error?.code === 'PUBLIC_DISABLED', `public ${err(r)}`);
        });

        await test('5e0. An agent without ai:use is refused 403 SCOPE_DENIED naming ai:use, and no model is asked', async () => {
            const before = provider.requests.length;
            const r = await invoke(noAi, id, { offer_text: 'OFFER-5E0' });
            assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED' && String(r.body?.error?.message).includes('ai:use'), `no ai:use ${err(r)}`);
            assert(provider.requests.length === before, 'the provider was not asked');
        });

        await test('5e. An agent with work:request and ai:use runs a function but cannot write one', async () => {
            const w = await createFn(runner, rateOffer('runner-made', '1.0.0', 'x'));
            assert(w.status === 403, `write ${err(w)}`);
            const none = await json(`/v1/capabilities/${encodeURIComponent(`aifn:${alice.name}/runner-made`)}`, { headers: auth(alice.token) });
            assert(none.status === 404, `the runner's refused create is stored: ${none.status}`);
            provider.queue('chat', good(42), carries('OFFER-5E'));
            const r = await invoke(runner, id, { offer_text: 'OFFER-5E' });
            assert(r.status === 200 && r.body.data.result?.score === 42, `run ${err(r)}`);
        });

        await test('5f. A function an agent writes belongs to its owner, and the owner changes it', async () => {
            const w = await createFn(writer, rateOffer('agent-made', '1.0.0', 'MARK-AGENT'));
            assert(w.status === 201 && w.body.data.ownerGhii === alice.ghii && w.body.data.id === `aifn:${alice.name}/agent-made`, `agent create ${err(w)}`);
            const up = await json(`/v1/capabilities/${encodeURIComponent(`aifn:${alice.name}/agent-made`)}`, { method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ function: rateOffer('agent-made', '1.0.1', 'MARK-AGENT2') }) });
            assert(up.status === 200 && up.body.data.source?.version === '1.0.1', `owner update ${err(up)}`);
        });

        // ── 6. privacy and tampering ───────────────────────────────────────────
        await test('6a. The call log keeps the input\'s field names, never its values', async () => {
            const logs = await json(`/v1/admin/capabilities/${encodeURIComponent(id)}/logs`, { headers: auth(operator.token) });
            assert(logs.status === 200, `logs ${err(logs)}`);
            const text = JSON.stringify(logs.body.data);
            assert(text.includes('offer_text'), 'the field name is kept');
            assert(!text.includes('OFFER-5B') && !text.includes('OFFER-2A') && !text.includes('OFFER-5E'), 'no input value is kept');
            const errors = (logs.body.data.logs ?? logs.body.data.entries ?? logs.body.data.items ?? []).map((l: any) => l.error).filter(Boolean);
            assert(errors.length > 0 && errors.every((e: string) => /^[A-Z_]+$/.test(e)), `a failure is logged by its code alone: ${JSON.stringify(errors).slice(0, 200)}`);
            const statsErr = logs.body.data.stats?.lastError;
            // 2b, 2d and 5e0 failed on this row, so its last error is set.
            assert(typeof statsErr === 'string' && /^[A-Z_]+$/.test(statsErr), `stats.lastError is a code: ${statsErr}`);
        });

        await test('6a2. Another account cannot take an aifn: id for a capability of its own', async () => {
            const r = await json('/v1/capabilities', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ id: `aifn:${alice.name}/squat`, name: 'x', summary: 'x' }) });
            assert(r.status === 400 && String(r.body?.error?.message).includes('aifn:'), `squat ${err(r)}`);
        });

        await test('6b. A memory write under the record\'s key in the owner\'s own namespace does not change the function', async () => {
            const forged = await json('/v1/memory', {
                method: 'POST', headers: auth(alice.token),
                body: JSON.stringify({ key: 'aifn.rate-offer', visibility: 'private', value: { spec: 'aimeat.ai-function/v1', name: 'rate-offer', current: '9.9.9', versions: [] } }),
            });
            assert(forged.status === 201, `the write answered ${err(forged)}`);
            const get = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) });
            assert(get.body.data.function?.current === '1.1.0', `the function is unchanged: ${get.body.data.function?.current}`);
        });

        // ── 7. the eval kind `function` ────────────────────────────────────────
        await test('7a. An eval set of kind function runs every case as the caller in the background and scores it', async () => {
            const set = await json('/v1/evals/function/rate-offer', {
                method: 'PUT', headers: auth(alice.token),
                body: JSON.stringify({ repeats: 1, cases: [
                    { id: 'has-score', prompt: JSON.stringify({ offer_text: 'OFFER-7A' }), expect: [{ kind: 'contains', value: '"score"' }] },
                    { id: 'bad-input', prompt: '{"nope": true}', expect: [{ kind: 'contains', value: '"score"' }] },
                ] }),
            });
            assert(set.status === 200, `set ${err(set)}`);
            provider.queue('chat', good(70), carries('OFFER-7A'));
            const run = await json('/v1/evals/function/rate-offer/run', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({}) });
            assert(run.status === 202 && run.body.data?.function_trials === 2, `run ${err(run)}`);
            let done: any = null;
            for (let i = 0; i < 40 && !done; i++) {
                await sleep(250);
                const g = await json('/v1/evals/function/rate-offer', { headers: auth(alice.token) });
                const latest = g.body?.data?.runs?.[0];
                if (latest && latest.status !== 'running') done = latest;
            }
            assert(done?.status === 'done', `the run ended: ${JSON.stringify(done)?.slice(0, 300)}`);
            assert(done.revision === '1.1.0' && done.with?.score === 0.5, `one of two cases passes: ${JSON.stringify(done.with)}`);
            const bad = done.with.cases.find((c: any) => c.id === 'bad-input');
            assert(String(bad?.failures?.[0] ?? '').includes('does not contain'), 'the input the schema refused fails its case');
        });

        // ── 7b. a background AI job ───────────────────────────────────────────
        await test('7b. An AI job with `function` runs the function in the background and writes its output object to result_key', async () => {
            provider.queue('chat', good(64), carries('OFFER-7B'));
            const start = await json('/v1/ai/jobs', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ function: { id, input: { offer_text: 'OFFER-7B' } }, result_key: 'aifn-e2e.job-result' }) });
            assert(start.status === 202, `start ${err(start)}`);
            const jobId = start.body.data?.job_id;
            assert(typeof jobId === 'string', `a job id: ${JSON.stringify(start.body.data)}`);
            let job: any = null;
            for (let i = 0; i < 60; i++) {
                await sleep(250);
                const g = await json(`/v1/ai/jobs/${jobId}`, { headers: auth(alice.token) });
                job = g.body?.data?.job ?? g.body?.data;
                if (job?.state === 'done' || job?.state === 'failed') break;
            }
            assert(job?.state === 'done', `the job ended done: ${JSON.stringify(job)?.slice(0, 300)}`);
            assert(job.function?.version === '1.1.0', `the version is pinned on the record: ${JSON.stringify(job.function)}`);
            const out = await json('/v1/memory/aifn-e2e.job-result', { headers: auth(alice.token) });
            assert(out.status === 200 && out.body.data?.value?.score === 64, `the output object is the answer: ${JSON.stringify(out.body.data?.value)}`);
        });

        await test('7c. A job with `function` refuses the fields the function decides, an input its schema refuses, and a function it may not call', async () => {
            const both = await json('/v1/ai/jobs', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ function: { id, input: { offer_text: 'x' } }, prompt: 'also this', result_key: 'aifn-e2e.x' }) });
            assert(both.status === 400 && both.body?.error?.code === 'INVALID_BODY', `prompt beside function ${err(both)}`);
            const shape = await json('/v1/ai/jobs', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ function: { id, input: { nope: 1 } }, result_key: 'aifn-e2e.x' }) });
            assert(shape.status === 400 && shape.body?.error?.code === 'INPUT_SHAPE', `input ${err(shape)}`);
            const priv = await json(`/v1/capabilities/${encodeURIComponent(`aifn:${alice.name}/agent-made`)}`, { headers: auth(bob.token) });
            assert(priv.status === 404, 'agent-made is private to alice');
            const other = await json('/v1/ai/jobs', { method: 'POST', headers: auth(bob.token), body: JSON.stringify({ function: { id: `aifn:${alice.name}/agent-made`, input: { offer_text: 'x' } }, result_key: 'aifn-e2e.x' }) });
            assert(other.status === 404 && other.body?.error?.code === 'NOT_FOUND', `another owner's private function ${err(other)}`);
            for (const o of [alice, bob]) {
                const jobs = await json('/v1/ai/jobs?state=all', { headers: auth(o.token) });
                assert(jobs.status === 200 && !JSON.stringify(jobs.body.data.jobs).includes('aifn-e2e.x'), `a refused job was queued for ${o.name}: ${JSON.stringify(jobs.body.data ?? jobs.body.error)?.slice(0, 300)}`);
            }
        });

        // ── 8. removal ─────────────────────────────────────────────────────────
        await test('8a. DELETE removes the record and the row together, and the name is free again', async () => {
            const del = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth(alice.token) });
            assert(del.status === 200, `delete ${err(del)}`);
            const get = await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) });
            assert(get.status === 404, `gone ${get.status}`);
            const run = await invoke(bob.token, id, { offer_text: 'x' });
            assert(run.status === 404, `no run ${run.status}`);
            const again = await createFn(alice.token, rateOffer('rate-offer', '1.0.0', 'MARK-AGAIN'));
            assert(again.status === 201 && again.body.data.source?.version === '1.0.0', `recreate ${err(again)}`);
            const back = (await json(`/v1/capabilities/${encodeURIComponent(id)}`, { headers: auth(alice.token) })).body.data?.function;
            assert(back?.current === '1.0.0' && back.definition?.body?.prompt?.includes('MARK-AGAIN'), `the recreated function reads back: ${JSON.stringify(back)?.slice(0, 200)}`);
        });
    } finally {
        await stopAiStubNode(server);
        await provider.close();
    }
    finish();
})().catch(e => { console.error(e); process.exit(1); });
