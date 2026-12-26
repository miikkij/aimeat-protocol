/**
 * @file test/e2e-compliance-assessments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the three assessments beside the impact assessment
 *   (services/compliance/internal/assessment-schemas.ts, assessment-gaps.ts), over REST and the node MCP:
 *     - an organism's register that sends data to the US on standard contractual clauses names the
 *       missing transfer impact assessment (TIA) as a gap; the TIA its creator writes closes it; one
 *       that names neither register nor processor is refused (400); a member and a stranger write none;
 *     - a register typed anonymised names the missing anonymisation assessment; the creator's agent
 *       previews and writes it over MCP; a conclusion that people can still be identified is a gap;
 *     - a high-risk AI use in the operator's register names the missing fundamental rights answer in
 *       the node report; a DPIA entry that answers it (EU AI Act art. 27) closes it, and an answer
 *       that it applies asks for the assessment;
 *     - the node report's `processing` counts the TIAs, the anonymisation assessments and the FRIAs.
 *   The first account registered is the operator.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-compliance-assessments
 * @version-history
 *   v1.0.0 — 2026-12-10 — Initial (wish-compliance-transfer-impact-assessment-tia-for-transfers-outs,
 *     wish-compliance-anonymisation-assessment-for-anonymised-registers,
 *     wish-compliance-fundamental-rights-impact-assessment-fria-as-part).
 */
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpSession } from './helpers/mcp-session.js';
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';

const stamp = Date.now();

// Runtime assertions below check the HTTP contract at this untyped JSON boundary.
type Body = Record<string, any>;
const call = (method: 'GET' | 'PUT' | 'PATCH' | 'POST', path: string, token?: string, body?: unknown): Promise<{ status: number; body: Body }> =>
    json<Body>(path, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(90_000),
    });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
const kindsOf = (b: Body): string[] => ((b?.data?.gaps ?? []) as Body[]).map(g => g.kind as string);
const now = () => new Date().toISOString();

console.log('\n=== Transfer impact, anonymisation and fundamental rights assessments ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner;
let orgId = '';
let aliceMcp!: McpSession;
const ORG = () => ({ scope: 'organism', organism_id: orgId });

const REGISTERS = () => ({ items: [
    { id: 'customers', title: 'Customers', type: 'personal', legalBasis: ['contract'], retentionMonths: 24, reviewedAt: now(),
      transfers: [{ country: 'US', basis: 'scc' }, { country: 'JP', basis: 'adequacy' }] },
    { id: 'stats', title: 'Visit statistics', type: 'anonymised', reviewedAt: now() },
] });
const TIA = { id: 'tia-us', registerId: 'customers', country: 'US', basis: 'scc', recipient: 'A model host',
    laws: 'Public authority access under the destination law, with its redress.', conclusion: 'adequate-with-measures',
    measures: { technical: 'Encryption at rest with keys held in the EU.' }, answerSources: { conclusion: 'human' } };

await test('Setup: the operator, alice with an organism bob joins, carol outside, and alice\'s agent with the compliance words', async () => {
    op = await registerOwner(BASE, `asop${stamp}`);
    alice = await registerOwner(BASE, `asalice${stamp}`);
    bob = await registerOwner(BASE, `asbob${stamp}`);
    carol = await registerOwner(BASE, `ascarol${stamp}`);
    const o = await call('POST', '/v1/organisms', alice.token, { name: `Assessments ${stamp}`, type: 'project', join_policy: 'open' });
    assert(o.status === 201, `organism: ${o.status} ${JSON.stringify(o.body?.error)}`);
    orgId = o.body.data.organism.id;
    const j = await call('POST', `/v1/organisms/${orgId}/join`, bob.token, {});
    assert(j.status === 201, `bob joins: ${j.status} ${JSON.stringify(j.body?.error)}`);
    const agent = await makeAgent(BASE, alice, ['compliance:read', 'compliance:write'], `asa${stamp % 100000}`);
    aliceMcp = await openSession(BASE, agent.token, 'compliance assessments');
    const w = await call('PUT', `/v1/compliance/docs/registers?${q(ORG())}`, alice.token, REGISTERS());
    assert(w.status === 200, `registers: ${w.status} ${JSON.stringify(w.body?.error)}`);
});

await test('TIA: a transfer on SCC with no assessment is a gap; adequacy is not', async () => {
    const g = await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token);
    assert(g.status === 200, `gaps: ${g.status}`);
    const tia = (g.body.data.gaps as Body[]).filter(x => x.kind === 'tia-missing');
    assert(tia.length === 1 && tia[0].evidence.country === 'US' && tia[0].evidence.register === 'customers', `tia-missing: ${JSON.stringify(tia)}`);
});

await test('TIA: one that names neither register nor processor is refused, and nothing is stored', async () => {
    const bad = await call('PUT', `/v1/compliance/docs/tias?${q(ORG())}`, alice.token, { items: [{ ...TIA, registerId: undefined }] });
    expectRefusal(bad, 400, 'VALIDATION_ERROR');
    const basis = await call('PUT', `/v1/compliance/docs/tias?${q(ORG())}`, alice.token, { items: [{ ...TIA, basis: 'adequacy' }] });
    expectRefusal(basis, 400, 'VALIDATION_ERROR');
    const read = await call('GET', `/v1/compliance/docs/tias?${q(ORG())}`, alice.token);
    assert(read.status === 200 && read.body.data.items.length === 0, `POSITIVE CONTROL, nothing stored: ${JSON.stringify(read.body?.data)}`);
});

await test('TIA: a member and a stranger write none; the creator\'s closes the gap and opens its own until marked done', async () => {
    const member = await call('PUT', `/v1/compliance/docs/tias?${q(ORG())}`, bob.token, { items: [TIA] });
    expectRefusal(member, 403, 'NOT_ALLOWED');
    const stranger = await call('PUT', `/v1/compliance/docs/tias?${q(ORG())}`, carol.token, { items: [TIA] });
    expectRefusal(stranger, 404, 'NOT_FOUND');
    const w = await call('PUT', `/v1/compliance/docs/tias?${q(ORG())}`, alice.token, { items: [TIA] });
    assert(w.status === 200, `write: ${w.status} ${JSON.stringify(w.body?.error)}`);
    const g1 = kindsOf((await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token)).body);
    assert(!g1.includes('tia-missing') && g1.includes('tia-incomplete'), `after the write: ${g1}`);
    const done = await call('PATCH', `/v1/compliance/docs/tias/tia-us?${q(ORG())}`, alice.token, { set: { completedAt: 'now' } });
    assert(done.status === 200, `mark done: ${done.status} ${JSON.stringify(done.body?.error)}`);
    const g2 = kindsOf((await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token)).body);
    assert(!g2.some(k => k.startsWith('tia-')), `no TIA gap left: ${g2}`);
    const read = await call('GET', `/v1/compliance/docs/tias?${q(ORG())}`, bob.token);
    assert(read.status === 200 && read.body.data.items[0].completedAt, `a member reads it: ${read.status}`);
});

await test('ANONYMISATION: a register typed anonymised names the gap; the agent previews and writes the assessment over MCP', async () => {
    const g0 = kindsOf((await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token)).body);
    assert(g0.includes('anonymisation-missing'), `before: ${g0}`);
    const item = { id: 'an-stats', registerId: 'stats', method: 'Daily counts per page, cells under 10 suppressed.',
        singlingOut: { level: 'low' }, linkability: { level: 'low' }, inference: { level: 'medium', reason: 'Small pages.' },
        conclusion: 'anonymous', completedAt: now() };
    const dry = await callTool(aliceMcp, 'aimeat_compliance_register_write', { part: 'anonymisations', scope: 'organism', organism_id: orgId, value: { items: [item] }, dry_run: true });
    assert(!dry.isError && dry.data?.stored === false, `dry run: ${dry.text.slice(0, 300)}`);
    const w = await callTool(aliceMcp, 'aimeat_compliance_register_write', { part: 'anonymisations', scope: 'organism', organism_id: orgId, value: { items: [item] } });
    assert(!w.isError, `write: ${w.text.slice(0, 300)}`);
    const r = await callTool(aliceMcp, 'aimeat_compliance_register_read', { part: 'anonymisations', scope: 'organism', organism_id: orgId });
    assert(!r.isError && r.data?.items?.[0]?.id === 'an-stats', `read: ${r.text.slice(0, 300)}`);
    const g1 = kindsOf((await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token)).body);
    assert(!g1.some(k => k.startsWith('anonymisation-')), `after: ${g1}`);
    // A person who finds the data identifies people: the register that still says anonymised is the gap.
    const p = await call('PATCH', `/v1/compliance/docs/anonymisations/an-stats?${q(ORG())}`, alice.token, { set: { conclusion: 'not-anonymous' } });
    assert(p.status === 200, `patch: ${p.status} ${JSON.stringify(p.body?.error)}`);
    const g2 = kindsOf((await call('GET', `/v1/compliance/gaps?${q(ORG())}`, alice.token)).body);
    assert(g2.includes('anonymisation-not-anonymous'), `not anonymous: ${g2}`);
    const bad = await callTool(aliceMcp, 'aimeat_compliance_register_write', { part: 'anonymisations', scope: 'organism', organism_id: orgId, value: { items: [{ ...item, singlingOut: { level: 'none' } }] } });
    assert(bad.isError, `DENIAL: an unknown risk level is refused: ${bad.text.slice(0, 200)}`);
});

await test('FRIA: a high-risk AI use asks for the fundamental rights answer; "no" with its reason closes it, "yes" asks for the assessment', async () => {
    // The register of AI uses is the operator's: a person who is not the operator reads and writes none.
    // Written as assert so scripts/lib/route-refusals.ts ties each refusal to its route.
    const notOpRead = await call('GET', '/v1/admin/compliance/questionnaire', alice.token);
    assert(notOpRead.status === 403 && notOpRead.body?.error?.code === 'ACCESS_DENIED', `DENIAL: not the operator reads no question set: ${notOpRead.status} ${JSON.stringify(notOpRead.body?.error)}`);
    const notOpWrite = await call('PUT', '/v1/admin/compliance/usecases', alice.token, { usecases: [] });
    assert(notOpWrite.status === 403 && notOpWrite.body?.error?.code === 'ACCESS_DENIED', `DENIAL: not the operator writes no AI uses: ${notOpWrite.status} ${JSON.stringify(notOpWrite.body?.error)}`);
    const qs = await call('GET', '/v1/admin/compliance/questionnaire', op.token);
    assert(qs.status === 200, `questionnaire: ${qs.status}`);
    const answers: Record<string, unknown> = {};
    for (const x of qs.body.data.questionnaire.questions as Body[]) answers[x.id] = x.type === 'boolean' ? false : 'none';
    answers['q-annex3-area'] = 'employment';
    const uc = await call('PUT', '/v1/admin/compliance/usecases', op.token, { usecases: [{ id: 'uc-hire', title: 'CV screening', answers }] });
    assert(uc.status === 200, `usecases: ${uc.status} ${JSON.stringify(uc.body?.error)}`);
    const r1 = await call('GET', '/v1/admin/compliance/report', op.token);
    assert(r1.status === 200, `report: ${r1.status}`);
    assert(r1.body.data.register.usecases[0].risk.class === 'high', `class: ${JSON.stringify(r1.body.data.register.usecases[0].risk)}`);
    assert(kindsOf(r1.body).includes('fria-unanswered'), `before: ${kindsOf(r1.body)}`);
    const no = await call('PUT', '/v1/compliance/docs/dpias?scope=node', op.token, { items: [
        { id: 'fria-hire', registerId: '', usecaseId: 'uc-hire', fria: { applies: 'no', notRequiredReason: 'A private employer that provides no public service.' } },
    ] });
    assert(no.status === 200, `dpias: ${no.status} ${JSON.stringify(no.body?.error)}`);
    const r2 = await call('GET', '/v1/admin/compliance/report', op.token);
    assert(!kindsOf(r2.body).some(k => k.startsWith('fria-')), `after "no": ${kindsOf(r2.body)}`);
    // The DPIA entry that holds only the answer is no DPIA with a missing completion.
    assert(!(r2.body.data.processing.gaps as Body[]).some(g => g.evidence?.dpia === 'fria-hire'), 'no DPIA gap for the FRIA-only entry');
    const yes = await call('PUT', '/v1/compliance/docs/dpias?scope=node', op.token, { items: [
        { id: 'fria-hire', registerId: '', usecaseId: 'uc-hire', fria: { applies: 'yes', deployer: 'public-body' } },
    ] });
    assert(yes.status === 200, `dpias yes: ${yes.status}`);
    const r3 = await call('GET', '/v1/admin/compliance/report', op.token);
    assert(kindsOf(r3.body).includes('fria-incomplete'), `after "yes": ${kindsOf(r3.body)}`);
    // The page marks the section done in place: "now" one level down is the node's clock.
    const done = await call('PATCH', '/v1/compliance/docs/dpias/fria-hire?scope=node', op.token, { set: { fria: { applies: 'yes', deployer: 'public-body', completedAt: 'now' } } });
    assert(done.status === 200 && !Number.isNaN(Date.parse(done.body.data?.item?.fria?.completedAt)), `mark done: ${done.status} ${JSON.stringify(done.body?.data ?? done.body?.error)}`);
    const r4 = await call('GET', '/v1/admin/compliance/report', op.token);
    assert(kindsOf(r4.body).includes('fria-authority-not-notified') && !kindsOf(r4.body).includes('fria-incomplete'), `after done: ${kindsOf(r4.body)}`);
    const bad = await call('PUT', '/v1/compliance/docs/dpias?scope=node', op.token, { items: [{ id: 'x', registerId: '', fria: { deployer: 'public-body' } }] });
    expectRefusal(bad, 400, 'VALIDATION_ERROR');
    const member = await call('PUT', '/v1/compliance/docs/dpias?scope=node', alice.token, { items: [] });
    expectRefusal(member, 403, 'NOT_ALLOWED');
});

await test('REPORT: processing counts the TIAs, the anonymisation assessments and the FRIAs', async () => {
    const r = await call('GET', '/v1/admin/compliance/report', op.token);
    const p = r.body.data.processing;
    assert(p.tias.total === 1 && p.tias.notAdequate === 0, `tias: ${JSON.stringify(p.tias)}`);
    assert(p.anonymisations.total === 1 && p.anonymisations.notAnonymous === 1, `anonymisations: ${JSON.stringify(p.anonymisations)}`);
    assert(p.frias.total === 1 && p.frias.applies === 1, `frias: ${JSON.stringify(p.frias)}`);
    const clear = await call('PUT', '/v1/admin/compliance/usecases', op.token, { usecases: [] });
    assert(clear.status === 200, `clean up usecases: ${clear.status}`);
});

finish();
