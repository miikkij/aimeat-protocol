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
 *     making and signing a mandate, a handover decision);
 *   - a signed-in owner who is not the operator, on an operator route (the AI tools question, the
 *     lost workspaces, the approvals export).
 *   Each refusal names its code, so the 403 is the rule the test is about and no other. The quote and the
 *   company are alice's own, which she reads herself; a refused call leaves both as they were.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-nextgen-route-refusals
 * @version-history
 *   v1.1.0 — 2026-12-25 — Every refusal names its code; the quote and the company are real records, read
 *     unchanged afterwards.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, the routes check:denial-coverage named).
 */
import { BASE, assert, finish, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
const X = 'no-such-id';

/** One call as `token`, answering the status and the error code. */
async function call(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; code: string; data: Body }> {
    const res = await fetch(`${BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: Body = {};
    try { parsed = JSON.parse(text) as Body; } catch { /* stays empty */ }
    return { status: res.status, code: String(parsed.error?.code ?? parsed.code ?? ''), data: parsed.data ?? {} };
}

console.log('\n=== AIMEAT NextGen route refusals E2E ===\n');

let alice = { name: '', token: '' };
let bob = { name: '', token: '' };
let agent = { token: '' };
let company = '';
let quote = '';

/** The quote and the company as their owner reads them, to compare before and after a refused call. */
const quoteNow = async (): Promise<string> => JSON.stringify((await call('GET', `/v1/finance/quotes/${quote}`, alice.token)).data);
const companyNow = async (): Promise<string> => JSON.stringify((await call('GET', `/v1/companies/${company}`, alice.token)).data);

await test('Setup: the operator alice, her agent with memory:read only, and bob, who is not the operator', async () => {
    const a = await registerOwner(BASE, `refop${stamp}`);
    alice = { name: a.name, token: a.token };
    const b = await registerOwner(BASE, `refbob${stamp}`);
    bob = { name: b.name, token: b.token };
    agent = { token: (await makeAgent(BASE, alice, ['memory:read'])).token };
    const c = await call('POST', '/v1/companies', alice.token, { name: 'Alice Remontti Oy', business_id: '1234567-1', street_address: 'Testikatu 1', postal_code: '02100', city: 'Espoo', email: `alice${stamp}@example.test` });
    assert(c.status === 201, `alice's company: ${c.status} ${c.code}`);
    company = c.data.company.id as string;
    const q = await call('POST', '/v1/finance/quotes', alice.token, {
        company_id: company, buyer: { name: 'Bob Asiakas', email: `bob${stamp}@example.test` }, title: 'Paneelityö', valid_days: 14,
        lines: [{ description: 'Paneelityö', quantityMilli: 8000, unit: 'h', unitPriceMinor: 6500, vatCodeId: 'fi-std-2550' }],
    });
    assert(q.status === 201, `alice's quote: ${q.status} ${q.code}`);
    quote = q.data.quote.id as string;
    assert((await quoteNow()).includes('Paneelityö') && (await companyNow()).includes('Alice Remontti Oy'), 'alice reads her own quote and company');
});

console.log('\nFinance: quotes, reminders and an invoice by mail need finance words');

await test('1. a quote: make, read, change, delete, its PDF, send, mail and invoice are refused without finance:write or finance:read', async () => {
    const before = await quoteNow();
    const made = await call('POST', '/v1/finance/quotes', agent.token, { title: 'Refused' });
    assert(made.status === 403 && made.code === 'SCOPE_DENIED', `POST quotes: ${made.status} ${made.code}`);
    const read = await call('GET', `/v1/finance/quotes/${quote}`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `GET quote: ${read.status} ${read.code}`);
    const changed = await call('PATCH', `/v1/finance/quotes/${quote}`, agent.token, { title: 'x' });
    assert(changed.status === 403 && changed.code === 'SCOPE_DENIED', `PATCH quote: ${changed.status} ${changed.code}`);
    const gone = await call('DELETE', `/v1/finance/quotes/${quote}`, agent.token);
    assert(gone.status === 403 && gone.code === 'SCOPE_DENIED', `DELETE quote: ${gone.status} ${gone.code}`);
    const pdf = await call('GET', `/v1/finance/quotes/${quote}/pdf`, agent.token);
    assert(pdf.status === 403 && pdf.code === 'SCOPE_DENIED', `GET quote pdf: ${pdf.status} ${pdf.code}`);
    const sent = await call('POST', `/v1/finance/quotes/${quote}/send`, agent.token, {});
    assert(sent.status === 403 && sent.code === 'SCOPE_DENIED', `POST quote send: ${sent.status} ${sent.code}`);
    const mailed = await call('POST', `/v1/finance/quotes/${quote}/mail`, agent.token, {});
    assert(mailed.status === 403 && mailed.code === 'SCOPE_DENIED', `POST quote mail: ${mailed.status} ${mailed.code}`);
    const invoiced = await call('POST', `/v1/finance/quotes/${quote}/invoice`, agent.token, {});
    assert(invoiced.status === 403 && invoiced.code === 'SCOPE_DENIED', `POST quote invoice: ${invoiced.status} ${invoiced.code}`);
    assert(await quoteNow() === before, 'a refused call changed the quote');
    const list = await call('GET', '/v1/finance/quotes', alice.token);
    assert(list.data.quotes?.length === 1, `the refused POST made a quote: ${list.data.quotes?.length}`);
});

await test('2. an invoice by mail and a reminder\'s text are refused without finance:write; a reminder\'s dismissal is the account holder\'s own', async () => {
    const mailed = await call('POST', `/v1/finance/invoices/${X}/mail`, agent.token, {});
    assert(mailed.status === 403 && mailed.code === 'SCOPE_DENIED', `POST invoice mail: ${mailed.status} ${mailed.code}`);
    const text = await call('PUT', `/v1/finance/reminders/${X}`, agent.token, { message: 'Please pay' });
    assert(text.status === 403 && text.code === 'SCOPE_DENIED', `PUT reminder: ${text.status} ${text.code}`);
    const dismissed = await call('DELETE', `/v1/finance/reminders/${X}`, agent.token);
    assert(dismissed.status === 403 && dismissed.code === 'ACCESS_DENIED', `DELETE reminder by an agent: ${dismissed.status} ${dismissed.code}`);
});

console.log('\nCompanies: the e-invoice account, signatories, the statement and the AI Act status');

await test('3. a company\'s e-invoice account, signatories, statement and AI Act routes are refused without company:write or company:read', async () => {
    const before = await companyNow();
    const account = await call('DELETE', `/v1/companies/${company}/einvoice-account`, agent.token);
    assert(account.status === 403 && account.code === 'SCOPE_DENIED', `DELETE einvoice-account: ${account.status} ${account.code}`);
    const propose = await call('POST', `/v1/companies/${company}/signatories/proposal`, agent.token, {});
    assert(propose.status === 403 && propose.code === 'SCOPE_DENIED', `POST signatories proposal: ${propose.status} ${propose.code}`);
    const unpropose = await call('DELETE', `/v1/companies/${company}/signatories/proposal`, agent.token);
    assert(unpropose.status === 403 && unpropose.code === 'SCOPE_DENIED', `DELETE signatories proposal: ${unpropose.status} ${unpropose.code}`);
    const confirm = await call('POST', `/v1/companies/${company}/signatories/confirm`, agent.token, {});
    assert(confirm.status === 403 && confirm.code === 'SCOPE_DENIED', `POST signatories confirm: ${confirm.status} ${confirm.code}`);
    const change = await call('PATCH', `/v1/companies/${company}/signatories/${X}`, agent.token, {});
    assert(change.status === 403 && change.code === 'SCOPE_DENIED', `PATCH signatory: ${change.status} ${change.code}`);
    const remove = await call('DELETE', `/v1/companies/${company}/signatories/${X}`, agent.token);
    assert(remove.status === 403 && remove.code === 'SCOPE_DENIED', `DELETE signatory: ${remove.status} ${remove.code}`);
    const statement = await call('POST', `/v1/companies/${company}/statement`, agent.token, {});
    assert(statement.status === 403 && statement.code === 'SCOPE_DENIED', `POST statement: ${statement.status} ${statement.code}`);
    const aiAct = await call('GET', `/v1/companies/${company}/ai-act`, agent.token);
    assert(aiAct.status === 403 && aiAct.code === 'SCOPE_DENIED', `GET ai-act: ${aiAct.status} ${aiAct.code}`);
    const remind = await call('POST', `/v1/companies/${company}/ai-act/remind`, agent.token, {});
    assert(remind.status === 403 && remind.code === 'SCOPE_DENIED', `POST ai-act remind: ${remind.status} ${remind.code}`);
    assert(await companyNow() === before, 'a refused call changed the company');
});

console.log('\nAgents: stop all, mandates and the handover');

await test('4. stopping all agents and starting them again both need agent:write', async () => {
    const stop = await call('POST', '/v1/agent-stop', agent.token, { reach: 'own', dry_run: true });
    assert(stop.status === 403 && stop.code === 'SCOPE_DENIED', `POST agent-stop: ${stop.status} ${stop.code}`);
    const start = await call('POST', '/v1/agent-stop/start', agent.token, {});
    assert(start.status === 403 && start.code === 'SCOPE_DENIED', `POST agent-stop start by an agent: ${start.status} ${start.code}`);
});

await test('5. a mandate: making and signing are the account holder\'s own; a proposal, a withdrawal, a check and a presentation need their words', async () => {
    const made = await call('POST', '/v1/mandates', agent.token, {});
    assert(made.status === 403 && made.code === 'ACCESS_DENIED', `POST mandates by an agent: ${made.status} ${made.code}`);
    const signed = await call('POST', `/v1/mandates/${X}/sign`, agent.token, {});
    assert(signed.status === 403 && signed.code === 'ACCESS_DENIED', `POST mandate sign by an agent: ${signed.status} ${signed.code}`);
    const proposed = await call('POST', '/v1/mandates/proposals', agent.token, {});
    assert(proposed.status === 403 && proposed.code === 'SCOPE_DENIED', `POST mandate proposal: ${proposed.status} ${proposed.code}`);
    const withdrawn = await call('POST', `/v1/mandates/${X}/withdraw`, agent.token, {});
    assert(withdrawn.status === 403 && withdrawn.code === 'SCOPE_DENIED', `POST mandate withdraw: ${withdrawn.status} ${withdrawn.code}`);
    const checked = await call('POST', '/v1/mandates/check', agent.token, {});
    assert(checked.status === 403 && checked.code === 'SCOPE_DENIED', `POST mandate check: ${checked.status} ${checked.code}`);
    const presented = await call('POST', `/v1/mandates/${X}/present`, agent.token, {});
    assert(presented.status === 403 && presented.code === 'SCOPE_DENIED', `POST mandate present: ${presented.status} ${presented.code}`);
});

await test('6. a handover: reading a place\'s handover needs organism:read; a topic\'s decision is the account holder\'s own', async () => {
    const org = await call('POST', '/v1/organisms', alice.token, { name: `Handover ${stamp}`, type: 'project', join_policy: 'invite_only', visibility: 'private' });
    assert(org.status === 201, `alice's organism: ${org.status} ${org.code}`);
    const read = await call('GET', `/v1/organisms/${org.data.organism.id}/handover`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `GET handover: ${read.status} ${read.code}`);
    const decided = await call('POST', `/v1/handover/topics/${X}/decide`, agent.token, {});
    assert(decided.status === 403 && decided.code === 'ACCESS_DENIED', `POST handover decide by an agent: ${decided.status} ${decided.code}`);
});

console.log('\nTeams, packages, MCP servers and the privacy proof');

await test('7. a team\'s AI tools and the AI onboarding need organism words; an invitation\'s removal needs agent:write', async () => {
    const tools = await call('GET', '/v1/teams/ai-tools', agent.token);
    assert(tools.status === 403 && tools.code === 'SCOPE_DENIED', `GET teams ai-tools: ${tools.status} ${tools.code}`);
    const answer = await call('POST', `/v1/teams/${X}/ai-tools`, agent.token, {});
    assert(answer.status === 403 && answer.code === 'SCOPE_DENIED', `POST team ai-tools: ${answer.status} ${answer.code}`);
    const invitation = await call('DELETE', `/v1/teams/ai-tools/invitations/${X}`, agent.token);
    assert(invitation.status === 403 && invitation.code === 'SCOPE_DENIED', `DELETE ai-tools invitation: ${invitation.status} ${invitation.code}`);
    const onboarding = await call('GET', '/v1/ai-onboarding', agent.token);
    assert(onboarding.status === 403 && onboarding.code === 'SCOPE_DENIED', `GET ai-onboarding: ${onboarding.status} ${onboarding.code}`);
    const done = await call('POST', '/v1/ai-onboarding', agent.token, {});
    assert(done.status === 403 && done.code === 'SCOPE_DENIED', `POST ai-onboarding: ${done.status} ${done.code}`);
});

await test('8. a set install\'s removal and the clearing of its example rows need packages:write', async () => {
    const removed = await call('DELETE', `/v1/set-installs/${X}`, agent.token);
    assert(removed.status === 403 && removed.code === 'SCOPE_DENIED', `DELETE set install: ${removed.status} ${removed.code}`);
    const cleared = await call('POST', `/v1/set-installs/${X}/clear-examples`, agent.token, {});
    assert(cleared.status === 403 && cleared.code === 'SCOPE_DENIED', `POST clear-examples: ${cleared.status} ${cleared.code}`);
});

await test('9. the calls passed to MCP servers need mcp:read or mcp:use; a privacy proof needs its words', async () => {
    const calls = await call('GET', '/v1/mcp-servers/calls', agent.token);
    assert(calls.status === 403 && calls.code === 'SCOPE_DENIED', `GET mcp-servers calls: ${calls.status} ${calls.code}`);
    const made = await call('POST', '/v1/privacy-proof', agent.token, {});
    assert(made.status === 403 && made.code === 'SCOPE_DENIED', `POST privacy-proof: ${made.status} ${made.code}`);
    const read = await call('GET', `/v1/privacy-proof/${X}`, agent.token);
    assert(read.status === 403 && read.code === 'SCOPE_DENIED', `GET privacy-proof: ${read.status} ${read.code}`);
});

console.log('\nOperator routes');

await test('10. an owner who is not the operator is refused the AI tools question, the lost workspaces and the approvals export', async () => {
    const question = await call('GET', '/v1/admin/ai-tools/question', bob.token);
    assert(question.status === 403 && question.code === 'ACCESS_DENIED', `GET ai-tools question: ${question.status} ${question.code}`);
    const asked = await call('POST', '/v1/admin/ai-tools/question', bob.token, {});
    assert(asked.status === 403 && asked.code === 'ACCESS_DENIED', `POST ai-tools question: ${asked.status} ${asked.code}`);
    const lost = await call('GET', '/v1/admin/workspaces/lost', bob.token);
    assert(lost.status === 403 && lost.code === 'ACCESS_DENIED', `GET lost workspaces: ${lost.status} ${lost.code}`);
    const report = await call('POST', '/v1/admin/workspaces/lost/report', bob.token, {});
    assert(report.status === 403 && report.code === 'ACCESS_DENIED', `POST lost workspaces report: ${report.status} ${report.code}`);
    const exported = await call('GET', '/v1/admin/compliance/approvals-export', bob.token);
    assert(exported.status === 403 && exported.code === 'ACCESS_DENIED', `GET approvals export: ${exported.status} ${exported.code}`);
    const operator = await call('GET', '/v1/admin/workspaces/lost', alice.token);
    assert(operator.status === 200, `the operator reads the lost workspaces: ${operator.status} ${operator.code}`);
});

finish();
