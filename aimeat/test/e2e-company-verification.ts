/**
 * @file test/e2e-company-verification.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's register checks, signatories and signed statement (NextGen 2026-12 #17),
 *   and what DELETE /v1/companies/:id leaves behind, on a node this suite boots: the two registers
 *   point at the stand-ins of scripts/lib/fake-company-registers.ts served from this process, and the
 *   node's mail goes to a fake SMTP server here, because a booking contact is kept only after the
 *   booker opens the mailed link. No real register and no real mail server is called.
 *
 *   Routes: GET and POST /v1/companies/:id/verification, POST and DELETE
 *   /v1/companies/:id/signatories/proposal, POST /v1/companies/:id/signatories/confirm, PATCH and
 *   DELETE /v1/companies/:id/signatories/:sid, POST /v1/companies/:id/statement,
 *   GET /v1/attestations/:id, DELETE /v1/companies/:id. MCP: aimeat_company_update `action` and
 *   aimeat_company_list `verification`.
 *
 *   Designed use: a known company is verified in both registers with its name matching; a company in
 *   liquidation says so; an unknown id is not found; a register that does not answer reads "not
 *   checked" and no error; the switch off sends nothing out; a private trade register extract gives
 *   a proposal the owner confirms in person; an account is named; a statement is signed and anyone
 *   verifies it; the delete takes the company's public facts, booking settings, booker contacts and
 *   its own sending identity with it.
 *   Refusals: nothing to check (409), a public extract (400), a proposal that changed (409), an
 *   account that does not exist (400), a statement with nothing verified (409), confirm, remove and
 *   account naming by an agent (403 PERSON_REQUIRED), an agent without company:write (403), another
 *   owner (404 on every route).
 * @version-history
 *   v1.2.0 — 2026-12-24 — 11b: who sees the confirmed signatories by the business id, the owner's switch over
 *     REST, MCP and the CLI, the one notice, and no trace of a lookup (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-06 — 12 and 14: a statement with its signatories signs their salted digests and
 *     discloses the names beside it; after the company is deleted it still verifies and shows no name,
 *     only that two signatories were checked.
 *   v1.0.1 — 2026-12-06 — A proposal with no storage_key is a 400 of either the contract or the route:
 *     the contract now describes the route and refuses it first (setup no longer matched production).
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #17, wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
// Run: cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-company-verification
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { canonicalJson } from '../src/services/attestation.js';
import { BASE, assert, expectRefusal, finish, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';
import { startFakeSmtp } from './helpers/fake-smtp.js';
import { AimeatClient } from '../src/tool-dispatch/api-client.js';
import { companyCliTools } from '../src/tool-dispatch/tool-call-defs-companies.js';
import { registerStandIn, sampleExtractPdf, KNOWN, DOWN } from '../scripts/lib/fake-company-registers.js';
import { contactMonths, CONTACTS_PREFIX } from '../src/services/company-public/booking-store.js';
import { SETTINGS_PREFIX } from '../src/services/company-public/settings.js';
import { publicFactsKey } from '../src/services/company-public/facts.js';
import { BOOKING_SPACE_MANIFEST } from '../src/services/company-public/manage.js';
import { sameJson } from './helpers/same-json.js';

type Body = Record<string, any>;

// ── The two registers, served by their stand-ins, with a count of what reached them ──
const hits = { ytj: 0, vies: 0 };
const registers = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c as Buffer));
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/registers/ytj')) hits.ytj++;
    if (url.pathname.startsWith('/registers/vies')) hits.vies++;
    let body: Record<string, unknown>;
    try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : {}; } catch { body = {}; }
    const a = registerStandIn(url.pathname, req.method ?? 'GET', url, body);
    res.writeHead(a?.status ?? 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(a?.body ?? { error: 'no such route' }));
  });
});
await new Promise<void>((r) => registers.listen(0, '127.0.0.1', () => r()));
const REG = `http://127.0.0.1:${(registers.address() as AddressInfo).port}`;

const SMTP_PORT = suitePort(32400, BASE);
const smtp = await startFakeSmtp({ port: SMTP_PORT });
// Read by loadConfig when the node boots below: mail to the fake, and both company switches on.
Object.assign(process.env, {
  AIMEAT_SMTP_HOST: '127.0.0.1', AIMEAT_SMTP_PORT: String(SMTP_PORT), AIMEAT_SMTP_SECURE: 'false',
  AIMEAT_SMTP_REJECT_UNAUTHORIZED: 'false', AIMEAT_SMTP_FROM: 'AIMEAT Test <noreply@aimeat.test>',
  AIMEAT_COMPANY_PUBLIC: 'true', AIMEAT_COMPANY_BOOKING: 'true',
});

console.log('\n=== AIMEAT company verification E2E ===\n');

const node = await bootNode({
  port: suitePort(32500, BASE), nodeId: 'aimeat-companyver-001-e2e',
  configure: (c) => {
    c.companyRegistryLookup = true;
    c.companyRegistryYtjUrl = `${REG}/registers/ytj`;
    c.companyRegistryViesUrl = `${REG}/registers/vies`;
    // The company's own sending identity in the delete test names this host.
    c.companySmtpPrivateHosts = ['127.0.0.1'];
  },
});
const N = node.baseUrl;
const storage = node.storage;

interface Answer { status: number; body: Body }
const rest = async (path: string, token: string | null, opts: { body?: unknown; method?: string } = {}): Promise<Answer> => {
  const res = await fetch(`${N}${path}`, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  let body: Body = { _raw: text };
  try { body = JSON.parse(text) as Body; } catch { /* stays raw */ }
  return { status: res.status, body };
};
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`;
const stamp = Date.now().toString(36).slice(-5);

let alice = { name: '', token: '', ghii: '' };
let bob = { name: '', token: '', ghii: '' };
let carol = { name: '', token: '', ghii: '' };
let writer: McpSession;
let writerToken = '';
let readerToken = '';
const [ESIMERKKI, VANHA] = KNOWN as [typeof KNOWN[number], typeof KNOWN[number]];

const company = async (owner: { token: string }, body: Body): Promise<Body> => {
  const r = await rest('/v1/companies', owner.token, { body });
  assert(r.status === 201, `company ${show(r)}`);
  return r.body.data.company;
};
const verify = (id: string, token: string) => rest(`/v1/companies/${id}/verification`, token, { method: 'POST' });
const upload = async (token: string, key: string, visibility: 'private' | 'public'): Promise<void> => {
  const r = await rest('/v1/storage', token, { body: { key, data: sampleExtractPdf().toString('base64'), mime_type: 'application/pdf', visibility } });
  assert(r.status === 200 || r.status === 201, `upload ${key}: ${show(r)}`);
};

await test('Setup: alice, bob and carol; an agent of alice that writes companies, one that only reads', async () => {
  const a = await registerOwner(N, `cvalice${stamp}`); alice = { name: a.name, token: a.token, ghii: a.ghii };
  const b = await registerOwner(N, `cvbob${stamp}`); bob = { name: b.name, token: b.token, ghii: b.ghii };
  const c = await registerOwner(N, `cvcarol${stamp}`); carol = { name: c.name, token: c.token, ghii: c.ghii };
  const w = await makeAgent(N, alice, ['company:read', 'company:write', 'storage:read', 'storage:write']);
  writerToken = w.token;
  writer = await openSession(N, w.token, 'company-writer');
  readerToken = (await makeAgent(N, alice, ['company:read'])).token;
});

console.log('\nThe register checks');

let mainId = '';
await test('1. a known company is verified in YTJ and VIES, with its name matching', async () => {
  const c = await company(alice, { name: ESIMERKKI.name, business_id: ESIMERKKI.businessId, vat_id: ESIMERKKI.vat, country: 'FI' });
  mainId = c.id;
  const before = await rest(`/v1/companies/${mainId}/verification`, alice.token);
  assert(before.status === 200 && before.body.data.verification.business_id.state === 'not_checked' && before.body.data.verification.business_id.reason === 'never', `before ${show(before)}`);
  const r = await verify(mainId, alice.token);
  assert(r.status === 200, `verify ${show(r)}`);
  const v = r.body.data.verification;
  assert(v.lookup_enabled === true && v.business_id.state === 'verified' && v.business_id.name_matches === true, `ytj ${JSON.stringify(v.business_id)}`);
  assert(v.business_id.registered_name === ESIMERKKI.name && v.business_id.trade_register === 'registered' && v.business_id.register_status === 'active', `ytj details ${JSON.stringify(v.business_id)}`);
  assert(v.vat_id.state === 'verified' && v.vat_id.registered_name === ESIMERKKI.name && /HELSINKI/.test(v.vat_id.registered_address), `vies ${JSON.stringify(v.vat_id)}`);
  assert(hits.ytj === 1 && hits.vies === 1, `register calls ${JSON.stringify(hits)}`);
});

await test('2. a company in liquidation, an unknown id and a register that does not answer', async () => {
  const old = await company(alice, { name: VANHA.name, business_id: VANHA.businessId, country: 'FI' });
  const o = (await verify(old.id, alice.token)).body.data.verification.business_id;
  assert(o.state === 'verified' && o.trade_register === 'ceased' && o.situations.includes('liquidation'), `liquidation ${JSON.stringify(o)}`);
  // 2345678-0 has a valid check digit and is not one the stand-in knows.
  const unknown = await company(alice, { name: 'Tuntematon Oy', business_id: '2345678-0' });
  const u = (await verify(unknown.id, alice.token)).body.data.verification.business_id;
  assert(u.state === 'not_found', `unknown ${JSON.stringify(u)}`);
  const down = await company(alice, { name: 'Hiljainen Oy', business_id: DOWN.businessId, vat_id: DOWN.vat });
  const r = await verify(down.id, alice.token);
  assert(r.status === 200, `a register that does not answer is not an error: ${show(r)}`);
  const d = r.body.data.verification;
  assert(d.business_id.state === 'not_checked' && d.business_id.reason === 'register_unavailable' && d.vat_id.reason === 'register_unavailable', `down ${JSON.stringify(d)}`);
});

await test('3. wrong input: a malformed id is not sent out; a company with no id has nothing to check (409)', async () => {
  const bad = await company(alice, { name: 'Vino Oy', business_id: '1234567-9' });
  const before = { ...hits };
  const v = (await verify(bad.id, alice.token)).body.data.verification.business_id;
  assert(v.state === 'not_checked' && v.reason === 'malformed' && hits.ytj === before.ytj, `malformed ${JSON.stringify(v)} hits ${JSON.stringify(hits)}`);
  const empty = await company(alice, { name: 'Tyhja Oy' });
  expectRefusal(await verify(empty.id, alice.token), 409, 'NOTHING_TO_CHECK');
});

await test('4. the switch off: the check answers "not checked" and no request leaves the node', async () => {
  const c = await company(carol, { name: ESIMERKKI.name, slug: `esimerkki-${stamp}`, business_id: ESIMERKKI.businessId });
  node.config.companyRegistryLookup = false;
  const before = { ...hits };
  const r = await verify(c.id, carol.token);
  node.config.companyRegistryLookup = true;
  assert(r.status === 200 && r.body.data.verification.business_id.reason === 'lookup_off' && r.body.data.verification.lookup_enabled === false, `off ${show(r)}`);
  assert(hits.ytj === before.ytj && hits.vies === before.vies, 'a request left the node with the switch off');
});

await test('5. the agent with company:write checks over MCP; the company list carries the verification', async () => {
  const t = await callTool(writer, 'aimeat_company_update', { company_id: mainId, action: 'verify' });
  assert(!t.isError && t.data.action_result?.verification?.business_id?.state === 'verified', `mcp verify ${t.text.slice(0, 300)}`);
  const l = await callTool(writer, 'aimeat_company_list', {});
  assert(!l.isError && l.text.includes('"verification"') && l.text.includes(mainId), `list ${l.text.slice(0, 300)}`);
});

await test('6. an agent without company:write and another owner are refused', async () => {
  const r = await verify(mainId, readerToken);
  assert(r.status === 403, `reader verify ${show(r)}`);
  expectRefusal(await verify(mainId, bob.token), 404);
  expectRefusal(await rest(`/v1/companies/${mainId}/verification`, bob.token), 404);
  expectRefusal(await rest(`/v1/companies/${mainId}/statement`, bob.token, { body: {} }), 404);
});

console.log('\nSignatories');

let proposalId = '';
await test('7. a public extract is refused; a private one gives a proposal the owner is to confirm', async () => {
  await upload(alice.token, `extract-public-${stamp}.pdf`, 'public');
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/proposal`, alice.token, { body: { storage_key: `extract-public-${stamp}.pdf` } }), 400, 'EXTRACT_IS_PUBLIC');
  // No storage_key: refused by the contract (VALIDATION_ERROR) or by the route (INVALID_INPUT), a 400 either way.
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/proposal`, alice.token, { body: {} }), 400);
  await upload(alice.token, `extract-${stamp}.pdf`, 'private');
  const r = await rest(`/v1/companies/${mainId}/signatories/proposal`, alice.token, { body: { storage_key: `extract-${stamp}.pdf` } });
  assert(r.status === 200, `proposal ${show(r)}`);
  const p = r.body.data.verification.signatories.proposal;
  assert(p && typeof p.id === 'string' && /^[0-9a-f]{64}$/.test(p.sha256) && typeof r.body.data.confirm_url === 'string', `proposal ${JSON.stringify(p)}`);
  // No model reads files on this node: the proposal is empty and says what to do.
  assert(Array.isArray(p.entries) && (p.entries.length > 0 || (typeof p.note === 'string' && p.note.length > 0)), `entries or a note ${JSON.stringify(p)}`);
  assert(r.body.data.verification.signatories.list.length === 0, 'a proposal is on the list before confirmation');
  proposalId = p.id;
});

const ROWS = [
  { name: 'Alice Esimerkki', role: 'Toimitusjohtaja', rule: 'alone' },
  { name: 'Bob Esimerkki', role: 'Hallituksen puheenjohtaja', rule: 'together' },
  { name: 'Carol Esimerkki', role: 'Hallituksen jäsen', rule: 'together' },
];

await test('8. an agent cannot confirm (403 PERSON_REQUIRED), and over MCP it has no confirm action', async () => {
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/confirm`, writerToken, { body: { proposal_id: proposalId, signatories: ROWS } }), 403, 'PERSON_REQUIRED');
  const t = await callTool(writer, 'aimeat_company_update', { company_id: mainId, action: 'signatories_confirm' });
  assert(t.isError, `an MCP confirm action was taken: ${t.text.slice(0, 200)}`);
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/confirm`, bob.token, { body: { proposal_id: proposalId, signatories: ROWS } }), 404);
});

let bobRowId = '';
await test('9. the owner confirms in person; a stale proposal id is refused; an unknown account is refused', async () => {
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/confirm`, alice.token, { body: { proposal_id: 'sp-not-this-one', signatories: ROWS } }), 409, 'PROPOSAL_CHANGED');
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/confirm`, alice.token, { body: { proposal_id: proposalId, signatories: [{ ...ROWS[0], account: `nobody${stamp}` }] } }), 400, 'ACCOUNT_NOT_FOUND');
  const r = await rest(`/v1/companies/${mainId}/signatories/confirm`, alice.token, { body: { proposal_id: proposalId, signatories: ROWS } });
  assert(r.status === 200, `confirm ${show(r)}`);
  const s = r.body.data.verification.signatories;
  assert(s.list.length === 3 && s.proposal === null && s.rule.can_sign === true && s.rule.alone === 1 && s.rule.together === 2, `list ${JSON.stringify(s).slice(0, 400)}`);
  assert(s.list.every((x: Body) => x.confirmed_by === alice.ghii && x.source.kind === 'trade-register-extract'), 'the confirmation is not the owner\'s');
  bobRowId = s.list.find((x: Body) => x.name === 'Bob Esimerkki').id;
});

await test('10. naming an account and removing a signatory are the owner\'s own (an agent gets 403)', async () => {
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, writerToken, { method: 'PATCH', body: { account: bob.name } }), 403, 'PERSON_REQUIRED');
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, alice.token, { method: 'PATCH', body: { account: `nobody${stamp}` } }), 400, 'ACCOUNT_NOT_FOUND');
  const named = await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, alice.token, { method: 'PATCH', body: { account: bob.name } });
  assert(named.status === 200 && named.body.data.verification.signatories.list.find((x: Body) => x.id === bobRowId).account === bob.ghii, `account ${show(named)}`);
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, writerToken, { method: 'DELETE' }), 403, 'PERSON_REQUIRED');
  const removed = await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, alice.token, { method: 'DELETE' });
  assert(removed.status === 200 && removed.body.data.verification.signatories.list.length === 2, `remove ${show(removed)}`);
  expectRefusal(await rest(`/v1/companies/${mainId}/signatories/${bobRowId}`, alice.token, { method: 'DELETE' }), 404, 'NOT_FOUND');
});

await test('11. an agent may bring an extract of its own over MCP, and discard the proposal; the list stays', async () => {
  await upload(writerToken, `agent-extract-${stamp}.pdf`, 'private');
  const t = await callTool(writer, 'aimeat_company_update', { company_id: mainId, action: 'signatories_propose', storage_key: `agent-extract-${stamp}.pdf` });
  assert(!t.isError && t.data.action_result?.verification?.signatories?.proposal?.id && typeof t.data.action_result.confirm_url === 'string', `mcp propose ${t.text.slice(0, 300)}`);
  const d = await callTool(writer, 'aimeat_company_update', { company_id: mainId, action: 'signatories_discard' });
  assert(!d.isError && d.data.action_result.verification.signatories.proposal === null && d.data.action_result.verification.signatories.list.length === 2, `discard ${d.text.slice(0, 300)}`);
});

console.log('\nWho sees the signatories by the business id');

await test('11b. an obliged organism reads the signatories on its customer card only when the owner shows them; the owner has the switch, one notice, and no trace of a lookup', async () => {
  // Bob's organism is an obliged entity on this server, and he opens a card on the company in liquidation.
  node.config.amlMode = 'owners';
  const o = await rest('/v1/organisms', bob.token, { body: { name: `Bob Books ${stamp}`, description: 'x', type: 'cooperative', join_policy: 'invite_only', visibility: 'private' } });
  assert(o.status === 201, `organism ${show(o)}`);
  const org = o.body.data.organism.id as string;
  const decl = await rest(`/v1/compliance/docs/aml?scope=organism&organism_id=${org}`, bob.token, { method: 'PUT', body: { items: [{ id: 'decl', type: 'declaration', legalName: 'Bob Books Oy', businessId: '7654321-0', sector: 'accounting', complianceOfficer: bob.name, scope: 'Bookkeeping' }] } });
  assert(decl.status === 200, `declaration ${show(decl)}`);
  const opened = await rest(`/v1/kyc/${org}/customers`, bob.token, { body: { kind: 'entity', name: VANHA.name, businessId: VANHA.businessId, country: 'FI' } });
  assert(opened.status === 200, `card ${show(opened)}`);
  const register = async (): Promise<Body> => {
    const r = await rest(`/v1/kyc/${org}/customers/${opened.body.data.id}`, bob.token);
    assert(r.status === 200 && r.body.data.register?.found === true, `the card's register part ${show(r)}`);
    return r.body.data.register;
  };
  const co = ((await rest('/v1/companies', alice.token)).body.data.companies as Body[]).find(c => c.business_id === VANHA.businessId || c.businessId === VANHA.businessId)!;
  const visibility = async (): Promise<Body> => (await rest(`/v1/companies/${co.id}/verification`, alice.token)).body.data.verification.signatories.visibility;
  const notices = async (): Promise<Body[]> => ((await rest('/v1/notifications?limit=200', alice.token)).body.data.notifications as Body[])
    .filter(n => n.type === 'company.signatories_visible' && String(n.link).includes(co.id));

  // The register confirms the company, and nobody is confirmed as a signatory yet.
  const nobody = await register();
  assert(nobody.signatories.length === 0, `nobody is named ${JSON.stringify(nobody)}`);
  const v0 = await visibility();
  assert(v0.on === true && v0.visible_now === false && v0.waits_for === 'signatories' && (await notices()).length === 0, `before ${JSON.stringify(v0)}`);

  // The first confirmed signatory is shown, and the owner is told so once.
  const key = `extract-vanha-${stamp}.pdf`;
  await upload(alice.token, key, 'private');
  const p = await rest(`/v1/companies/${co.id}/signatories/proposal`, alice.token, { body: { storage_key: key } });
  const conf = await rest(`/v1/companies/${co.id}/signatories/confirm`, alice.token, { body: { proposal_id: p.body.data.verification.signatories.proposal.id, signatories: [ROWS[0]] } });
  assert(conf.status === 200 && conf.body.data.verification.signatories.visibility.visible_now === true, `confirm ${show(conf)}`);
  assert((await register()).signatories.map((s: Body) => s.name).join() === 'Alice Esimerkki', 'the card names the signatory');
  const [notice, ...more] = await notices();
  assert(!!notice && more.length === 0 && !JSON.stringify(notice).includes(bob.name) && !JSON.stringify(notice).includes(org), `one notice, with no word of who looks: ${JSON.stringify([notice, ...more])}`);

  // A lookup leaves nothing the company's owner can read (AMLR art. 73).
  const ownersView = async (): Promise<string> => JSON.stringify(await Promise.all([
    `/v1/companies/${co.id}/verification`, `/v1/companies/${co.id}`, '/v1/companies', '/v1/notifications?limit=200', '/v1/account/events?limit=200',
  ].map(async path => { const r = await rest(path, alice.token); assert(r.status === 200, `${path} ${show(r)}`); return r.body.data; })));
  const before = await ownersView();
  for (let i = 0; i < 3; i++) await register();
  assert((await rest(`/v1/kyc/${org}/customers`, bob.token, { body: { kind: 'entity', name: VANHA.name, businessId: VANHA.businessId, country: 'FI' } })).status === 200, 'a second card');
  assert(await ownersView() === before, 'the owner can read that somebody looked the company up');

  // The switch: an agent that only reads and another owner are refused; MCP, the CLI and REST each work it.
  const path = `/v1/companies/${co.id}/signatories/visibility`;
  const byReader = await rest(`/v1/companies/${co.id}/signatories/visibility`, readerToken, { method: 'PUT', body: { shown: false } });
  assert(byReader.status === 403, 'an agent without company:write used the switch');
  expectRefusal(await rest(path, bob.token, { method: 'PUT', body: { shown: false } }), 404);
  expectRefusal(await rest(path, alice.token, { method: 'PUT', body: { shown: 'no' } }), 400);
  assert((await visibility()).on === true, 'a refused call changed the switch');
  const off = await callTool(writer, 'aimeat_company_update', { company_id: co.id, action: 'signatories_hide' });
  assert(!off.isError && off.data.action_result?.verification?.signatories?.visibility?.on === false, `mcp hide ${off.text.slice(0, 400)}`);
  // The asker reads what they read when nobody was confirmed: the answer does not say which of the two it is.
  assert(sameJson(await register(), nobody), `switched off ${JSON.stringify(await register())}`);
  const listed = await callTool(writer, 'aimeat_company_list', {});
  assert(!listed.isError && /"visibility"/.test(listed.text), `the list says who can see them ${listed.text.slice(0, 300)}`);
  const cli = companyCliTools.find(t => t.name === 'aimeat_company_update')!;
  await cli.handler({ client: new AimeatClient(N, writerToken), config: {} as never, agentPath: 'e2e' } as never, { company_id: co.id, action: 'signatories_show' } as never);
  assert((await visibility()).on === true && (await register()).signatories.length === 1, 'the CLI did not switch it on');
  assert((await rest(path, alice.token, { method: 'PUT', body: { shown: false } })).status === 200 && (await register()).signatories.length === 0, 'REST did not switch it off');
  const on = await callTool(writer, 'aimeat_company_update', { company_id: co.id, action: 'signatories_show' });
  assert(!on.isError && (await register()).signatories.length === 1, `mcp show ${on.text.slice(0, 300)}`);
  assert((await verify(co.id, alice.token)).status === 200 && (await notices()).length === 1, 'a renewed check told the owner again');
});

console.log('\nThe statement');

await test('12. a statement with nothing verified is refused; a verified company\'s statement is signed and anyone verifies it', async () => {
  const unknown = await company(alice, { name: 'Ei Tarkistettu Oy', business_id: '2345678-0' });
  expectRefusal(await rest(`/v1/companies/${unknown.id}/statement`, alice.token, { body: {} }), 409, 'NOTHING_VERIFIED');
  const r = await rest(`/v1/companies/${mainId}/statement`, alice.token, { body: { include_signatories: true } });
  assert(r.status === 201, `statement ${show(r)}`);
  const s = r.body.data.statement;
  assert(s.payload.checks.length === 2 && s.payload.signing.confirmed_signatories === 2 && s.payload.signatories.length === 2, `payload ${JSON.stringify(s.payload).slice(0, 400)}`);
  const pub = await rest(`/v1/attestations/${s.id}`, null);
  assert(pub.status === 200 && pub.body.data.verified === true && JSON.stringify(pub.body).includes(ESIMERKKI.businessId), `public verify ${show(pub)}`);
  // The signed record holds a salted digest per signatory, not the names; the names are disclosed beside it.
  const signed = pub.body.data.attestation.payload;
  assert(!('signatories' in signed) && signed.signatories_disclosure?.digests?.length === 2, `the signed record ${JSON.stringify(signed).slice(0, 300)}`);
  assert(!ROWS.some(row => JSON.stringify(signed).includes(row.name)), 'a name is inside the signed record');
  const shown = pub.body.data.disclosure?.signatories as Body[] | null;
  assert(shown?.length === 2 && shown.every(d => ROWS.some(row => row.name === d.name)), `the disclosure ${JSON.stringify(pub.body.data.disclosure)}`);
  for (const d of shown) {
    const entry = { name: d.name, role: d.role, rule: d.rule, extract_date: d.extract_date, confirmed_at: d.confirmed_at };
    const digest = createHash('sha256').update(`${d.salt}\n${canonicalJson(entry)}`).digest('hex');
    assert(signed.signatories_disclosure.digests.includes(digest), `a disclosed entry does not match its signed digest: ${d.name}`);
  }
  const view = await rest(`/v1/companies/${mainId}/verification`, alice.token);
  assert(view.body.data.verification.statements[0]?.id === s.id, `statements ${JSON.stringify(view.body.data.verification.statements)}`);
});

console.log('\nThe delete');

await test('13. DELETE /v1/companies/:id takes the public facts, the booking settings, the booker contacts and the sending identity', async () => {
  const c = await company(alice, { name: `Alice Salon ${stamp}` });
  const facts = {
    time_zone: 'Europe/Helsinki', description: 'A salon for the delete test.',
    contact: { email: `salon${stamp}@example.test` },
    opening_hours: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, [{ from: '09:00', to: '17:00' }]])),
    services: [{ id: 'haircut', name: 'Haircut', duration_minutes: 60, price: { amount: 35, currency: 'EUR' }, bookable: true }],
  };
  const put = await rest(`/v1/companies/${c.id}/public`, alice.token, { method: 'PUT', body: { public_facts: facts } });
  assert(put.status === 200, `facts ${show(put)}`);
  const o = await rest('/v1/organisms', alice.token, { body: { name: `Salon ${stamp}`, description: 'x', type: 'project', join_policy: 'invite_only', visibility: 'private' } });
  assert(o.status === 201, `organism ${show(o)}`);
  const orgId = o.body.data.organism.id;
  const w = await rest(`/v1/organisms/${orgId}/workspaces`, alice.token, { body: { name: 'Bookings', manifest: BOOKING_SPACE_MANIFEST } });
  assert(w.status === 201, `workspace ${show(w)}`);
  const b = await rest(`/v1/companies/${c.id}/public`, alice.token, { method: 'PUT', body: { booking: { enabled: true, workspace: { organism_id: orgId, ws: w.body.data.ws, space: 'bookings' } } } });
  assert(b.status === 200, `booking on ${show(b)}`);

  // A booking with no sign-in, confirmed from the mailed link: this is what keeps a booker contact.
  const from = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
  const slots = await rest(`/v1/public/companies/${c.slug}/slots?service=haircut&from=${from}&to=${to}`, null);
  assert(slots.status === 200 && slots.body.data.slots.length > 0, `slots ${show(slots)}`);
  const email = `booker${stamp}@example.test`;
  const req = await rest(`/v1/public/companies/${c.slug}/bookings`, null, { body: { service_id: 'haircut', start: slots.body.data.slots[0].start, name: 'Dave Booker', email } });
  assert(req.status === 202, `booking request ${show(req)}`);
  const mail = await smtp.waitForMail(email, /booking-confirm\?token=/, 20_000);
  const token = /booking-confirm\?token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] ?? '';
  const conf = await rest('/v1/public/bookings/confirm', null, { body: { token } });
  assert(conf.status === 201, `confirm ${show(conf)}`);

  const smtpSet = await rest(`/v1/companies/${c.id}/smtp`, alice.token, { method: 'PUT', body: { host: '127.0.0.1', port: 2525, username: 'alice', password: 'sender-secret', from_address: `salon${stamp}@example.test` } });
  assert(smtpSet.status === 200, `smtp ${show(smtpSet)}`);
  const page = await rest(`/v1/companies/${c.id}/portfolio`, alice.token, { method: 'PUT', body: { html: '<!DOCTYPE html><html><body><h1>Alice Salon</h1></body></html>' } });
  assert(page.status === 200, `page ${show(page)}`);
  const pageKey = `company/${c.id}/index.html`;

  // Everything is there before the delete.
  const contactsBefore = await contactMonths(storage, alice.ghii, c.id);
  assert(contactsBefore.length === 1, `booker contacts before ${JSON.stringify(contactsBefore)}`);
  assert(!!(await storage.getMemory(alice.ghii, publicFactsKey(c.slug))), 'the public facts record is missing before the delete');
  assert((await storage.listMemoryKeysByPrefix(`${SETTINGS_PREFIX}${c.id}`)).length === 1, 'the booking settings are missing before the delete');
  assert(!!(await storage.getCompanySmtp(c.id)), 'the sending identity is missing before the delete');
  assert(!!(await storage.getStorageFile(alice.ghii, pageKey)), 'the company page is missing before the delete');

  // Another owner and an agent without company:write cannot delete it.
  expectRefusal(await rest(`/v1/companies/${c.id}`, bob.token, { method: 'DELETE' }), 404);
  assert((await rest(`/v1/companies/${c.id}`, readerToken, { method: 'DELETE' })).status === 403, 'an agent without company:write deleted the company');
  assert((await rest(`/v1/companies/${c.id}`, alice.token)).status === 200, 'a refused delete removed the company');

  const del = await rest(`/v1/companies/${c.id}`, alice.token, { method: 'DELETE' });
  assert(del.status === 200 && del.body.data.removed === c.id, `delete ${show(del)}`);
  expectRefusal(await rest(`/v1/companies/${c.id}`, alice.token), 404);
  expectRefusal(await rest(`/v1/public/companies/${c.slug}`, null), 404);
  assert(!(await storage.getMemory(alice.ghii, publicFactsKey(c.slug))), 'the public facts record stayed');
  assert((await storage.listMemoryKeysByPrefix(`${SETTINGS_PREFIX}${c.id}`)).length === 0, 'the booking settings stayed');
  assert((await storage.listMemoryKeysByPrefix(`${CONTACTS_PREFIX}${c.id}`)).length === 0, 'the booker contacts stayed');
  assert(!(await storage.getCompanySmtp(c.id)), 'the company\'s sending identity (host, user, encrypted password) stayed after the company was deleted');
  assert(!(await storage.getStorageFile(alice.ghii, pageKey)), 'the page the company\'s address served stayed after the company was deleted');
  // The booking row itself is the owner's own record in her workspace, which is hers to keep.
  await rest(`/v1/organisms/${orgId}`, alice.token, { method: 'DELETE' });
});

await test('14. deleting a verified company takes its checks and signatories; its signed statement stays verifiable', async () => {
  const s = (await rest(`/v1/companies/${mainId}/verification`, alice.token)).body.data.verification.statements[0];
  const del = await rest(`/v1/companies/${mainId}`, alice.token, { method: 'DELETE' });
  assert(del.status === 200, `delete ${show(del)}`);
  assert(!(await storage.getCompanyVerification(mainId)), 'the checks and signatories of a deleted company are still stored');
  // A statement was given out to be verified later: it is a signed record that does not follow the company.
  const pub = await rest(`/v1/attestations/${s.id}`, null);
  assert(pub.status === 200 && pub.body.data.verified === true, `the statement after the delete ${show(pub)}`);
  // The signatories are people: after the delete their names are no longer shown, only that two were checked.
  assert(!ROWS.some(row => JSON.stringify(pub.body).includes(row.name)), `a signatory's name is still public: ${JSON.stringify(pub.body.data.disclosure)}`);
  const d = pub.body.data.disclosure;
  assert(d && d.signatories === null && d.checked === 2 && /2 signatories/.test(d.note), `the disclosure after the delete ${JSON.stringify(d)}`);
});

await new Promise<void>((r) => node.server.close(() => r()));
await new Promise<void>((r) => registers.close(() => r()));
await smtp.close();
finish();
