/**
 * @file test/e2e-nextgen-route-refusals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The refusal of every authenticated route the NextGen 2026-12 work added that no suite
 *   refused yet (check:denial-coverage): what a caller who may not use the route gets, asked of the
 *   route itself. The happy paths are in each area's own suite (e2e-quote-to-payment,
 *   e2e-company-verification, e2e-agent-mandate, e2e-privacy-proof, e2e-handover, e2e-agent-stop,
 *   e2e-ai-tools-inventory, e2e-approvals-export, e2e-package-sets and the others); this suite holds the
 *   fence each route puts up before its handler reads anything.
 *
 *   Three kinds of caller, each refused with 403:
 *   - an agent of the owner that holds only memory:read, on a route that asks a permission word
 *     (finance, company, packages, agents, teams, MCP servers, mandates, handover, privacy proof);
 *   - the same agent, on a route only the account holder in person may use (a reminder's dismissal,
 *     starting agents again, making and signing a mandate, a handover decision);
 *   - a signed-in owner who is not the operator, on an operator route (the AI tools question, the
 *     lost workspaces, the approvals export).
 *   A refused call changes nothing: the owner's quotes stay as they were.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-nextgen-route-refusals
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, the routes check:denial-coverage named).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
const X = 'no-such-id';

/** One call as `token`, answering the status and the error code. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? '') };
}

console.log('\n=== AIMEAT NextGen route refusals E2E ===\n');

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agent = { token: '' };

await test('Setup: the operator alice, her agent with memory:read only, and bob, who is not the operator', async () => {
    const a = await registerOwner(BASE, `refop${stamp}`);
    alice = { name: a.name, token: a.token };
    const b = await registerOwner(BASE, `refbob${stamp}`);
    bob = { name: b.name, token: b.token };
    agent = { token: (await makeAgent(BASE, alice, ['memory:read'])).token };
    const own = await call('GET', '/v1/finance/quotes', alice.token);
    assert(own.status === 200, `alice reads her own quotes: ${own.status} ${own.code}`);
});

console.log('\nFinance: quotes, reminders and an invoice by mail need finance words');

await test('1. a quote: make, read, change, delete, its PDF, send, mail and invoice are refused without finance:write or finance:read', async () => {
    const made = await call('POST', '/v1/finance/quotes', agent.token, { title: 'Refused' });
    assert(made.status === 403, `POST quotes: ${made.status} ${made.code}`);
    const read = await call('GET', `/v1/finance/quotes/${X}`, agent.token);
    assert(read.status === 403, `GET quote: ${read.status} ${read.code}`);
    const changed = await call('PATCH', `/v1/finance/quotes/${X}`, agent.token, { title: 'x' });
    assert(changed.status === 403, `PATCH quote: ${changed.status} ${changed.code}`);
    const gone = await call('DELETE', `/v1/finance/quotes/${X}`, agent.token);
    assert(gone.status === 403, `DELETE quote: ${gone.status} ${gone.code}`);
    const pdf = await call('GET', `/v1/finance/quotes/${X}/pdf`, agent.token);
    assert(pdf.status === 403, `GET quote pdf: ${pdf.status} ${pdf.code}`);
    const sent = await call('POST', `/v1/finance/quotes/${X}/send`, agent.token, {});
    assert(sent.status === 403, `POST quote send: ${sent.status} ${sent.code}`);
    const mailed = await call('POST', `/v1/finance/quotes/${X}/mail`, agent.token, {});
    assert(mailed.status === 403, `POST quote mail: ${mailed.status} ${mailed.code}`);
    const invoiced = await call('POST', `/v1/finance/quotes/${X}/invoice`, agent.token, {});
    assert(invoiced.status === 403, `POST quote invoice: ${invoiced.status} ${invoiced.code}`);
    const list = await call('GET', '/v1/finance/quotes', alice.token);
    assert(list.status === 200, `the refused calls left alice's quotes readable: ${list.status}`);
});

await test('2. an invoice by mail and a reminder\'s text are refused without finance:write; a reminder\'s dismissal is the account holder\'s own', async () => {
    const mailed = await call('POST', `/v1/finance/invoices/${X}/mail`, agent.token, {});
    assert(mailed.status === 403, `POST invoice mail: ${mailed.status} ${mailed.code}`);
    const text = await call('PUT', `/v1/finance/reminders/${X}`, agent.token, { message: 'Please pay' });
    assert(text.status === 403, `PUT reminder: ${text.status} ${text.code}`);
    const dismissed = await call('DELETE', `/v1/finance/reminders/${X}`, agent.token);
    assert(dismissed.status === 403, `DELETE reminder by an agent: ${dismissed.status} ${dismissed.code}`);
});

console.log('\nCompanies: the e-invoice account, signatories, the statement and the AI Act status');

await test('3. a company\'s e-invoice account, signatories, statement and AI Act routes are refused without company:write or company:read', async () => {
    const account = await call('DELETE', `/v1/companies/${X}/einvoice-account`, agent.token);
    assert(account.status === 403, `DELETE einvoice-account: ${account.status} ${account.code}`);
    const propose = await call('POST', `/v1/companies/${X}/signatories/proposal`, agent.token, {});
    assert(propose.status === 403, `POST signatories proposal: ${propose.status} ${propose.code}`);
    const unpropose = await call('DELETE', `/v1/companies/${X}/signatories/proposal`, agent.token);
    assert(unpropose.status === 403, `DELETE signatories proposal: ${unpropose.status} ${unpropose.code}`);
    const confirm = await call('POST', `/v1/companies/${X}/signatories/confirm`, agent.token, {});
    assert(confirm.status === 403, `POST signatories confirm: ${confirm.status} ${confirm.code}`);
    const change = await call('PATCH', `/v1/companies/${X}/signatories/${X}`, agent.token, {});
    assert(change.status === 403, `PATCH signatory: ${change.status} ${change.code}`);
    const remove = await call('DELETE', `/v1/companies/${X}/signatories/${X}`, agent.token);
    assert(remove.status === 403, `DELETE signatory: ${remove.status} ${remove.code}`);
    const statement = await call('POST', `/v1/companies/${X}/statement`, agent.token, {});
    assert(statement.status === 403, `POST statement: ${statement.status} ${statement.code}`);
    const aiAct = await call('GET', `/v1/companies/${X}/ai-act`, agent.token);
    assert(aiAct.status === 403, `GET ai-act: ${aiAct.status} ${aiAct.code}`);
    const remind = await call('POST', `/v1/companies/${X}/ai-act/remind`, agent.token, {});
    assert(remind.status === 403, `POST ai-act remind: ${remind.status} ${remind.code}`);
});

console.log('\nAgents: stop all, mandates and the handover');

await test('4. stopping all agents needs agent:write; starting them again is the account holder\'s own', async () => {
    const stop = await call('POST', '/v1/agent-stop', agent.token, { reach: 'account', dry_run: true });
    assert(stop.status === 403, `POST agent-stop: ${stop.status} ${stop.code}`);
    const start = await call('POST', '/v1/agent-stop/start', agent.token, {});
    assert(start.status === 403, `POST agent-stop start by an agent: ${start.status} ${start.code}`);
});

await test('5. a mandate: making and signing are the account holder\'s own; a proposal, a withdrawal, a check and a presentation need their words', async () => {
    const made = await call('POST', '/v1/mandates', agent.token, {});
    assert(made.status === 403, `POST mandates by an agent: ${made.status} ${made.code}`);
    const signed = await call('POST', `/v1/mandates/${X}/sign`, agent.token, {});
    assert(signed.status === 403, `POST mandate sign by an agent: ${signed.status} ${signed.code}`);
    const proposed = await call('POST', '/v1/mandates/proposals', agent.token, {});
    assert(proposed.status === 403, `POST mandate proposal: ${proposed.status} ${proposed.code}`);
    const withdrawn = await call('POST', `/v1/mandates/${X}/withdraw`, agent.token, {});
    assert(withdrawn.status === 403, `POST mandate withdraw: ${withdrawn.status} ${withdrawn.code}`);
    const checked = await call('POST', '/v1/mandates/check', agent.token, {});
    assert(checked.status === 403, `POST mandate check: ${checked.status} ${checked.code}`);
    const presented = await call('POST', `/v1/mandates/${X}/present`, agent.token, {});
    assert(presented.status === 403, `POST mandate present: ${presented.status} ${presented.code}`);
});

await test('6. a handover: reading a place\'s handover needs organism:read; a topic\'s decision is the account holder\'s own', async () => {
    const read = await call('GET', `/v1/organisms/${X}/handover`, agent.token);
    assert(read.status === 403, `GET handover: ${read.status} ${read.code}`);
    const decided = await call('POST', `/v1/handover/topics/${X}/decide`, agent.token, {});
    assert(decided.status === 403, `POST handover decide by an agent: ${decided.status} ${decided.code}`);
});

console.log('\nTeams, packages, MCP servers and the privacy proof');

await test('7. a team\'s AI tools and the AI onboarding need organism words; an invitation\'s removal needs agent:write', async () => {
    const tools = await call('GET', '/v1/teams/ai-tools', agent.token);
    assert(tools.status === 403, `GET teams ai-tools: ${tools.status} ${tools.code}`);
    const answer = await call('POST', `/v1/teams/${X}/ai-tools`, agent.token, {});
    assert(answer.status === 403, `POST team ai-tools: ${answer.status} ${answer.code}`);
    const invitation = await call('DELETE', `/v1/teams/ai-tools/invitations/${X}`, agent.token);
    assert(invitation.status === 403, `DELETE ai-tools invitation: ${invitation.status} ${invitation.code}`);
    const onboarding = await call('GET', '/v1/ai-onboarding', agent.token);
    assert(onboarding.status === 403, `GET ai-onboarding: ${onboarding.status} ${onboarding.code}`);
    const done = await call('POST', '/v1/ai-onboarding', agent.token, {});
    assert(done.status === 403, `POST ai-onboarding: ${done.status} ${done.code}`);
});

await test('8. a set install\'s removal and the clearing of its example rows need packages:write', async () => {
    const removed = await call('DELETE', `/v1/set-installs/${X}`, agent.token);
    assert(removed.status === 403, `DELETE set install: ${removed.status} ${removed.code}`);
    const cleared = await call('POST', `/v1/set-installs/${X}/clear-examples`, agent.token, {});
    assert(cleared.status === 403, `POST clear-examples: ${cleared.status} ${cleared.code}`);
});

await test('9. the calls passed to MCP servers need mcp:read or mcp:use; a privacy proof needs its words', async () => {
    const calls = await call('GET', '/v1/mcp-servers/calls', agent.token);
    assert(calls.status === 403, `GET mcp-servers calls: ${calls.status} ${calls.code}`);
    const made = await call('POST', '/v1/privacy-proof', agent.token, {});
    assert(made.status === 403, `POST privacy-proof: ${made.status} ${made.code}`);
    const read = await call('GET', `/v1/privacy-proof/${X}`, agent.token);
    assert(read.status === 403, `GET privacy-proof: ${read.status} ${read.code}`);
});

console.log('\nOperator routes');

await test('10. an owner who is not the operator is refused the AI tools question, the lost workspaces and the approvals export', async () => {
    const question = await call('GET', '/v1/admin/ai-tools/question', bob.token);
    assert(question.status === 403, `GET ai-tools question: ${question.status} ${question.code}`);
    const asked = await call('POST', '/v1/admin/ai-tools/question', bob.token, {});
    assert(asked.status === 403, `POST ai-tools question: ${asked.status} ${asked.code}`);
    const lost = await call('GET', '/v1/admin/workspaces/lost', bob.token);
    assert(lost.status === 403, `GET lost workspaces: ${lost.status} ${lost.code}`);
    const report = await call('POST', '/v1/admin/workspaces/lost/report', bob.token, {});
    assert(report.status === 403, `POST lost workspaces report: ${report.status} ${report.code}`);
    const exported = await call('GET', '/v1/admin/compliance/approvals-export', bob.token);
    assert(exported.status === 403, `GET approvals export: ${exported.status} ${exported.code}`);
    const operator = await call('GET', '/v1/admin/workspaces/lost', alice.token);
    assert(operator.status === 200, `the operator reads the lost workspaces: ${operator.status} ${operator.code}`);
});

finish();
