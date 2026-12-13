/**
 * @file test/e2e-ai-functions-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI functions, phase 5, end to end: running a function that lives on another node
 *   (design spec doc-mxjp18xajruw section 20). Done when a person on node A runs a function on node B
 *   by its full id, the run happens on B as that person's own account there and on that account's AI,
 *   and A refuses a person who has not attached B, an agent the owner has not let use MCP servers,
 *   and a function B does not show them.
 *
 *   TWO REAL NODES, booted in this process (test/helpers/federation-two-node.ts), each holding the
 *   other as an active member peer with routing. The call travels through A's MCP proxy to B's /v1/mcp
 *   with the credential the person attached, so nothing between them is stubbed. A local
 *   OpenAI-compatible stub stands in for the AI provider; each account's settings name their own model
 *   (`stub/<name>`), so whose AI ran is read off the wire.
 * @usage cd aimeat && pnpm exec node --import tsx test/e2e-ai-functions-federation.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (AI functions phase 5, federation).
 */
import type { Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { bootNode, setupOperator, addPeer, auth, type NodeState } from './helpers/federation-two-node.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { test, assert, finish } from './helpers/harness.js';

// 28003/28004 are this suite's two nodes and 28005 its provider stub (scripts/check-suite-ports.ts).
const A_PORT = Number(process.env.E2E_AI_FUNCTIONS_FED_A_PORT ?? 28003);
const B_PORT = Number(process.env.E2E_AI_FUNCTIONS_FED_B_PORT ?? 28004);
const STUB_PORT = Number(process.env.E2E_AI_FUNCTIONS_FED_UPSTREAM_PORT ?? 28005);
const A_ID = 'aimeat-test-001-fnfeda';
const B_ID = 'aimeat-test-001-fnfedb';

const err = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data ?? r.body)}`.slice(0, 600);
const q = (s: string) => encodeURIComponent(s);
const modelsSent = (p: FakeAiProvider, from: number) => p.requestsFor('chat').slice(from).map(r => { try { return JSON.parse(r.body).model as string; } catch { return '?'; } });

interface Account { name: string; token: string }

async function account(node: NodeState, name: string): Promise<Account> {
    const r = await registerOwner(node.baseUrl, name);
    return { name, token: r.token };
}

async function pointAtStub(node: NodeState, who: Account, provider: FakeAiProvider): Promise<void> {
    const r = await node.json('/v1/memory', { method: 'POST', headers: auth(who.token), body: JSON.stringify({ key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: `stub/${who.name}`, daily_budget_usd: 50 } }) });
    assert(r.status === 201, `settings ${err(r)}`);
}

const IO = {
    input: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 500 } } },
    output: { type: 'object', required: ['upper'], properties: { upper: { type: 'string' } } },
};
const fnOf = (name: string) => ({ name, version: '1.0.0', title: 'Huuda kaukaa', summary: 'Capital letters, from another node.', prompt: 'Write the text in capital letters.', ...IO });

(async () => {
    console.log('\n── AI functions, phase 5: a function on another node ──');
    // The stub, the far node and the MCP hop are all on loopback, which a public node refuses.
    process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true';
    const provider = await startFakeAiProvider(STUB_PORT);
    provider.setDefault('chat', chatJson('{"upper":"HELLO WORLD"}', { usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13, cost: 0.0001 } }));
    const servers: Server[] = [];
    try {
        // A holds the credential bob attaches, sealed with its encryption key.
        const A = await bootNode(A_PORT, A_ID, { allowPrivateEgress: true, encryptionKey: randomBytes(32).toString('hex') });
        servers.push(A.server);
        const B = await bootNode(B_PORT, B_ID, { allowPrivateEgress: true, encryptionKey: randomBytes(32).toString('hex') });
        servers.push(B.server);
        const S = String(Date.now()).slice(-6);
        await setupOperator(A, `fnfopa${S}`);
        // alice writes the function on B and is its operator, who may share it with everyone there.
        await setupOperator(B, `fnfalice${S}`);
        const tune = { allow_routing: true, tier: 'member' };
        await addPeer(A, B_ID, B.baseUrl, B.nodeKey.publicKey, tune);
        await addPeer(B, A_ID, A.baseUrl, A.nodeKey.publicKey, tune);

        // bob has an account on both nodes; carol only on A.
        const alice: Account = { name: B.ownerName, token: B.ownerToken };
        const bobB = await account(B, `fnfbob${S}`);
        const bobA = await account(A, `fnfbob${S}`);
        const carolA = await account(A, `fnfcarol${S}`);
        await pointAtStub(B, bobB, provider);
        await pointAtStub(B, alice, provider);
        const NAME = `far-${S}`;
        const farId = `aifn:${alice.name}@${B_ID}/${NAME}`;
        const invokeOnA = (token: string, id: string, body: Record<string, unknown>) =>
            A.json(`/v1/capabilities/${q(id)}/invoke`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });

        await test('1. alice shares a function on B with everyone there, and bob attaches B on A as his own agent on B', async () => {
            const c = await B.json('/v1/capabilities', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Huuda kaukaa', summary: 'x', visibility: 'public', function: fnOf(NAME) }) });
            assert(c.status === 201, `create on B ${err(c)}`);
            // A node's MCP address takes an agent of a person, so bob signs in on B as his own agent there.
            const onB = await makeAgent(B.baseUrl, bobB, ['work:request', 'ai:use'], `fnfbobb${S}`);
            const att = await A.json('/v1/mcp-servers', { method: 'POST', headers: auth(bobA.token), body: JSON.stringify({ name: `nodeb${S}`, peer: B_ID, token: onB.token }) });
            assert(att.status === 201 || att.status === 200, `attach B on A ${err(att)}`);
        });

        await test('2. bob runs the function on B by its full id from A; it runs there as bob on B, on his AI there', async () => {
            const from = provider.requestsFor('chat').length;
            const r = await invokeOnA(bobA.token, farId, { input: { text: 'hello world' } });
            assert(r.status === 200 && r.body.data.result?.upper === 'HELLO WORLD', `far run ${err(r)}`);
            assert(r.body.data.node === B_ID && r.body.data.capability === farId, `the answer names the node ${JSON.stringify(r.body.data).slice(0, 300)}`);
            const sent = modelsSent(provider, from);
            assert(sent.length >= 1 && sent.every(m => m === `stub/${bobB.name}`), `whose AI ran: ${sent}`);
        });

        await test('3. B\'s own trace records the run as bob\'s account on B', async () => {
            const card = await B.json(`/v1/capabilities/${q(`aifn:${alice.name}/${NAME}`)}`, { headers: auth(alice.token) });
            assert(card.status === 200, `card on B ${err(card)}`);
            const text = JSON.stringify(card.body?.data?.function ?? {});
            assert(text.includes(`${bobB.name}@${B_ID}`), `B's trace names bob's account on B: ${text.slice(0, 600)}`);
        });

        await test('4. carol has not attached B: refused on A with PEER_NOT_ATTACHED, and no model is asked', async () => {
            const from = provider.requestsFor('chat').length;
            const r = await invokeOnA(carolA.token, farId, { input: { text: 'x' } });
            assert(r.status === 404 && r.body?.error?.code === 'PEER_NOT_ATTACHED', `carol ${err(r)}`);
            assert(provider.requestsFor('chat').length === from, 'a model was asked for a caller with no attachment');
        });

        await test('5. a function B keeps private is not run for bob, and nothing is asked of the model', async () => {
            const priv = `far-priv-${S}`;
            const c = await B.json('/v1/capabilities', { method: 'POST', headers: auth(alice.token), body: JSON.stringify({ name: 'Yksityinen', summary: 'x', visibility: 'private', function: fnOf(priv) }) });
            assert(c.status === 201, `create private on B ${err(c)}`);
            const from = provider.requestsFor('chat').length;
            const r = await invokeOnA(bobA.token, `aifn:${alice.name}@${B_ID}/${priv}`, { input: { text: 'x' } });
            // B answers a capability it does not show as not found, which A passes on as B's refusal.
            assert(r.status === 502 && r.body?.error?.code === 'PEER_REFUSED', `a private far function ran: ${err(r)}`);
            assert(provider.requestsFor('chat').length === from, 'a model was asked for a private far function');
        });

        await test('6. bob\'s agent without the MCP word is refused on A, and nothing reaches B', async () => {
            const agent = await makeAgent(A.baseUrl, bobA, ['work:request', 'ai:use'], `fnfagent${S}`);
            const from = provider.requestsFor('chat').length;
            const r = await invokeOnA(agent.token, farId, { input: { text: 'agent' } });
            assert(r.status === 403, `an agent without mcp:use ran a far function: ${err(r)}`);
            assert(provider.requestsFor('chat').length === from, 'a model was asked for an agent without mcp:use');
        });
    } finally {
        for (const s of servers) await new Promise<void>(r => s.close(() => r()));
        await provider.close();
    }
    finish();
})().catch(e => { console.error(e); process.exit(1); });
