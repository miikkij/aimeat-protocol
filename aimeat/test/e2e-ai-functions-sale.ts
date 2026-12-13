/**
 * @file test/e2e-ai-functions-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions, phase 5, end to end: selling a function per run (design spec
 *   doc-mxjp18xajruw, the sold function). Done when an author lists a function for a price, a second
 *   owner without a contract is refused, accepts the offering and runs the function on the author's
 *   AI, and each run draws the price from the contract, with a failed run given back.
 *
 *   NOTHING INSIDE THE NODE IS MOCKED. A local OpenAI-compatible stub stands in for the provider
 *   (test/helpers/fake-ai-provider.ts), and the node's test money rail settles the money
 *   (AIMEAT_TEST_MONEY_HANDLER). Each owner's AI settings name their own model (`stub/<name>`), so
 *   whose AI ran is read off the wire.
 *
 *   WHAT IS PROVEN, by area:
 *     1  the sale is checked at save: a price without the buyer payer, the buyer beside another payer,
 *        a sold function at Open, a quota on a sold function
 *     2  the listing: a sold public function is an offering of kind ai-function at its price; a
 *        private one is not listed
 *     3  the done criterion: no contract is 402 NO_CONTRACT with nothing run; the contract opens the
 *        run on the author's AI; each run draws the price; a failed run is given back; pay "me" is
 *        refused; the buyer does not read the instructions
 *     4  the author runs their own function free; another owner cannot change its price
 *     5  stopping the sale delists it
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-functions-sale.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, selling).
 */
import { startAiStubNode, stopAiStubNode } from './helpers/ai-provider-stub-node.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { test, assert, json as harnessJson, finish } from './helpers/harness.js';

// 28001/28002 are this suite's own pair (scripts/check-suite-ports.ts).
const PORT = process.env.E2E_AI_FUNCTIONS_SALE_PORT ?? '28001';
const BASE = `http://localhost:${PORT}`;
const STUB_PORT = parseInt(process.env.E2E_AI_FUNCTIONS_SALE_UPSTREAM_PORT ?? '28002', 10);
const NODE_ID = process.env.AIMEAT_NODE_ID ?? 'aimeat-local-001-dev';

const json = (path: string, opts: RequestInit = {}) => harnessJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 600);
const q = (s: string) => encodeURIComponent(s);
const post = (token: string, path: string, body: unknown = {}) => json(path, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const put = (token: string, path: string, body: unknown = {}) => json(path, { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });

interface Owner { name: string; ghii: string; token: string }

async function setupOwner(label: string): Promise<Owner> {
    const name = `aifsale${label}${Date.now()}`.toLowerCase();
    const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'AI fn sale', password: 'AiFnTest1234' }) });
    assert(reg.status === 201, `ghii ${err(reg)}`);
    const tok = await ownerSignIn(BASE, name, 'AiFnTest1234');
    assert(tok.status === 200 && tok.body?.data?.token, `token ${tok.status}`);
    return { name, ghii: `${name}@${NODE_ID}`, token: tok.body.data.token as string };
}

async function pointAtStub(owner: Owner, provider: FakeAiProvider): Promise<void> {
    const r = await post(owner.token, '/v1/memory', { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: `stub/${owner.name}`, daily_budget_usd: 50 } });
    assert(r.status === 201, `settings ${err(r)}`);
}

const IO = {
    input: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 } } },
    output: { type: 'object', required: ['upper'], properties: { upper: { type: 'string' } } },
};
const FLOOR = { recipients: 'an AI provider in the EU', countries: ['EU'], training: false, retention: 'none', personalData: [] };
const SOLD = { payers: { allowed: ['buyer'] }, sale: { price: 0.02, currency: 'EUR' }, openness: { level: 'closed' }, floor: FLOOR };
const PRICE_MICRO = 20_000;
const fnOf = (name: string, extra: Record<string, unknown>) => ({ name, version: '1.0.0', title: 'Huuda myyty', summary: 'Capital letters, sold per run.', prompt: 'MARK-SOLD Write the text in capital letters.', ...IO, ...extra });
const create = (token: string, fn: Record<string, unknown>, visibility = 'public') => post(token, '/v1/capabilities', { name: String(fn.title), summary: 'x', visibility, function: fn });
const invoke = (token: string, id: string, body: Record<string, unknown>) => post(token, `/v1/capabilities/${q(id)}/invoke`, body);
const modelsSent = (p: FakeAiProvider, from: number) => p.requestsFor('chat').slice(from).map(r => { try { return JSON.parse(r.body).model as string; } catch { return '?'; } });

(async () => {
    console.log('\n── AI functions, phase 5: selling a function per run ──');
    const provider = await startFakeAiProvider(STUB_PORT);
    // A text with BREAK in it gets an answer the output schema refuses, so that run fails after the charge.
    provider.setDefault('chat', r => r.body.includes('BREAK')
        ? chatJson('{"wrong":1}')
        : chatJson('{"upper":"HELLO WORLD"}', { usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13, cost: 0.0001 } }));
    const server = await startAiStubNode(PORT, BASE, { AIMEAT_TEST_MONEY_HANDLER: 'true' });
    try {
        // Alice is the first account of this node, so its operator: a review, if the node asks one, is hers.
        const alice = await setupOwner('a');
        const bob = await setupOwner('b');
        await pointAtStub(alice, provider);
        await pointAtStub(bob, provider);
        const S = String(Date.now()).slice(-6);
        const NAME = `sold-${S}`; const ref = `aifn:${alice.name}/${NAME}`;
        const offeringOf = async (token: string) => {
            const r = await json(`/v1/exchange/offerings?ext=${q(ref)}`, { headers: auth(token) });
            assert(r.status === 200, `offerings ${err(r)}`);
            return (r.body.data.offerings as any[]).find(o => o.ext === ref && o.state !== 'delisted') ?? null;
        };
        const contractOf = async (owner: Owner) => {
            const r = await json('/v1/exchange/entitlements', { headers: auth(owner.token) });
            assert(r.status === 200, `entitlements ${err(r)}`);
            return (r.body.data.entitlements as any[]).find(e => e.ext === ref) ?? null;
        };

        // ── 1. the sale at save ─────────────────────────────────────────────────
        await test('1a. The sale is refused at save with the field it is about', async () => {
            const cases: Array<[Record<string, unknown>, string]> = [
                [{ sale: { price: 0.02 } }, 'set payers { allowed: [buyer] }'],
                [{ payers: { allowed: ['buyer', 'caller'] }, sale: { price: 0.02 } }, 'no other payer'],
                [{ payers: { allowed: ['buyer'] }, sale: { price: 0.02 } }, 'Adjustable or Closed'],
                [{ ...SOLD, quota: { perCaller: 3 } }, 'takes no quota'],
                [{ payers: { allowed: ['buyer'] }, openness: { level: 'adjustable' } }, 'function.sale'],
            ];
            for (const [i, [extra, what]] of cases.entries()) {
                const r = await create(alice.token, fnOf(`bad-${S}-${i}`, extra), 'private');
                assert(r.status === 400 && JSON.stringify(r.body?.error).includes(what), `${what}: ${err(r)}`);
            }
        });

        // ── 2. the listing ──────────────────────────────────────────────────────
        await test('2a. A sold function shown to everyone is an EXCHANGE offering of kind ai-function at its price', async () => {
            const r = await create(alice.token, fnOf(NAME, SOLD));
            assert(r.status === 201, `create ${err(r)}`);
            const card = await json(`/v1/capabilities/${q(ref)}`, { headers: auth(alice.token) });
            if (card.body?.data?.status === 'pending_review') {
                const review = await put(alice.token, `/v1/capabilities/${q(ref)}`, { status: 'active' });
                assert(review.status === 200, `review ${err(review)}`);
            }
            const o = await offeringOf(bob.token);
            assert(o, `no offering for ${ref}`);
            assert(o.kind === 'ai-function' && o.unit === 'money' && o.currency === 'EUR', `the offering ${JSON.stringify(o).slice(0, 400)}`);
            assert(Number(o.basePrice ?? o.base_price) === PRICE_MICRO, `price ${JSON.stringify(o).slice(0, 400)}`);
            assert(o.providerGhii === alice.ghii || o.provider === alice.ghii || o.providerOwner === alice.name, `provider ${JSON.stringify(o).slice(0, 400)}`);
        });

        await test('2b. A sold function kept private is not listed', async () => {
            const priv = `sold-priv-${S}`;
            const r = await create(alice.token, fnOf(priv, SOLD), 'private');
            assert(r.status === 201, `create ${err(r)}`);
            const list = await json(`/v1/exchange/offerings?ext=${q(`aifn:${alice.name}/${priv}`)}`, { headers: auth(alice.token) });
            assert(list.status === 200 && !(list.body.data.offerings as any[]).some(o => o.ext === `aifn:${alice.name}/${priv}`), `a private function was listed: ${err(list)}`);
        });

        // ── 3. the done criterion ───────────────────────────────────────────────
        await test('3a. Without a contract the run is 402 NO_CONTRACT, and no model is asked', async () => {
            const before = provider.requestsFor('chat').length;
            const r = await invoke(bob.token, ref, { input: { text: 'no contract' } });
            assert(r.status === 402 && r.body?.error?.code === 'NO_CONTRACT', `no contract ${err(r)}`);
            assert(provider.requestsFor('chat').length === before, 'a model was asked without a contract');
        });

        await test('3b. The buyer reads the card and its price, but not the instructions', async () => {
            const card = await json(`/v1/capabilities/${q(ref)}`, { headers: auth(bob.token) });
            assert(card.status === 200, `card ${err(card)}`);
            assert(!JSON.stringify(card.body).includes('MARK-SOLD'), 'the buyer read the instructions of a sold function');
            const sale = card.body?.data?.function?.definition?.sale;
            assert(sale?.price === 0.02 && sale?.currency === 'EUR', `the buyer reads the price before accepting: ${JSON.stringify(sale)}`);
        });

        await test('3c. Bob accepts the offering; the run goes on alice\'s AI and draws the price from the contract', async () => {
            const o = await offeringOf(bob.token);
            const acc = await post(bob.token, '/v1/exchange/entitlements', { offering_id: o.offeringId ?? o.offering_id, cap_units: 1_000_000 });
            assert(acc.status === 201, `accept ${err(acc)}`);
            const from = provider.requestsFor('chat').length;
            const r = await invoke(bob.token, ref, { input: { text: 'hello world' } });
            assert(r.status === 200 && r.body.data.result?.upper === 'HELLO WORLD', `run ${err(r)}`);
            assert(modelsSent(provider, from).every(m => m === `stub/${alice.name}`) && modelsSent(provider, from).length >= 1, `whose AI: ${modelsSent(provider, from)}`);
            const c = await contractOf(bob);
            assert(c && Number(c.budget.spent_units) === PRICE_MICRO && c.budget.calls === 1, `the contract after one run ${JSON.stringify(c?.budget)}`);
        });

        await test('3d. A second run draws the price again', async () => {
            const r = await invoke(bob.token, ref, { input: { text: 'second run' } });
            assert(r.status === 200, `run ${err(r)}`);
            const c = await contractOf(bob);
            assert(Number(c.budget.spent_units) === 2 * PRICE_MICRO, `the contract after two runs ${JSON.stringify(c?.budget)}`);
        });

        await test('3e. A run that fails is given back: the contract stays where it was', async () => {
            const before = Number((await contractOf(bob)).budget.spent_units);
            const r = await invoke(bob.token, ref, { input: { text: 'BREAK this one' } });
            assert(r.status !== 200, `a broken answer passed: ${err(r)}`);
            const after = Number((await contractOf(bob)).budget.spent_units);
            assert(after === before, `the failed run was charged: ${before} -> ${after}`);
        });

        await test('3f. Pay "me" is refused for a sold function, and nothing is drawn', async () => {
            const before = Number((await contractOf(bob)).budget.spent_units);
            const r = await invoke(bob.token, ref, { input: { text: 'pay me' }, pay: 'me' });
            assert(r.status === 403 && ['FUNCTION_SOLD', 'OPENNESS_CLOSED'].includes(r.body?.error?.code), `pay me ${err(r)}`);
            assert(Number((await contractOf(bob)).budget.spent_units) === before, 'pay me drew on the contract');
        });

        // ── 4. the author's side ───────────────────────────────────────────────
        await test('4a. Alice runs her own sold function free, with no contract', async () => {
            const r = await invoke(alice.token, ref, { input: { text: 'own run' } });
            assert(r.status === 200 && r.body.data.result?.upper === 'HELLO WORLD', `own run ${err(r)}`);
            assert(!(await contractOf(alice)), 'the author holds a contract on her own function');
        });

        await test('4b. Bob cannot change the price of alice\'s function', async () => {
            const r = await put(bob.token, `/v1/capabilities/${q(ref)}`, { function: fnOf(NAME, { ...SOLD, version: '1.0.1', sale: { price: 0.000001 } }) });
            assert(r.status === 403 || r.status === 404, `another owner changed the sale: ${err(r)}`);
            const o = await offeringOf(bob.token);
            assert(Number(o.basePrice ?? o.base_price) === PRICE_MICRO, 'the price moved');
        });

        // ── 5. stopping the sale ────────────────────────────────────────────────
        await test('5a. Alice hides the function and its offering is delisted', async () => {
            const r = await put(alice.token, `/v1/capabilities/${q(ref)}`, { visibility: 'private' });
            assert(r.status === 200, `hide ${err(r)}`);
            assert(!(await offeringOf(bob.token)), 'the offering stayed listed after the function was hidden');
        });
    } finally {
        await stopAiStubNode(server);
        await provider.close();
    }
    finish();
})().catch(e => { console.error(e); process.exit(1); });
