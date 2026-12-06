/**
 * @file test/e2e-privacy-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description E2E for the privacy proof (routes/owners/privacy-proof.ts, mcp/privacy-proof.ts,
 *   services/privacy-proof/): where an account's data is and which AI services processed it in a
 *   period, and the node-signed proof of that for the account holder's customer.
 *   - a model call the node makes for the account is counted in the facts: its service, the maker of
 *     the model and its region, and only the account's own calls;
 *   - the account holder makes a proof; the public address answers a program with the record,
 *     `verified` and the sentences, names no account, and sends a browser to the page;
 *   - the proof is on the account's list and reads back with `verified`;
 *   - another owner cannot read the proof through the list route (404), while the public address
 *     still answers whoever holds it;
 *   - an agent with wallet:read previews and lists over MCP and REST and is refused making one
 *     without memory:write-reserved (403 SCOPE_DENIED on both); an agent with it makes one over MCP;
 *     an agent without wallet:read is refused the facts;
 *   - wrong input: a period ending after today, a period whose start is after its end, a period past
 *     366 days, a proof with no name, a read with no id (MCP);
 *   - the operator's node facts leave the call figures out with fewer than five people behind them,
 *     and name no owner; an owner who does not run the node is refused; no credential is refused.
 *   Runs its own node with loopback egress and a fake AI provider (test/helpers/ai-provider-stub-node.ts),
 *   because the runner's node may not call a provider on loopback.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=privacy-proof
 * @version-history
 *   v1.0.1 — 2026-12-06 — The route file is named at its new path (routes/owners/privacy-proof.ts).
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, feature 2).
 */
import { assert, expectRefusal, finish, test } from './helpers/harness.js';
import { registerOwner, setupOperator, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent } from './helpers/mcp-session.js';
import { startFakeAiProvider, chatJson, type FakeAiProvider } from './helpers/fake-ai-provider.js';
import { startAiStubNode, stopAiStubNode, type AiStubNode } from './helpers/ai-provider-stub-node.js';

const PORT = '29115';
const STUB_PORT = 29116;
const BASE = `http://localhost:${PORT}`;
const ADMIN_PW = process.env.AIMEAT_ADMIN_PASSWORD ?? 'TestAdminPw123!';
const MODEL = 'acme/stub-privacy-model';
const stamp = Date.now().toString(36).slice(-6);
const short = (v: unknown): string => JSON.stringify(v).slice(0, 400);
const DAY = 86_400_000;
const day = (offset: number): string => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const FROM = day(-7);
const TO = day(0);
const NAME = 'Alice Hairdressers Ltd';

/** One request to this suite's own node, JSON both ways. */
async function call(path: string, token: string | null, opts: { body?: unknown; method?: string; headers?: Record<string, string> } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(opts.headers ?? {}) },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    if (res.status === 429 && attempt < 5) { await new Promise(r => setTimeout(r, 1500)); continue; }
    const text = await res.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { _raw: text }; }
    return { status: res.status, body, headers: res.headers };
  }
}

/** Point an owner's AI at the fake provider: the record a person writes on the AI settings page. */
async function pointAtStub(owner: RegisteredOwner, provider: FakeAiProvider): Promise<void> {
  const r = await call('/v1/memory', owner.token, {
    body: { key: 'openrouter.settings', visibility: 'private', value: { provider: 'custom', baseUrl: provider.baseUrl, model: MODEL, daily_budget_usd: 50 } },
  });
  assert(r.status === 201 || r.status === 200, `settings ${r.status}: ${short(r.body)}`);
}

/** One model call the node makes for the owner. */
async function oneCall(owner: RegisteredOwner, prompt: string): Promise<void> {
  const r = await call('/v1/ai/complete', owner.token, { body: { prompt, app_id: 'e2e-privacy-proof' } });
  assert(r.status === 200, `complete ${r.status}: ${short(r.body)}`);
}

console.log('\n=== The privacy proof: where an account\'s data was, signed by the node ===\n');

let provider: FakeAiProvider | null = null;
let node: AiStubNode | null = null;
let operator!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner;
let reader!: McpAgent, maker!: McpAgent, outsider!: McpAgent;
let proofId = '';
let proofUrl = '';

try {
  provider = await startFakeAiProvider(STUB_PORT);
  provider.setDefault('chat', () => chatJson('ok', { model: MODEL }));
  node = await startAiStubNode(PORT, BASE);

  await test('Setup: an operator, alice and bob on the fake provider; alice makes two model calls and bob one', async () => {
    operator = await setupOperator(BASE, ADMIN_PW, `ppop${stamp}`);
    alice = await registerOwner(BASE, `ppal${stamp}`);
    bob = await registerOwner(BASE, `ppbo${stamp}`);
    await pointAtStub(alice, provider!);
    await pointAtStub(bob, provider!);
    await oneCall(alice, 'Write one line about the harbour.');
    await oneCall(alice, 'Write one line about the market.');
    await oneCall(bob, 'Write one line about the station.');
    const note = await call('/v1/memory', alice.token, { body: { key: 'notes.customers', value: { text: 'two new customers' }, visibility: 'private' } });
    assert(note.status === 201 || note.status === 200, `a record: ${note.status}`);
    reader = await makeAgent(BASE, alice, ['wallet:read', 'memory:read']);
    maker = await makeAgent(BASE, alice, ['wallet:read', 'memory:read', 'memory:write-reserved']);
    outsider = await makeAgent(BASE, alice, ['memory:read']);
  });

  await test('1. The facts count the account\'s own model calls by service, maker and region, and its records', async () => {
    const r = await call(`/v1/privacy-proof/facts?from=${FROM}&to=${TO}&in_name_of=${encodeURIComponent(NAME)}`, alice.token);
    assert(r.status === 200, `facts ${r.status}: ${short(r.body)}`);
    const { facts, document } = r.body.data;
    assert(facts.spec === 'aimeat.privacy-proof/v1' && facts.period.from === FROM && facts.period.to === TO, `the period: ${short(facts.period)}`);
    assert(facts.calls.total === 2, `alice's two calls, not bob's: ${short(facts.calls)}`);
    const row = facts.calls.by_service.find((s: any) => s.model_maker === 'acme');
    assert(row && row.calls === 2 && typeof row.service === 'string' && row.service.length > 0, `the service row names the maker: ${short(facts.calls.by_service)}`);
    // A provider of the account's own at an address that names no region: region "none".
    assert(facts.calls.by_region.none === 2, `both calls under "none": ${short(facts.calls.by_region)}`);
    assert(facts.calls.confidential_outside === 0, `nothing classified went out: ${facts.calls.confidential_outside}`);
    assert(facts.storage.records >= 1, `the account's records are counted: ${short(facts.storage)}`);
    assert(facts.recording.region_since === null && facts.recording.covers_from === FROM, `no call had a named region: ${short(facts.recording)}`);
    assert(JSON.stringify(document).includes(NAME), 'the unsigned document reads as the proof will, with the name');
    assert(!JSON.stringify(r.body).includes('harbour'), 'no content of a call is in the facts');
  });

  await test('2. alice makes a proof: 201 with the address, signed, the name stated as not checked', async () => {
    const r = await call('/v1/privacy-proof', alice.token, { body: { from: FROM, to: TO, in_name_of: NAME, lang: 'en' } });
    assert(r.status === 201, `make ${r.status}: ${short(r.body)}`);
    const d = r.body.data;
    proofId = d.proof.id;
    proofUrl = d.url;
    assert(typeof proofId === 'string' && proofUrl.endsWith(`/v1/attestations/${encodeURIComponent(proofId)}`), `the address: ${proofUrl}`);
    assert(d.verified === true, 'the signature holds');
    assert(d.payload.in_name_of === NAME && d.payload.name_checked === false && d.payload.calls.total === 2, `the payload: ${short(d.payload)}`);
  });

  await test('3. The public address answers a program with no credential: the record, verified, the sentences, and no account name', async () => {
    const r = await call(`/v1/attestations/${encodeURIComponent(proofId)}`, null, { headers: { Accept: 'application/json' } });
    assert(r.status === 200, `public read ${r.status}: ${short(r.body)}`);
    const { attestation, verified, document } = r.body.data;
    assert(attestation.kind === 'privacy-proof' && verified === true, `kind and signature: ${short({ kind: attestation.kind, verified })}`);
    assert(attestation.seal?.alg === 'Ed25519' && attestation.seal?.pq?.alg === 'ML-DSA-65', `both node keys: ${short(attestation.seal)}`);
    assert(document && JSON.stringify(document).includes(NAME), 'the sentences come with it');
    assert(!JSON.stringify(r.body).includes(alice.name), 'the public record names no account');
  });

  await test('4. A browser at the same address is sent to the page that shows the proof', async () => {
    const r = await call(`/v1/attestations/${encodeURIComponent(proofId)}`, null, { headers: { Accept: 'text/html' } });
    assert(r.status === 302, `a browser is redirected: ${r.status}`);
    assert(r.headers.get('location') === `/v1/attestation-open?id=${encodeURIComponent(proofId)}`, `to the page: ${r.headers.get('location')}`);
  });

  await test('5. The proof is on alice\'s list and reads back with verified and its sentences', async () => {
    const list = await call('/v1/privacy-proof', alice.token);
    assert(list.status === 200 && list.body.data.proofs[0]?.id === proofId && list.body.data.proofs[0].url === proofUrl, `the list: ${short(list.body)}`);
    const one = await call(`/v1/privacy-proof/${encodeURIComponent(proofId)}`, alice.token);
    assert(one.status === 200 && one.body.data.verified === true && one.body.data.payload.in_name_of === NAME, `the read: ${short(one.body)}`);
  });

  await test('6. bob cannot read alice\'s proof through his own list route, and his list is empty', async () => {
    expectRefusal(await call(`/v1/privacy-proof/${encodeURIComponent(proofId)}`, bob.token), 404, 'NOT_FOUND');
    const list = await call('/v1/privacy-proof', bob.token);
    assert(list.status === 200 && list.body.data.proofs.length === 0, `bob's list: ${short(list.body)}`);
    const facts = await call(`/v1/privacy-proof/facts?from=${FROM}&to=${TO}`, bob.token);
    assert(facts.status === 200 && facts.body.data.facts.calls.total === 1, `bob's facts count his own call only: ${short(facts.body.data?.facts?.calls)}`);
  });

  await test('7. An agent with wallet:read previews and lists over MCP; making one is refused without memory:write-reserved, on MCP and REST', async () => {
    const s = await openSession(BASE, reader.token, 'e2e-privacy-proof-reader');
    const preview = await callTool(s, 'aimeat_privacy_proof', { action: 'preview', from: FROM, to: TO });
    assert(!preview.isError && preview.data.facts.calls.total === 2, `preview: ${preview.text.slice(0, 300)}`);
    const list = await callTool(s, 'aimeat_privacy_proof', { action: 'list' });
    assert(!list.isError && list.data.proofs[0]?.id === proofId, `list: ${list.text.slice(0, 300)}`);
    const read = await callTool(s, 'aimeat_privacy_proof', { action: 'read', id: proofId });
    assert(!read.isError && read.data.verified === true, `read: ${read.text.slice(0, 300)}`);
    const make = await callTool(s, 'aimeat_privacy_proof', { action: 'make', from: FROM, to: TO, in_name_of: NAME });
    assert(make.isError && make.text.startsWith('SCOPE_DENIED'), `make over MCP: ${make.text.slice(0, 200)}`);
    expectRefusal(await call('/v1/privacy-proof', reader.token, { body: { from: FROM, to: TO, in_name_of: NAME } }), 403, 'SCOPE_DENIED');
    const after = await call('/v1/privacy-proof', alice.token);
    assert(after.body.data.proofs.length === 1, 'nothing was made');
  });

  await test('8. An agent holding memory:write-reserved makes one over MCP', async () => {
    const s = await openSession(BASE, maker.token, 'e2e-privacy-proof-maker');
    const made = await callTool(s, 'aimeat_privacy_proof', { action: 'make', from: day(-1), to: TO, in_name_of: NAME, lang: 'fi' });
    assert(!made.isError && made.data.verified === true && typeof made.data.url === 'string', `make: ${made.text.slice(0, 300)}`);
    const list = await call('/v1/privacy-proof', alice.token);
    assert(list.body.data.proofs.length === 2 && list.body.data.proofs[0].id === made.data.proof.id, 'the newest first');
  });

  await test('9. An agent without wallet:read is refused the facts and the list', async () => {
    expectRefusal(await call(`/v1/privacy-proof/facts?from=${FROM}&to=${TO}`, outsider.token), 403, 'SCOPE_DENIED');
    expectRefusal(await call('/v1/privacy-proof', outsider.token), 403, 'SCOPE_DENIED');
  });

  await test('10. Wrong input is refused with what is wrong: a period after today, reversed, too long, no name, no id', async () => {
    expectRefusal(await call(`/v1/privacy-proof/facts?from=${FROM}&to=${day(2)}`, alice.token), 400, 'INVALID_INPUT');
    expectRefusal(await call(`/v1/privacy-proof/facts?from=${TO}&to=${FROM}`, alice.token), 400, 'INVALID_INPUT');
    expectRefusal(await call(`/v1/privacy-proof/facts?from=${day(-400)}&to=${TO}`, alice.token), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/privacy-proof/facts?from=2026-13-01&to=2026-12-01', alice.token), 400, 'INVALID_INPUT');
    // A field the contract requires is refused by the body check (openapi.yaml); a name of blanks by the service.
    expectRefusal(await call('/v1/privacy-proof', alice.token, { body: { from: FROM, to: TO } }), 400, 'VALIDATION_ERROR');
    expectRefusal(await call('/v1/privacy-proof', alice.token, { body: { from: FROM, to: TO, in_name_of: '   ' } }), 400, 'INVALID_INPUT');
    expectRefusal(await call('/v1/privacy-proof', alice.token, { body: { in_name_of: NAME } }), 400, 'VALIDATION_ERROR');
    const s = await openSession(BASE, reader.token, 'e2e-privacy-proof-noid');
    const noId = await callTool(s, 'aimeat_privacy_proof', { action: 'read' });
    assert(noId.isError && noId.text.startsWith('INVALID_INPUT'), `read with no id: ${noId.text.slice(0, 200)}`);
    const list = await call('/v1/privacy-proof', alice.token);
    assert(list.body.data.proofs.length === 2, 'no refused make left a proof');
  });

  await test('11. The operator\'s node facts leave the call figures out with fewer than five people, and name no owner', async () => {
    const r = await call(`/v1/admin/compliance/privacy-proof?from=${FROM}&to=${TO}`, operator.token);
    assert(r.status === 200, `node facts ${r.status}: ${short(r.body)}`);
    const d = r.body.data;
    assert(d.calls.shown === false && d.calls.owners === 2 && d.calls.min_owners === 5 && d.calls.total === undefined, `the calls are left out: ${short(d.calls)}`);
    assert(Array.isArray(d.file_stores) && typeof d.files_in_database === 'boolean', `where files are: ${short(d)}`);
    const text = JSON.stringify(d);
    assert(!text.includes(alice.name) && !text.includes(bob.name), 'no owner is named');
  });

  await test('11b. The hosting a proof names is the processor list\'s: what the operator writes there, the facts state', async () => {
    const put = await call('/v1/compliance/docs/processors', operator.token, {
      method: 'PUT', body: { items: [{ id: 'hosting', name: 'Example Cloud Ltd', service: 'hosting', country: 'Finland' }] },
    });
    assert(put.status === 200, `the processor list: ${put.status} ${short(put.body)}`);
    const node = await call(`/v1/admin/compliance/privacy-proof?from=${FROM}&to=${TO}`, operator.token);
    assert(node.body.data.hosting_name === 'Example Cloud Ltd' && node.body.data.hosting_location === 'Finland', `the node facts: ${short(node.body.data)}`);
    const own = await call(`/v1/privacy-proof/facts?from=${FROM}&to=${TO}`, alice.token);
    const s = own.body.data.facts.storage;
    assert(s.hosting_name === 'Example Cloud Ltd' && s.hosting_location === 'Finland', `alice's facts: ${short(s)}`);
  });

  await test('12. An owner who does not run the node is refused the node facts; no credential is refused everywhere', async () => {
    const r = await call(`/v1/admin/compliance/privacy-proof?from=${FROM}&to=${TO}`, alice.token);
    assert(r.status === 403, `alice: ${r.status} ${short(r.body)}`);
    expectRefusal(await call(`/v1/privacy-proof/facts?from=${FROM}&to=${TO}`, null), 401);
    expectRefusal(await call('/v1/privacy-proof', null, { body: { from: FROM, to: TO, in_name_of: NAME } }), 401);
    expectRefusal(await call(`/v1/admin/compliance/privacy-proof?from=${FROM}&to=${TO}`, null), 401);
  });

  await test('13. A proof that is not there answers 404 at the public address', async () => {
    const r = await call('/v1/attestations/att-does-not-exist', null, { headers: { Accept: 'application/json' } });
    assert(r.status === 404, `missing record: ${r.status} ${short(r.body)}`);
  });
} finally {
  if (node) await stopAiStubNode(node);
  if (provider) await provider.close();
}

finish();
