/**
 * @file test/e2e-ai-act-status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the AI Act status (services/compliance/ai-act-status.ts) and a person's own AI
 *   onboarding (services/ai-literacy/personal.ts): obligation, evidence and gap, read from what the
 *   node holds, in two rings.
 *   - the company ring: a company's owner reads its status; the AI literacy row says no onboarding is
 *     recorded, the owner records one (POST /v1/ai-onboarding, once; a second press changes nothing)
 *     and the row then says it is recorded; the same status over MCP (aimeat_company_list { ai_act });
 *   - every row cites its article and says it is no legal advice;
 *   - the node-wide ring: the operator reads the report's `ai_act` alone (?section=ai_act and
 *     aimeat_compliance_report { scope: "node", section: "ai_act" }); it holds counts and no name;
 *   - refusals: another owner reads and reminds on alice's company as on one that does not exist
 *     (404); an agent without company:read or company:write; an agent without organism:write records
 *     no onboarding; an owner who does not run the node is refused the node's report; the owner's own
 *     report refuses the section with where it is read; no credential is refused.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=ai-act-status
 * @version-history
 *   2026-12-25 — It runs in the CLI surface lane too: an answer the two surfaces give in two forms is held to its own.
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 3).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';
import { onSurface } from './helpers/surface.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});

const ROW_CODES = ['ai-literacy', 'human-oversight', 'log-keeping', 'transparency', 'use-case-register', 'app-statements'];
const COMPANY_ROWS = ['ai-literacy', 'human-oversight', 'transparency', 'app-statements'];
const rowOf =(status: any, code: string) => (status.rows as any[]).find(r => r.code === code);

console.log('\n=== The AI Act status: obligation, evidence and gap, per company and for the node ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let companyId = '';

await test('Setup: an operator, alice with a company, and bob', async () => {
  operator = await setupOperator(BASE, ADMIN_PW, `aaop${stamp}`);
  alice = await registerOwner(BASE, `aaal${stamp}`);
  bob = await registerOwner(BASE, `aabo${stamp}`);
  const c = await call('/v1/companies', alice.token, { body: { name: `Alice Studio ${stamp}` } });
  assert(c.status === 201, `company: ${c.status} ${short(c.body)}`);
  companyId = c.body.data.company.id;
});

await test('1. alice reads her company\'s status: its four rows, each citing its article, and the note that it is no legal advice', async () => {
  const r = await call(`/v1/companies/${companyId}/ai-act`, alice.token);
  assert(r.status === 200, `status: ${r.status} ${short(r.body)}`);
  const s = r.body.data.ai_act;
  assert(s.ring === 'company' && s.company.id === companyId, `the company ring: ${short({ ring: s.ring, company: s.company })}`);
  // The company ring holds the rows a company's own records answer; the log keeping and the use-case
  // register are the node's, in the node-wide ring (case 8).
  assert(COMPANY_ROWS.every(code => rowOf(s, code)) && s.rows.length === COMPANY_ROWS.length, `the company's rows: ${(s.rows as any[]).map(x => x.code).join(',')}`);
  for (const row of s.rows) assert(row.ref.act === 'Regulation (EU) 2024/1689' && typeof row.ref.article === 'string', `row ${row.code} cites its article: ${short(row.ref)}`);
  assert(/not legal advice/.test(s.note) && /does not say that an organisation meets/.test(s.note), `the note: ${s.note}`);
  assert(s.regulation.amended_by === 'Regulation (EU) 2026/1744', `the reading: ${short(s.regulation)}`);
  const total = Object.values(s.totals as Record<string, number>).reduce((n, v) => n + v, 0);
  assert(total === s.rows.length, `the totals add up: ${short(s.totals)}`);
  const lit = rowOf(s, 'ai-literacy');
  assert(lit.variant === 'soloNone' && lit.status !== 'evidence' && lit.gap, `no onboarding recorded yet: ${short(lit)}`);
});

await test('2. alice records her own AI onboarding once; a second press changes nothing', async () => {
  const first = await call('/v1/ai-onboarding', alice.token, { body: {} });
  assert(first.status === 201 && first.body.data.already === false && first.body.data.entry, `recorded: ${first.status} ${short(first.body)}`);
  const again = await call('/v1/ai-onboarding', alice.token, { body: {} });
  assert(again.status === 200 && again.body.data.already === true, `the second press: ${again.status} ${short(again.body)}`);
  const read = await call('/v1/ai-onboarding', alice.token);
  assert(read.status === 200 && read.body.data.current === true && read.body.data.entry, `her onboarding reads back as current: ${short(read.body)}`);
});

await test('3. The AI literacy row now says it is recorded', async () => {
  const r = await call(`/v1/companies/${companyId}/ai-act`, alice.token);
  const lit = rowOf(r.body.data.ai_act, 'ai-literacy');
  assert(lit.variant === 'soloDone' && lit.status === 'evidence', `recorded: ${short(lit)}`);
  assert(lit.evidence.recorded === 1 && lit.evidence.missing === 0, `the figures: ${short(lit.evidence)}`);
});

await test('4. The same status over MCP for an agent with company:read', async () => {
  const agent = await makeAgent(BASE, alice, ['company:read', 'memory:read']);
  const s = await openSession(BASE, agent.token, 'e2e-ai-act-reader');
  const r = await callTool(s, 'aimeat_company_list', { ai_act: companyId });
  assert(!r.isError && r.data.ai_act?.ring === 'company' && rowOf(r.data.ai_act, 'ai-literacy').variant === 'soloDone', `over MCP: ${r.text.slice(0, 300)}`);
});

await test('5. The reminder: alice is the only person of her company and recorded, so nobody is invited', async () => {
  const r = await call(`/v1/companies/${companyId}/ai-act/remind`, alice.token, { body: {} });
  assert(r.status === 200 && Array.isArray(r.body.data.invited) && r.body.data.invited.length === 0, `remind: ${r.status} ${short(r.body)}`);
});

await test('6. bob reads and reminds on alice\'s company as on one that does not exist', async () => {
  const theirs = await call(`/v1/companies/${companyId}/ai-act`, bob.token);
  const none = await call('/v1/companies/no-such-company/ai-act', bob.token);
  assert(theirs.status === 404 && none.status === 404, `404 both: ${theirs.status} ${none.status}`);
  assert(theirs.body.error?.code === none.body.error?.code, `the same answer: ${short(theirs.body.error)} and ${short(none.body.error)}`);
  const remind = await call(`/v1/companies/${companyId}/ai-act/remind`, bob.token, { body: {} });
  assert(remind.status === 404, `bob's reminder: ${remind.status} ${short(remind.body)}`);
});

await test('7. An agent without company:read or company:write is refused; one without organism:write records no onboarding', async () => {
  const agent = await makeAgent(BASE, alice, ['memory:read', 'organism:read']);
  expectRefusal(await call(`/v1/companies/${companyId}/ai-act`, agent.token), 403, 'SCOPE_DENIED');
  expectRefusal(await call(`/v1/companies/${companyId}/ai-act/remind`, agent.token, { body: {} }), 403, 'SCOPE_DENIED');
  expectRefusal(await call('/v1/ai-onboarding', agent.token, { body: {} }), 403, 'SCOPE_DENIED');
  const reader = await makeAgent(BASE, alice, ['company:read']);
  expectRefusal(await call(`/v1/companies/${companyId}/ai-act/remind`, reader.token, { body: {} }), 403, 'SCOPE_DENIED');
});

await test('8. The operator reads the node\'s AI Act status alone: the node-wide ring, counts and no name', async () => {
  const r = await call('/v1/admin/compliance/report?section=ai_act', operator.token);
  assert(r.status === 200, `report: ${r.status} ${short(r.body)}`);
  const s = r.body.data.ai_act;
  assert(s.ring === 'node-wide' && ROW_CODES.every(code => rowOf(s, code)), `the node ring: ${short({ ring: s.ring })}`);
  assert(Object.keys(r.body.data).sort().join(',') === 'ai_act,scope', `the section alone: ${Object.keys(r.body.data).join(',')}`);
  const lit = rowOf(s, 'ai-literacy');
  assert(typeof lit.evidence.people === 'number' && lit.evidence.recorded >= 1, `counts: ${short(lit.evidence)}`);
  assert(!JSON.stringify(s).includes(alice.name) && !JSON.stringify(s).includes(bob.name), 'the node ring names nobody');
  const whole = await call('/v1/admin/compliance/report', operator.token);
  assert(whole.status === 200 && whole.body.data.ai_act?.ring === 'node-wide', 'the whole report carries it too');
});

await test('9. The operator\'s agent reads it over MCP; an owner\'s own scope is pointed to the company read', async () => {
  const opAgent = await makeAgent(BASE, operator, ['compliance:read', 'wallet:read']);
  const s = await openSession(BASE, opAgent.token, 'e2e-ai-act-operator');
  const r = await callTool(s, 'aimeat_compliance_report', { scope: 'node', section: 'ai_act' });
  assert(!r.isError && r.data.ai_act?.ring === 'node-wide' && r.data.gaps === undefined, `over MCP: ${r.text.slice(0, 300)}`);
  const own = await makeAgent(BASE, alice, ['compliance:read', 'wallet:read']);
  const s2 = await openSession(BASE, own.token, 'e2e-ai-act-owner');
  const mine = await callTool(s2, 'aimeat_compliance_report', { section: 'ai_act' });
  assert(mine.isError && onSurface({ mcp: /aimeat_company_list/, cli: /\/v1\/companies\/\{id\}\/ai-act/ }).test(mine.text), `an owner is told where it is: ${mine.text.slice(0, 300)}`);
  const notOp = await callTool(s2, 'aimeat_compliance_report', { scope: 'node', section: 'ai_act' });
  assert(notOp.isError, `alice's agent is refused the node's report: ${notOp.text.slice(0, 200)}`);
});

await test('10. An owner who does not run the node is refused the node\'s report; the owner\'s own report refuses the section', async () => {
  const r = await call('/v1/admin/compliance/report?section=ai_act', alice.token);
  assert(r.status === 403, `alice: ${r.status} ${short(r.body)}`);
  const mine = await call('/v1/compliance/report/mine?section=ai_act', alice.token);
  expectRefusal(mine, 400, 'VALIDATION_ERROR');
  assert(/\/v1\/companies\/\{id\}\/ai-act/.test(mine.body.error.message), `it says where to read it: ${mine.body.error.message}`);
});

await test('11. No credential is refused on every route', async () => {
  expectRefusal(await call(`/v1/companies/${companyId}/ai-act`, null), 401);
  expectRefusal(await call(`/v1/companies/${companyId}/ai-act/remind`, null, { body: {} }), 401);
  expectRefusal(await call('/v1/ai-onboarding', null, { body: {} }), 401);
  expectRefusal(await call('/v1/admin/compliance/report?section=ai_act', null), 401);
});

finish();
