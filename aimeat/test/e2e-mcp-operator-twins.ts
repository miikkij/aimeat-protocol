/**
 * @file test/e2e-mcp-operator-twins.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two operator tools over MCP against their REST twins, run by the operator's agent
 *   holding operator:admin (portion 17):
 *     1. aimeat_commerce_beneficiary_approve (F-df9bc59a9b). Reading another person's approval
 *        state writes the operator trail that person reads in their account feed, as
 *        GET /v1/commerce/beneficiary/approvals?ghii= does (operatorOverride); recording an approval
 *        names the agent that recorded it in `verifiedBy`, as POST /v1/commerce/beneficiary/approvals
 *        does, not the operator's person. A member's agent is refused the read and writes no trail;
 *        a person reading their own state writes none.
 *     2. aimeat_admin_agents (coherence C7). The tool answers each agent with the row
 *        GET /v1/admin/agents answers: the agent record's morsel balance (an agent holds none, the
 *        owner holds them) and the owner-approved default_scopes, allowed_origins and federate. It
 *        answered the owner's balance and left the last three out.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-operator-twins
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-16 — Initial (portion 17, F-df9bc59a9b and coherence C7).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { refusedWith } from './helpers/surface.js';
import { BASE, assert, json, test, finish } from './helpers/harness.js';
import { sameJson } from './helpers/same-json.js';

const stamp = Date.now().toString(36).slice(-6);
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** The operator_acted lines in a person's account feed about their beneficiary approval. */
async function beneficiaryTrail(token: string): Promise<any[]> {
    const r = await json('/v1/account/events?limit=200', { headers: auth(token) });
    assert(r.status === 200, `account events: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return (r.body.data.events as any[]).filter((e) => e.kind === 'operator_acted' && e.data?.area === 'beneficiary');
}

/** The approval a person reads about themselves on REST. */
async function ownApproval(token: string): Promise<any> {
    const r = await json('/v1/commerce/beneficiary/approvals', { headers: auth(token) });
    assert(r.status === 200, `own approval: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body.data;
}

console.log('\n=== MCP operator tools against their REST twins ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let opAgent!: McpAgent, opMcp!: McpSession, aliceAgent!: McpAgent, aliceMcp!: McpSession, bobAgent!: McpAgent, bobMcp!: McpSession;

await test('Setup: the operator with an agent holding operator:admin, alice and bob with an agent each', async () => {
    // The first owner on the runner's emptied database is the operator.
    op = await registerOwner(BASE, `fy3op${stamp}`);
    assert(op.roles.includes('operator'), `the first owner is the operator: ${JSON.stringify(op.roles)}`);
    alice = await registerOwner(BASE, `fy3alice${stamp}`);
    bob = await registerOwner(BASE, `fy3bob${stamp}`);
    opAgent = await makeAgent(BASE, op, ['wallet:read', 'commerce:beneficiary-verify', 'operator:admin'], `fy3opa${stamp}`);
    opMcp = await openSession(BASE, opAgent.token, 'fy3 operator agent');
    aliceAgent = await makeAgent(BASE, alice, ['wallet:read', 'memory:read'], `fy3ala${stamp}`);
    aliceMcp = await openSession(BASE, aliceAgent.token, 'fy3 alice agent');
    bobAgent = await makeAgent(BASE, bob, ['wallet:read'], `fy3boa${stamp}`);
    bobMcp = await openSession(BASE, bobAgent.token, 'fy3 bob agent');
});

// ── 1. aimeat_commerce_beneficiary_approve ──────────────────────────────────

await test('1a. The operator\'s agent reads bob\'s approval state over MCP, and bob reads that in his feed', async () => {
    const before = (await beneficiaryTrail(bob.token)).length;
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', { ghii: bob.ghii });
    assert(!r.isError && r.data.ghii === bob.ghii && r.data.state === 'unverified', `the read: ${r.text.slice(0, 200)}`);
    const after = await beneficiaryTrail(bob.token);
    assert(after.length === before + 1, `one operator line in bob's feed, got ${after.length - before}`);
    const line = after[0];
    assert(line.data.action === 'read' && line.data.operator === op.ghii, `the line: ${JSON.stringify(line.data)}`);
});

await test('1b. The same read on REST writes the same line, so the two surfaces leave one trail', async () => {
    const before = (await beneficiaryTrail(bob.token)).length;
    const r = await json(`/v1/commerce/beneficiary/approvals?ghii=${encodeURIComponent(bob.ghii)}`, { headers: auth(opAgent.token) });
    assert(r.status === 200 && r.body.data.ghii === bob.ghii, `REST read: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    assert((await beneficiaryTrail(bob.token)).length === before + 1, 'one more operator line after the REST read');
});

await test('1c. Refused: alice\'s agent reads bob\'s state, and bob\'s feed gets no line', async () => {
    const before = (await beneficiaryTrail(bob.token)).length;
    const r = await callTool(aliceMcp, 'aimeat_commerce_beneficiary_approve', { ghii: bob.ghii });
    assert(r.isError && /^FORBIDDEN/.test(r.text), `expected FORBIDDEN, got ${r.text.slice(0, 200)}`);
    assert((await beneficiaryTrail(bob.token)).length === before, 'a refused read writes no operator line');
});

await test('1d. USE KEPT: bob\'s own agent reads bob\'s own state, with no operator line', async () => {
    const before = (await beneficiaryTrail(bob.token)).length;
    const r = await callTool(bobMcp, 'aimeat_commerce_beneficiary_approve', {});
    assert(!r.isError && r.data.ghii === bob.ghii && r.data.state === 'unverified', `own read: ${r.text.slice(0, 200)}`);
    assert((await beneficiaryTrail(bob.token)).length === before, 'reading your own state writes no operator line');
});

await test('1e. The operator\'s agent records bob as verified over MCP: verifiedBy names that agent, as on REST', async () => {
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', {
        ghii: bob.ghii, state: 'verified', method: 'contract-on-file', evidence: 'fy3 e2e',
    });
    assert(!r.isError && r.data.approval.state === 'verified', `record: ${r.text.slice(0, 200)}`);
    const own = await ownApproval(bob.token);
    assert(own.state === 'verified' && own.payable === true, `bob reads himself payable: ${JSON.stringify(own).slice(0, 200)}`);
    assert(own.approval.verifiedBy === opAgent.gaii, `verifiedBy names the agent: ${own.approval.verifiedBy}`);
});

await test('1f. Refused: bob\'s own agent records himself rejected, and his state stays verified', async () => {
    const r = await callTool(bobMcp, 'aimeat_commerce_beneficiary_approve', { ghii: bob.ghii, state: 'rejected' });
    refusedWith(r, { mcp: 'FORBIDDEN', cli: 'ACCESS_DENIED' }, 'bob\'s agent on his own state');
    const own = await ownApproval(bob.token);
    assert(own.state === 'verified' && own.approval.verifiedBy === opAgent.gaii, `unchanged: ${JSON.stringify(own).slice(0, 200)}`);
});

await test('1g. Recording bob\'s approval over MCP writes a "verify" line in bob\'s feed', async () => {
    const before = (await beneficiaryTrail(bob.token)).filter((e) => e.data.action === 'verify').length;
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', {
        ghii: bob.ghii, state: 'verified', method: 'contract-on-file', evidence: 'fy3 e2e again',
    });
    assert(!r.isError && r.data.approval.state === 'verified', `record: ${r.text.slice(0, 200)}`);
    const lines = (await beneficiaryTrail(bob.token)).filter((e) => e.data.action === 'verify');
    assert(lines.length === before + 1, `one verify line in bob's feed, got ${lines.length - before}`);
    assert(lines[0].data.operator === op.ghii, `the line names the operator: ${JSON.stringify(lines[0].data)}`);
    assert((await ownApproval(bob.token)).state === 'verified', 'bob is still verified');
});

await test('1h. Recording bob\'s approval on REST writes the same line', async () => {
    const before = (await beneficiaryTrail(bob.token)).filter((e) => e.data.action === 'verify').length;
    const r = await json('/v1/commerce/beneficiary/approvals', {
        method: 'POST', headers: auth(opAgent.token),
        body: JSON.stringify({ ghii: bob.ghii, state: 'verified', method: 'contract-on-file', evidence: 'fy3 e2e rest' }),
    });
    assert(r.status === 200 && r.body.data.approval.state === 'verified', `REST record: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    const lines = (await beneficiaryTrail(bob.token)).filter((e) => e.data.action === 'verify');
    assert(lines.length === before + 1, `one verify line after the REST write, got ${lines.length - before}`);
    assert((await ownApproval(bob.token)).approval.verifiedBy === opAgent.gaii, 'verifiedBy names the agent on REST too');
});

await test('1i. USE KEPT: the operator\'s agent records the operator\'s own approval; it lands and writes no operator line', async () => {
    const before = (await beneficiaryTrail(op.token)).length;
    const r = await callTool(opMcp, 'aimeat_commerce_beneficiary_approve', { ghii: op.ghii, state: 'verified', method: 'contract-on-file' });
    assert(!r.isError && r.data.approval.state === 'verified', `own record: ${r.text.slice(0, 200)}`);
    assert((await ownApproval(op.token)).state === 'verified', 'the operator reads their own approval');
    assert((await beneficiaryTrail(op.token)).length === before, 'recording your own approval writes no operator line');
});

await test('1j. Refused: alice\'s agent records bob rejected on REST; bob stays verified and his feed gets no line', async () => {
    const before = (await beneficiaryTrail(bob.token)).length;
    const r = await json('/v1/commerce/beneficiary/approvals', {
        method: 'POST', headers: auth(aliceAgent.token), body: JSON.stringify({ ghii: bob.ghii, state: 'rejected' }),
    });
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    assert((await ownApproval(bob.token)).state === 'verified', 'bob is still verified');
    assert((await beneficiaryTrail(bob.token)).length === before, 'a refused write writes no line');
});

// ── 2. aimeat_admin_agents against GET /v1/admin/agents ──────────────────────

await test('2a. alice holds morsels; the tool and the route answer alice\'s agent with the same row', async () => {
    // Minted for the agent, credited to its owner: an agent holds no balance of its own.
    const minted = await json('/v1/admin/mint', { method: 'POST', headers: auth(op.token), body: JSON.stringify({ gaii: aliceAgent.gaii, amount: 25 }) });
    assert(minted.status === 200, `mint: ${minted.status} ${JSON.stringify(minted.body).slice(0, 200)}`);
    const wallet = await json('/v1/wallet', { headers: auth(alice.token) });
    assert(wallet.status === 200 && Number(wallet.body.data.balance) > 0, `alice holds morsels: ${JSON.stringify(wallet.body).slice(0, 200)}`);

    const tool = await callTool(opMcp, 'aimeat_admin_agents', { limit: -1 });
    const rest = await json('/v1/admin/agents?limit=-1', { headers: auth(opAgent.token) });
    assert(!tool.isError && Array.isArray(tool.data), `tool: ${tool.text.slice(0, 200)}`);
    assert(rest.status === 200, `route: ${rest.status}`);
    const viaTool = tool.data.find((a: any) => a.gaii === aliceAgent.gaii);
    const viaRest = rest.body.data.agents.find((a: any) => a.gaii === aliceAgent.gaii);
    assert(viaTool && viaRest, 'alice\'s agent is on both lists');
    assert(viaRest.morsel_balance === 0, `the route answers the agent record's balance, which is 0: ${viaRest.morsel_balance}`);
    assert(viaTool.morsel_balance === viaRest.morsel_balance, `morsel_balance: tool ${viaTool.morsel_balance}, route ${viaRest.morsel_balance}`);
    assert(sameJson(viaTool.default_scopes, viaRest.default_scopes)
        && Array.isArray(viaTool.default_scopes) && viaTool.default_scopes.includes('wallet:read'),
        `default_scopes: tool ${JSON.stringify(viaTool.default_scopes)}, route ${JSON.stringify(viaRest.default_scopes)}`);
    for (const field of Object.keys(viaRest)) {
        assert(sameJson(viaTool[field], viaRest[field]), `${field}: tool ${JSON.stringify(viaTool[field])}, route ${JSON.stringify(viaRest[field])}`);
    }
});

await test('2b. Refused: alice\'s agent without operator:admin lists nothing on either surface', async () => {
    const tool = await callTool(aliceMcp, 'aimeat_admin_agents', { limit: 1 });
    assert(tool.isError, `the tool answered a member's agent: ${tool.text.slice(0, 200)}`);
    const rest = await json('/v1/admin/agents?limit=1', { headers: auth(aliceAgent.token) });
    assert(rest.status === 403, `the route answered a member's agent: ${rest.status}`);
    // The listing itself is unchanged by the refused calls.
    const after = await json('/v1/admin/agents?limit=-1', { headers: auth(opAgent.token) });
    assert(after.status === 200 && after.body.data.agents.some((a: any) => a.gaii === aliceAgent.gaii), 'alice\'s agent is still listed');
});

finish();
