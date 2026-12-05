/**
 * @file test/e2e-visibility-answer-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the visibility answer test (routes/visibility.ts GET /v1/visibility/answer-test
 *   and POST …/run, services/visibility/answer-test.ts): what AI answer services say about the
 *   owner's company, compared with its public facts. Off twice by default: the operator's setting and
 *   each owner's own switch, because a run spends the owner's AI balance.
 *   - with the node's setting off, the state says so and a run answers 503 FEATURE_DISABLED;
 *   - with it on, the state says why a run cannot start, in order: no company, no public facts;
 *     with public facts it lists the questions with the fact each answer is compared with, the
 *     services and the price estimate;
 *   - a run while the owner's own switch is off answers 409 ANSWER_TEST_OFF; the owner switches it
 *     on and names the company; a run with no AI key of the owner is refused before anything is spent,
 *     and no result is kept;
 *   - the same state and the same refusal over MCP (aimeat_visibility_report, aimeat_visibility_settings_set);
 *   - refusals: a company label that is no label (400), another owner naming alice's company (his own
 *     test still has no company, and alice's facts are never his questions), an agent without
 *     signals:read or signals:write, and no credential.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=visibility-answer-test
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 8).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
const PHONE = '+358 40 000 0199';
const FACTS = {
  time_zone: 'Europe/Helsinki',
  description: 'A small salon for the answer test suite.',
  contact: { email: `salon${stamp}@example.test`, phone: PHONE, address: 'Example Street 1, 00100 Helsinki' },
  opening_hours: { mon: [{ from: '09:00', to: '17:00' }], tue: [{ from: '09:00', to: '17:00' }] },
  services: [{ id: 'haircut', name: 'Haircut', duration_minutes: 45, price: { amount: 35, currency: 'EUR' } }],
};

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const setConfig = (token: string, path: string, value: unknown) => call('/v1/admin/config', token, { method: 'PUT', body: { changes: [{ path, value }] } });
const state = async (owner: RegisteredOwner): Promise<any> => {
  const r = await call('/v1/visibility/answer-test', owner.token);
  assert(r.status === 200, `state: ${r.status} ${short(r.body)}`);
  return r.body.data;
};

console.log('\n=== The answer test: what AI answer services say of a company ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let companyId = '';
let slug = '';

try {
  await test('Setup: an operator, alice and bob', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `vaop${stamp}`);
    alice = await registerOwner(BASE, `vaal${stamp}`);
    bob = await registerOwner(BASE, `vabo${stamp}`);
  });

  await test('1. With the node\'s setting off, the state says so and a run answers 503 FEATURE_DISABLED', async () => {
    const s = await state(alice);
    assert(s.node_enabled === false && s.enabled === false && s.blocker?.code === 'FEATURE_DISABLED', `off: ${short(s)}`);
    expectRefusal(await call('/v1/visibility/answer-test/run', alice.token, { body: {} }), 503, 'FEATURE_DISABLED');
    assert((await setConfig(operator.token, 'visibility.answer_test', true)).status === 200, 'the operator switches it on');
  });

  await test('2. alice has no company: the state says so', async () => {
    const s = await state(alice);
    assert(s.node_enabled === true && s.blocker?.code === 'NO_COMPANY' && s.questions.length === 0, `no company: ${short(s)}`);
    assert(s.services.length === 3 && s.estimate && typeof s.reading === 'string', `the services and the estimate are shown anyway: ${short(s.services)}`);
  });

  await test('3. A company with no public facts: the state names the company and what is missing', async () => {
    const c = await call('/v1/companies', alice.token, { body: { name: `Alice Salon ${stamp}` } });
    assert(c.status === 201, `company: ${c.status} ${short(c.body)}`);
    companyId = c.body.data.company.id;
    slug = c.body.data.company.slug;
    const s = await state(alice);
    assert(s.blocker?.code === 'NO_PUBLIC_FACTS' && s.blocker.company === `Alice Salon ${stamp}`, `no facts: ${short(s.blocker)}`);
  });

  await test('4. With public facts the state lists the questions with the fact each answer is compared with', async () => {
    assert((await setConfig(operator.token, 'features.company_public', true)).status === 200, 'public facts on');
    const put = await call(`/v1/companies/${companyId}/public`, alice.token, { method: 'PUT', body: { public_facts: FACTS } });
    assert(put.status === 200, `facts: ${put.status} ${short(put.body)}`);
    const s = await state(alice);
    assert(s.blocker === null && s.company?.id === companyId, `ready to run: ${short({ blocker: s.blocker, company: s.company })}`);
    assert(s.questions.length >= 3 && (s.questions as any[]).every(q => q.question && q.fact && q.kind), `the questions: ${short(s.questions)}`);
    assert(JSON.stringify(s.questions).includes('09:00') && JSON.stringify(s.questions).includes(PHONE), 'the facts are the public ones');
    assert(typeof s.estimate.usd === 'number' && s.estimate.usd > 0, `the estimate: ${short(s.estimate)}`);
    assert(s.latest === null && s.months.length === 0, 'no result yet');
  });

  await test('5. A run while alice\'s own switch is off answers 409 ANSWER_TEST_OFF', async () => {
    expectRefusal(await call('/v1/visibility/answer-test/run', alice.token, { body: {} }), 409, 'ANSWER_TEST_OFF');
  });

  await test('6. alice switches her test on and names the company; a label that is no label is refused', async () => {
    const on = await call('/v1/visibility/settings', alice.token, { method: 'PUT', body: { answer_test: true, answer_test_company: slug } });
    assert(on.status === 200, `on: ${on.status} ${short(on.body)}`);
    const s = await state(alice);
    assert(s.enabled === true && s.company?.slug === slug, `on, for the company: ${short({ enabled: s.enabled, company: s.company })}`);
    expectRefusal(await call('/v1/visibility/settings', alice.token, { method: 'PUT', body: { answer_test_company: 'Not A Label!' } }), 400, 'INVALID_INPUT');
  });

  await test('7. A run with no AI key of alice\'s is refused before anything is spent, and no result is kept', async () => {
    const r = await call('/v1/visibility/answer-test/run', alice.token, { body: {} });
    assert(r.status >= 400 && r.status < 500, `refused: ${r.status} ${short(r.body)}`);
    assert(/did not start, and nothing was spent/.test(String(r.body.error?.message)), `it says nothing was spent: ${short(r.body.error)}`);
    const s = await state(alice);
    assert(s.latest === null && s.months.length === 0 && s.running === false, `no result: ${short({ latest: s.latest, months: s.months })}`);
  });

  await test('8. The same over MCP: the report carries the test, and a run asked there is refused the same way', async () => {
    const agent = await makeAgent(BASE, alice, ['signals:read', 'signals:write', 'memory:read']);
    const s = await openSession(BASE, agent.token, 'e2e-answer-test');
    const report = await callTool(s, 'aimeat_visibility_report', {});
    assert(!report.isError && report.data.answer_test?.company?.slug === slug && report.data.answer_test.enabled === true, `report: ${report.text.slice(0, 300)}`);
    const run = await callTool(s, 'aimeat_visibility_settings_set', { answer_test_run: true });
    assert(run.isError && /did not start, and nothing was spent/.test(run.text), `run over MCP: ${run.text.slice(0, 300)}`);
  });

  await test('9. bob names alice\'s company: his own test still has no company, and alice\'s facts are not his questions', async () => {
    const put = await call('/v1/visibility/settings', bob.token, { method: 'PUT', body: { answer_test: true, answer_test_company: slug } });
    assert(put.status === 200, `bob's settings: ${put.status} ${short(put.body)}`);
    const s = await state(bob);
    assert(s.company === null && s.blocker?.code === 'NO_COMPANY' && s.questions.length === 0, `bob's test: ${short(s)}`);
    assert(!JSON.stringify(s).includes(PHONE), 'none of alice\'s facts');
    const run = await call('/v1/visibility/answer-test/run', bob.token, { body: {} });
    expectRefusal(run, 409, 'NO_COMPANY');
  });

  await test('10. An agent without signals:read is refused the state; one without signals:write is refused a run', async () => {
    const none = await makeAgent(BASE, alice, ['memory:read']);
    expectRefusal(await call('/v1/visibility/answer-test', none.token), 403, 'SCOPE_DENIED');
    const reader = await makeAgent(BASE, alice, ['signals:read']);
    expectRefusal(await call('/v1/visibility/answer-test/run', reader.token, { body: {} }), 403, 'SCOPE_DENIED');
    expectRefusal(await call('/v1/visibility/settings', reader.token, { method: 'PUT', body: { answer_test: false } }), 403, 'SCOPE_DENIED');
    const s = await state(alice);
    assert(s.enabled === true, 'the refused write changed nothing');
  });

  await test('11. No credential is refused', async () => {
    expectRefusal(await call('/v1/visibility/answer-test', null), 401);
    expectRefusal(await call('/v1/visibility/answer-test/run', null, { body: {} }), 401);
  });
} finally {
  if (operator) {
    for (const path of ['visibility.answer_test', 'features.company_public']) {
      await json(`/v1/admin/config/${path}`, { method: 'DELETE', headers: { Authorization: `Bearer ${operator.token}` } }).catch(() => undefined);
    }
  }
}

finish();
