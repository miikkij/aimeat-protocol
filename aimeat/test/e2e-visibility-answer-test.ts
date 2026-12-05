/**
 * @file test/e2e-visibility-answer-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visibility answer test (services/visibility/answer-test.ts): the node asks three
 *   web-searching AI answer services what they say about the owner's company and compares each answer
 *   with the company's public facts. On a node this suite boots, because the test is an operator
 *   setting read from the running configuration and the AI calls go to a fake provider on loopback
 *   (AIMEAT_AI_FIXED_BASEURL_OVERRIDES) that answers with the sandbox stand-in
 *   (scripts/lib/fake-answer-services.ts): fixed answers per service, some right, some wrong with a
 *   source, one wrong with none, some "no information", and a rule in place of the comparison model.
 *
 *   Designed use: the operator switches it on, the owner switches their own test on, writes the
 *   company's public facts, reads the questions and the price, runs the test over REST, and their AI
 *   reads the result with aimeat_visibility_report; a second run in the month replaces the record.
 *   Failure modes: off on the node answers 503 FEATURE_DISABLED and calls nothing; the owner's switch
 *   off answers 409 ANSWER_TEST_OFF; no company and facts that are not public are named blockers; a
 *   daily AI budget below the estimate is refused 402 before anything is spent; a node set up for
 *   the EU only sends no call outside the EU (the services' models are not offered at the EU address);
 *   another owner sees none of it; an agent without signals:write cannot switch or run it, and one
 *   without signals:read cannot read it.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-visibility-answer-test
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #8, wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, modelsJson } from './helpers/fake-ai-provider.js';
import { answerServiceAnswer, ANSWER_TEST_SAMPLE } from '../scripts/lib/fake-answer-services.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
const month = new Date().toISOString().slice(0, 7);

// ── The fake provider: the stand-in's fixed answers, under the model the call named ──
const fake = await startFakeAiProvider(0);
fake.setDefault('chat', (req) => {
    const body = (req.json ?? {}) as Record<string, unknown>;
    return chatJson(answerServiceAnswer(body) ?? 'ok', { model: String(body.model ?? 'stub/test-model').replace(/:online$/, '') });
});
// The EU address offers one model, none of the answer services'.
fake.setDefault('models', modelsJson([{ id: 'mistralai/mistral-small-2603', name: 'Mistral Small', context_length: 32000, pricing: { prompt: '0.0000001', completion: '0.0000003' }, supported_parameters: ['tools'] }]));
const STUB_PATH = new URL(fake.baseUrl).pathname.replace(/\/$/, '');
const chatsTo = (prefix: string) => fake.requestsFor('chat').filter(r => r.pathname.startsWith(`${STUB_PATH}${prefix}/`)).length;

process.env.AIMEAT_OPENROUTER_INSTANCE_KEY = 'sk-node-e2e-answer-test-never-billed';
process.env.AIMEAT_CHAT_FREE_ALLOWANCE_USD = '5';
process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
process.env.AIMEAT_AI_FIXED_BASEURL_OVERRIDES = JSON.stringify({
    openrouter: `${fake.baseUrl}/any`, 'openrouter-eu': `${fake.baseUrl}/eu`, 'openrouter-us': `${fake.baseUrl}/us`,
});

console.log('\n=== AIMEAT visibility answer test E2E ===\n');

const node = await bootNode({
    port: suitePort(32300, BASE), nodeId: 'aimeat-answers-001-e2e',
    configure: (c) => { c.answerTestEnabled = false; c.companyPublicEnabled = true; },
});
const N = node.baseUrl;

const rest = async (path: string, token: string, opts: { body?: unknown; method?: string } = {}): Promise<{ status: number; body: Body }> => {
    const res = await fetch(`${N}${path}`, {
        method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    let body: Body = { _raw: text };
    try { body = JSON.parse(text) as Body; } catch { /* stays raw */ }
    return { status: res.status, body };
};
const view = async (token: string): Promise<Body> => {
    const r = await rest('/v1/visibility/answer-test', token);
    assert(r.status === 200, `the view: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body.data;
};
const run = (token: string) => rest('/v1/visibility/answer-test/run', token, { method: 'POST', body: {} });
const switchTest = (token: string, on: boolean) => rest('/v1/visibility/settings', token, { method: 'PUT', body: { answer_test: on } });

let op = { name: '', token: '' }, alice = { name: '', token: '', ghii: '' }, bob = { name: '', token: '' };
let companyId = '';

await test('Setup: an operator, alice and bob on a node where the answer test is off', async () => {
    const o = await registerOwner(N, `atop${stamp}`); op = { name: o.name, token: o.token };
    const a = await registerOwner(N, `atalice${stamp}`); alice = { name: a.name, token: a.token, ghii: a.ghii };
    const b = await registerOwner(N, `atbob${stamp}`); bob = { name: b.name, token: b.token };
    assert(node.config.answerTestEnabled === false && op.token.length > 0, 'the node must start with the test off');
});

console.log('\nOff, and the blockers before anything is spent');

await test('1. off on the node: the view says so, the run answers 503 FEATURE_DISABLED on REST and the tool, and nothing is called', async () => {
    const v = await view(alice.token);
    assert(v.node_enabled === false && v.enabled === false && v.blocker?.code === 'FEATURE_DISABLED', `view ${JSON.stringify({ n: v.node_enabled, e: v.enabled, b: v.blocker })}`);
    const r = await run(alice.token);
    assert(r.status === 503 && r.body.error?.code === 'FEATURE_DISABLED', `run ${r.status} ${JSON.stringify(r.body.error)}`);
    const ai = await openSession(N, (await makeAgent(N, alice, ['signals:read', 'signals:write'])).token, 'answers-off');
    const t = await callTool(ai, 'aimeat_visibility_settings_set', { answer_test_run: true });
    assert(t.isError && /FEATURE_DISABLED/.test(t.text), `tool ${t.text.slice(0, 200)}`);
    assert(fake.requestsFor('chat').length === 0, 'no AI call while the test is off');
});

await test('2. on on the node and off for the owner: 409 ANSWER_TEST_OFF, and no company is a named blocker', async () => {
    node.config.answerTestEnabled = true;
    const r = await run(alice.token);
    assert(r.status === 409 && r.body.error?.code === 'ANSWER_TEST_OFF', `run ${r.status} ${JSON.stringify(r.body.error)}`);
    const s = await switchTest(alice.token, true);
    assert(s.status === 200, `switch on ${s.status} ${JSON.stringify(s.body).slice(0, 200)}`);
    const v = await view(alice.token);
    assert(v.node_enabled === true && v.enabled === true && v.blocker?.code === 'NO_COMPANY' && typeof v.blocker.link === 'string', `view ${JSON.stringify(v.blocker)}`);
    assert(v.estimate && typeof v.estimate.usd === 'number' && v.estimate.usd > 0, `the price is shown before the first run: ${JSON.stringify(v.estimate)}`);
    const r2 = await run(alice.token);
    assert(r2.status === 409 && r2.body.error?.code === 'NO_COMPANY', `run without a company ${r2.status} ${JSON.stringify(r2.body.error)}`);
    assert(fake.requestsFor('chat').length === 0, 'no AI call without a company');
});

await test('3. facts that are written and not public are a blocker of their own; public facts give the questions', async () => {
    const c = await rest('/v1/companies', alice.token, { body: { name: ANSWER_TEST_SAMPLE.company.name } });
    assert(c.status === 201, `company ${c.status} ${JSON.stringify(c.body).slice(0, 300)}`);
    companyId = c.body.data.id ?? c.body.data.company?.id;
    const put = await rest(`/v1/companies/${companyId}/public`, alice.token, { method: 'PUT', body: { public_facts: ANSWER_TEST_SAMPLE.facts, public_answers: false } });
    assert(put.status === 200, `facts ${put.status} ${JSON.stringify(put.body).slice(0, 300)}`);
    const hidden = await view(alice.token);
    assert(hidden.blocker?.code === 'FACTS_NOT_PUBLIC' && hidden.questions.length === 0, `hidden facts: ${JSON.stringify(hidden.blocker)}`);
    const r = await run(alice.token);
    assert(r.status === 409 && r.body.error?.code === 'FACTS_NOT_PUBLIC', `run on hidden facts ${r.status} ${JSON.stringify(r.body.error)}`);

    const open = await rest(`/v1/companies/${companyId}/public`, alice.token, { method: 'PUT', body: { public_answers: true } });
    assert(open.status === 200, `public ${open.status} ${JSON.stringify(open.body).slice(0, 300)}`);
    const v = await view(alice.token);
    assert(v.blocker === null && v.company?.name === ANSWER_TEST_SAMPLE.company.name, `ready: ${JSON.stringify({ b: v.blocker, c: v.company })}`);
    const kinds = (v.questions as Body[]).map(q => q.kind).sort();
    assert(JSON.stringify(kinds) === '["contact","hours","location","services"]' && v.questions.every((q: Body) => q.question && q.fact), `the questions: ${JSON.stringify(v.questions).slice(0, 400)}`);
    assert(v.services.length === 3 && v.latest === null, `three services and no result yet: ${JSON.stringify(v.services)}`);
});

await test('4. a daily AI budget below the estimate is refused 402 before anything is spent', async () => {
    const low = await rest('/v1/memory', alice.token, { body: { key: 'openrouter.settings', visibility: 'private', value: { daily_budget_usd: 0.001 } } });
    assert(low.status === 201 || low.status === 200, `budget ${low.status} ${JSON.stringify(low.body).slice(0, 200)}`);
    const r = await run(alice.token);
    await rest(`/v1/memory/${encodeURIComponent('openrouter.settings')}`, alice.token, { method: 'DELETE' });
    assert(r.status === 402 && r.body.error?.code === 'AI_BALANCE_TOO_LOW' && /nothing was spent/.test(r.body.error.message), `run ${r.status} ${JSON.stringify(r.body.error)}`);
    assert(fake.requestsFor('chat').length === 0, 'no AI call when the budget cannot cover the run');
});

console.log('\nThe run');

let first: Body = {};
await test('5. the run asks three services four questions and sorts each answer right, wrong or no information', async () => {
    const r = await run(alice.token);
    assert(r.status === 200, `run ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
    first = r.body.data;
    assert(first.type === 'aimeat.visibility.answer_test' && first.month === month && first.by === 'owner', `record ${JSON.stringify({ t: first.type, m: first.month, by: first.by })}`);
    assert(first.totals.asked === 12 && first.totals.failed === 0 && first.totals.unchecked === 0, `totals ${JSON.stringify(first.totals)}`);
    assert(first.totals.right === 6 && first.totals.wrong === 3 && first.totals.none === 3, `six right, three wrong, three none: ${JSON.stringify(first.totals)}`);
    const q = (kind: string) => (first.questions as Body[]).find(x => x.kind === kind)!;
    const a = (kind: string, service: string) => (q(kind).answers as Body[]).find(x => x.service === service)!;
    const price = a('services', 'perplexity');
    assert(price.verdict === 'wrong' && /39/.test(price.said) && /yrityshakemisto\.example/.test(price.source) && price.suggestion, `the wrong price names its source and a correction: ${JSON.stringify(price)}`);
    const phone = a('contact', 'anthropic');
    assert(phone.verdict === 'wrong' && phone.source === null, `a wrong answer with no source: ${JSON.stringify(phone)}`);
    assert(a('hours', 'anthropic').verdict === 'none' && a('location', 'openai').verdict === 'right', 'none and right are kept as such');
    assert(typeof first.reading === 'string' && /API/.test(first.reading), `the result says the answers come from the API: ${first.reading}`);
    assert(chatsTo('/any') === 13 && chatsTo('/eu') === 0 && chatsTo('/us') === 0, `twelve answers and one comparison at the node's address: any=${chatsTo('/any')} eu=${chatsTo('/eu')} us=${chatsTo('/us')}`);
    const sent = fake.requestsFor('chat').map(x => x.body).join('\n');
    assert(sent.includes(ANSWER_TEST_SAMPLE.company.name) && !sent.includes(alice.name), 'the questions carry the company, never the account');
});

await test('6. the owner\'s AI reads the result in the report; a second run in the month replaces the record', async () => {
    const reader = await openSession(N, (await makeAgent(N, alice, ['signals:read'])).token, 'answers-reader');
    const rep = await callTool(reader, 'aimeat_visibility_report', {});
    assert(!rep.isError && rep.data.answer_test?.latest?.month === month && rep.data.answer_test.latest.totals.wrong === 3, `report ${rep.text.slice(0, 300)}`);
    const again = await run(alice.token);
    assert(again.status === 200 && again.body.data.ran_at !== first.ran_at, `second run ${again.status}`);
    const v = await view(alice.token);
    assert(v.months.length === 1 && v.months[0].month === month && v.latest.ran_at === again.body.data.ran_at, `one record a month: ${JSON.stringify(v.months)}`);
});

console.log('\nWho may');

await test('7. an agent without signals:write cannot switch or run the test; one without signals:read cannot read it', async () => {
    const reader = await makeAgent(N, alice, ['signals:read']);
    const before = fake.requestsFor('chat').length;
    const r = await run(reader.token);
    assert(r.status === 403, `run by a reader ${r.status} ${JSON.stringify(r.body.error)}`);
    const off = await switchTest(reader.token, false);
    assert(off.status === 403, `switch by a reader ${off.status}`);
    const readerAi = await openSession(N, reader.token, 'answers-no-write');
    const t = await callTool(readerAi, 'aimeat_visibility_settings_set', { answer_test_run: true });
    assert(t.isError, `the tool refuses: ${t.text.slice(0, 200)}`);
    assert(fake.requestsFor('chat').length === before && (await view(alice.token)).enabled === true, 'nothing ran and the switch stayed on');
    const blind = await makeAgent(N, alice, ['memory:read']);
    const g = await rest('/v1/visibility/answer-test', blind.token);
    assert(g.status === 403, `read without signals:read ${g.status}`);
});

await test('8. another owner sees none of it and runs nothing on alice\'s company', async () => {
    const v = await view(bob.token);
    assert(v.latest === null && v.months.length === 0 && v.company === null && v.enabled === false, `bob's own view: ${JSON.stringify({ l: v.latest, c: v.company, e: v.enabled })}`);
    assert(!JSON.stringify(v).includes(ANSWER_TEST_SAMPLE.company.name), 'no word of alice\'s company');
    const peek = await rest(`/v1/memory/${encodeURIComponent(`signals.visibility.test.${month}`)}?agent=${encodeURIComponent(alice.ghii)}`, bob.token);
    assert(peek.status === 403 || peek.status === 404, `bob reads alice's record: ${peek.status}`);
    const named = await rest('/v1/visibility/settings', bob.token, { method: 'PUT', body: { answer_test: true, answer_test_company: ANSWER_TEST_SAMPLE.company.slug } });
    assert(named.status === 200, `bob's own settings ${named.status}`);
    const r = await run(bob.token);
    assert(r.status === 409 && r.body.error?.code === 'NO_COMPANY', `bob's run finds no company of his: ${r.status} ${JSON.stringify(r.body.error)}`);
});

console.log('\nEU only');

await test('9. on a node set up for the EU only, the run is refused before a call: the services are not at the EU address', async () => {
    const kept = (await view(alice.token)).latest.ran_at;
    node.config.aiRegionMode = 'eu-only';
    const before = fake.requestsFor('chat').length;
    const r = await run(alice.token);
    node.config.aiRegionMode = '';
    assert(r.status === 400 && r.body.error?.code === 'AI_MODEL_NOT_IN_REGION', `run ${r.status} ${JSON.stringify(r.body.error)}`);
    const msg = String(r.body.error.message);
    assert(/nothing was spent/.test(msg) && /EU only/.test(msg) && r.body.error.details?.region === 'eu', `the refusal says why: ${msg}`);
    assert(fake.requestsFor('chat').length === before, 'no AI call at any address');
    assert(fake.requestsFor('models').some(x => x.pathname.startsWith(`${STUB_PATH}/eu/`)), 'the EU address was asked what it offers');
    assert((await view(alice.token)).latest.ran_at === kept, 'the kept result is untouched');
});

await new Promise<void>((r) => node.server.close(() => r()));
await fake.close();
finish();
