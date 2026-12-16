/**
 * @file test/e2e-mcp-a1d-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company create, a signatory proposal, a company statement, a signature validation and
 *   a signature lookup over MCP count in the limits their REST routes have (security review portion 17,
 *   F-9a84c76d70 and F-31ce1d03d7).
 *
 *   Designed use: an owner's agent creates the owner's companies, asks for signatory proposals and
 *   statements, validates signed files and looks signatures up over MCP within the routes' limits, and
 *   each call runs; another agent of the same owner has a count of its own.
 *   Failure mode: POST /v1/companies (10 in 10 minutes), POST /v1/companies/:id/signatories/proposal
 *   (20), POST /v1/companies/:id/statement (10), POST /v1/docsign/validate (20 a minute) and
 *   GET /v1/docsign/lookup/:sha256 (120 a minute) carry their own limits, and their MCP twins
 *   (aimeat_company_create, aimeat_company_update with action signatories_propose or statement,
 *   aimeat_docsign_validate, aimeat_docsign_lookup) met only the global limit. The company limits are
 *   keyed by the caller, so REST and MCP count together; the docsign routes are keyed by address, and
 *   their MCP twins count each agent in the same store.
 *   Seen red on the old code: test 2, step "the 11th create over MCP" (the company was stored).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-mcp-a1d-limits
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 17).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
/** The routes' own limits (config/usage-limits.ts companies; routes/docsign.ts). */
const COMPANIES = 10;
const PROPOSALS = 20;
const VALIDATE = 20;
const LOOKUP = 120;

console.log('\n=== Company and docsign tools: the limits of their REST routes ===\n');

/** One request, with no retry on 429: the limit is what this suite asks about. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body; try { parsed = JSON.parse(text); } catch { parsed = { _raw: text }; }
    return { status: res.status, body: parsed };
}
const short = (v: unknown): string => String(JSON.stringify(v) ?? v).slice(0, 300);
const OVER = /^RATE_LIMITED: Too many requests\. Limit: /;

let alice: RegisteredOwner;
let companyId = '';
const SCOPES = ['company:read', 'company:write', 'storage:read', 'storage:write', 'memory:read'];

async function agentSession(label: string): Promise<{ agent: McpAgent; s: McpSession }> {
    const agent = await makeAgent(BASE, alice, SCOPES);
    return { agent, s: await openSession(BASE, agent.token, label) };
}
/** alice's companies, as she reads them on REST. */
async function companies(): Promise<Body[]> {
    const r = await call('GET', '/v1/companies?per_page=100', alice.token);
    assert(r.status === 200, `list companies: ${r.status} ${short(r.body)}`);
    return r.body.data.companies;
}
async function verification(): Promise<Body> {
    const r = await call('GET', `/v1/companies/${companyId}/verification`, alice.token);
    assert(r.status === 200, `read verification: ${r.status} ${short(r.body)}`);
    return r.body.data.verification;
}

await test('1. Setup: alice and one company of hers', async () => {
    alice = await registerOwner(BASE, `alice${stamp}`);
    const made = await call('POST', '/v1/companies', alice.token, { name: `Alice Base ${stamp}` });
    assert(made.status === 201, `alice's company: ${made.status} ${short(made.body)}`);
    companyId = made.body.data.company.id;
});

await test('2. aimeat_company_create counts in the limit of POST /v1/companies (F-9a84c76d70)', async () => {
    const { agent, s } = await agentSession('a1d-create');
    const prefix = `Agent Co ${stamp}`;
    // Half the limit on REST and half through the tool: every create within the limit is stored.
    for (let n = 1; n <= COMPANIES / 2; n++) {
        const r = await call('POST', '/v1/companies', agent.token, { name: `${prefix} ${n}` });
        assert(r.status === 201, `REST create ${n}: ${r.status} ${short(r.body)}`);
    }
    for (let n = COMPANIES / 2 + 1; n <= COMPANIES; n++) {
        const t = await callTool(s, 'aimeat_company_create', { name: `${prefix} ${n}` });
        assert(!t.isError, `MCP create ${n}: ${t.text.slice(0, 300)}`);
    }
    const over = await callTool(s, 'aimeat_company_create', { name: `${prefix} over` });
    assert(over.isError && OVER.test(over.text), `the 11th create over MCP: ${over.text.slice(0, 300)}`);
    const overRest = await call('POST', '/v1/companies', agent.token, { name: `${prefix} over rest` });
    assert(overRest.status === 429, `the 12th create on REST: ${overRest.status} ${short(overRest.body)}`);
    const mine = (await companies()).filter(c => String(c.name).startsWith(prefix));
    assert(mine.length === COMPANIES && !mine.some(c => String(c.name).includes('over')), `stored: ${mine.map(c => c.name).join(', ')}`);
});

await test('3. a signatory proposal over MCP counts in the limit of its route (F-9a84c76d70)', async () => {
    const { agent, s } = await agentSession('a1d-proposal');
    const body = { storage_key: `extracts/none-${stamp}.pdf` };
    // Each call within the limit runs and is answered on the missing file, on REST and over MCP alike.
    for (let n = 1; n <= PROPOSALS / 2; n++) {
        const r = await call('POST', `/v1/companies/${companyId}/signatories/proposal`, agent.token, body);
        assert(r.status === 404 && r.body.error?.code === 'NOT_FOUND', `REST proposal ${n}: ${r.status} ${short(r.body)}`);
    }
    for (let n = PROPOSALS / 2 + 1; n <= PROPOSALS; n++) {
        const t = await callTool(s, 'aimeat_company_update', { company_id: companyId, action: 'signatories_propose', ...body });
        assert(t.isError && /^NOT_FOUND: /.test(t.text), `MCP proposal ${n}: ${t.text.slice(0, 300)}`);
    }
    const over = await callTool(s, 'aimeat_company_update', { company_id: companyId, action: 'signatories_propose', ...body });
    assert(over.isError && OVER.test(over.text), `the 21st proposal over MCP: ${over.text.slice(0, 300)}`);
    const overRest = await call('POST', `/v1/companies/${companyId}/signatories/proposal`, agent.token, body);
    assert(overRest.status === 429, `the 22nd proposal on REST: ${overRest.status} ${short(overRest.body)}`);
    assert(!(await verification()).signatories?.proposal, 'no proposal was made');
});

await test('4. a company statement over MCP counts in the limit of its route (F-9a84c76d70)', async () => {
    const { agent, s } = await agentSession('a1d-statement');
    // The company has no register check, so each statement within the limit is answered NOTHING_VERIFIED.
    for (let n = 1; n <= COMPANIES / 2; n++) {
        const r = await call('POST', `/v1/companies/${companyId}/statement`, agent.token, {});
        assert(r.status === 409 && r.body.error?.code === 'NOTHING_VERIFIED', `REST statement ${n}: ${r.status} ${short(r.body)}`);
    }
    for (let n = COMPANIES / 2 + 1; n <= COMPANIES; n++) {
        const t = await callTool(s, 'aimeat_company_update', { company_id: companyId, action: 'statement' });
        assert(t.isError && /^NOTHING_VERIFIED: /.test(t.text), `MCP statement ${n}: ${t.text.slice(0, 300)}`);
    }
    const over = await callTool(s, 'aimeat_company_update', { company_id: companyId, action: 'statement' });
    assert(over.isError && OVER.test(over.text), `the 11th statement over MCP: ${over.text.slice(0, 300)}`);
    // A change of the company's details is no statement: it still runs, and is stored.
    const renamed = await callTool(s, 'aimeat_company_update', { company_id: companyId, name: `Alice Renamed ${stamp}` });
    assert(!renamed.isError, `an update still runs: ${renamed.text.slice(0, 300)}`);
    const read = (await companies()).find(c => c.id === companyId);
    assert(read?.name === `Alice Renamed ${stamp}` && (read.verification?.statements ?? []).length === 0, `read back: ${short(read)}`);
});

await test('5. aimeat_docsign_validate and aimeat_docsign_lookup count in their routes\' limits (F-31ce1d03d7)', async () => {
    const { s } = await agentSession('a1d-docsign');
    const file = { content_base64: Buffer.from(`not a signed file ${stamp}`).toString('base64'), online: false };
    for (let n = 1; n <= VALIDATE; n++) {
        const t = await callTool(s, 'aimeat_docsign_validate', file);
        assert(!t.isError, `MCP validate ${n}: ${t.text.slice(0, 300)}`);
    }
    const over = await callTool(s, 'aimeat_docsign_validate', file);
    assert(over.isError && /^RATE_LIMITED: Too many requests\. Limit: 20 per 60s\./.test(over.text), `the 21st validate over MCP: ${over.text.slice(0, 300)}`);
    const sha = 'ab'.repeat(32);
    for (let n = 1; n <= LOOKUP; n++) {
        const t = await callTool(s, 'aimeat_docsign_lookup', { sha256: sha });
        assert(!t.isError, `MCP lookup ${n}: ${t.text.slice(0, 300)}`);
    }
    const overLookup = await callTool(s, 'aimeat_docsign_lookup', { sha256: sha });
    assert(overLookup.isError && /^RATE_LIMITED: Too many requests\. Limit: 120 per 60s\./.test(overLookup.text), `the 121st lookup over MCP: ${overLookup.text.slice(0, 300)}`);
});

await test('6. another agent of the same owner has a count of its own: its create, statement ask and validate run', async () => {
    const { s } = await agentSession('a1d-other');
    const made = await callTool(s, 'aimeat_company_create', { name: `Other Co ${stamp}` });
    assert(!made.isError, `the other agent's create: ${made.text.slice(0, 300)}`);
    const stated = await callTool(s, 'aimeat_company_update', { company_id: companyId, action: 'statement' });
    assert(stated.isError && /^NOTHING_VERIFIED: /.test(stated.text), `the other agent's statement runs: ${stated.text.slice(0, 300)}`);
    const validated = await callTool(s, 'aimeat_docsign_validate', { content_base64: Buffer.from('other').toString('base64'), online: false });
    assert(!validated.isError, `the other agent's validate: ${validated.text.slice(0, 300)}`);
    assert((await companies()).some(c => c.name === `Other Co ${stamp}`), 'the other agent\'s company is stored');
});

finish();
