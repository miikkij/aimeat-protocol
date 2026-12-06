/**
 * @file test/e2e-agent-mandate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for agent mandates (routes/agents/mandates.ts, mcp/mandate.ts, services/mandate/): a
 *   statement the node signs at the account holder's request, saying what one agent may do, in whose
 *   name, within which limit and until when, and its public check.
 *   - the switch: while agents.mandates is off a mandate is refused (403 MANDATES_OFF);
 *   - the account holder makes one in person; the public check answers a program with no credential
 *     (in force, genuine, the limit); GET /v1/attestations/:id sends a browser and a program alike to
 *     the check, because the signature alone still holds after a withdrawal; a browser at the check
 *     gets the page with noindex;
 *   - an agent prepares a draft over MCP and the owner signs it;
 *   - the named agent shows the mandate to one audience; the presentation address names it and the
 *     check counts it; another agent of the owner cannot show it;
 *   - a withdrawal by an agent holding agent:write: the check then says withdrawn and not in force;
 *   - refusals: an agent cannot make one (in person only), a mandate wider than the agent's own
 *     permissions (422), an end date in the past or past the longest validity (422), a limit that is
 *     no amount (400), an agent of another account (404), another owner withdrawing alice's mandate
 *     (404, the mandate unchanged), an agent without agent:write preparing or withdrawing, and a
 *     mandate id that does not exist at the public check.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=agent-mandate
 * @version-history
 *   v1.0.1 — 2026-12-06 — The route file is named at its new path (routes/agents/mandates.ts).
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 4).
 */
import { BASE, assert, expectRefusal, finish, json, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';

const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'test-admin-pw';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
const DAY = 86_400_000;
const day = (offset: number): string => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

const call = (path: string, token: string | null, opts: { body?: unknown; method?: string; headers?: Record<string, string> } = {}) => json(path, {
  method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
  headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers ?? {}) },
  ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
});
const setConfig = (token: string, path: string, value: unknown) =>
  json('/v1/admin/config', { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ changes: [{ path, value }] }) });

/** A GET that does not follow a redirect, so the suite reads the Location the node sent. */
async function rawGet(path: string, accept: string): Promise<{ status: number; location: string | null; text: string; headers: Headers }> {
  const res = await fetch(`${BASE}${path}`, { redirect: 'manual', headers: { Accept: accept } });
  return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers };
}

console.log('\n=== Agent mandates: signed by the node, checked by anyone, withdrawn by the owner ===\n');

let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let shopper!: McpAgent, secretary!: McpAgent, reader!: McpAgent, bobAgent!: McpAgent;
let mandateId = '';
let draftSigned = '';
const WHAT = 'Buy office supplies from the shop for the studio.';

try {
  await test('Setup: an operator, alice with three agents, bob with one', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `mdop${stamp}`);
    alice = await registerOwner(BASE, `mdal${stamp}`);
    bob = await registerOwner(BASE, `mdbo${stamp}`);
    shopper = await makeAgent(BASE, alice, ['exchange:write', 'agent:read', 'messages:send', 'memory:read'], `mdshop${stamp}`);
    secretary = await makeAgent(BASE, alice, ['agent:read', 'agent:write', 'messages:send', 'memory:read'], `mdsec${stamp}`);
    reader = await makeAgent(BASE, alice, ['agent:read', 'memory:read'], `mdread${stamp}`);
    bobAgent = await makeAgent(BASE, bob, ['exchange:write', 'memory:read'], `mdbob${stamp}`);
  });

  await test('1. While agents.mandates is off a mandate is refused, and nothing is in the book', async () => {
    const r = await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30) } });
    expectRefusal(r, 403, 'MANDATES_OFF');
    const list = await call('/v1/mandates', alice.token);
    assert(list.status === 200 && JSON.stringify(list.body.data).includes('"mandates":[]'), `the book is empty: ${short(list.body)}`);
    const on = await setConfig(operator.token, 'agents.mandates', true);
    assert(on.status === 200, `the operator switches mandates on: ${on.status} ${short(on.body)}`);
  });

  await test('2. alice makes a mandate in person: signed, with the check address', async () => {
    const r = await call('/v1/mandates', alice.token, {
      body: { agent: shopper.gaii, what: WHAT, permissions: ['exchange:write'], limit: { amount: 200, currency: 'eur', per: 'month' }, valid_until: day(30) },
    });
    assert(r.status === 201, `make: ${r.status} ${short(r.body)}`);
    const m = r.body.data.mandate;
    mandateId = m.id;
    assert(m.state === 'in_force' && m.agent === shopper.gaii && m.what === WHAT, `in force: ${short(m)}`);
    assert(m.limit.amount === 200 && m.limit.currency === 'EUR' && m.limit.per === 'month', `the limit: ${short(m.limit)}`);
    assert(m.in_name_of.kind === 'person' && typeof m.check_url === 'string' && m.check_url.endsWith(`/v1/mandates/${mandateId}`), `name and check: ${short(m)}`);
  });

  await test('3. The public check answers a program with no credential: in force, genuine, the statement', async () => {
    const r = await call(`/v1/mandates/${encodeURIComponent(mandateId)}`, null, { headers: { Accept: 'application/json' } });
    assert(r.status === 200, `check: ${r.status} ${short(r.body)}`);
    const d = r.body.data;
    assert(d.state === 'in_force' && d.in_force === true, `in force: ${short(d)}`);
    assert(JSON.stringify(d).includes(WHAT) && JSON.stringify(d).includes(shopper.gaii), `the statement: ${short(d)}`);
    assert(r.headers.get('cache-control') === 'no-store', `not cached: ${r.headers.get('cache-control')}`);
  });

  await test('4. GET /v1/attestations/:id sends a program and a browser to the check, which answers withdrawal', async () => {
    for (const accept of ['application/json', 'text/html']) {
      const r = await rawGet(`/v1/attestations/${encodeURIComponent(mandateId)}`, accept);
      assert(r.status === 302 && r.location === `/v1/mandates/${encodeURIComponent(mandateId)}`, `${accept}: ${r.status} ${r.location}`);
    }
    const page = await rawGet(`/v1/mandates/${encodeURIComponent(mandateId)}`, 'text/html');
    assert(page.status === 200 && /<html/i.test(page.text), `a browser gets the page: ${page.status}`);
    assert(/noindex/.test(page.headers.get('x-robots-tag') ?? ''), `not for a search index: ${page.headers.get('x-robots-tag')}`);
  });

  await test('5. An agent prepares a draft over MCP, and alice signs it', async () => {
    const s = await openSession(BASE, secretary.token, 'e2e-mandate-prepare');
    const r = await callTool(s, 'aimeat_mandate', { action: 'prepare', agent: shopper.name, what: 'Book a meeting room for the studio.', valid_until: day(10) });
    assert(!r.isError && r.data.mandate?.state === 'prepared', `a draft: ${r.text.slice(0, 300)}`);
    const draftId = r.data.mandate.id as string;
    assert(draftId.startsWith('draft-') && r.data.mandate.check_url === undefined, `a draft has no check address yet: ${short(r.data.mandate)}`);
    const signed = await call(`/v1/mandates/${encodeURIComponent(draftId)}/sign`, alice.token, { body: {} });
    assert(signed.status === 200 && signed.body.data.mandate.state === 'in_force', `signed: ${signed.status} ${short(signed.body)}`);
    draftSigned = signed.body.data.mandate.id;
    assert(draftSigned !== draftId && signed.body.data.mandate.prepared_by === secretary.gaii, `signed as its own record: ${short(signed.body.data.mandate)}`);
  });

  await test('6. The named agent shows the mandate to one audience; the address names it and the check counts it', async () => {
    const s = await openSession(BASE, shopper.token, 'e2e-mandate-present');
    const r = await callTool(s, 'aimeat_mandate', { action: 'present', mandate: mandateId, audience: 'https://shop.example' });
    assert(!r.isError && typeof r.data.presentation_url === 'string', `present: ${r.text.slice(0, 300)}`);
    const url = new URL(r.data.presentation_url);
    const checked = await call(`${url.pathname}${url.search}`, null, { headers: { Accept: 'application/json' } });
    assert(checked.status === 200 && checked.body.data.presentation?.valid === true && checked.body.data.presentation.agent === shopper.gaii
      && checked.body.data.presentation.audience === 'https://shop.example', `the presentation: ${short(checked.body)}`);
    const list = await call('/v1/mandates', alice.token);
    const entry = (list.body.data.mandates as any[]).find(m => m.id === mandateId);
    assert(entry && entry.shown === 1 && entry.checked === 1, `shown and checked are counted: ${short(entry)}`);
    // A presentation the node did not mint is answered as not valid, and is not counted.
    const forged = await call(`/v1/mandates/${encodeURIComponent(mandateId)}?p=forged.token.value`, null, { headers: { Accept: 'application/json' } });
    assert(forged.status === 200 && forged.body.data.presentation?.valid === false, `a forged presentation: ${short(forged.body.data?.presentation)}`);
    // The signed-record address carries the presentation on to the check, so the one page shows it at either address.
    const viaRecord = await rawGet(`/v1/attestations/${encodeURIComponent(mandateId)}${url.search}`, 'application/json');
    assert(viaRecord.status === 302 && viaRecord.location === `/v1/mandates/${encodeURIComponent(mandateId)}${url.search}`, `carried on: ${viaRecord.location}`);
    for (const page of [`/v1/mandates/${encodeURIComponent(mandateId)}${url.search}`, `/v1/attestation-open?id=${encodeURIComponent(mandateId)}`]) {
      const shell = await rawGet(page, 'text/html');
      assert(shell.status === 200 && /<html/i.test(shell.text), `${page}: the page: ${shell.status}`);
      assert(/noindex/.test(shell.headers.get('x-robots-tag') ?? ''), `${page}: not for a search index: ${shell.headers.get('x-robots-tag')}`);
    }
    const after = (((await call('/v1/mandates', alice.token)).body.data.mandates) as any[]).find(m => m.id === mandateId);
    assert(after.checked === 1, `the forged one is not counted: ${after.checked}`);
  });

  await test('7. Another agent of alice cannot show the shopper\'s mandate', async () => {
    const s = await openSession(BASE, secretary.token, 'e2e-mandate-present-other');
    const r = await callTool(s, 'aimeat_mandate', { action: 'present', mandate: mandateId, audience: 'https://shop.example' });
    assert(r.isError, `refused: ${r.text.slice(0, 300)}`);
  });

  await test('8. An agent cannot make a mandate: the account holder makes it in person', async () => {
    const r = await call('/v1/mandates', secretary.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30) } });
    assert(r.status === 403, `an agent's make: ${r.status} ${short(r.body)}`);
    const sign = await call(`/v1/mandates/draft-x/sign`, secretary.token, { body: {} });
    assert(sign.status === 403, `an agent's signature: ${sign.status} ${short(sign.body)}`);
  });

  await test('9. Wrong input: wider than the agent, a past or too long end date, a limit with no amount, no end date', async () => {
    const wider = await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, permissions: ['wallet:write'], valid_until: day(30) } });
    expectRefusal(wider, 422, 'MANDATE_EXCEEDS_AGENT');
    assert(JSON.stringify(wider.body.error).includes('wallet:write'), `it names the missing word: ${short(wider.body.error)}`);
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, permissions: ['*'], valid_until: day(30) } }), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(-2) } }), 422, 'VALIDITY_IN_PAST');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(800) } }), 422, 'VALIDITY_TOO_LONG');
    // What the contract states (openapi.yaml) the body check refuses; what only the service knows, the service.
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30), limit: { amount: -5 } } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30), limit: { amount: 1.234 } } }), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: 'x', valid_until: day(30) } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: 'next spring' } }), 400, 'INVALID_INPUT');
  });

  await test('10. alice cannot name another account\'s agent, and bob cannot name alice\'s', async () => {
    expectRefusal(await call('/v1/mandates', alice.token, { body: { agent: bobAgent.gaii, what: WHAT, valid_until: day(30) } }), 404, 'AGENT_NOT_FOUND');
    expectRefusal(await call('/v1/mandates', bob.token, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30) } }), 404, 'AGENT_NOT_FOUND');
  });

  await test('11. bob cannot withdraw alice\'s mandate, and it stays in force', async () => {
    expectRefusal(await call(`/v1/mandates/${encodeURIComponent(mandateId)}/withdraw`, bob.token, { body: {} }), 404, 'NOT_FOUND');
    const check = await call(`/v1/mandates/${encodeURIComponent(mandateId)}`, null, { headers: { Accept: 'application/json' } });
    assert(check.body.data.in_force === true, `still in force: ${short(check.body.data)}`);
  });

  await test('12. An agent without agent:write cannot prepare or withdraw, over MCP or REST', async () => {
    const s = await openSession(BASE, reader.token, 'e2e-mandate-reader');
    const prep = await callTool(s, 'aimeat_mandate', { action: 'prepare', agent: shopper.name, what: WHAT, valid_until: day(10) });
    assert(prep.isError && prep.text.startsWith('SCOPE_DENIED'), `prepare: ${prep.text.slice(0, 200)}`);
    const wd = await callTool(s, 'aimeat_mandate', { action: 'withdraw', mandate: mandateId });
    assert(wd.isError && wd.text.startsWith('SCOPE_DENIED'), `withdraw: ${wd.text.slice(0, 200)}`);
    expectRefusal(await call(`/v1/mandates/${encodeURIComponent(mandateId)}/withdraw`, reader.token, { body: {} }), 403, 'SCOPE_DENIED');
    const list = await callTool(s, 'aimeat_mandate', { action: 'list' });
    assert(!list.isError && (list.data.mandates as any[]).some(m => m.id === mandateId), `it may read the list: ${list.text.slice(0, 200)}`);
  });

  await test('13. An agent with agent:write withdraws it; the check says withdrawn and not in force', async () => {
    const s = await openSession(BASE, secretary.token, 'e2e-mandate-withdraw');
    const r = await callTool(s, 'aimeat_mandate', { action: 'withdraw', mandate: mandateId });
    assert(!r.isError && r.data.mandate?.state === 'withdrawn', `withdrawn: ${r.text.slice(0, 300)}`);
    const check = await call(`/v1/mandates/${encodeURIComponent(mandateId)}`, null, { headers: { Accept: 'application/json' } });
    assert(check.status === 200 && check.body.data.state === 'withdrawn' && check.body.data.in_force === false, `the check: ${short(check.body.data)}`);
    const other = await call(`/v1/mandates/${encodeURIComponent(draftSigned)}`, null, { headers: { Accept: 'application/json' } });
    assert(other.body.data.in_force === true, 'the other mandate is untouched');
  });

  await test('14. A mandate id that does not exist answers 404 at the public check', async () => {
    expectRefusal(await call('/v1/mandates/att-no-such-mandate', null, { headers: { Accept: 'application/json' } }), 404, 'NOT_FOUND');
  });

  await test('15. No credential is refused on every write and on the list', async () => {
    expectRefusal(await call('/v1/mandates', null), 401);
    expectRefusal(await call('/v1/mandates', null, { body: { agent: shopper.gaii, what: WHAT, valid_until: day(30) } }), 401);
    expectRefusal(await call(`/v1/mandates/${encodeURIComponent(draftSigned)}/withdraw`, null, { body: {} }), 401);
  });
} finally {
  if (operator) await json('/v1/admin/config/agents.mandates', { method: 'DELETE', headers: { Authorization: `Bearer ${operator.token}` } }).catch(() => undefined);
}

finish();
