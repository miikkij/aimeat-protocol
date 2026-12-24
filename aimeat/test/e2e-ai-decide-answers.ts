/**
 * @file test/e2e-ai-decide-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a decision becomes when the model's answer lacks something (security review portion
 *   42). On a node this suite boots, with a stand-in for the provider that leaves out what a test asks.
 *
 *   Designed use: an agent holding ai:use acts on a rule whose answers all carry a certainty, with no
 *   approval by a person, and goes on after an answer that could not be used.
 *   Failure modes: a rule says `act` while one of its thresholded answers has no certainty; a call the
 *   provider was paid for is missing from the owner's usage because its answer could not be used.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-ai-decide-answers
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createServer } from 'node:http';
import { BASE, assert, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { auth, json } from './helpers/purpose-kit.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);

console.log('\n=== What a decision becomes when the answer lacks something E2E ===\n');

// ── the provider's stand-in ──
// NOCONF in the state: a scale comes back with no confidence, which the provider's contract allows.
// NOANSWER: no question is answered, and the usage is told unless NOUSAGE says not to.
const stub = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => { raw += c.toString('utf8'); });
    req.on('end', () => {
        const asked = JSON.parse(raw || '{}') as Body;
        const state = JSON.stringify(asked.state ?? '');
        const one = (q: Body) => q.type === 'noul'
            ? { type: 'noul', noul: 0.91 }
            : {
                type: 'score', score: 2, ...(state.includes('NOCONF') ? {} : { confidence: 0.8 }),
                legend: Object.fromEntries((q.criteria as string[]).map((l, i) => [String(i), l])),
                probabilities: Object.fromEntries((q.criteria as string[]).map((_, i) => [String(i), i === 2 ? 1 : 0])),
            };
        const answers = state.includes('NOANSWER') ? {}
            : Object.fromEntries(Object.entries(asked.questions ?? {}).map(([id, q]) => [id, one(q as Body)]));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ model: asked.model, answers, ...(state.includes('NOUSAGE') ? {} : { usage: { input_tokens: 1200, output_tokens: 40 } }) }));
    });
});
await new Promise<void>((resolve) => { stub.listen(0, '127.0.0.1', () => resolve()); });
const stubPort = (stub.address() as { port: number }).port;

process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
// The block of e2e-ai-decide-register.ts: a lane runs one suite at a time (helpers/free-port.ts).
const node = await bootNode({
    port: suitePort(30700, BASE), nodeId: 'aimeat-decideans-001-e2e',
    configure: (c) => {
        c.allowPrivateEgress = true;
        c.decideEnabled = true;
        c.decideBaseUrl = `http://127.0.0.1:${stubPort}/v1/systemone`;
        c.decideInstanceKey = 'ts-node-key';
        c.chatFreeAllowanceUsd = 5;
    },
});
const N = node.baseUrl;
const call = (method: string, path: string, token: string, body?: unknown) =>
    json(path, { method, headers: auth(token), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, N);
const said = (r: { status: number; body: Body }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 300);

let alice: RegisteredOwner;
let agent: McpAgent;

await test('Seed: an owner and an agent holding ai:use', async () => {
    await registerOwner(N, `op${stamp}`);   // the node's operator, so alice is a plain owner
    alice = await registerOwner(N, `alice${stamp}`);
    agent = await makeAgent(N, alice, ['ai:use'], 'helper');
});

// ── 1. An answer without a certainty ─────────────────────────────────────────

await test('1. One thresholded answer without a certainty holds the outcome at ask, and with all of them the agent acts', async () => {
    const rule = {
        title: 'Archive the message', decides: 'whether the message is archived', sends: ['text'],
        questions: {
            settled: { type: 'noul', instructions: 'The matter of the message is settled.' },
            tone: { type: 'score', instructions: 'How calm is the message?', criteria: ['Not', 'Somewhat', 'Very'] },
        },
        thresholds: { settled: 0.5, tone: 1 }, bands: { act: 0.7, ask: 0.5 }, use: 'agent', gate: false,
        sample: { text: 'NOCONF thank you, all is well' },
    };
    const wrote = await call('PUT', '/v1/ai/decide/rules/archive-it', alice.token, rule);
    assert(wrote.status === 201, `the rule is written: ${said(wrote)}`);
    const run = (text: string) => call('POST', '/v1/ai/decide', agent.token, { rule: 'archive-it', state: { text }, subject: 'ticket.mixed', cache: false });
    const partly = await run('NOCONF thank you, all is well');
    assert(partly.status === 200 && partly.body.data.outcome === 'ask', `got ${said(partly)}`);
    assert(partly.body.data.result === 0.91, `the certainty that is there is told, got ${partly.body.data.result}`);
    const row = (await call('GET', `/v1/ai/decisions/${partly.body.data.decision_id}`, alice.token)).body.data;
    assert(row.outcome === 'ask', `the owner reads the same outcome on the record, got ${row.outcome}`);
    const tried = await call('POST', '/v1/ai/decide/rules/archive-it/try', alice.token, {});
    assert(tried.body.data?.outcome === 'ask', `the owner's own try is judged the same: ${said(tried)}`);
    const full = await run('Thank you, all is well');
    assert(full.status === 200 && full.body.data.outcome === 'act' && full.body.data.proceed === true, `got ${said(full)}`);
});

// ── 2. An answer that cannot be used ─────────────────────────────────────────

await test('2. An unusable answer is PROVIDER_ERROR for the owner and the agent, and its cost is metered when the provider reports it', async () => {
    const usage = async () => (await call('GET', '/v1/ai/usage', alice.token)).body.data;
    const recorded = async () => (await call('GET', '/v1/ai/decisions', alice.token)).body.data?.total;
    const urgent = { q: { type: 'noul', instructions: 'The sender needs an answer today.' } };
    const ask = (token: string, state: string) => call('POST', '/v1/ai/decide', token, { state, questions: urgent, cache: false });
    const before = await usage();
    const recordedBefore = await recorded();
    assert(typeof recordedBefore === 'number', `the register answers its total, got ${recordedBefore}`);
    for (const token of [alice.token, agent.token]) {
        const r = await ask(token, 'NOANSWER to this one.');
        assert(r.status === 502 && r.body.error?.code === 'PROVIDER_ERROR', `got ${said(r)}`);
        assert(String(r.body.error?.message).includes("question 'q' has no answer"), `it names the question: ${r.body.error?.message}`);
    }
    const viaTool = await callTool(await openSession(N, agent.token), 'aimeat_decide', { state: 'NOANSWER to a tool.', questions: urgent, cache: false });
    assert(viaTool.isError && viaTool.text.startsWith('PROVIDER_ERROR: '), `MCP: ${viaTool.text.slice(0, 200)}`);
    const after = await usage();
    assert(after.total_calls === before.total_calls + 3, `three paid calls are in the usage: ${before.total_calls} then ${after.total_calls}`);
    assert(after.spent_today_usd > before.spent_today_usd, `and their cost: ${before.spent_today_usd} then ${after.spent_today_usd}`);
    const silent = await ask(alice.token, 'NOANSWER and NOUSAGE.');
    assert(silent.status === 502 && silent.body.error?.code === 'PROVIDER_ERROR', `got ${said(silent)}`);
    assert((await usage()).total_calls === after.total_calls, 'no usage reported, nothing counted');
    assert(await recorded() === recordedBefore, 'and no decision is on the register');
    const good = await ask(agent.token, 'And the next one is answered.');
    assert(good.status === 200, `the agent goes on without anybody's approval: ${said(good)}`);
});

node.server.close();
stub.close();
finish();
