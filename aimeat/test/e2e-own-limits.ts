/**
 * @file test/e2e-own-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One account fills its limits and another does not notice (consumer accounts phase 6).
 *   The operator gives one account limits of its own (src/services/operator/account-limits.ts), smaller or
 *   larger than the node's, over REST and over MCP. Alice has them and Bob does not, and for each limit
 *   Alice reaches it, is refused with a code and a reason, and Bob does the same thing right after:
 *   memory, memory keys, files, agents, schedules, extensions, cortexes, apps, new people in a day and
 *   the AI amount of the month. The agent limit is asked on every way a new agent is made here, and by
 *   requests sent at one moment.
 *
 *   It starts its own node in this process (28754). The AI provider is test/helpers/fake-ai-provider.ts on
 *   loopback: no money moves and no outside service is reached.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-own-limits
 * @version-history
 *   v1.0.1 — 2026-12-28 — The refusal of the two tools is asked per surface: the CLI lane answers with the REST route's code.
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 6).
 */
import { bootNode, type BootedNode } from './helpers/boot-node.js';
import { ownNodeDb, runBackend } from './helpers/own-node-db.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { assert, finish, jsonAt, test } from './helpers/harness.js';
import { onSurface } from './helpers/surface.js';
import { NODE_MODE_DEFAULTS } from '../src/config/node-mode.js';
import { ANCHOR_TAG } from '../src/services/agent-record/anchor.js';

const PORT = 28754;
const S = Date.now().toString(36).slice(-5);
const KB = 1024;
const NODE_MODEL = 'openai/gpt-4o';

type Answer = { status: number; body: any; headers: Headers };
interface Who { name: string; ghii: string; token: string }

let node!: BootedNode;
let stub!: FakeAiProvider;
let json: ReturnType<typeof jsonAt>;
let op: Who, alice: Who, bob: Who;
let made = 0;

const send = (method: string, path: string, token: string, body?: unknown): Promise<Answer> =>
    json(path, { method, retry429: false, headers: { Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const said = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body).slice(0, 400)}`;
const ok = (r: Answer, what: string, status = 201): Answer => { assert(r.status === status, `${what}: ${said(r)}`); return r; };
const refused = (r: Answer, status: number, code: string, what: string): Answer => {
    assert(r.status === status && r.body?.error?.code === code, `${what}: ${said(r)}`);
    return r;
};
const person = async (what: string): Promise<Who> => registerOwner(node.baseUrl, `${what}${S}${++made}`);
const settings = (values: Record<string, number | boolean | string>): void => { Object.assign(node.config, values); };

const limitsPath = (who: Who) => `/v1/admin/owners/${who.name}/limits`;
/** The operator gives `who` limits of its own; null is the node's again. */
const give = async (who: Who, limits: Record<string, number | null>): Promise<any> =>
    ok(await send('PUT', limitsPath(who), op.token, { limits }), `the limits of ${who.name}`, 200).body.data;
const limitsOf = async (who: Who): Promise<any> => ok(await send('GET', limitsPath(who), op.token), `reads the limits of ${who.name}`, 200).body.data.limits;

const text = (kb: number) => 'x'.repeat(kb * KB - 2);
const remember = (who: { token: string }, key: string, kb: number) => send('POST', '/v1/memory', who.token, { key, value: text(kb), visibility: 'private' });
const putFile = (who: { token: string }, key: string, kb: number) =>
    send('POST', '/v1/storage', who.token, { key, data: Buffer.alloc(kb * KB, 7).toString('base64'), mime_type: 'image/png', visibility: 'private' });
const newPublicKey = async (): Promise<string> => {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { publicKey: CryptoKey };
    return (await crypto.subtle.exportKey('jwk', pair.publicKey)).x!;
};
const newAgent = (who: Who, name: string) => send('POST', '/v1/agents', who.token, { name, owner: who.name, scopes: ['memory:read'] });
const agentNames = async (who: Who): Promise<string[]> => (await node.storage.getAgentsByOwner(who.name)).map(a => a.name);
const schedule = (who: Who, name: string) => send('POST', '/v1/schedules', who.token, { kind: 'ai', cron: '0 7 * * *', display_name: name, prompt: 'Say hello.', enabled: false });
const extension = (who: Who, name: string) => send('POST', '/v1/extensions', who.token, {
    manifest: JSON.stringify({ metadata: { name, version: '1.0.0', description: 'Limit fixture', author: who.name }, actions: [{ id: 'echo', method: 'POST', path: '/echo', script: 'echo', description: 'Echo' }], limits: { timeout_ms: 5000, max_api_calls: 1 } }),
    scripts: { echo: 'export default async function(ctx, input){ return { ok: true }; }' },
});
const cortex = (who: Who, name: string) => send('POST', '/v1/cortex', who.token, {
    manifest: JSON.stringify({ apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name, namespace: who.name, description: 'Limit fixture', author: who.name }, spec: { version: '1.0.0', components: [{ type: 'prompt', name: 'hello', content: 'Say hello' }] } }),
});
const app = (who: Who, name: string) => send('POST', '/v1/apps', who.token, {
    filename: `${name}.html`, content: Buffer.from(`<!DOCTYPE html><html><head><title>${name}</title></head><body>${name}</body></html>`).toString('base64'),
    name, description: 'Limit fixture', category: 'utility', visibility: 'private',
});

console.log('\n=== ONE ACCOUNT FILLS ITS LIMITS ===\n');

await test('fixture: a node, its operator, and two people who do not know each other', async () => {
    const file = runBackend() === 'sqlite' ? (await ownNodeDb('own_limits')).config : {};
    stub = await startFakeAiProvider(0);
    node = await bootNode({
        port: PORT, nodeId: 'own-limits-001-test', dbTag: 'own_limits',
        configure: c => {
            Object.assign(c, file, {
                registrationMode: 'open', quotaPerAccount: true, chatFreeAllowanceUsd: 0,
                openrouterInstanceKey: 'sk-node-e2e-own-limits-never-billed', modelDefaultChat: NODE_MODEL, modelFreeFallback: '',
                aiFixedBaseUrlOverrides: JSON.stringify({ openrouter: `${stub.baseUrl}/node-or` }), allowPrivateEgress: true,
            });
        },
    });
    json = jsonAt(node.baseUrl);
    op = await setupOperator(node.baseUrl, node.adminPw, `olop${S}`);
    alice = await person('ola');
    bob = await person('olb');
});

await test('the two new settings: off in the code, 20 agents in consumer mode, and the operator changes them on the Config page', async () => {
    const now = (): unknown[] => [node.config.agentsMaxPerAccount, node.config.aiNodeKeyAccountMonthlyUsd];
    assert(now().join() === '0,0', 'both start at 0');
    assert(NODE_MODE_DEFAULTS.consumer.some(d => d.key === 'agentsMaxPerAccount' && d.value === 20), 'consumer mode gives 20 agents');
    const change = (agents: number, usd: number) => send('PUT', '/v1/admin/config', op.token, { changes: [{ path: 'agents.max_per_account', value: agents }, { path: 'ai.node_key_account_monthly_usd', value: usd }] });
    // The setting is automatic (-1), and the operator reads the number it comes to.
    const view = async () => ok(await send('GET', limitsPath(alice), op.token), 'reads the limits', 200).body.data;
    assert((await view()).quota_per_account === true, 'the answer says that memory and files are one quota for the account');
    settings({ quotaPerAccount: false });
    assert((await view()).quota_per_account === false, 'and that they are not, without the setting');
    settings({ quotaPerAccount: true });
    const cortexes = (await limitsOf(alice)).cortexes;
    assert(cortexes.node === 100 && cortexes.effective === 100, `the cortexes: ${JSON.stringify(cortexes)}`);
    ok(await change(3, 1.5), 'the operator sets them', 200);
    assert(now().join() === '3,1.5', 'the running node has them');
    ok(await change(0, 0), 'and sets them back', 200);
});

// ── who may set them, and what is taken ──

await test('only the operator reads or sets them: not the person, not their agent with every permission, over REST or MCP', async () => {
    const all = await makeAgent(node.baseUrl, alice, ['*']);
    const mcp = await openSession(node.baseUrl, all.token, 'own-limits-alice');
    for (const [what, token] of [['alice', alice.token], ['her agent', all.token], ['bob', bob.token]] as const) {
        const read = await send('GET', limitsPath(alice), token);
        assert(read.status === 403 && !read.body?.data, `${what} reads: ${said(read)}`);
        const set = await send('PUT', `/v1/admin/owners/${alice.name}/limits`, token, { limits: { agents: 1000 } });
        assert(set.status === 403, `${what} sets: ${said(set)}`);
    }
    for (const [tool, args] of [['aimeat_admin_account_limits', { name: alice.name }], ['aimeat_admin_account_limits_set', { name: alice.name, limits: { agents: 1000 } }]] as const) {
        const r = await callTool(mcp, tool, args);
        // The CLI handler calls the REST route, so its refusal is that route's own code.
        assert(r.isError && onSurface({ mcp: /FORBIDDEN|SCOPE_DENIED|not found/i, cli: /^ACCESS_DENIED: Node operator required/ }).test(r.text), `${tool}: ${r.text.slice(0, 200)}`);
    }
    assert((await limitsOf(alice)).agents.own === null, 'nothing was set');
    // The record is not reachable as her own memory either.
    const own = await send('GET', '/v1/memory/account-limits.limits', alice.token);
    assert(own.status === 404, `her memory: ${said(own)}`);
});

await test('one wrong value changes nothing, and the answer says what the limit takes', async () => {
    for (const [limits, words] of [
        [{ agents: 5, files_mb: 0 }, /files_mb takes a whole number from 1/], [{ agents: 5, schedules: 1.5 }, /schedules takes a whole number/],
        [{ agents: 5, wings: 2 }, /"wings" is no limit/], [{}, /at least one limit/], [{ agents: -1 }, /from 0 to/],
    ] as const) {
        const r = refused(await send('PUT', limitsPath(alice), op.token, { limits }), 400, 'VALIDATION_ERROR', JSON.stringify(limits));
        assert(words.test(r.body.error.message), `the words: ${r.body.error.message}`);
    }
    refused(await send('PUT', limitsPath(alice), op.token, { limits: { agents: 'many' } }), 400, 'VALIDATION_ERROR', 'a word');
    assert((await limitsOf(alice)).agents.own === null, 'agents was not set');
    refused(await send('GET', '/v1/admin/owners/nobodyhere/limits', op.token), 404, 'NOT_FOUND', 'an unknown account');
    refused(await send('PUT', '/v1/admin/owners/nobodyhere/limits', op.token, { limits: { agents: 1 } }), 404, 'NOT_FOUND', 'an unknown account');
});

await test('the operator\'s AI does it over MCP; a second change leaves the first; null gives the server\'s setting again; alice reads what was done', async () => {
    const mcp = await openSession(node.baseUrl, (await makeAgent(node.baseUrl, op, ['operator:admin'])).token, 'own-limits-op');
    const first = await callTool(mcp, 'aimeat_admin_account_limits_set', { name: alice.name, limits: { apps: 7, ai_monthly_usd: 2.5 } });
    assert(!first.isError && first.data.limits.apps.own === 7 && first.data.limits.apps.effective === 7, `set: ${first.text.slice(0, 300)}`);
    await give(alice, { schedules: 4 });
    const read = await callTool(mcp, 'aimeat_admin_account_limits', { name: alice.name });
    assert(read.data.limits.apps.own === 7 && read.data.limits.ai_monthly_usd.own === 2.5 && read.data.limits.schedules.own === 4, `read: ${read.text.slice(0, 400)}`);
    assert(read.data.limits.memory_mb.own === null && read.data.limits.memory_mb.effective === node.config.memoryQuotaMb && read.data.set_by.startsWith(op.name), 'the rest is the server\'s');
    const back = await give(alice, { apps: null, schedules: null, ai_monthly_usd: null });
    assert(back.limits.apps.own === null && back.limits.apps.effective === node.config.maxAppsPerAgent, 'null is the server\'s setting');
    const events = JSON.stringify(await node.storage.listAccountEvents({ ownerGhii: alice.ghii, limit: 50 }));
    assert(events.includes('operator_acted') && events.includes('schedules: 4') && events.includes('apps: node'), `her history: ${events.slice(0, 600)}`);
    assert(!JSON.stringify(await node.storage.listAccountEvents({ ownerGhii: bob.ghii, limit: 50 })).includes('"limits"'), 'bob\'s has nothing of it');
});

// ── what an account holds ──

await test('memory and files: alice and her agent together are full, bob is not; a larger number and then the server\'s', async () => {
    await give(alice, { memory_mb: 1, files_mb: 1 });
    const agent = await makeAgent(node.baseUrl, alice, ['*']);
    ok(await remember(alice, 'mine', 600), 'alice, within her limit');
    refused(await remember(agent, 'its', 600), 413, 'QUOTA_EXCEEDED', 'her agent, past it');
    ok(await putFile(alice, 'a.png', 600), 'a file, within her limit');
    refused(await putFile(alice, 'b.png', 600), 413, 'QUOTA_EXCEEDED', 'a file, past it');
    for (const key of ['mine', 'more']) ok(await remember(bob, key, 900), `bob's ${key}`);
    for (const key of ['a.png', 'b.png']) ok(await putFile(bob, key, 900), `bob's ${key}`);
    await give(alice, { memory_mb: 3, files_mb: 3 });
    ok(await remember(agent, 'its', 600), 'with a larger limit the agent writes');
    ok(await putFile(alice, 'b.png', 600), 'and alice');
    await give(alice, { memory_mb: 1 });
    refused(await remember(alice, 'late', 5), 413, 'QUOTA_EXCEEDED', 'under what she has: nothing new');
    ok(await send('GET', '/v1/memory/mine', alice.token), 'and nothing is gone', 200);
    const over = ok(await send('GET', '/v1/admin/storage-stats', op.token), 'the operator\'s page', 200);
    assert(JSON.stringify(over.body.data).includes(alice.ghii), `names alice as over: ${JSON.stringify(over.body.data).slice(0, 500)}`);
    await give(alice, { memory_mb: null, files_mb: null });
    ok(await remember(alice, 'late', 5), 'with the server\'s setting');
});

await test('memory keys: alice is at her number, bob is not', async () => {
    const [a, b] = [await person('olka'), await person('olkb')];
    ok(await remember(a, 'one', 1), 'one key');
    await give(a, { memory_keys: (await node.storage.getMemoryTotals(a.ghii)).keys });
    refused(await remember(a, 'two', 1), 413, 'QUOTA_EXCEEDED', 'one key more');
    ok(await remember(a, 'one', 1), 'the key she has', 200);
    for (const key of ['one', 'two']) ok(await remember(b, key, 1), `the other account's ${key}`);
});

await test('schedules, extensions, cortexes and apps: one is alice\'s all, bob makes two of each', async () => {
    const [a, b] = [await person('olia'), await person('olib')];
    await give(a, { schedules: 1, extensions: 1, cortexes: 1, apps: 1 });
    for (const [what, make, status, code] of [
        ['schedule', schedule, 409, 'SCHEDULE_LIMIT'], ['extension', extension, 429, 'EXTENSION_LIMIT'],
        ['cortex', cortex, 429, 'CORTEX_LIMIT'], ['app', app, 429, 'QUOTA_EXCEEDED'],
    ] as const) {
        ok(await make(a, `${what}a1${S}`), `the first ${what}`);
        refused(await make(a, `${what}a2${S}`), status, code, `the second ${what}`);
        for (const n of [1, 2]) ok(await make(b, `${what}b${n}${S}`), `the other account's ${what} ${n}`);
    }
    await give(a, { schedules: 2, extensions: 2, cortexes: 2, apps: 2 });
    for (const [what, make] of [['schedule', schedule], ['extension', extension], ['cortex', cortex], ['app', app]] as const) ok(await make(a, `${what}a2${S}`), `with a larger limit the second ${what}`);
});

// ── agents ──

await test('agents: refused on every way a new one is made, and the ones she has still connect; bob adds his', async () => {
    const [a, b] = [await person('olga'), await person('olgb')];
    const before = (await agentNames(a)).length;
    const first: McpAgent = await makeAgent(node.baseUrl, a, ['*'], 'first');
    await give(a, { agents: 1 });

    const direct = refused(await newAgent(a, 'second'), 409, 'AGENT_LIMIT', 'a new agent');
    assert(/has 1 agents, and it may have 1/.test(direct.body.error.message) && /Nothing was created/.test(direct.body.error.message), `the words: ${direct.body.error.message}`);
    refused(await send('POST', '/v1/agents/import', a.token, { agent: { name: 'carried', owner: a.name } }), 409, 'AGENT_LIMIT', 'an import');
    // An imported bundle does not make a computer's anchor, which is counted by itself.
    refused(await send('POST', '/v1/agents/import', a.token, { agent: { name: 'carried', owner: a.name, tags: [ANCHOR_TAG] } }), 409, 'AGENT_LIMIT', 'an import that calls itself an anchor');

    // An agent's proposal stays open, so she can approve it when there is room.
    const proposed = ok(await send('POST', '/v1/agents/v2/agent-proposals', first.token, { name: 'proposed', purpose: 'Watches the sources and reports what changed.', scopes: ['memory:read'] }), 'her agent proposes one');
    const proposalId = proposed.body.data.proposal?.id ?? proposed.body.data.id;
    const approve = () => send('POST', `/v1/agents/v2/agent-proposals/${proposalId}/approve`, a.token, {});
    assert(/proposal is still open/.test(refused(await approve(), 409, 'AGENT_LIMIT', 'an approved proposal').body.error.message), 'the answer says that the proposal stays');

    const device = async (name: string): Promise<Answer> => {
        const asked = ok(await send('POST', '/v1/agents/device-authorize', '', { agent_name: name, owner: a.name, scopes: ['memory:read'] }), 'a program asks', 200);
        return send('POST', '/v1/agents/verify', a.token, { user_code: asked.body.user_code ?? asked.body.data.user_code, action: 'approve', scopes: ['memory:read'], owner_token: a.token });
    };
    refused(await device('byprogram'), 409, 'AGENT_LIMIT', 'an approved program');
    ok(await device('first'), 'the agent she has connects again', 200);

    // The connections of her own computers have the same number, counted by themselves.
    const anchor = async (name: string) => send('POST', '/v1/agents/v2/anchor', a.token, { name, public_key: await newPublicKey() });
    ok(await anchor('computer-one'), 'one computer');
    refused(await anchor('computer-two'), 409, 'AGENT_LIMIT', 'a second computer');
    assert((await agentNames(a)).length === before + 2 && (await node.storage.getAgent(first.gaii)) !== null, `she has ${(await agentNames(a)).join(', ')}`);

    for (const n of [1, 2, 3]) ok(await newAgent(b, `his${n}`), `the other account's agent ${n}`);
    await give(a, { agents: 2 });
    ok(await approve(), 'with a larger limit the same proposal', 200);
    await give(a, { agents: 1 });
    ok(await device('first'), 'a smaller limit takes nothing away', 200);
});

await test('agents: requests at one moment do not pass the last free place together', async () => {
    const a = await person('olgc');
    const before = (await agentNames(a)).length;
    await give(a, { agents: 3 });
    const answers = (await Promise.all(Array.from({ length: 8 }, (_, i) => newAgent(a, `atonce${i}`)))).map(r => (r.status === 201 ? '201' : `${r.status} ${r.body?.error?.code}`)).sort();
    assert(answers.join(', ') === [...Array(3).fill('201'), ...Array(5).fill('409 AGENT_LIMIT')].join(', '), `the answers: ${answers.join(', ')}`);
    assert((await agentNames(a)).length === before + 3, `she has ${(await agentNames(a)).join(', ')}`);
});

await test('agents: the server\'s number holds for everybody but the operator', async () => {
    settings({ agentsMaxPerAccount: 1 });
    try {
        const a = await person('olgd');
        ok(await newAgent(a, 'one'), 'the first');
        refused(await newAgent(a, 'two'), 409, 'AGENT_LIMIT', 'the second');
        for (const n of [1, 2]) ok(await newAgent(op, `opagent${n}`), `the operator's agent ${n}`);
        const mine = ok(await send('GET', '/v1/owner/usage', a.token), 'her usage', 200).body.data;
        assert(mine.limits.agents.used === 1 && mine.limits.agents.max === 1, `says so: ${JSON.stringify(mine.limits)}`);
    } finally { settings({ agentsMaxPerAccount: 0 }); }
});

// ── what an account does ──

await test('new people in a day: alice has a number of her own on a server with none, and bob writes to everybody', async () => {
    const [a, b, ...others] = [await person('olma'), await person('olmb'), await person('olmc'), await person('olmd')];
    const write = (from: Who, to: Who) => send('POST', '/v1/messages', from.token, { to: to.ghii, body: 'hello' });
    await give(a, { new_people_per_day: 1 });
    ok(await write(a, others[0]!), 'the first person');
    refused(await write(a, others[1]!), 429, 'RATE_LIMITED', 'the second');
    for (const o of others) ok(await write(b, o), 'the other account');
    await give(a, { new_people_per_day: null });
    ok(await write(a, others[1]!), 'with the server\'s setting');
});

await test('AI: alice uses her month up and is told when it is full again; bob\'s calls go on; an amount granted is used after the month', async () => {
    const [a, b] = [await person('olaa'), await person('olab')];
    const ask = (who: Who, cost: number) => {
        stub.queue('chat', chatJson('answered', { model: NODE_MODEL, usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10, cost } }));
        return send('POST', '/v1/ai/complete', who.token, { prompt: 'hello', max_tokens: 16 });
    };
    const left = async (who: Who) => ok(await send('GET', '/v1/owner/usage', who.token), 'usage', 200).body.data.ai;
    assert((await send('POST', '/v1/ai/complete', a.token, { prompt: 'hello', max_tokens: 16 })).status === 402, 'no amount and nothing granted: no call');
    await give(a, { ai_monthly_usd: 1 });
    await give(b, { ai_monthly_usd: 1 });
    // Her own daily budget is another limit, and 1 USD unless she changes it.
    ok(await send('POST', '/v1/ai/settings', a.token, { daily_budget_usd: 50 }), 'her own daily budget', 200);
    ok(await ask(a, 0.4), 'a call within the month', 200);
    ok(await ask(a, 0.7), 'the call that uses it up', 200);
    const calls = stub.requestsFor('chat').length;
    const spent = await send('POST', '/v1/ai/complete', a.token, { prompt: 'hello', max_tokens: 16 });
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
    assert(spent.status === 402 && spent.body.error.message.includes(next), `past it, with the day it is full again: ${said(spent)}`);
    assert(stub.requestsFor('chat').length === calls, 'the refused call did not reach the provider');
    ok(await ask(b, 0.1), 'bob\'s call', 200);

    const { grantAllowance, readAllowance } = await import('../src/services/ai/allowance.js');
    await grantAllowance(node.storage, node.config, a.ghii, 2, 'test');
    ok(await ask(a, 0.5), 'with an amount granted the calls go on', 200);
    const rec = await readAllowance(node.storage, node.config, a.ghii);
    assert(Math.abs(rec.spent_usd - 0.5) < 1e-6 && Math.abs((rec.month_spent_usd ?? 0) - 1.1) < 1e-6, `the grant paid the last call alone: ${JSON.stringify(rec)}`);
    // In the next month the amount is full again, and the grant is as it was.
    const row = (await node.storage.listAllMemory({ prefix: 'ai-usage.allowance.', archived: 'include' })).items.find(m => m.ownerGaii.includes(a.ghii));
    assert(row, 'her record');
    await node.storage.setMemory({ ...row, value: { ...(row.value as object), month: '2020-01' } });
    const later = await left(a);
    assert(later.month_spent_usd === 0 && Math.abs(later.remaining_usd - 2.5) < 1e-6, `the month after: ${JSON.stringify(later)}`);
    const ai = await left(b);
    assert(ai.monthly_usd === 1 && Math.abs(ai.remaining_usd - 0.9) < 1e-6 && ai.percent === 10, `bob's page: ${JSON.stringify(ai)}`);
});

await stub?.close();
node?.server.close();
node?.scheduler?.stop?.();
finish();
