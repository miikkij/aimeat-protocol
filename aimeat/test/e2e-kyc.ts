/**
 * @file test/e2e-kyc.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Customer due diligence end to end (services/kyc/, routes/kyc/routes.ts): the gate (the
 *   operator's mode and the organism's declaration), the roles (officer, staff, admin, a plain member,
 *   another owner, an agent), a card's versions and what it said on a given day, screening against a
 *   sanctions list the node fetched (a fixture list served here), a hit decided in person, senior
 *   approval, a suspicion the marker cannot follow, the officers' draft and its record of sending,
 *   the end of a relationship and the retention that follows (no memory delete, no organism delete),
 *   the identify link, and the operator's view that counts and never names.
 *
 *   Each refusal is the one a second principal gets (security.md: cross-owner and cross-scope 403). An
 *   account with no relation to the private organism (D) gets the 404 of an organism that does not exist.
 * @version-history
 *   v1.4.1 — 2026-12-25 — D, an outsider, is answered ORGANISM_NOT_FOUND where it was told KYC_NOT_STAFF, KYC_NOT_OFFICER
 *     or KYC_NOT_ENABLED (services/organism/known-to.ts; consumer accounts phase 1, row 7).
 *   v1.4.0 — 2026-12-24 — An administrator who names themselves officer, a suspicion while no officer is in force
 *     (REST, MCP, CLI), and the old cards the officer still reads and ends in mode none, which the last test
 *     asserted as refused until this date. In mode none the officer also decides the open suspicions and
 *     records a longer hold, in an organism with no card too (Jouni, 2026-12-24).
 *   v1.3.0 — 2026-12-23 — What a screening says (a name part missing, a name that cannot be compared, an empty
 *     list), an identity the firm states, and a delete refusal without counts (security review portion 44).
 *   v1.2.0 — 2026-12-14 — aimeat_kyc_suspicion_mark read back by the officer in person (the list and the observation);
 *     the refused mark is not listed.
 *   v1.1.0 — 2026-11-19 — The risk assessment draft and its record, the DPIA draft (services/kyc/assessment.ts).
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-kyc
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator } from './helpers/owner-login.js';
import { connectAgentByDevice } from './helpers/agent-device.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { kycCliTools } from '../src/tool-dispatch/tool-call-defs-kyc.js';
import { sameJson } from './helpers/same-json.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
type Body = Record<string, any>;
const stamp = Date.now() % 10_000_000;

const call = (path: string, token: string, opts: { body?: unknown; method?: string } = {}) => json<Body>(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const show = (r: { status: number; body: unknown }) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

// A far side that serves the fixture lists, on a port the OS picks.
const EU = readFileSync(new URL('./fixtures/kyc/eu-fsf-sample.xml', import.meta.url));
const UN = readFileSync(new URL('./fixtures/kyc/un-consolidated-sample.xml', import.meta.url));
/** What the UN address answers now; a test replaces it with a list that holds no entry. */
let unServed: Buffer | string = UN;
const far = http.createServer((req, res) => {
  if (req.url === '/eu.xml') { res.writeHead(200, { 'Content-Type': 'application/xml' }); res.end(EU); return; }
  if (req.url === '/un.xml') { res.writeHead(200, { 'Content-Type': 'application/xml' }); res.end(unServed); return; }
  res.writeHead(404); res.end();
});
await new Promise<void>(r => far.listen(0, '127.0.0.1', () => r()));
const FAR = `http://127.0.0.1:${(far.address() as AddressInfo).port}`;

console.log('\n=== AIMEAT customer due diligence E2E ===\n');
let OP = { name: '', token: '', ghii: '' }, A = { name: '', token: '', ghii: '' }, B = { name: '', token: '', ghii: '' };
let C = { name: '', token: '', ghii: '' }, D = { name: '', token: '', ghii: '' };
let agentA = '';
let org = '';
let bob = '', dark = '';
const setConfig = (path: string, value: unknown) => call('/v1/admin/config', OP.token, { method: 'PUT', body: { changes: [{ path, value }] } });
const K = (p: string) => `/v1/kyc/${org}${p}`;

await test('Setup: operator, A (admin and officer), B (staff), C (plain member), D (outside); A\'s agent; the fixture lists', async () => {
  const op = await setupOperator(BASE, ADMIN_PW, `kycop${stamp}`); OP = { name: op.name, token: op.token, ghii: op.ghii ?? '' };
  for (const [k, n] of [['A', 'a'], ['B', 'b'], ['C', 'c'], ['D', 'd']] as const) {
    const o = await registerOwner(BASE, `kyc${n}${stamp}`);
    const v = { name: o.name, token: o.token, ghii: o.ghii ?? '' };
    if (k === 'A') A = v; else if (k === 'B') B = v; else if (k === 'C') C = v; else D = v;
  }
  const o = await call('/v1/organisms', A.token, { body: { name: `Kyc Office ${stamp}`, type: 'cooperative', join_policy: 'approval_required', visibility: 'private' } });
  assert(o.status === 201 || o.status === 200, `organism: ${show(o)}`);
  org = o.body.data.organism.id;
  for (const who of [B, C]) {
    const m = await call(`/v1/organisms/${org}/members`, A.token, { body: { ghii: who.name, role: 'member' } });
    assert(m.status === 201, `member ${who.name}: ${show(m)}`);
  }
  const ag = await connectAgentByDevice(BASE, { owner: A.name, ownerToken: A.token, name: `kycagent${stamp}`, scopes: ['compliance:read', 'compliance:write'] });
  agentA = ag.token;
  assert((await setConfig('compliance.kyc_sanctions_sources', `eu-fsf=${FAR}/eu.xml,un=${FAR}/un.xml`)).status === 200, 'sources');
});

console.log('\ngate');

await test('Off: mode report refuses every door with KYC_NOT_ENABLED and says what turns it on', async () => {
  assert((await setConfig('compliance.aml_mode', 'report')).status === 200, 'mode report');
  const r = await call(K('/customers'), A.token);
  expectRefusal(r, 403, 'KYC_NOT_ENABLED');
  assert(/aml_mode/.test(JSON.stringify(r.body)), 'names the setting');
});

await test('On for the node, but the organism has not declared itself: KYC_NOT_ENABLED naming the declaration', async () => {
  assert((await setConfig('compliance.aml_mode', 'owners')).status === 200, 'mode owners');
  const r = await call(K('/customers'), A.token);
  expectRefusal(r, 403, 'KYC_NOT_ENABLED');
  assert(/declar/.test(JSON.stringify(r.body)), 'names the declaration');
  const d = await call(`/v1/compliance/docs/aml?scope=organism&organism_id=${org}`, A.token, { method: 'PUT', body: { items: [{ id: 'decl', type: 'declaration', legalName: 'Kyc Tilit Oy', businessId: '7654321-0', sector: 'accounting', complianceOfficer: A.name, scope: 'Bookkeeping' }] } });
  assert(d.status === 200, `declaration: ${show(d)}`);
});

console.log('\nroles');

await test('Settings: the admin names the officer and the staff; a plain member reads nothing and writes nothing', async () => {
  expectRefusal(await call(K('/settings'), C.token), 403, 'KYC_NOT_STAFF');
  expectRefusal(await call(K('/settings'), C.token, { method: 'PUT', body: { staff: [C.ghii] } }), 403, 'KYC_NOT_MANAGER');
  const w = await call(K('/settings'), A.token, { method: 'PUT', body: { officers: [A.ghii], staff: [B.ghii] } });
  assert(w.status === 200 && w.body.data.officers[0] === A.ghii && w.body.data.staff[0] === B.ghii, `settings: ${show(w)}`);
  // A settings update changes only what it sends: naming the staff again keeps the officers.
  const w2 = await call(K('/settings'), A.token, { method: 'PUT', body: { staff: [B.ghii] } });
  assert(w2.status === 200 && w2.body.data.officers?.[0] === A.ghii, `officers stay: ${JSON.stringify(w2.body.data?.officers)}`);
  expectRefusal(await call(K('/settings'), agentA, { method: 'PUT', body: { staff: [] } }), 403, 'KYC_DECISION_IN_PERSON');
});

await test('Cards: a plain member and an outside owner are refused; the staff opens a card', async () => {
  expectRefusal(await call(K('/customers'), C.token), 403, 'KYC_NOT_STAFF');
  expectRefusal(await call(K('/customers'), D.token), 404, 'ORGANISM_NOT_FOUND');
  expectRefusal(await call(K('/customers'), D.token, { body: { kind: 'person', name: 'Mallory' } }), 404, 'ORGANISM_NOT_FOUND');
  const o = await call(K('/customers'), B.token, { body: { kind: 'person', name: 'Bob Example', birthDate: '1980-02-03', country: 'FI', nationality: 'FI', purpose: 'Bookkeeping for a sole trader', sourceOfFunds: 'Salary', pep: 'no' } });
  assert(o.status === 200 && o.body.data.n === 1 && o.body.data.change === 'opened', `open: ${show(o)}`);
  bob = o.body.data.id;
  assert(o.body.data.status === 'blocked' && o.body.data.risk.blocking.includes('identity-none'), `no identity yet blocks: ${JSON.stringify(o.body.data.risk)}`);
});

console.log('\nscreening and versions');

await test('Lists: only the operator fetches; then a card is screened clear against them', async () => {
  // The operator's doors ask requireOperator, which answers ACCESS_DENIED.
  expectRefusal(await call('/v1/admin/kyc/lists/refresh', A.token, { body: {} }), 403, 'ACCESS_DENIED');
  const f = await call('/v1/admin/kyc/lists/refresh', OP.token, { body: {} });
  assert(f.status === 200 && f.body.data.lists.every((l: Body) => l.changed && l.entries > 0), `refresh: ${show(f)}`);
  const id = await call(K(`/customers/${bob}/identity`), B.token, { body: { level: 'substantial', method: 'document', verifiedAt: new Date().toISOString(), faceToFace: true, evidence: 'Passport seen in person' } });
  assert(id.status === 200 && id.body.data.screening.status === 'clear' && id.body.data.status === 'active', `identified and clear: ${show(id)}`);
  assert(id.body.data.risk.level === 'low' && typeof id.body.data.nextReviewAt === 'string', `low risk with a review date: ${JSON.stringify(id.body.data.risk)}`);
});

await test('A listed entity is a possible hit; the agent cannot decide it; the officer in person decides false positive with a ground', async () => {
  const o = await call(K('/customers'), agentA, { body: { kind: 'entity', name: 'Darkwater Shipping Oy', country: 'FI', businessId: '1111111-1', purpose: 'Payroll', sourceOfFunds: 'Freight income', beneficialOwners: [{ name: 'Carol Owner', share: 100, country: 'FI' }], pep: 'no' } });
  assert(o.status === 200, `the agent opens the card: ${show(o)}`);
  dark = o.body.data.id;
  const hit = (o.body.data.screening.hits as Body[]).find(h => h.subject === 'customer');
  assert(o.body.data.screening.status === 'possible' && hit, `possible hit: ${JSON.stringify(o.body.data.screening)}`);
  assert(o.body.data.status === 'blocked' && o.body.data.risk.blocking.includes('sanctions-possible'), 'a possible hit blocks');
  const body = { source: hit.source, hit_id: hit.id, subject: hit.subject, verdict: 'false-positive', note: 'Different company: business id and owners differ' };
  expectRefusal(await call(K(`/customers/${dark}/hits`), agentA, { body }), 403, 'KYC_DECISION_IN_PERSON');
  expectRefusal(await call(K(`/customers/${dark}/hits`), A.token, { body: { ...body, note: '' } }), 400, 'INVALID_INPUT');
  const d = await call(K(`/customers/${dark}/hits`), A.token, { body });
  assert(d.status === 200 && d.body.data.screening.status === 'clear' && d.body.data.change === 'hit-decided', `decided: ${show(d)}`);
  const kept = (d.body.data.screening.hits as Body[]).find(h => h.id === hit.id);
  assert(kept.verdict === 'false-positive' && kept.decidedBy === A.ghii, 'the decision stays with its ground');
});

await test('An update changes only the fields it sends: PEP status and owners stay', async () => {
  const u = await call(K(`/customers/${dark}`), B.token, { method: 'PATCH', body: { purpose: 'Payroll and pensions', note: 'Filled from the contract' } });
  assert(u.status === 200 && u.body.data.purpose === 'Payroll and pensions', `update: ${show(u)}`);
  assert(u.body.data.pep === 'no', `pep stays no: ${u.body.data.pep}`);
  assert(Array.isArray(u.body.data.beneficialOwners) && u.body.data.beneficialOwners.length === 1, `owners stay: ${JSON.stringify(u.body.data.beneficialOwners)}`);
});

await test('A PEP waits for senior approval: staff cannot give it, an agent cannot, the officer in person can', async () => {
  const u = await call(K(`/customers/${bob}`), B.token, { method: 'PATCH', body: { pep: 'yes', pepDetail: 'Member of a city council', note: 'Told us at the meeting' } });
  assert(u.status === 200 && u.body.data.risk.level === 'high' && u.body.data.risk.needsSeniorApproval && u.body.data.status === 'blocked', `pep: ${show(u)}`);
  expectRefusal(await call(K(`/customers/${bob}/approve`), B.token, { body: { note: 'ok' } }), 403, 'KYC_NOT_MANAGER');
  expectRefusal(await call(K(`/customers/${bob}/approve`), agentA, { body: { note: 'ok' } }), 403, 'KYC_DECISION_IN_PERSON');
  const a = await call(K(`/customers/${bob}/approve`), A.token, { body: { note: 'Enhanced checks done' } });
  assert(a.status === 200 && a.body.data.status === 'active' && a.body.data.risk.approvedBy === A.ghii, `approved: ${show(a)}`);
  assert(a.body.data.risk.dueDiligence === 'enhanced', 'enhanced due diligence');
});

await test('as_of: the card as it stood after it was opened, with the number of newer versions', async () => {
  const r = await call(K(`/customers/${bob}`), B.token);
  const versions = r.body.data.versions as Body[];
  // The list fetch screened the open card again, as a version of its own, before it was identified.
  assert(versions.map(v => v.change).join(',') === 'opened,screened,identified,updated,approved', `versions: ${JSON.stringify(versions.map(v => v.change))}`);
  const at = versions[0].at;
  const old = await call(K(`/customers/${bob}?as_of=${encodeURIComponent(at)}`), B.token);
  assert(old.status === 200 && old.body.data.card.n === 1 && old.body.data.card.pep === 'no' && old.body.data.newer === versions.length - 1, `as_of: ${show(old)}`);
  const before = await call(K(`/customers/${bob}?as_of=2000-01-01`), B.token);
  assert(before.status === 200 && before.body.data.card === null, 'before the card existed: null');
  expectRefusal(await call(K(`/customers/${bob}?as_of=${encodeURIComponent(at)}`), D.token), 404, 'ORGANISM_NOT_FOUND');
});

console.log('\nMCP');

await test('MCP: the agent opens a card and reads it as of a day through aimeat_kyc_customer; another owner\'s agent is refused', async () => {
  const s = await openSession(BASE, agentA, 'e2e-kyc');
  const opened = await callTool(s, 'aimeat_kyc_customer', { organism: org, action: 'open', fields: { kind: 'person', name: 'Frank Chat', country: 'FI', pep: 'no' } });
  assert(opened.offered && !opened.isError && opened.data?.id, `open over MCP: ${opened.text.slice(0, 300)}`);
  const asOf = await callTool(s, 'aimeat_kyc_customer', { organism: org, action: 'as_of', customer_id: opened.data.id, as_of: new Date(Date.now() + 60_000).toISOString() });
  assert(!asOf.isError && asOf.data?.card?.name === 'Frank Chat', `as_of over MCP: ${asOf.text.slice(0, 300)}`);
  const settings = await callTool(s, 'aimeat_kyc_settings', { organism: org, action: 'update', staff: [] });
  assert(settings.isError && /KYC_DECISION_IN_PERSON/.test(settings.text), `settings change refused to an agent: ${settings.text.slice(0, 200)}`);
  const other = await makeAgent(BASE, D, ['compliance:read', 'compliance:write'], `kycother${stamp}`);
  const os = await openSession(BASE, other.token, 'e2e-kyc-other');
  const refused = await callTool(os, 'aimeat_kyc_customer', { organism: org, action: 'list' });
  assert(refused.isError && /NOT_FOUND/.test(refused.text), `another owner's agent: ${refused.text.slice(0, 200)}`);
  // Marking a suspicion over MCP: the agent learns only that it was received; another owner's agent is refused.
  const marked = await callTool(s, 'aimeat_kyc_suspicion_mark', { organism: org, customer_id: opened.data.id, observation: 'Asked to pay the invoice in cash in three parts.' });
  assert(!marked.isError && marked.data?.received === true && !('observation' in (marked.data ?? {})), `mark over MCP: ${marked.text.slice(0, 200)}`);
  const markRefused = await callTool(os, 'aimeat_kyc_suspicion_mark', { organism: org, observation: 'Something odd happened here.' });
  assert(markRefused.isError && /NOT_FOUND/.test(markRefused.text), `another owner's agent marks: ${markRefused.text.slice(0, 200)}`);
  // Read-back (Rule 2b, 2026-12-14): the officer in person reads the mark the agent made, with its observation, and
  // the refused mark is not on the list.
  const officer = await call(K('/suspicions'), A.token);
  const rows = (officer.body.data ?? []) as Body[];
  const row = rows.find(r => r.customer_id === opened.data.id || r.customerId === opened.data.id);
  assert(officer.status === 200 && !!row && row.status === 'marked', `the officer's list after the MCP mark: ${show(officer)}`);
  const one = await call(K(`/suspicions/${row!.id}`), A.token);
  assert(one.status === 200 && JSON.stringify(one.body.data).includes('cash in three parts'), `the officer reads the observation: ${show(one)}`);
  assert(!JSON.stringify(rows).includes('Something odd happened here.'), 'the refused mark is on the officer\'s list');
});

console.log('\nsuspicions');

let rid = '';
await test('A suspicion: the agent marks it and learns only that it was received; staff and agents cannot read it; the officer can', async () => {
  const m = await call(K('/suspicions'), agentA, { body: { customer_id: bob, observation: 'Cash deposits split just under 10 000 euros, three times this week.' } });
  assert(m.status === 200 && m.body.data.received === true && Object.keys(m.body.data).sort().join(',') === 'id,received', `marked: ${show(m)}`);
  rid = m.body.data.id;
  expectRefusal(await call(K('/suspicions'), B.token), 403, 'KYC_NOT_OFFICER');
  expectRefusal(await call(K(`/suspicions/${rid}`), agentA), 403, 'KYC_OFFICER_IN_PERSON');
  expectRefusal(await call(K('/suspicions'), D.token), 404, 'ORGANISM_NOT_FOUND');
  const l = await call(K('/suspicions'), A.token);
  assert(l.status === 200 && (l.body.data as Body[]).some(r => r.id === rid && r.status === 'marked'), `officer reads: ${show(l)}`);
});

await test('The officer drafts, records the goAML submission; the case then does not change', async () => {
  const d = await call(K(`/suspicions/${rid}`), A.token, { method: 'PATCH', body: { reportType: 'STR', indicators: ['structuring'], narrative: 'Three cash deposits under the threshold.' } });
  assert(d.status === 200 && d.body.data.status === 'draft', `draft: ${show(d)}`);
  // A draft update changes only what it sends: a new narrative keeps the indicators.
  const d2 = await call(K(`/suspicions/${rid}`), A.token, { method: 'PATCH', body: { narrative: 'Three cash deposits under the threshold, in one week.' } });
  assert(d2.status === 200 && (d2.body.data.indicators as string[])?.[0] === 'structuring', `indicators stay: ${JSON.stringify(d2.body.data?.indicators)}`);
  // The contract requires goaml_ref, so the request check answers before the route (VALIDATION_ERROR).
  expectRefusal(await call(K(`/suspicions/${rid}/submit`), A.token, { body: {} }), 400, 'VALIDATION_ERROR');
  const s = await call(K(`/suspicions/${rid}/submit`), A.token, { body: { goaml_ref: 'GOAML-2026-0001' } });
  assert(s.status === 200 && s.body.data.status === 'submitted' && typeof s.body.data.retainUntil === 'string', `submitted: ${show(s)}`);
  expectRefusal(await call(K(`/suspicions/${rid}`), A.token, { method: 'PATCH', body: { narrative: 'x' } }), 409, 'REPORT_CLOSED');
});

console.log('\nrisk assessment and impact assessment');

await test('Risk assessment: the officer reads a draft from the organism\'s own cards, records it in person; an agent and the staff cannot; the DPIA draft fits its schema', async () => {
  const r = await call(K('/risk-assessment'), A.token);
  assert(r.status === 200, `draft: ${show(r)}`);
  const f = r.body.data.facts as Body;
  // The cards so far: Bob (PEP, high, approved), Darkwater (entity, hit decided), Frank (opened over MCP).
  assert(f.pep.customers >= 1 && f.customers.byRisk.high >= 1 && f.customers.open >= 3 && f.customers.byKind.entity >= 1, `facts match the cards: ${JSON.stringify(f).slice(0, 600)}`);
  assert(f.countries.some((c: Body) => c.country === 'FI' && c.customers >= 3), `countries: ${JSON.stringify(f.countries)}`);
  assert(!/suspicion|Cash deposits/i.test(JSON.stringify(f)), 'suspicions are not counted');
  const ids = (r.body.data.sections as Body[]).map(s => s.id).join(',');
  assert(ids === 'customers,countries,products,channels,transactions', `sections: ${ids}`);
  assert((r.body.data.sections as Body[]).every(s => /\?/.test(s.text) && /\d/.test(s.text)), 'each section states numbers and asks');
  assert(r.body.data.due === true && r.body.data.lastRecordedAt === null, `never recorded, so due: ${show(r)}`);
  // The agent reads the draft; it does not record it.
  assert((await call(K('/risk-assessment'), agentA)).status === 200, 'the officer\'s agent reads the draft');
  expectRefusal(await call(K('/risk-assessment/recorded'), agentA, { body: { ref: 'x' } }), 403, 'KYC_DECISION_IN_PERSON');
  expectRefusal(await call(K('/risk-assessment'), B.token), 403, 'KYC_NOT_MANAGER');
  expectRefusal(await call(K('/risk-assessment/recorded'), B.token, { body: {} }), 403, 'KYC_NOT_MANAGER');
  expectRefusal(await call(K('/risk-assessment/recorded'), A.token, { body: { ref: 'x'.repeat(501) } }), 400, 'VALIDATION_ERROR');
  const today = new Date().toISOString().slice(0, 10);
  const rec = await call(K('/risk-assessment/recorded'), A.token, { body: { ref: 'https://docs.example/risk-2026' } });
  assert(rec.status === 200 && rec.body.data.declaration.riskAssessmentAt === today && rec.body.data.declaration.riskAssessmentRef === 'https://docs.example/risk-2026', `recorded: ${show(rec)}`);
  const doc = await call(`/v1/compliance/docs/aml?scope=organism&organism_id=${org}`, A.token);
  const decl = (doc.body.data.items as Body[]).find(i => i.type === 'declaration');
  assert(doc.status === 200 && decl.riskAssessmentAt === today && decl.legalName === 'Kyc Tilit Oy', `declaration read back: ${show(doc)}`);
  const again = await call(K('/risk-assessment'), A.token);
  assert(again.body.data.due === false && again.body.data.lastRecordedAt === today, `no longer due: ${show(again)}`);
  const d = await call(K('/dpia-draft'), A.token);
  assert(d.status === 200 && d.body.data.stored === false && d.body.data.item.id && /dpia-draft\/stored$/.test(d.body.data.store.write.path), `dpia: ${show(d)}`);
  expectRefusal(await call(K('/dpia-draft'), B.token), 403, 'KYC_NOT_MANAGER');
  // The officer stores it in person; storing again replaces the same entry; an agent may not store it.
  const stored = await call(`/v1/kyc/${org}/dpia-draft/stored`, A.token, { body: {} });
  assert(stored.status === 200 && stored.body.data.item.id === d.body.data.item.id, `stored: ${show(stored)}`);
  const twice = await call(`/v1/kyc/${org}/dpia-draft/stored`, A.token, { body: {} });
  assert(twice.status === 200 && twice.body.data.items === stored.body.data.items, `stored again, one entry: ${show(twice)}`);
  const agentStore = await call(`/v1/kyc/${org}/dpia-draft/stored`, agentA, { body: {} });
  assert(agentStore.status === 403 && agentStore.body.error.code === 'KYC_DECISION_IN_PERSON', `agent store: ${show(agentStore)}`);
  const back = await call(`/v1/compliance/docs/dpias?scope=organism&organism_id=${org}`, A.token);
  assert(back.status === 200 && (back.body.data.items as Body[]).some(i => i.id === d.body.data.item.id), `in the records: ${show(back)}`);
  const storedNow = await call(K('/dpia-draft'), A.token);
  assert(storedNow.status === 200 && storedNow.body.data.stored === true, `the draft now says it is stored: ${storedNow.body.data?.stored}`);
  // Over MCP, the same reads.
  const s = await openSession(BASE, agentA, 'e2e-kyc-assessment');
  const m = await callTool(s, 'aimeat_kyc_settings', { organism: org, action: 'risk_assessment' });
  assert(!m.isError && m.data?.facts?.customers?.open === f.customers.open, `risk_assessment over MCP: ${m.text.slice(0, 300)}`);
  const md = await callTool(s, 'aimeat_kyc_settings', { organism: org, action: 'dpia_draft' });
  assert(!md.isError && md.data?.item?.id === d.body.data.item.id, `dpia_draft over MCP: ${md.text.slice(0, 300)}`);
});

console.log('\nretention');

await test('Ending: the card stops changing and is held five years; memory delete and organism delete are refused', async () => {
  const e = await call(K(`/customers/${bob}/end`), B.token, { body: { note: 'Contract ended', ended_at: '2026-11-01' } });
  assert(e.status === 200 && e.body.data.status === 'ended' && e.body.data.retainUntil === '2031-11-01', `ended: ${show(e)}`);
  expectRefusal(await call(K(`/customers/${bob}`), B.token, { method: 'PATCH', body: { purpose: 'x' } }), 409, 'CUSTOMER_ENDED');
  expectRefusal(await call(`/v1/memory/kyc.org.${org}.c.${bob}.head`, A.token, { method: 'DELETE' }), 403, 'KYC_RETAINED');
  // The operator's own delete door reaches the node's records; the law's hold stops it there too.
  const nodeId = String(e.body.node ?? '');
  const opDel = await call(`/v1/admin/memory/${encodeURIComponent(`system@${nodeId}`)}/kyc.org.${org}.c.${bob}.head`, OP.token, { method: 'DELETE' });
  expectRefusal(opDel, 403, 'KYC_RETAINED');
  assert((await call(K(`/customers/${bob}`), B.token)).status === 200, 'the card is still there');
  expectRefusal(await call(`/v1/organisms/${org}`, A.token, { method: 'DELETE' }), 409, 'KYC_RECORDS_RETAINED');
  const h = await call(K(`/customers/${bob}/hold`), A.token, { body: { until: '2050-01-01', basis: 'Police request' } });
  expectRefusal(h, 400, 'INVALID_HOLD');
  const ok = await call(K(`/customers/${bob}/hold`), A.token, { body: { until: '2033-01-01', basis: 'Request of the Financial Intelligence Unit' } });
  assert(ok.status === 200 && ok.body.data.retainUntil === '2033-01-01' && ok.body.data.change === 'hold-extended', `hold: ${show(ok)}`);
});

console.log('\nidentify link and the person\'s own view');

await test('The identify link: staff create it; the customer must be in person and verified; an entity has none', async () => {
  expectRefusal(await call(K(`/customers/${dark}/link`), B.token, { body: {} }), 409, 'NOT_A_PERSON');
  const p = await call(K('/customers'), B.token, { body: { kind: 'person', name: 'Dave Customer', country: 'FI', pep: 'no' } });
  const l = await call(K(`/customers/${p.body.data.id}/link`), B.token, { body: {} });
  assert(l.status === 200 && /^\/v1\/profile\?tab=identify&token=/.test(l.body.data.path), `link: ${show(l)}`);
  const token = l.body.data.token as string;
  expectRefusal(await call(`/v1/kyc/links/${token}`, agentA), 403, 'IN_PERSON_ONLY');
  const v = await call(`/v1/kyc/links/${token}`, D.token);
  assert(v.status === 200 && v.body.data.verification === null && v.body.data.verifyPath && v.body.data.organism.id === org, `view: ${show(v)}`);
  expectRefusal(await call(`/v1/kyc/links/${token}`, D.token, { body: {} }), 409, 'NOT_VERIFIED');
  expectRefusal(await call('/v1/kyc/links/not-a-real-token-at-all-xx', D.token), 404, 'LINK_NOT_FOUND');
  const me = await call('/v1/kyc/me', D.token);
  assert(me.status === 200 && Array.isArray(me.body.data.verifications) && Array.isArray(me.body.data.disclosures), `me: ${show(me)}`);
});

console.log('\nevery door');

await test('Every door refuses a second principal: an outside owner on the organism\'s doors, an agent without the words on the person\'s own', async () => {
  const iso = new Date().toISOString();
  // An outside owner (D) on every door of the organism, each with a body the door accepts, so the refusal is the role's.
  const doors: Array<[string, string, unknown]> = [
    ['GET', `/v1/kyc/${org}/settings`, undefined],
    ['PUT', `/v1/kyc/${org}/settings`, { staff: [] }],
    ['GET', `/v1/kyc/${org}/customers`, undefined],
    ['POST', `/v1/kyc/${org}/customers`, { kind: 'person', name: 'Mallory' }],
    ['GET', `/v1/kyc/${org}/customers/${bob}`, undefined],
    ['PATCH', `/v1/kyc/${org}/customers/${dark}`, { purpose: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/identity`, { level: 'low', method: 'document', verifiedAt: iso }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/identity/confirm`, { note: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/screen`, {}],
    ['POST', `/v1/kyc/${org}/customers/${dark}/hits`, { source: 'eu-fsf', hit_id: '1', verdict: 'false-positive', note: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/approve`, { note: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/review`, { note: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/end`, {}],
    ['POST', `/v1/kyc/${org}/customers/${bob}/hold`, { until: '2030-01-01', basis: 'x' }],
    ['POST', `/v1/kyc/${org}/customers/${dark}/link`, {}],
    ['POST', `/v1/kyc/${org}/suspicions`, { observation: 'Something odd happened here.' }],
    ['GET', `/v1/kyc/${org}/suspicions`, undefined],
    ['GET', `/v1/kyc/${org}/suspicions/${rid}`, undefined],
    ['PATCH', `/v1/kyc/${org}/suspicions/${rid}`, { narrative: 'x' }],
    ['POST', `/v1/kyc/${org}/suspicions/${rid}/submit`, { goaml_ref: 'x' }],
    ['POST', `/v1/kyc/${org}/suspicions/${rid}/close`, { decision: 'x' }],
    ['POST', `/v1/kyc/${org}/suspicions/${rid}/assist`, {}],
    ['GET', `/v1/kyc/${org}/risk-assessment`, undefined],
    ['POST', `/v1/kyc/${org}/risk-assessment/recorded`, { ref: 'x' }],
    ['GET', `/v1/kyc/${org}/dpia-draft`, undefined],
    ['POST', `/v1/kyc/${org}/dpia-draft/stored`, {}],
  ];
  for (const [method, path, body] of doors) {
    const r = await call(path, D.token, { method, body });
    assert(r.status === 404 && r.body.error?.code === 'ORGANISM_NOT_FOUND', `${method} ${path} for an outside owner: ${show(r)}`);
  }
  // The person's own doors: an agent of D that holds no compliance word.
  const bare = await makeAgent(BASE, D, ['memory:read'], `kycbare${stamp}`);
  for (const [method, path] of [['GET', '/v1/kyc/me'], ['GET', '/v1/kyc/organisms'], ['GET', '/v1/kyc/links/not-a-real-token-at-all-xx'], ['POST', '/v1/kyc/links/not-a-real-token-at-all-xx']] as const) {
    const r = await call(path, bare.token, { method, body: method === 'POST' ? {} : undefined });
    assert(r.status === 403, `${method} ${path} for an agent without the word: ${show(r)}`);
  }
  // The operator's doors: an owner who is not the operator.
  for (const [method, path] of [['GET', '/v1/admin/kyc'], ['POST', '/v1/admin/kyc/lists/refresh']] as const) {
    const r = await call(path, A.token, { method, body: method === 'POST' ? {} : undefined });
    assert(r.status === 403, `${method} ${path} for a non-operator: ${show(r)}`);
  }
});

console.log('\noperator');

await test('The operator counts and never names; a non-operator is refused', async () => {
  expectRefusal(await call('/v1/admin/kyc', A.token), 403, 'ACCESS_DENIED');
  const v = await call('/v1/admin/kyc', OP.token);
  assert(v.status === 200 && v.body.data.mode === 'owners', `view: ${show(v)}`);
  const mine = (v.body.data.organisms as Body[]).find(o => o.id === org);
  assert(mine && mine.cards >= 3 && mine.officers === 1, `counts: ${JSON.stringify(mine)}`);
  const text = JSON.stringify(v.body.data);
  assert(!/Bob Example|Darkwater|Dave Customer|GOAML|Cash deposits/.test(text), 'no customer, no suspicion');
  assert(v.body.data.lists.length === 2, 'both lists');
});

console.log('\nwhat a screening says (security review portion 44)');

await test('A listed name is found with a name part missing, over MCP; a name no list can be compared with is not clear and says why', async () => {
  const s = await openSession(BASE, agentA, 'e2e-kyc-names');
  // The UN fixture lists "Petar Stefan Dragić".
  const petar = await callTool(s, 'aimeat_kyc_customer', { organism: org, action: 'open', fields: { kind: 'person', name: 'Petar Dragic', country: 'FI', pep: 'no' } });
  const hit = ((petar.data?.screening?.hits ?? []) as Body[]).find(h => h.source === 'un');
  assert(!petar.isError && petar.data?.screening?.status === 'possible' && !!hit && typeof hit.person === 'string', `middle name missing: ${petar.text.slice(0, 500)}`);
  const other = await callTool(s, 'aimeat_kyc_customer', { organism: org, action: 'open', fields: { kind: 'person', name: 'بلال نموذج', country: 'FI', pep: 'no' } });
  assert(!other.isError && other.data?.screening?.status === 'not-screened', `not clear: ${other.text.slice(0, 500)}`);
  assert((other.data.screening.gaps as Body[]).some(g => g.kind === 'name-not-comparable' && /alias/i.test(g.text)), `says what to do: ${JSON.stringify(other.data.screening.gaps)}`);
  // The Latin spelling as an alias makes it comparable, and the read says so.
  const fixed = await callTool(s, 'aimeat_kyc_customer', { organism: org, action: 'update', customer_id: other.data.id, fields: { aliases: ['Bilal Example'] } });
  const back = await call(K(`/customers/${other.data.id}`), B.token);
  assert(!fixed.isError && back.body.data.card.screening.status === 'clear' && !(back.body.data.card.screening.gaps ?? []).length, `clear with the alias: ${show(back)}`);
});

await test('A sanctions list that comes back empty does not replace the stored one: the operator is told, and hits stay', async () => {
  unServed = '<?xml version="1.0" encoding="UTF-8"?><CONSOLIDATED_LIST><INDIVIDUALS></INDIVIDUALS><ENTITIES></ENTITIES></CONSOLIDATED_LIST>';
  const f = await call('/v1/admin/kyc/lists/refresh', OP.token, { body: {} });
  const un = (f.body.data?.lists as Body[] | undefined)?.find(l => l.source === 'un');
  assert(f.status === 200 && un?.changed === false && un?.code === 'empty' && un.previousEntries > 0, `refused as empty: ${show(f)}`);
  const v = await call('/v1/admin/kyc', OP.token);
  const stored = (v.body.data.lists as Body[]).find(l => l.source === 'un');
  assert(stored?.entries === un!.previousEntries && v.body.data.gaps.length === 0, `the stored list stays: ${JSON.stringify(v.body.data.lists)}`);
  const again = await call(K('/customers'), B.token, { body: { kind: 'person', name: 'Petar Dragic', country: 'FI', pep: 'no' } });
  assert(again.status === 200 && again.body.data.screening.status === 'possible', `still found: ${show(again)}`);
  unServed = UN;
});

await test('An identity the firm states stays a statement: no account is taken from the caller, and there is no name difference to decide', async () => {
  const p = await call(K('/customers'), B.token, { body: { kind: 'person', name: 'Erin Example', country: 'FI', pep: 'no' } });
  const id = p.body.data.id as string;
  const identity = { level: 'high', method: 'ftn', verifiedAt: new Date().toISOString() };
  expectRefusal(await call(K(`/customers/${id}/identity`), agentA, { body: { ...identity, ghii: D.ghii } }), 400, 'INVALID_INPUT');
  assert((await call(K(`/customers/${id}`), B.token)).body.data.card.identity === null, 'nothing recorded');
  assert((await call(K(`/customers/${id}/identity`), agentA, { body: identity })).status === 200, 'stated');
  const card = (await call(K(`/customers/${id}`), B.token)).body.data.card as Body;
  assert(card.identity.source === 'stated' && !card.identity.ghii && typeof card.identity.statedBy === 'string', `kept as stated: ${JSON.stringify(card.identity)}`);
  expectRefusal(await call(K(`/customers/${id}/identity/confirm`), agentA, { body: { note: 'x' } }), 403, 'KYC_DECISION_IN_PERSON');
  expectRefusal(await call(K(`/customers/${id}/identity/confirm`), B.token, { body: { note: 'The same person' } }), 409, 'NO_NAME_DIFFERENCE');
});

await test('The refusal to delete the organism says until when, and nothing about how many cards or suspicions there are', async () => {
  const r = await call(`/v1/organisms/${org}`, A.token, { method: 'DELETE' });
  expectRefusal(r, 409, 'KYC_RECORDS_RETAINED');
  assert(Object.keys(r.body.error.details).sort().join(',') === 'archive,until', `details: ${JSON.stringify(r.body.error.details)}`);
  assert(!/suspicion/i.test(JSON.stringify(r.body.error)), `no word of a suspicion: ${JSON.stringify(r.body.error)}`);
});

/** The kyc.officer notices of one person. */
const officerNotices = async (token: string): Promise<Body[]> => {
  const r = await call('/v1/notifications?limit=200', token);
  assert(r.status === 200, `notifications: ${show(r)}`);
  return (r.body.data.notifications as Body[]).filter(n => n.type === 'kyc.officer');
};

await test('An administrator names themselves compliance officer: the officer in force is told who did it, and the settings show it', async () => {
  const adm = await call(`/v1/organisms/${org}/admins`, A.token, { body: { target_ghii: C.name } });
  assert(adm.status === 200, `C is an administrator: ${show(adm)}`);
  expectRefusal(await call(K('/settings'), B.token, { method: 'PUT', body: { officers: [A.ghii, B.ghii] } }), 403, 'KYC_NOT_MANAGER');
  const w = await call(K('/settings'), C.token, { method: 'PUT', body: { officers: [A.ghii, C.ghii] } });
  assert(w.status === 200, `C names themselves: ${show(w)}`);
  const told = await officerNotices(A.token);
  assert(told.length === 1 && told[0]!.i18n?.key === 'kyc_officer_self_named' && JSON.stringify(told[0]).includes(C.name), `A is told: ${JSON.stringify(told)}`);
  assert(!/suspic|report/i.test(JSON.stringify([told[0]!.title, told[0]!.body])), `no word of a suspicion: ${JSON.stringify(told[0])}`);
  assert((await officerNotices(B.token)).length === 0 && (await officerNotices(C.token)).length === 0, 'the staff and the one who did it get no notice');
  // A named themselves too, in the Settings test: there was no officer to tell then, and the log has it all the same.
  const both = JSON.stringify([A.ghii, C.ghii]);
  const seen = await call(K('/settings'), A.token);
  const log = (seen.body.data?.settings?.selfNamed ?? []) as Body[];
  assert(JSON.stringify(log.map(l => l.ghii)) === both && log.every(l => Number.isFinite(Date.parse(l.at))), `the settings show it: ${JSON.stringify(log)}`);
  const s = await openSession(BASE, agentA, 'e2e-kyc-settings');
  const over = await callTool(s, 'aimeat_kyc_settings', { organism: org, action: 'read' });
  assert(!over.isError && JSON.stringify((over.data?.settings?.selfNamed ?? []).map((l: Body) => l.ghii)) === both, `the settings over MCP show it: ${over.text.slice(0, 400)}`);
});

await test('A suspicion while no officer is in force is not saved until the marker has been told so: REST, MCP and the CLI', async () => {
  assert((await call(K('/settings'), A.token, { method: 'PUT', body: { officers: [] } })).status === 200, 'no officer');
  const mcp = await openSession(BASE, agentA, 'e2e-kyc-mark');
  const cli = (input: Body) => kycCliTools.find(t => t.name === 'aimeat_kyc_suspicion_mark')!.handler({ client: new AimeatClient(BASE, agentA), config: {} as never, agentPath: 'e2e' } as never, input as never) as Promise<Body>;
  const cliText = (input: Body) => cli(input).then(r => JSON.stringify(r), (e: Error & { code?: string }) => `${e.code ?? ''} ${e.message} ${JSON.stringify(e)}`);
  const seen = (how: string) => `Nobody in charge yet, seen over ${how}.`;

  const first = await call(K('/suspicions'), B.token, { body: { observation: seen('REST, first') } });
  expectRefusal(first, 409, 'KYC_NO_OFFICER');
  assert(/nothing was saved/i.test(JSON.stringify(first.body)), `it says that nothing was saved: ${show(first)}`);
  const m1 = await callTool(mcp, 'aimeat_kyc_suspicion_mark', { organism: org, observation: seen('MCP, first') });
  assert(m1.isError && /KYC_NO_OFFICER/.test(m1.text), `MCP is told: ${m1.text.slice(0, 300)}`);
  const c1 = await cliText({ organism: org, observation: seen('CLI, first') });
  assert(/KYC_NO_OFFICER/.test(c1), `the CLI is told: ${c1.slice(0, 300)}`);

  const r2 = await call(K('/suspicions'), B.token, { body: { observation: seen('REST, again'), without_officer: true } });
  assert(r2.status === 200 && Object.keys(r2.body.data).sort().join(',') === 'id,received', `saved over REST: ${show(r2)}`);
  const m2 = await callTool(mcp, 'aimeat_kyc_suspicion_mark', { organism: org, observation: seen('MCP, again'), without_officer: true });
  assert(!m2.isError && m2.data?.received === true, `saved over MCP: ${m2.text.slice(0, 300)}`);
  const c2 = await cliText({ organism: org, observation: seen('CLI, again'), without_officer: true });
  assert(/"received":true/.test(c2), `saved over the CLI: ${c2.slice(0, 300)}`);

  // The officer who is named later reads the three, and none of the first calls.
  assert((await call(K('/settings'), A.token, { method: 'PUT', body: { officers: [A.ghii] } })).status === 200, 'A is the officer again');
  const list = JSON.stringify((await call(K('/suspicions'), A.token)).body.data);
  for (const how of ['REST', 'MCP', 'CLI']) {
    assert(list.includes(seen(`${how}, again`)), `the officer reads the mark over ${how}`);
    assert(!list.includes(seen(`${how}, first`)), `the refused call over ${how} left nothing`);
  }
  assert((await call(K('/suspicions'), B.token, { body: { observation: 'With an officer in force one call is enough.' } })).status === 200, 'one call saves it when there is an officer');
});

await test('Mode none again: the door closes, and the records stay', async () => {
  assert((await setConfig('compliance.aml_mode', 'none')).status === 200, 'mode none');
  // The compliance officer in person still reads the old cards and ends them; everything else is refused, and
  // nobody else is told that cards exist (Jouni, 2026-12-24).
  const old = await call(K('/customers'), A.token);
  assert(old.status === 200 && (old.body.data as Body[]).some(h => h.id === dark && h.status !== 'ended'), `the officer reads the list: ${show(old)}`);
  const one = await call(K(`/customers/${dark}`), A.token);
  assert(one.status === 200 && one.body.data.card.name === 'Darkwater Shipping Oy', `the officer reads a card: ${show(one)}`);
  expectRefusal(await call(K('/customers'), A.token, { body: { kind: 'person', name: 'Gina Example', country: 'FI', pep: 'no' } }), 403, 'KYC_NOT_ENABLED');
  expectRefusal(await call(K(`/customers/${dark}/screen`), A.token, { body: {} }), 403, 'KYC_NOT_ENABLED');
  expectRefusal(await call(K(`/customers/${dark}/link`), A.token, { body: {} }), 403, 'KYC_NOT_ENABLED');
  expectRefusal(await call(K(`/customers/${dark}`), A.token, { method: 'PATCH', body: { purpose: 'Other' } }), 403, 'KYC_NOT_ENABLED');
  const answers = new Set<string>();
  expectRefusal(await call(K('/customers'), D.token), 404, 'ORGANISM_NOT_FOUND');
  for (const token of [B.token, C.token, agentA]) {
    for (const r of [await call(K('/customers'), token), await call(K(`/customers/${dark}`), token), await call(K(`/customers/${dark}/end`), token, { body: { note: 'x' } })]) {
      expectRefusal(r, 403, 'KYC_NOT_ENABLED');
      answers.add(r.body.error.message);
    }
  }
  assert(answers.size === 1 && !/card/i.test([...answers][0]!), `one answer that names no card: ${JSON.stringify([...answers])}`);
  const ended = await call(K(`/customers/${dark}/end`), A.token, { body: { note: 'The service stopped' } });
  assert(ended.status === 200, `the officer ends an old card: ${show(ended)}`);
  const after = (await call(K(`/customers/${dark}`), A.token)).body.data.card as Body;
  assert(after.status === 'ended' && after.purpose === 'Payroll and pensions' && typeof after.retainUntil === 'string', `read back as ended: ${JSON.stringify(after).slice(0, 400)}`);
  assert((await setConfig('compliance.aml_mode', 'owners')).status === 200, 'mode owners');
  const l = await call(K('/customers'), A.token);
  assert(l.status === 200 && (l.body.data as Body[]).length >= 3, 'the records stayed');
  await setConfig('compliance.aml_mode', 'report');
  await setConfig('compliance.kyc_sanctions_sources', '');
});

await test('Mode none: the officer in person decides the open suspicions and records a longer hold, and nobody else learns of them', async () => {
  assert((await setConfig('compliance.aml_mode', 'owners')).status === 200, 'mode owners');
  // A second organism of A holds one suspicion and no card at all.
  const o2 = await call('/v1/organisms', A.token, { body: { name: `Kyc Second ${stamp}`, type: 'cooperative', join_policy: 'approval_required', visibility: 'private' } });
  const second = o2.body.data?.organism?.id as string;
  assert(!!second, `second organism: ${show(o2)}`);
  const S = (p: string) => `/v1/kyc/${second}${p}`;
  const member = await call(`/v1/organisms/${second}/members`, A.token, { body: { ghii: B.name, role: 'member' } });
  assert(member.status === 201, `B is a member there: ${show(member)}`);
  const d = await call(`/v1/compliance/docs/aml?scope=organism&organism_id=${second}`, A.token, { method: 'PUT', body: { items: [{ id: 'decl', type: 'declaration', legalName: 'Kyc Toinen Oy', businessId: '7654321-0', sector: 'accounting', complianceOfficer: A.name, scope: 'Bookkeeping' }] } });
  assert(d.status === 200, `declaration: ${show(d)}`);
  assert((await call(S('/settings'), A.token, { method: 'PUT', body: { officers: [A.ghii], staff: [B.ghii] } })).status === 200, 'the second organism names its people');
  const noCard = await call(S('/suspicions'), B.token, { body: { observation: 'A caller asked how much cash needs no papers.' } });
  assert(noCard.status === 200, `marked with no card: ${show(noCard)}`);

  assert((await setConfig('compliance.aml_mode', 'none')).status === 200, 'mode none');
  const bells = async (token: string) => JSON.stringify((await call('/v1/notifications?limit=200', token)).body.data.notifications.map((n: Body) => n.id));
  const before = await Promise.all([bells(B.token), bells(C.token), bells(D.token)]);

  // The officer reads the list and one case, reports one and closes another.
  const l = await call(K('/suspicions'), A.token);
  const waiting = (l.body.data as Body[] ?? []).filter(r => r.status === 'marked');
  assert(l.status === 200 && waiting.length >= 2, `the officer reads the open cases: ${show(l)}`);
  const [one, two] = waiting as [Body, Body];
  assert((await call(K(`/suspicions/${one.id}`), A.token)).body.data?.observation === one.observation, 'the officer reads one case');
  assert((await call(K(`/suspicions/${one.id}/submit`), A.token, { body: { goaml_ref: 'GOAML-2026-0002' } })).status === 200, 'recorded as sent');
  assert((await call(K(`/suspicions/${two.id}/close`), A.token, { body: { decision: 'Explained by the season.' } })).status === 200, 'closed with its ground');
  const read = async (id: string) => (await call(K(`/suspicions/${id}`), A.token)).body.data as Body;
  const sent = await read(one.id), closed = await read(two.id);
  assert(sent.status === 'submitted' && sent.goamlRef === 'GOAML-2026-0002' && sent.updatedBy === A.ghii && !!sent.retainUntil, `read back as sent: ${JSON.stringify(sent)}`);
  assert(closed.status === 'not-reported' && closed.decision === 'Explained by the season.', `read back as not reported: ${JSON.stringify(closed)}`);

  // Nothing new is marked or drafted, by the officer either.
  const count = (l.body.data as Body[]).length;
  expectRefusal(await call(K('/suspicions'), A.token, { body: { observation: 'Marked after the server stopped.' } }), 403, 'KYC_NOT_ENABLED');
  expectRefusal(await call(K(`/suspicions/${two.id}`), A.token, { method: 'PATCH', body: { narrative: 'x' } }), 403, 'KYC_NOT_ENABLED');
  expectRefusal(await call(K(`/suspicions/${two.id}/assist`), A.token, { body: {} }), 403, 'KYC_NOT_ENABLED');
  assert(((await call(K('/suspicions'), A.token)).body.data as Body[]).length === count, 'no case was added');

  // The organism with no card: its officer gets in, and decides.
  const s2 = await call(S('/suspicions'), A.token);
  assert(s2.status === 200 && s2.body.data.length === 1 && s2.body.data[0].status === 'marked', `reached with no card: ${show(s2)}`);
  const page = await call('/v1/kyc/organisms', A.token);
  assert((page.body.data.organisms as Body[]).find(o => o.id === second)?.oldRecordsOnly === true, `the page opens for the officer: ${show(page)}`);
  assert((await call(S(`/suspicions/${noCard.body.data.id}/close`), A.token, { body: { decision: 'A general question.' } })).status === 200, 'closed there too');

  // A longer hold on an ended card, within the limits of the normal mode.
  const year = new Date().getUTCFullYear();
  expectRefusal(await call(K(`/customers/${dark}/hold`), A.token, { body: { until: `${year + 11}-12-31`, basis: 'Police request' } }), 400, 'INVALID_HOLD');
  const until = `${year + 8}-01-01`;
  const held = await call(K(`/customers/${dark}/hold`), A.token, { body: { until, basis: 'Request of the Financial Intelligence Unit' } });
  assert(held.status === 200, `held: ${show(held)}`);
  const card = (await call(K(`/customers/${dark}`), A.token)).body.data.card as Body;
  assert(card.retainUntil === until && card.holdBasis === 'Request of the Financial Intelligence Unit', `read back: ${JSON.stringify(card).slice(0, 400)}`);

  // Everybody else of the organism: one refusal, the one of an organism that has nothing, for a case that
  // exists and one that does not. An outsider gets the answer of an organism that does not exist, and C,
  // who is no member of the second one, gets that there.
  const plain = await call(K('/settings'), C.token);
  expectRefusal(plain, 403, 'KYC_NOT_ENABLED');
  assert(!/suspic|card/i.test(plain.body.error.message), `it names neither: ${plain.body.error.message}`);
  for (const [who, token] of [['B', B.token], ['C', C.token], ['agentA', agentA], ['D', D.token]] as const) {
    for (const at of [K, S]) {
      for (const [path, body] of [['/suspicions', undefined], [`/suspicions/${one.id}`, undefined], ['/suspicions/r-none', undefined],
        [`/suspicions/${one.id}/submit`, { goaml_ref: 'X' }], [`/suspicions/${one.id}/close`, { decision: 'x' }], [`/customers/${dark}/hold`, { until, basis: 'x' }]] as const) {
        const r = await call(at(path), token, { body });
        if (who === 'D' || (who === 'C' && at === S)) { expectRefusal(r, 404, 'ORGANISM_NOT_FOUND'); continue; }
        expectRefusal(r, 403, 'KYC_NOT_ENABLED');
        assert(r.body.error.message === plain.body.error.message, `${who} on ${path}: ${r.body.error.message}`);
      }
    }
    const orgs = (await call('/v1/kyc/organisms', token)).body.data?.organisms as Body[] | undefined;
    assert(!(orgs ?? []).some(o => 'oldRecordsOnly' in o), `${who}'s organism list says nothing: ${JSON.stringify(orgs)}`);
  }
  assert(sameJson(await Promise.all([bells(B.token), bells(C.token), bells(D.token)]), before), 'nobody else got a notice');
  const operator = JSON.stringify((await call('/v1/admin/kyc', OP.token)).body);
  assert(!/suspicion|r-[0-9a-f]{8}/i.test(operator), 'the operator\'s view names no suspicion');
  await setConfig('compliance.aml_mode', 'report');
});

far.close();
finish();
