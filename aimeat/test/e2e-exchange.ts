/**
 * @file test/e2e-exchange.ts
 * @description E2E for the EXCHANGE loop (TARGET-045): the metered entitlement (G1) + the metered-call
 *   gateway (G2) + the per-app cost surface (G3) + the contract-acceptance mint surface. Proves the full
 *   slice-1 path end-to-end against a real server: a provider publishes a paced extension action;
 *   a consumer ACCEPTS a contract (price read authoritatively from the action, consumer picks only the
 *   budget); each call flows through the gateway — caller debited, provider credited its cut, the platform
 *   rake routed, the budget decremented; the budget CAP hard-stops the call; the cost surface reflects the
 *   spend; the consumer's pause/revoke off-switch blocks calls; and re-accepting resumes (spend carried).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=exchange
 *   (the .env.test.* file turns on the extensions and the EUR test money handler the money tests need)
 * @version-history
 *   2026-12-15 — Rule 2b: refused listings and contracts are read back as absent from the offering list
 *     and the consumer's contracts; a refused call debits nothing; usage terms and a need spec are read back.
 *   2026-11-18 — ODPS v4.2: the document validates whole against the v4.2 schema (the dataAccess and
 *     paymentGateways exclusion and its tripwire are gone), the data holder sits under its language key,
 *     SLA and data quality are named mappings with `default`, and the node stamps 4.2.
 *   2026-11-15 — Audit L047, L048: a missing EUR money handler fails a precondition test instead of
 *     skipping the money and earnings tests; the consumer withdrawing the provider's proposal is 403
 *     FORBIDDEN.
 *   2026-10-27 — A work item or an offering written through the memory routes is not an EXCHANGE record:
 *     not listed, and no contract to a provider that does not own the extension (secaudit2026oct26).
 *   2026-10-27 — A provider accepting a proposal after the consumer paused keeps the pause; after a
 *     revoke it answers 409 CONTRACT_ENDED (secaudit2026oct26).
 *   v1.9.0 — 2026-10-12 — Node 4.0.0 refuses the 3.x morsel price fields (MORSEL_PRICE_REMOVED), so the
 *     fixtures use the 4.0.0 form, which 3.x accepts too: the extension actions state `tollMorsels`, the
 *     app tools `tollMorsels`, the agent-work listing `toll_morsels`, and a need's budget is money. The
 *     morsel-rail offering and contract views are read through assertPacingRail: `toll_morsels` on both
 *     releases, the deprecated `unit`/`basePrice`/`price_per_call` mirrors on 3.x only.
 *   v1.8.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa). Assertions that read the old morsel-price model now read pacing: the
 *     provider is credited the amount less the burn and the rake, an offering states `toll_morsels`,
 *     a free paced tool runs for an uncontracted caller who pays its pacing, and the ODPS plan is free.
 *   v1.7.0 — 2026-10-08 — aiprov D2, D6: REST delivery records how the answer was made. A declaration
 *     the provider's agent may not make is 403 SCOPE_DENIED with the buyer uncharged and the work
 *     open; the same agent saying nothing is stamped model-written; the owner's declaration reaches
 *     the buyer's listing as the embedded record although /v1/provenance/:id is 404 for the buyer; a
 *     malformed block is 400 INVALID_PROVENANCE; another owner's record id is not attached.
 *   v1.6.0 — 2026-09-26 — Agent work obeys the work rule: the provider, holding a contract on their own
 *     agent-work offering, is refused SAME_OWNER_WORK and no work is stored.
 *   v1.5.0 — 2026-09-13 — The ODPS length case asserted the behaviour the write refusal replaced: a new
 *     flagged app-tool manifest past the cap is now refused with 422 ODPS_FIELD_TOO_LONG naming the room
 *     (156) and the length, stored unflagged it passes, and flagged again with the text unchanged it
 *     updates; the reconcile warning, the validator check and the uncut text are asserted as before.
 *   v1.4.0 — 2026-09-13 — ODPS length caps: a usage note that pushes license restrictions past 255
 *     characters still lists, is published whole, draws an ODPS_FIELD_TOO_LONG warning in the reconcile
 *     report, and the schema validator refuses exactly that field.
 *   v1.3.0 — 2026-07-28 — EARNINGS: GET /v1/exchange/earnings — the seller's own accrued payables
 *     (per currency + the per-entry breakdown), the ?status filter, cross-owner isolation and the
 *     unauthenticated refusal. The accrual rail booked these and no route read them.
 *   v1.2.0 — 2026-07-25 — ODPS v4.1 conformance (TARGET-045 §4): provenance + odps authoring block
 *     validated on write, and the projected document checked against the OFFICIAL published schema.
 *   v1.1.0 — 2026-07-20 — Legibility layer: offering detail (I/O schema + recipe + stats), usage terms, need
 *     min-spec, provider consumer-lineage (owner-only), ?stats=1 list.
 *   v1.0.0 — 2026-07-20 — Initial EXCHANGE loop proof (G1+G2+G3 + acceptance surface).
 */
const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';
const NODE_ID = process.env.E2E_NODE_ID ?? 'aimeat-local-001-dev';

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log(`  ✅ ${name}`); }
  catch (err: any) { failed++; console.error(`  ❌ ${name}: ${err.message}`); }
}
function assert(cond: boolean, msg: string) { if (!cond) throw new Error(msg); }
async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}
import * as ed from '@noble/ed25519';
import { parse as parseYaml } from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
const odpsSchema = JSON.parse(readFileSync(new URL('./fixtures/odps-v4.2.schema.json', import.meta.url), 'utf8'));
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
  return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}
async function setupOwner(label: string) {
  const name = `xc${label}${Date.now()}`;
  let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Exchange', password: 'Exchange1234' }) });
  for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Exchange', password: 'Exchange1234' }) }); }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'Exchange1234');
  return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function balance(token: string): Promise<number> {
  const r = await json('/v1/wallet', { headers: auth(token) });
  assert(r.status === 200, `wallet ${r.status}`);
  return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}

console.log('\n=== AIMEAT EXCHANGE E2E (TARGET-045 — G1 entitlement + G2 gateway + G3 cost) ===\n');

// Node 4.0.0 drops the deprecated mirrors of a morsel-rail offering or contract (`unit`, `basePrice`,
// `price_per_call`, `currency`) and keeps `toll_morsels` as the only figure (services/exchange/market.ts
// presentOffering, presentContractTerms). A 3.x node still answers with the mirrors, marked deprecated.
const MIRRORS_GONE = await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN);
/**
 * A morsel-rail offering or contract states `amount` morsels of pacing per use. On 3.x the mirror
 * `priceKey` and `unit: 'morsels'` carry the same amount and are named in `deprecated`; on 4.0.0 they are absent.
 */
function assertPacingRail(x: any, amount: number, priceKey: 'basePrice' | 'price_per_call', label: string) {
  assert(x?.toll_morsels === amount, `${label}: toll_morsels ${amount}: ${JSON.stringify(x)}`);
  if (MIRRORS_GONE) {
    assert(!('unit' in x) && !(priceKey in x) && !('deprecated' in x), `${label}: no 3.x mirrors on 4.0.0: ${JSON.stringify(x)}`);
  } else {
    assert(x.unit === 'morsels' && x[priceKey] === amount && !!x.deprecated?.[priceKey], `${label}: the 3.x mirrors: ${JSON.stringify(x)}`);
  }
}

const EXT = `xchg${Date.now()}`;
const SCRIPTS = { echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }' };
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'exchange e2e provider', author: 'e2e' },
  actions: [
    { id: 'validate', method: 'POST', path: '/validate', script: 'echo',
      input: { type: 'object', properties: { q: { type: 'string' } } },
      output: { type: 'object', properties: { echo: {}, caller: { type: 'string' } } },
      tollMorsels: 10 },
    { id: 'cheap', method: 'POST', path: '/cheap', script: 'echo',
      input: { type: 'object', properties: { q: { type: 'string' } } },
      output: { type: 'object', properties: { echo: {} } },
      tollMorsels: 4 },
    { id: 'money', method: 'POST', path: '/money', script: 'echo', commercial: { payMoney: { amount: 100000, currency: 'EUR' } } },
    { id: 'bundled', method: 'POST', path: '/bundled', script: 'echo', tollMorsels: 5, commercial: { plans: [{ id: 'pack3', model: 'bundle', blockSize: 3, blockPrice: 12 }] } },
    { id: 'subbed', method: 'POST', path: '/subbed', script: 'echo', tollMorsels: 5, commercial: { plans: [{ id: 'basic', model: 'subscription', periodSeconds: 3600, periodPrice: 30, callsPerWindow: 2, windowSeconds: 60 }] } },
    { id: 'free', method: 'POST', path: '/free', script: 'echo' },
  ],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 5000, max_api_calls: 1 },
}, null, 2);

let provider: Awaited<ReturnType<typeof setupOwner>>;
let consumer: Awaited<ReturnType<typeof setupOwner>>;
let operator: Awaited<ReturnType<typeof setupOwner>>;
let appId = '';
let rakePerCall = 0;

await test('Setup: provider installs a paced extension (tollMorsels); consumer registered', async () => {
  operator = await setupOwner('neutral'); // the FIRST owner on a fresh DB auto-becomes operator
  provider = await setupOwner('prov');
  consumer = await setupOwner('cons');
  appId = `${consumer.name}/exchangeapp`;
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ manifest: manifest(EXT), scripts: SCRIPTS }) });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
});

const accept = (token: string, action: string, extra: Record<string, unknown> = {}) =>
  json('/v1/exchange/entitlements', { method: 'POST', headers: auth(token), body: JSON.stringify({ ext: EXT, action, contract_ref: 'c-e2e-1', ...extra }) });
const invoke = (token: string, action: string) =>
  json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify({ hi: 1 }) });
// Rule 2b read twins: the public offering list for one coordinate, and the caller's own contracts.
const listed = async (ext: string, action: string): Promise<any[]> =>
  (await json(`/v1/exchange/offerings?ext=${encodeURIComponent(ext)}&action=${action}`)).body?.data?.offerings ?? [];
const contracts = async (token: string): Promise<any[]> =>
  (await json('/v1/exchange/entitlements', { headers: auth(token) })).body?.data?.entitlements ?? [];

await test('Accept requires auth → 401 without a token', async () => {
  const r = await json('/v1/exchange/entitlements', { method: 'POST', body: JSON.stringify({ ext: EXT, action: 'validate', contract_ref: 'x' }) });
  assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('Accepting a NON-priced action → 400 NOT_PRICED', async () => {
  const r = await accept(consumer.token, 'free');
  assert(r.status === 400, `expected 400, got ${r.status}`);
  assert(r.body?.error?.code === 'NOT_PRICED', `expected NOT_PRICED, got ${JSON.stringify(r.body?.error)}`);
  assert(!(await contracts(consumer.token)).some((e: any) => e.action === 'free'), 'no contract stored for the non-priced action');
});

await test('Consumer accepts a contract → price is authoritative (10), budget is the consumer’s (25)', async () => {
  const r = await accept(consumer.token, 'validate', { cap_units: 25, app_id: appId, price_per_call: 1 /* must be IGNORED */ });
  assert(r.status === 201, `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const e = r.body.data.entitlement;
  assertPacingRail(e, 10, 'price_per_call', 'pacing must come from the provider action (10)');
  assert(e.state === 'active', `state: ${JSON.stringify(e)}`);
  assert(e.budget.cap_units === 25 && e.budget.spent_units === 0, `budget: ${JSON.stringify(e.budget)}`);
  rakePerCall = e.rake_per_call;
  assert(rakePerCall >= 1, `a positive price must carry a rake, got ${rakePerCall}`);
});

// A morsel is pacing, never a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
// arvoa, 2026-10-11). `tollMorsels: 10` is 10 morsels of pacing per call, charged through
// chargePacing: the burn rate's share burns, the contract's rake goes to the operator, and the provider
// is credited the rest. This assertion was `provider +(10−rake)`, the old morsel-price model.
await test('Metered call #1: caller −10 of pacing, provider +(10−burn−rake), budget spent=10', async () => {
  const info = await json('/v1/exchange/info');
  const burnRate = Number(info.body.data.pacing?.burn_rate ?? 0);
  // chargePacing's own rounding: percentFee(amount, rate as a percent) ceils.
  const burn = Math.min(10, Math.ceil(10 * (Math.round(burnRate * 10_000) / 100) / 100));
  const cb = await balance(consumer.token);
  const pb = await balance(provider.token);
  const ob = await balance(operator.token);
  const r = await invoke(consumer.token, 'validate');
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(await balance(consumer.token) === cb - 10, 'consumer debited the 10 morsels of pacing');
  assert(await balance(provider.token) === pb + (10 - burn - rakePerCall),
    `provider credited the pacing less the burn (${burn}) and the rake (${rakePerCall})`);
  const ctx = await json('/v1/wallet/transactions?limit=20', { headers: auth(consumer.token) });
  const crows = (ctx.body.data.transactions ?? ctx.body.data.items ?? []) as any[];
  assert(crows.some(t => t.type === 'pacing_charge') && (burn === 0 || crows.some(t => t.type === 'pacing_burn' && Number(t.amount) === -burn)),
    `the consumer's ledger names the pacing charge and its burn: ${JSON.stringify(crows.slice(0, 4).map(t => ({ type: t.type, amount: t.amount })))}`);

  // WHERE THE RAKE LANDS. Every assertion above reads the two ENDS of the transfer, and the rake
  // itself only ever came out of the accept response body — the node's own arithmetic, echoed back.
  // The operator owner is created at the top of this file and its balance was never read, so a rake
  // that was computed, subtracted from the provider and then dropped on the floor passed every test
  // here. Money that leaves one account has to arrive somewhere, and that is the assertion.
  const oa = await balance(operator.token);
  assert(oa - ob === rakePerCall,
    `the rake of ${rakePerCall} was taken from the provider and the operator received ${oa - ob} (${ob} -> ${oa})`);

  // And it is recorded as what it is, not as an unexplained credit.
  const tx = await json('/v1/wallet/transactions?limit=20', { headers: auth(operator.token) });
  const fees = (tx.body.data.transactions ?? tx.body.data.items ?? []) as any[];
  assert(fees.some(t => t.type === 'marketplace_fee' && Number(t.amount) === rakePerCall),
    `the operator's ledger names the fee: ${JSON.stringify(fees.slice(0, 3).map(t => ({ type: t.type, amount: t.amount })))}`);
});

await test('Metered call #2: budget spent=20, still under the 25 cap', async () => {
  const r = await invoke(consumer.token, 'validate');
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const e = list.body.data.entitlements.find((x: any) => x.action === 'validate');
  assert(e.budget.spent_units === 20 && e.budget.calls === 2, `budget after 2 calls: ${JSON.stringify(e.budget)}`);
});

await test('Budget CAP hard-stops call #3 → 402 BUDGET_EXHAUSTED, no debit', async () => {
  const cb = await balance(consumer.token);
  const r = await invoke(consumer.token, 'validate');
  assert(r.status === 402, `expected 402, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body?.error?.code === 'BUDGET_EXHAUSTED', `expected BUDGET_EXHAUSTED, got ${JSON.stringify(r.body?.error)}`);
  assert(await balance(consumer.token) === cb, 'no morsels moved when the cap is hit');
});

await test('G3 cost surface reflects the contract: 1 contract, morsels spent=20, calls=2', async () => {
  const r = await json(`/v1/apps/cost?app_id=${encodeURIComponent(appId)}`, { headers: auth(consumer.token) });
  assert(r.status === 200, `cost ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const d = r.body.data;
  assert(d.total_contracts === 1, `expected 1 contract, got ${d.total_contracts}`);
  assert(d.totals.morsels.spent_units === 20 && d.totals.morsels.calls === 2, `totals: ${JSON.stringify(d.totals.morsels)}`);
  assert(d.contracts[0].capability === `${EXT}/validate`, `capability label: ${d.contracts[0].capability}`);
});

await test('Another owner cannot see this app’s cost (cross-owner isolation)', async () => {
  const stranger = await setupOwner('str');
  const r = await json(`/v1/apps/cost?app_id=${encodeURIComponent(appId)}`, { headers: auth(stranger.token) });
  assert(r.status === 200, `cost ${r.status}`);
  assert(r.body.data.total_contracts === 0, 'a stranger must see none of the consumer’s contracts');
});

await test('Off-switch: pause a contract → the call is blocked (402 ENTITLEMENT_INACTIVE)', async () => {
  const a = await accept(consumer.token, 'cheap', { app_id: appId }); // uncapped
  assert(a.status === 201, `accept cheap ${a.status}: ${JSON.stringify(a.body?.error)}`);
  const one = await invoke(consumer.token, 'cheap');
  assert(one.status === 200, `cheap call before pause ${one.status}`);
  const off = await json('/v1/exchange/entitlements/off', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ ext: EXT, action: 'cheap', mode: 'pause' }) });
  assert(off.status === 200 && off.body.data.applied, `pause ${off.status}: ${JSON.stringify(off.body)}`);
  const blocked = await invoke(consumer.token, 'cheap');
  assert(blocked.status === 402 && blocked.body?.error?.code === 'ENTITLEMENT_INACTIVE', `expected ENTITLEMENT_INACTIVE, got ${blocked.status}/${JSON.stringify(blocked.body?.error)}`);
});

await test('Re-accepting resumes the contract and carries spend forward', async () => {
  const before = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const prev = before.body.data.entitlements.find((x: any) => x.action === 'cheap');
  const r = await accept(consumer.token, 'cheap', { app_id: appId });
  assert(r.status === 201, `re-accept ${r.status}`);
  assert(r.body.data.entitlement.state === 'active', 'resumed to active');
  assert(r.body.data.entitlement.budget.spent_units === prev.budget.spent_units, 'spend carried forward across re-accept');
  const call = await invoke(consumer.token, 'cheap');
  assert(call.status === 200, `call after resume ${call.status}: ${JSON.stringify(call.body?.error)}`);
});

// ── PRICING MODEL: bundle (N calls per block price) ──
await test('Bundle plan: block of 3 for 12 — call#1 charges 12 (refill), calls #2/#3 free', async () => {
  const a = await accept(consumer.token, 'bundled', { app_id: appId, plan_id: 'pack3', cap_units: 100 });
  assert(a.status === 201 && a.body.data.entitlement.pricing.model === 'bundle', `accept bundle: ${a.status} ${JSON.stringify(a.body?.data?.entitlement?.pricing || a.body?.error)}`);
  const b0 = await balance(consumer.token);
  const c1 = await invoke(consumer.token, 'bundled');
  assert(c1.status === 200, `bundle call1 ${c1.status}`);
  assert(await balance(consumer.token) === b0 - 12, 'call#1 buys the block (−12)');
  const b1 = await balance(consumer.token);
  await invoke(consumer.token, 'bundled');            // call#2 — from quota
  await invoke(consumer.token, 'bundled');            // call#3 — from quota
  assert(await balance(consumer.token) === b1, 'calls #2/#3 draw from the block (free)');
});

await test('Bundle refills: call#4 buys a new block (−12), spend=24 over 4 calls', async () => {
  const b = await balance(consumer.token);
  const c4 = await invoke(consumer.token, 'bundled');
  assert(c4.status === 200 && await balance(consumer.token) === b - 12, 'call#4 refills the block (−12)');
  const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const e = list.body.data.entitlements.find((x: any) => x.action === 'bundled');
  assert(e.budget.spent_units === 24 && e.budget.calls === 4, `bundle budget: ${JSON.stringify(e.budget)}`);
});

// ── PRICING MODEL: subscription (flat period fee + rate limit N/window) ──
await test('Subscription plan: call#1 charges the 30 period fee; call#2 free; call#3 → 429 rate-limited', async () => {
  const a = await accept(consumer.token, 'subbed', { app_id: appId, plan_id: 'basic', cap_units: 100 });
  assert(a.status === 201 && a.body.data.entitlement.pricing.model === 'subscription', `accept sub: ${a.status} ${JSON.stringify(a.body?.data?.entitlement?.pricing || a.body?.error)}`);
  const b0 = await balance(consumer.token);
  const c1 = await invoke(consumer.token, 'subbed');
  assert(c1.status === 200 && await balance(consumer.token) === b0 - 30, 'call#1 buys the period (−30)');
  const b1 = await balance(consumer.token);
  const c2 = await invoke(consumer.token, 'subbed');
  assert(c2.status === 200 && await balance(consumer.token) === b1, 'call#2 is within the paid period (free)');
  const c3 = await invoke(consumer.token, 'subbed');
  assert(c3.status === 429 && c3.body?.error?.code === 'RATE_LIMITED', `call#3 over 2/window → 429, got ${c3.status}/${JSON.stringify(c3.body?.error)}`);
  assert(await balance(consumer.token) === b1, 'the refused call#3 debits nothing');
});

// ── MARKETPLACE: offering (supply) + need (demand) + bid → accept → mint (Phase C) ──
let offeringId = '', needId = '', bidId = '';
let buyer: Awaited<ReturnType<typeof setupOwner>>;

const validTerms = { derivatives: true, resale: false, attribution: true };
await test('Provider lists an OFFERING for its priced action (authoritative price from the action)', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'Y-tunnus validation', description: 'PRH company lookup', tags: ['prh', 'finland'], usage_terms: validTerms }) });
  assert(r.status === 201, `list offering ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const o = r.body.data.offering;
  // The action's pacing amount is authoritative; `unit`/`basePrice` are its deprecated mirrors on 3.x.
  assertPacingRail(o, 10, 'basePrice', 'offering pacing authoritative');
  offeringId = o.offeringId;
});

await test('Legibility gate: listing an action with NO published schema → 400 SCHEMA_REQUIRED', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'money', title: 'no schema', usage_terms: validTerms }) });
  assert(r.status === 400 && r.body?.error?.code === 'SCHEMA_REQUIRED', `expected SCHEMA_REQUIRED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert((await listed(EXT, 'money')).length === 0, 'the refused listing is not in the offering list');
});

await test('Legibility gate: listing WITHOUT usage_terms → 400 USAGE_TERMS_REQUIRED', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'no terms' }) });
  assert(r.status === 400 && r.body?.error?.code === 'USAGE_TERMS_REQUIRED', `expected USAGE_TERMS_REQUIRED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert(!(await listed(EXT, 'validate')).some((o: any) => o.title === 'no terms'), 'the refused listing is not in the offering list');
});

await test('One capability, one listing: the same call offered as BOTH kinds -> 409, naming the first', async () => {
  // The marketplace carried `ext:laake-fi:getPackage` twice — once raw, once as the app-tool bound
  // to it — with two descriptions, two sets of usage terms and two completeness scores for one
  // call. Nothing refused it and nothing connected them, so authoring one left the other bare and
  // a buyer could not tell they were the same thing.
  // Re-listing the same SURFACE is legitimate (that is how a listing is changed), so this offers
  // the same underlying action through the OTHER kind: an app-tool bound to `ext:<EXT>:validate`.
  const manifest = { tools: [{ name: 'dup-tool', description: 'the same call, sold twice',
    action_id: `ext:${EXT}:validate`, tollMorsels: 10,
    inputSchema: { type: 'object', properties: { y: { type: 'string' } } },
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } } } }] };
  const dupApp = `${provider.name}/dup-app`;
  const w = await json('/v1/memory', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ key: `apps.${dupApp}.tools`, value: manifest, visibility: 'private' }) });
  assert(w.status === 201 || w.status === 200, `manifest write ${w.status}`);
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ kind: 'app-tool', app_id: dupApp, tool: 'dup-tool',
      title: 'the same call, listed twice', usage_terms: validTerms }) });
  assert(r.status === 409, `expected 409, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body?.error?.code === 'CAPABILITY_ALREADY_LISTED', `expected CAPABILITY_ALREADY_LISTED, got ${JSON.stringify(r.body?.error)}`);
  assert(String(r.body?.error?.message ?? '').includes(offeringId),
    `the refusal must name the listing that already exists: ${r.body?.error?.message}`);
});

await test('Browse offerings by capability finds the listing (public, no auth)', async () => {
  const r = await json(`/v1/exchange/offerings?ext=${EXT}&action=validate`);
  assert(r.status === 200, `browse ${r.status}`);
  assert(r.body.data.offerings.some((o: any) => o.offeringId === offeringId), `listing not found: ${r.body.data.count}`);
});

await test('A non-owner cannot list someone else’s extension as an offering → 403', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(consumer.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'stolen' }) });
  assert(r.status === 403, `expected 403, got ${r.status}`);
  assert(!(await listed(EXT, 'validate')).some((o: any) => o.title === 'stolen'), 'the refused listing is not in the offering list');
});

await test('Consumer posts a NEED → open, and matches surface the offering', async () => {
  buyer = await setupOwner('buy');
  const r = await json('/v1/exchange/needs', { method: 'POST', headers: auth(buyer.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', description: 'Need Finnish company lookups', app_id: `${buyer.name}/lookup-app`, budget_unit: 'money', budget_cap: 500000 }) });
  assert(r.status === 201, `post need ${r.status}: ${JSON.stringify(r.body?.error)}`);
  needId = r.body.data.need.needId;
  assert(r.body.data.matches.some((o: any) => o.offeringId === offeringId), 'offering should match the need');
});

await test('Open needs are browsable; provider bids on the need', async () => {
  const open = await json('/v1/exchange/needs?open=1');
  assert(open.status === 200 && open.body.data.needs.some((n: any) => n.needId === needId), 'need not in open list');
  const r = await json(`/v1/exchange/needs/${needId}/bids`, { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', offering_id: offeringId, note: 'happy to serve' }) });
  assert(r.status === 201, `bid ${r.status}: ${JSON.stringify(r.body?.error)}`);
  bidId = r.body.data.bid.bidId;
});

await test('Requester accepts the bid → entitlement minted; the metered call then works', async () => {
  const acc = await json(`/v1/exchange/needs/${needId}/bids/${bidId}/accept`, { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ cap_units: 50 }) });
  assert(acc.status === 201, `accept bid ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
  const cb = await balance(buyer.token);
  const call = await invoke(buyer.token, 'validate');
  assert(call.status === 200, `metered call after bid-accept ${call.status}: ${JSON.stringify(call.body?.error)}`);
  assert(await balance(buyer.token) === cb - 10, 'buyer charged the authoritative price under the bid contract');
  const need = await json('/v1/exchange/needs?mine=1', { headers: auth(buyer.token) });
  assert(need.body.data.needs.find((n: any) => n.needId === needId)?.state === 'matched', 'need should be matched');
});

// ── LEGIBILITY LAYER: offering detail (I/O schema + recipe + stats), usage terms, need spec, provider lineage ──
await test('Offering DETAIL exposes the I/O schema, call recipe, and usage stats', async () => {
  const r = await json(`/v1/exchange/offerings/${offeringId}`);
  assert(r.status === 200, `detail ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const d = r.body.data;
  assert(d.offering?.offeringId === offeringId, 'detail returns the offering');
  assert(d.capability && typeof d.capability.output_schema === 'object', 'detail carries the action output schema');
  assert(d.call_recipe?.method === 'POST' && d.call_recipe.url === `/v1/ext/${EXT}/validate`, `call recipe: ${JSON.stringify(d.call_recipe)}`);
  // 'validate' was consumed by the capped consumer (2 calls) + the bid buyer (1 call) → real usage across ≥2 consumers.
  assert(d.stats.totalCalls >= 3, `stats.totalCalls should reflect metered use, got ${d.stats.totalCalls}`);
  assert(d.stats.consumers >= 2, `stats.consumers should count distinct consumers, got ${d.stats.consumers}`);
});

await test('Offering carries provider USAGE TERMS (derivatives/resale/attribution)', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'cheap', title: 'Cheap feed', usage_terms: { derivatives: true, resale: false, attribution: true, note: 'internal analytics' } }) });
  assert(r.status === 201, `list w/ terms ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const ut = r.body.data.offering.usageTerms;
  assert(ut && ut.derivatives === true && ut.resale === false && ut.attribution === true, `usage terms roundtrip: ${JSON.stringify(ut)}`);
  const d = await json(`/v1/exchange/offerings/${r.body.data.offering.offeringId}`);
  const sut = d.body?.data?.offering?.usageTerms;
  assert(sut?.resale === false && sut?.note === 'internal analytics', `stored usage terms on the detail read: ${JSON.stringify(sut)}`);
});

await test('Need carries a MIN-SPEC (required fields + format) so a provider can judge fit', async () => {
  const r = await json('/v1/exchange/needs', { method: 'POST', headers: auth(buyer.token),
    body: JSON.stringify({ description: 'Company registry with VAT status', app_id: `${buyer.name}/vat-app`, spec: { requiredFields: ['name', 'vatValid'], format: 'JSON { name, vatValid }', inputSchema: { type: 'object', properties: { businessId: { type: 'string' } } }, outputSchema: { type: 'object', properties: { name: {}, vatValid: { type: 'boolean' } } } }, budget_unit: 'money', budget_cap: 400000 }) });
  assert(r.status === 201, `need w/ spec ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const s = r.body.data.need.spec;
  assert(s && Array.isArray(s.requiredFields) && s.requiredFields.includes('vatValid') && s.format, `need spec roundtrip: ${JSON.stringify(s)}`);
  assert(s.inputSchema && s.outputSchema && s.outputSchema.properties, `need I/O interface schema roundtrip: ${JSON.stringify({ i: s.inputSchema, o: s.outputSchema })}`);
  const mine = await json('/v1/exchange/needs?mine=1', { headers: auth(buyer.token) });
  const stored = (mine.body?.data?.needs ?? []).find((n: any) => n.needId === r.body.data.need.needId);
  assert(stored?.spec?.requiredFields?.includes('vatValid'), `stored need spec on the buyer's read: ${JSON.stringify(stored?.spec)}`);
});

await test('A need of a person names no app, and the public list shows the account that asks', async () => {
  const r = await json('/v1/exchange/needs', { method: 'POST', headers: auth(buyer.token),
    body: JSON.stringify({ description: 'orphan need with no app', budget_unit: 'money', budget_cap: 100000 }) });
  assert(r.status === 201 && r.body?.data?.need?.appId === null, `expected a need with no app, got ${r.status}/${JSON.stringify(r.body?.error ?? r.body?.data?.need)}`);
  const row = (await json('/v1/exchange/needs?open=1&limit=200')).body?.data?.needs?.find((n: any) => n.needId === r.body.data.need.needId);
  assert(row && row.appContext === null && row.requesterOwner === buyer.name, `the public row: ${JSON.stringify(row)}`);
});

await test('Provider LINEAGE: the offering owner sees who holds contracts; a stranger gets 404', async () => {
  const mine = await json(`/v1/exchange/offerings/${offeringId}/consumers`, { headers: auth(provider.token) });
  assert(mine.status === 200, `consumers ${mine.status}: ${JSON.stringify(mine.body?.error)}`);
  assert(mine.body.data.consumers.length >= 2, `provider should see its consumers, got ${mine.body.data.consumers.length}`);
  assert(mine.body.data.consumers.some((c: any) => c.calls >= 1), 'a consumer row should carry its call count');
  const stranger = await json(`/v1/exchange/offerings/${offeringId}/consumers`, { headers: auth(consumer.token) });
  assert(stranger.status === 404, `a non-owner must not read the lineage, got ${stranger.status}`);
});

await test('Offerings list with ?stats=1 folds usage into each listing', async () => {
  const r = await json('/v1/exchange/offerings?stats=1');
  assert(r.status === 200, `list+stats ${r.status}`);
  const o = r.body.data.offerings.find((x: any) => x.offeringId === offeringId);
  assert(o && o.stats && typeof o.stats.totalCalls === 'number', `stats folded into list: ${JSON.stringify(o?.stats)}`);
});

// ── MONEY unit (real currency via the accrual rail) — needs a EUR money handler (test.money in E2E) ──
let moneyEnabled = false;
try {
  // The node's own handlers are on the profile of the signed-in checkout (UCP 2026-04-08).
  const ucp = await fetch(`${BASE}/.well-known/ucp/2026-04-08`).then((r) => r.json()) as any;
  moneyEnabled = (ucp.ucp?.payment_handlers || []).some((h: any) =>
    Array.isArray(h.currencies) && h.currencies.includes('EUR'));
} catch { /* leave false */ }

// A precondition, not a skip: without a EUR handler the money rail and the earnings owner-scope
// tests below cannot run, and a run that silently skipped them would report green.
await test('Precondition: a EUR money handler is registered (AIMEAT_TEST_MONEY_HANDLER=true)', async () => {
  assert(moneyEnabled, 'no EUR payment handler on /.well-known/ucp; run through test/run-e2e-ci.ts with an .env.test.* file');
});
{
  await test('Accept a MONEY-priced contract → unit=money, authoritative EUR price, budget in micros', async () => {
    const r = await accept(consumer.token, 'money', { cap_units: 250000, app_id: appId }); // 0.25 EUR cap
    assert(r.status === 201, `accept money ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const e = r.body.data.entitlement;
    assert(e.unit === 'money' && e.currency === 'EUR', `unit/currency: ${JSON.stringify(e)}`);
    assert(e.price_per_call === 100000, `authoritative EUR price (100000 micros), got ${e.price_per_call}`);
    assert(e.budget.cap_units === 250000 && e.budget.spent_units === 0, `budget: ${JSON.stringify(e.budget)}`);
  });

  await test('Metered MONEY call: real EUR accrues off-ledger (morsels UNCHANGED), budget spent=100000', async () => {
    const cb = await balance(consumer.token);          // morsel balance must not move — money is off-ledger
    const r = await invoke(consumer.token, 'money');
    assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(await balance(consumer.token) === cb, 'money settles off the morsel ledger — morsels unchanged');
    const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
    const e = list.body.data.entitlements.find((x: any) => x.action === 'money');
    assert(e.budget.spent_units === 100000 && e.budget.calls === 1, `budget after 1 money call: ${JSON.stringify(e.budget)}`);
  });

  await test('MONEY budget cap hard-stops: 2nd call ok (0.20/0.25), 3rd → 402 BUDGET_EXHAUSTED', async () => {
    const two = await invoke(consumer.token, 'money');   // spent -> 200000, under 250000
    assert(two.status === 200, `2nd money call ${two.status}`);
    const three = await invoke(consumer.token, 'money'); // 300000 > 250000 cap → denied
    assert(three.status === 402 && three.body?.error?.code === 'BUDGET_EXHAUSTED', `expected BUDGET_EXHAUSTED, got ${three.status}/${JSON.stringify(three.body?.error)}`);
  });

  await test('G3 cost surface splits money vs morsels: money spent=200000, 2 calls', async () => {
    const r = await json(`/v1/apps/cost?app_id=${encodeURIComponent(appId)}`, { headers: auth(consumer.token) });
    assert(r.status === 200, `cost ${r.status}`);
    assert(r.body.data.totals.money.spent_units === 200000 && r.body.data.totals.money.calls === 2, `money totals: ${JSON.stringify(r.body.data.totals.money)}`);
  });

  // ── EARNINGS: the other half of the money rail — what the accrual actually owes the SELLER ──
  // The consumer's side of a money call was already readable (budget spent). The provider's side was
  // booked as a payable and read by nothing, so a seller could see that they had been used and not
  // that they had been paid.
  await test('EARNINGS: the seller reads what the money calls accrued — 2 pending EUR entries, net of rake', async () => {
    const rake = ((await json('/v1/exchange/info')).body.data.rake_percent) || 5;
    const net = 100000 - Math.ceil(100000 * rake / 100);
    const r = await json('/v1/exchange/earnings', { headers: auth(provider.token) });
    assert(r.status === 200, `earnings ${r.status}: ${JSON.stringify(r.body?.error)}`);
    const d = r.body.data;
    assert(d.seller === `${provider.name}@${NODE_ID}`, `earnings are owner-scoped, got seller=${d.seller}`);
    const eur = d.currencies?.EUR;
    assert(!!eur, `expected an EUR accrual, got ${JSON.stringify(d.currencies)}`);
    assert(eur.entries === 2, `2 money calls → 2 payable entries, got ${eur.entries}`);
    assert(eur.pending === 2 * net, `pending must be the net of rake (2×${net}), got ${eur.pending}`);
    assert(eur.settled === 0, `nothing is settled yet (this surface only makes the accrual readable), got ${eur.settled}`);
    assert(Array.isArray(d.entries) && d.entries.length === 2, `per-contract breakdown behind the figure: ${JSON.stringify(d.entries)}`);
    assert(d.entries.every((e: any) => e.status === 'pending' && e.amount === net && e.tracking_code), `entry shape: ${JSON.stringify(d.entries[0])}`);
    assert(d.entries.some((e: any) => e.buyer === `${consumer.name}@${NODE_ID}`), `the buyer is named on the entry: ${JSON.stringify(d.entries.map((e: any) => e.buyer))}`);
  });

  await test('EARNINGS: ?status=settled filters — none of this accrual is settled', async () => {
    const r = await json('/v1/exchange/earnings?status=settled', { headers: auth(provider.token) });
    assert(r.status === 200, `earnings filtered ${r.status}`);
    assert(r.body.data.count === 0, `no settled entries yet, got ${r.body.data.count}`);
  });

  await test('EARNINGS: the BUYER who paid reads none of the seller’s accrual (owner-scoped, not client-supplied)', async () => {
    const r = await json('/v1/exchange/earnings', { headers: auth(consumer.token) });
    assert(r.status === 200, `earnings ${r.status}`);
    assert(r.body.data.count === 0, `the buyer must read none of the provider's payables, got ${r.body.data.count}`);
    assert(!r.body.data.currencies?.EUR, `and no EUR total: ${JSON.stringify(r.body.data.currencies)}`);
  });
}

await test('EARNINGS requires auth → 401 without a token', async () => {
  const r = await json('/v1/exchange/earnings');
  assert(r.status === 401, `expected 401, got ${r.status}`);
});

// ── GAP 1: APP-TOOL OFFERINGS (cross-app selling) — pinned interface + metered call + freeze ──
// A provider APP sells one of its tools (e.g. getCompanyBrief) as a durable metered offering. The tool binds
// to a capability; a consumer contracts it and calls it repeatedly, metered + raked, routed to a PINNED
// interface version so the provider can ship new app versions without breaking the integration.
const APP_ID = 'briefapp';
const IN_SCHEMA = { type: 'object', properties: { businessId: { type: 'string' } } };
const OUT_SCHEMA = { type: 'object', properties: { echo: {}, caller: { type: 'string' } } };
const capId = `ext:${EXT}:free`; // the auto-aggregated capability wrapping the unpriced `free` echo action
let appToolOfferingId = '';

const writeManifest = (token: string, tools: unknown[]) =>
  json('/v1/memory', { method: 'POST', headers: auth(token),
    body: JSON.stringify({ key: `apps.${APP_ID}.tools`, visibility: 'public', value: { version: 1, tools } }) });
const listAppTool = (token: string, body: Record<string, unknown>) =>
  json('/v1/exchange/offerings', { method: 'POST', headers: auth(token), body: JSON.stringify({ kind: 'app-tool', app_id: APP_ID, ...body }) });
const callTool = (token: string, tool = 'getbrief') =>
  json(`/v1/apps/${provider.name}/${APP_ID}/webmcp/tools/${tool}`, { method: 'POST', headers: auth(token), body: JSON.stringify({ input: { businessId: '2145874-6' } }) });

await test('Setup: aggregate the backing capability + provider publishes an app-tool manifest', async () => {
  // The metered call routes to the tool's bound capability; aggregation turns the unpriced `free` ext action
  // into a callable capability (`ext:{EXT}:free`). Operator-only — the first owner is operator on a fresh DB.
  const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(operator.token) });
  assert(agg.status === 200, `aggregate ${agg.status}: ${JSON.stringify(agg.body?.error)} — first owner must be operator`);
  const cap = await json(`/v1/capabilities/${encodeURIComponent(capId)}`);
  assert(cap.status === 200 && cap.body.data?.callable, `backing capability ${capId} must exist + be callable: ${cap.status}`);
  // A well-formed sellable tool + a couple of gate-probe tools.
  const w = await writeManifest(provider.token, [
    { name: 'getbrief', description: 'Company brief', action_id: capId, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA,
      tollMorsels: 8, plans: [{ id: 'pack5', model: 'bundle', blockSize: 5, blockPrice: 30 }] },
    { name: 'noout', description: 'missing output schema', action_id: capId, inputSchema: IN_SCHEMA, tollMorsels: 3 },
    { name: 'unbound', description: 'no binding', inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA, tollMorsels: 3 },
  ]);
  assert(w.status === 200 || w.status === 201, `write manifest ${w.status}: ${JSON.stringify(w.body?.error)}`);
});

await test('List an app-tool offering → kind=app-tool, pinned interface v1, authoritative price 8', async () => {
  const r = await listAppTool(provider.token, { tool: 'getbrief', title: 'Company brief', usage_terms: validTerms, tags: ['prh', 'brief'] });
  assert(r.status === 201, `list app-tool ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const o = r.body.data.offering;
  assert(o.kind === 'app-tool' && o.surface?.ifaceVersion === 1, `kind/surface: ${JSON.stringify(o.surface)}`);
  assertPacingRail(o, 8, 'basePrice', 'authoritative pacing');
  assert(o.ext === `apptool:${provider.name}/${APP_ID}` && o.action === 'getbrief', `coordinate: ${o.ext}/${o.action}`);
  appToolOfferingId = o.offeringId;
});

await test('Legibility gate (app-tool): a tool with no outputSchema → 400 SCHEMA_REQUIRED', async () => {
  const r = await listAppTool(provider.token, { tool: 'noout', usage_terms: validTerms });
  assert(r.status === 400 && r.body?.error?.code === 'SCHEMA_REQUIRED', `expected SCHEMA_REQUIRED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert((await listed(`apptool:${provider.name}/${APP_ID}`, 'noout')).length === 0, 'the refused app-tool listing is not in the offering list');
});

await test('Legibility gate (app-tool): listing without usage_terms → 400 USAGE_TERMS_REQUIRED', async () => {
  const r = await listAppTool(provider.token, { tool: 'getbrief' });
  assert(r.status === 400 && r.body?.error?.code === 'USAGE_TERMS_REQUIRED', `expected USAGE_TERMS_REQUIRED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  const same = await listed(`apptool:${provider.name}/${APP_ID}`, 'getbrief');
  assert(same.length === 1 && same[0].offeringId === appToolOfferingId, `only the earlier getbrief listing stays: ${same.length}`);
});

await test('An unbound (no action_id) tool cannot be offered as a metered service → 400 TOOL_UNBOUND', async () => {
  const r = await listAppTool(provider.token, { tool: 'unbound', usage_terms: validTerms });
  assert(r.status === 400 && r.body?.error?.code === 'TOOL_UNBOUND', `expected TOOL_UNBOUND, got ${r.status}/${JSON.stringify(r.body?.error)}`);
});

await test('Offering DETAIL exposes the PINNED interface schema + the WebMCP call recipe', async () => {
  const r = await json(`/v1/exchange/offerings/${appToolOfferingId}`);
  assert(r.status === 200, `detail ${r.status}`);
  const d = r.body.data;
  assert(d.capability?.kind === 'app-tool' && d.capability.iface_version === 1, `pinned iface in detail: ${JSON.stringify(d.capability)}`);
  assert(typeof d.capability.output_schema === 'object' && d.capability.output_schema.properties, 'detail carries the frozen output schema');
  assert(d.call_recipe?.url === `/v1/apps/${provider.name}/${APP_ID}/webmcp/tools/getbrief`, `call recipe url: ${d.call_recipe?.url}`);
});

// A tool with only a 3.x `price.morsels` is FREE with that much pacing (ruling decision-morseli-on-
// tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). It asserted a 402 before, the old morsel-price model; the
// uncontracted call now runs and is charged its 8 morsels of pacing, never handed over for nothing.
await test('A non-contracted caller of the free, paced tool is charged its pacing, and the tool runs', async () => {
  // A caller of its own, so the consumer's balance stays as the budget tests below count it.
  const walkIn = await setupOwner('walk');
  const cb = await balance(walkIn.token);
  const r = await callTool(walkIn.token);
  assert(r.status === 200, `expected 200 without a contract, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.pacing?.morsels === 8, `the receipt names the pacing: ${JSON.stringify(r.body.data.pacing)}`);
  assert(await balance(walkIn.token) === cb - 8, 'the caller paid the 8 morsels of pacing');
});

await test('Consumer contracts the app-tool offering (by offering_id) → entitlement pinned to v1', async () => {
  const r = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token),
    body: JSON.stringify({ offering_id: appToolOfferingId, cap_units: 20, app_id: appId }) });
  assert(r.status === 201, `contract ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const e = r.body.data.entitlement;
  assertPacingRail(e, 8, 'price_per_call', 'entitlement');
  assert(e.state === 'active', `entitlement: ${JSON.stringify(e)}`);
  assert(e.surface?.kind === 'app-tool' && e.surface.ifaceVersion === 1, `pinned surface: ${JSON.stringify(e.surface)}`);
});

// The provider's credit was `8 − rake` (the old morsel-price model); the 8 is pacing now, so the burn
// rate's share burns as well (chargePacing).
await test('Metered app-tool call: caller −8 of pacing, provider +(8−burn−rake), routed to pinned v1, budget spent=8', async () => {
  const info = await json('/v1/exchange/info');
  const burnRate = Number(info.body.data.pacing?.burn_rate ?? 0);
  const burn = Math.min(8, Math.ceil(8 * (Math.round(burnRate * 10_000) / 100) / 100));
  const cb = await balance(consumer.token);
  const pb = await balance(provider.token);
  const r = await callTool(consumer.token);
  assert(r.status === 200, `metered call ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.metered === true && r.body.data.iface_version === 1, `metered/pinned in response: ${JSON.stringify({ metered: r.body.data.metered, v: r.body.data.iface_version })}`);
  const fee = Math.min(8 - burn, Math.ceil(8 * 5 / 100)); // default 5% rake, ceils
  assert(await balance(consumer.token) === cb - 8, 'consumer debited the 8 morsels of pacing');
  assert(await balance(provider.token) === pb + (8 - burn - fee), `provider credited the pacing less burn ${burn} and rake ${fee}`);
});

await test('App-tool budget CAP hard-stops: after 2 calls (16/20), the 3rd → 402 BUDGET_EXHAUSTED', async () => {
  const two = await callTool(consumer.token);       // spent → 16, under 20
  assert(two.status === 200, `2nd app-tool call ${two.status}: ${JSON.stringify(two.body?.error)}`);
  const cb = await balance(consumer.token);
  const three = await callTool(consumer.token);      // 24 > 20 cap → denied, no debit
  assert(three.status === 402 && three.body?.error?.code === 'BUDGET_EXHAUSTED', `expected BUDGET_EXHAUSTED, got ${three.status}/${JSON.stringify(three.body?.error)}`);
  assert(await balance(consumer.token) === cb, 'no morsels move when the app-tool budget cap is hit');
});

await test('Provider lineage reflects the app-tool consumer (calls + spend)', async () => {
  const r = await json(`/v1/exchange/offerings/${appToolOfferingId}/consumers`, { headers: auth(provider.token) });
  assert(r.status === 200, `consumers ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.consumers.some((c: any) => c.calls >= 2), `app-tool consumer lineage: ${JSON.stringify(r.body.data.consumers)}`);
});

await test('A contract holder who runs out of morsels hears 402 INSUFFICIENT_MORSELS naming the daily allowance and the pacing pack on sale', async () => {
  const set = (morsels: number, price: number) => json('/v1/admin/config', { method: 'PUT', headers: auth(operator.token),
    body: JSON.stringify({ changes: [
      { path: 'morsel_policy.pacing_pack_morsels', value: morsels },
      { path: 'morsel_policy.pacing_pack_price', value: price },
      { path: 'morsel_policy.pacing_pack_currency', value: 'EUR' },
    ] }) });
  const on = await set(50, 2_000_000);
  assert(on.status === 200 && !on.body?.data?.errors, `pack on sale: ${on.status} ${JSON.stringify(on.body?.error ?? on.body?.data?.errors)}`);
  try {
    const broke = await setupOwner('broke');
    const c = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(broke.token),
      body: JSON.stringify({ offering_id: appToolOfferingId, cap_units: 100_000 }) });
    assert(c.status === 201, `contract ${c.status}: ${JSON.stringify(c.body?.error)}`);
    let last: any = null;
    for (let i = 0; i < 40; i++) {
      last = await callTool(broke.token);
      if (last.status !== 200) break;
    }
    assert(last.status === 402 && last.body?.error?.code === 'INSUFFICIENT_MORSELS', `ran out: ${last.status} ${JSON.stringify(last.body?.error)}`);
    const msg = String(last.body.error.message);
    assert(/daily allowance/i.test(msg) && /50 morsels/.test(msg) && /2\.00 EUR/.test(msg), `the sentence names the allowance and the pack: ${msg}`);
    const topup = (last.body.accepts ?? []).find((a: any) => a.scheme === 'aimeat-morsel-topup');
    assert(topup?.checkout_item?.kind === 'pacing-pack' && topup.price?.amount === 2_000_000, `accepts[] carries the pack: ${JSON.stringify(topup)}`);
  } finally {
    await set(0, 0);
  }
});

await test('FREEZE: re-list with an UNCHANGED interface is idempotent (still v1)', async () => {
  const r = await listAppTool(provider.token, { tool: 'getbrief', usage_terms: validTerms });
  assert(r.status === 201 && r.body.data.offering.surface.ifaceVersion === 1, `unchanged relist should stay v1, got ${r.body.data.offering.surface?.ifaceVersion}`);
});

await test('FREEZE: a schema change mints interface v2; the consumer’s contract stays pinned to v1', async () => {
  // Provider ships a new interface (adds an output field) — the app product evolves.
  const w = await writeManifest(provider.token, [
    { name: 'getbrief', description: 'Company brief v2', action_id: capId, inputSchema: IN_SCHEMA,
      outputSchema: { type: 'object', properties: { echo: {}, caller: { type: 'string' }, score: { type: 'number' } } },
      tollMorsels: 8, plans: [{ id: 'pack5', model: 'bundle', blockSize: 5, blockPrice: 30 }] },
  ]);
  assert(w.status === 200 || w.status === 201, `rewrite manifest ${w.status}`);
  const r = await listAppTool(provider.token, { tool: 'getbrief', usage_terms: validTerms });
  assert(r.status === 201 && r.body.data.offering.surface.ifaceVersion === 2, `schema change should mint v2, got ${r.body.data.offering.surface?.ifaceVersion}`);
  // The consumer's existing contract is still pinned to v1 (the freeze) — a NEW contract would get v2.
  const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const e = list.body.data.entitlements.find((x: any) => x.action === 'getbrief');
  assert(e?.surface?.ifaceVersion === 1, `consumer contract must stay pinned to v1 after provider ships v2, got ${e?.surface?.ifaceVersion}`);
});

// ── RENEGOTIATION (proposals) + HISTORY + NEEDS APP-CONTEXT ──
const consumerGaii = `${consumer.name}@${NODE_ID}`;
const propose = (token: string, body: Record<string, unknown>) =>
  json('/v1/exchange/proposals', { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
let propId = '';

await test('A non-party cannot propose a change to a contract → 403/404', async () => {
  // `buyer` is party to its OWN bid contract, but NOT to the consumer's 'cheap' contract → must be refused.
  const r = await propose(buyer.token, { consumer_gaii: consumerGaii, ext: EXT, action: 'cheap', new_price_per_call: 9 });
  assert(r.status === 403 || r.status === 404, `a non-party must not propose, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

await test('Provider proposes a price change on the consumer’s contract → pending + a message is delivered', async () => {
  const r = await propose(provider.token, { consumer_gaii: consumerGaii, ext: EXT, action: 'cheap', new_price_per_call: 6, note: 'Upstream API got pricier' });
  assert(r.status === 201, `propose ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const p = r.body.data.proposal;
  assert(p.status === 'pending' && p.proposed_by === 'provider' && p.new_price_per_call === 6, `proposal: ${JSON.stringify(p)}`);
  assert(p.current_terms.pricePerCall === 4, `current terms snapshot: ${JSON.stringify(p.current_terms)}`);
  propId = p.proposal_id;
  // The counterparty (consumer) receives an inbox message about it.
  const inbox = await json('/v1/messages/inbox', { headers: auth(consumer.token) });
  assert(inbox.status === 200 && JSON.stringify(inbox.body).includes('contract change proposed'), 'consumer should get a proposal message in their inbox');
});

await test('The proposer cannot accept their own proposal; only the counterparty can', async () => {
  const r = await json(`/v1/exchange/proposals/${propId}/accept`, { method: 'POST', headers: auth(provider.token), body: '{}' });
  assert(r.status === 403, `proposer accepting must 403, got ${r.status}`);
});

await test('Consumer sees the incoming proposal in their list', async () => {
  const r = await json('/v1/exchange/proposals', { headers: auth(consumer.token) });
  assert(r.status === 200 && r.body.data.proposals.some((p: any) => p.proposal_id === propId && p.status === 'pending'), 'proposal not in consumer list');
});

await test('Consumer ACCEPTS → contract supersedes at the new price (6); the old one is archived to history', async () => {
  const r = await json(`/v1/exchange/proposals/${propId}/accept`, { method: 'POST', headers: auth(consumer.token), body: '{}' });
  assert(r.status === 200, `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assertPacingRail(r.body.data.entitlement, 6, 'price_per_call', 'new pacing should be 6');
  assert(r.body.data.entitlement.budget.spent_units === 0, 'renegotiated contract starts a fresh meter');
  // The live contract now paces at 6.
  const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const e = list.body.data.entitlements.find((x: any) => x.action === 'cheap');
  assertPacingRail(e, 6, 'price_per_call', 'live contract must be 6');
  // The old contract (4) is in history.
  const hist = await json('/v1/exchange/entitlements/history', { headers: auth(consumer.token) });
  assert(hist.status === 200, `history ${hist.status}`);
  const old = hist.body.data.history.find((h: any) => h.action === 'cheap' && h.archive_reason === 'superseded');
  assert(!!old, `superseded old contract not in history: ${JSON.stringify(hist.body.data.history)}`);
  assertPacingRail(old, 4, 'price_per_call', 'the superseded contract');
});

await test('A metered call after renegotiation is priced at the NEW rate (6)', async () => {
  // The renegotiated price (6) is what the gateway charges. Prove it robustly against the long suite's
  // depleted balance: either the call succeeds and debits exactly 6, or it is refused for insufficient
  // funds with a message that states the 6-morsel price — both confirm the new rate is in force.
  const cb = await balance(consumer.token);
  const r = await invoke(consumer.token, 'cheap');
  if (r.status === 200) {
    assert(await balance(consumer.token) === cb - 6, `the renegotiated price (6) is charged, balance moved ${cb - await balance(consumer.token)}`);
  } else {
    assert(r.status === 402 && /6 morsels/.test(JSON.stringify(r.body?.error)), `expected a 6-morsel charge or a 6-morsel insufficient-funds notice, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  }
});

await test('Provider’s history view also shows the superseded contract', async () => {
  const r = await json('/v1/exchange/provider/history', { headers: auth(provider.token) });
  assert(r.status === 200, `provider history ${r.status}`);
  const old = r.body.data.history.find((h: any) => h.action === 'cheap');
  assert(!!old, `provider history: ${JSON.stringify(r.body.data.history)}`);
  assertPacingRail(old, 4, 'price_per_call', 'provider history');
});

await test('DECLINE: a new proposal declined by the consumer leaves the contract unchanged', async () => {
  const p = await propose(provider.token, { consumer_gaii: consumerGaii, ext: EXT, action: 'cheap', new_price_per_call: 5 });
  const id = p.body.data.proposal.proposal_id;
  const dec = await json(`/v1/exchange/proposals/${id}/decline`, { method: 'POST', headers: auth(consumer.token), body: '{}' });
  assert(dec.status === 200 && dec.body.data.proposal.status === 'declined', `decline ${dec.status}`);
  const list = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
  const e = list.body.data.entitlements.find((x: any) => x.action === 'cheap');
  assertPacingRail(e, 6, 'price_per_call', 'declined proposal must not change the pacing (still 6)');
});

await test('WITHDRAW: the proposer can withdraw their own pending proposal', async () => {
  const p = await propose(provider.token, { consumer_gaii: consumerGaii, ext: EXT, action: 'cheap', new_price_per_call: 7 });
  const id = p.body.data.proposal.proposal_id;
  // The counterparty cannot erase a proposal the other side is waiting on.
  const byConsumer = await json(`/v1/exchange/proposals/${id}/withdraw`, { method: 'POST', headers: auth(consumer.token), body: '{}' });
  assert(byConsumer.status === 403 && byConsumer.body?.error?.code === 'FORBIDDEN',
    `the consumer withdrawing the provider's proposal: ${byConsumer.status} ${JSON.stringify(byConsumer.body?.error)}`);
  const wd = await json(`/v1/exchange/proposals/${id}/withdraw`, { method: 'POST', headers: auth(provider.token), body: '{}' });
  assert(wd.status === 200 && wd.body.data.proposal.status === 'withdrawn', `withdraw ${wd.status}`);
  const cannotAccept = await json(`/v1/exchange/proposals/${id}/accept`, { method: 'POST', headers: auth(consumer.token), body: '{}' });
  assert(cannotAccept.status === 404, 'a withdrawn proposal cannot be accepted');
});

await test('Needs carry usage-intent + an appContext field (provider can judge who they’d serve)', async () => {
  const r = await json('/v1/exchange/needs', { method: 'POST', headers: auth(buyer.token),
    body: JSON.stringify({ description: 'Company registry lookups for a CRM enrichment app', app_id: `${buyer.name}/crm-enrich`, usage_intent: 'Enrich CRM contacts nightly; internal use only, no resale', budget_unit: 'money', budget_cap: 400000 }) });
  assert(r.status === 201, `need w/ intent ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.need.usageIntent && r.body.data.need.usageIntent.includes('CRM'), `usageIntent roundtrip: ${r.body.data.need.usageIntent}`);
  const list = await json('/v1/exchange/needs?open=1');
  const n = list.body.data.needs.find((x: any) => x.needId === r.body.data.need.needId);
  assert(n && 'appContext' in n && n.usageIntent, `enriched need must carry usageIntent + appContext field: ${JSON.stringify({ ac: n?.appContext, ui: n?.usageIntent })}`);
});

// ── AGENT WORK (async third surface — metered per delivered task, Gap 2) ──
let awOfferingId = '', awWorkId = '', awRake = 5;
await test('Provider registers a worker agent + lists an AGENT-WORK offering (task type, priced)', async () => {
  const reg = await json('/v1/agents', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ name: 'worker', owner: provider.name, capabilities: ['actions'] }) });
  assert(reg.status === 201, `agent register ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  awRake = ((await json('/v1/exchange/info')).body.data.rake_percent) || 5;
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ kind: 'agent-work', agent_name: 'worker', task_type: 'summarize', title: 'Doc summarization',
      toll_morsels: 12, usage_terms: validTerms,
      input_schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
      output_schema: { type: 'object', properties: { summary: { type: 'string' } } } }) });
  assert(r.status === 201, `list agent-work ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const o = r.body.data.offering;
  assert(o.kind === 'agent-work' && o.surface?.kind === 'agent-work' && o.surface.taskType === 'summarize', `surface: ${JSON.stringify(o.surface)}`);
  assertPacingRail(o, 12, 'basePrice', 'agent-work pacing');
  assert(o.ext === `agentwork:${provider.name}/worker` && o.action === 'summarize', `coordinate: ${JSON.stringify({ ext: o.ext, action: o.action })}`);
  assert(o.taskSpec && o.taskSpec.inputSchema && o.taskSpec.outputSchema, `task spec stored: ${JSON.stringify(o.taskSpec)}`);
  awOfferingId = o.offeringId;
});

await test('Agent-work legibility gate: no output schema → 400 SCHEMA_REQUIRED', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ kind: 'agent-work', agent_name: 'worker', task_type: 'noout', toll_morsels: 5, usage_terms: validTerms, input_schema: { type: 'object', properties: { x: {} } } }) });
  assert(r.status === 400 && r.body?.error?.code === 'SCHEMA_REQUIRED', `expected SCHEMA_REQUIRED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert((await listed(`agentwork:${provider.name}/worker`, 'noout')).length === 0, 'the refused agent-work listing is not in the offering list');
});

await test('Starting work without a contract → 402 NO_CONTRACT', async () => {
  const r = await json('/v1/exchange/work', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: awOfferingId, input: { text: 'hi' } }) });
  assert(r.status === 402 && r.body?.error?.code === 'NO_CONTRACT', `expected NO_CONTRACT, got ${r.status}/${JSON.stringify(r.body?.error)}`);
});

await test('Consumer contracts the agent-work offering, then STARTS a task (nothing charged yet)', async () => {
  const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: awOfferingId, cap_units: 50 }) });
  assert(acc.status === 201, `contract ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
  assertPacingRail(acc.body.data.entitlement, 12, 'price_per_call', 'agent-work contract');
  const cb = await balance(buyer.token);
  const st = await json('/v1/exchange/work', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: awOfferingId, input: { text: 'a long document to summarize' } }) });
  assert(st.status === 201 && st.body.data.work.state === 'open' && st.body.data.work.charged_units === 0, `start work ${st.status}: ${JSON.stringify(st.body?.error || st.body.data.work)}`);
  awWorkId = st.body.data.work.work_id;
  assert(await balance(buyer.token) === cb, 'nothing is charged when work is started — only on delivery');
});

await test('A non-provider cannot deliver the work → 404', async () => {
  const r = await json(`/v1/exchange/work/${awWorkId}/deliver`, { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ output: { summary: 'x' } }) });
  assert(r.status === 404, `a non-provider must not deliver, got ${r.status}`);
});

// `toll_morsels: 12` is 12 morsels of pacing per task (ruling decision-morseli-on-tahdistus-ei-hinta-
// tarjouksen-kaksi-arvoa). The provider's credit was `12 − rake`, the old morsel-price model; the burn
// rate's share now burns as well (chargePacing).
await test('Provider DELIVERS → consumer charged 12 of pacing ON DELIVERY, provider +(12−burn−rake), output stored', async () => {
  const burnRate = Number((await json('/v1/exchange/info')).body.data.pacing?.burn_rate ?? 0);
  const burn = Math.min(12, Math.ceil(12 * (Math.round(burnRate * 10_000) / 100) / 100));
  const cb = await balance(buyer.token), pb = await balance(provider.token);
  const r = await json(`/v1/exchange/work/${awWorkId}/deliver`, { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ output: { summary: 'A short summary.' } }) });
  assert(r.status === 200 && r.body.data.work.state === 'delivered', `deliver ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.work.charged_units === 12, `charged 12 on delivery, got ${r.body.data.work.charged_units}`);
  const fee = Math.min(12 - burn, Math.ceil(12 * awRake / 100));
  assert(await balance(buyer.token) === cb - 12, 'consumer charged the 12 morsels of pacing on delivery');
  assert(await balance(provider.token) === pb + (12 - burn - fee), `provider credited the pacing less burn ${burn} and rake ${fee}`);
  assert(JSON.stringify(r.body.data.work.output).includes('A short summary'), `delivered output stored: ${JSON.stringify(r.body.data.work.output)}`);
});

await test('Re-delivering the same work → 409 WORK_NOT_OPEN', async () => {
  const r = await json(`/v1/exchange/work/${awWorkId}/deliver`, { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ output: {} }) });
  assert(r.status === 409 && r.body?.error?.code === 'WORK_NOT_OPEN', `expected WORK_NOT_OPEN, got ${r.status}/${JSON.stringify(r.body?.error)}`);
});

await test('Work lists: consumer sees it (consumer role); provider sees it delivered (provider role)', async () => {
  const cw = await json('/v1/exchange/work', { headers: auth(buyer.token) });
  assert(cw.status === 200 && cw.body.data.work.some((w: any) => w.work_id === awWorkId), 'consumer work list');
  const pw = await json('/v1/exchange/work?role=provider', { headers: auth(provider.token) });
  assert(pw.status === 200 && pw.body.data.work.some((w: any) => w.work_id === awWorkId && w.state === 'delivered'), 'provider work list shows delivered');
});

// ── How the delivered answer was made, over REST (aiprov D2, D6) ──
// POST /v1/exchange/work/:id/deliver minted nothing, so a provider's agent delivering over REST left the
// buyer with no record at all, and the declaration aimeat_exchange_work_deliver takes had no REST form.
// The record is private, so the buyer reads it on the work item: GET /v1/provenance/:id is the owner's.
let deliverer: { gaii: string; token: string };
const startAwWork = async (text: string): Promise<string> => {
  const st = await json('/v1/exchange/work', { method: 'POST', headers: auth(buyer.token), body: JSON.stringify({ offering_id: awOfferingId, input: { text } }) });
  assert(st.status === 201, `start work ${st.status}: ${JSON.stringify(st.body?.error)}`);
  return st.body.data.work.work_id as string;
};
await test('Setup: the provider\'s delivering agent holds exchange words and not provenance:write', async () => {
  const r = await json('/v1/agents', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ name: `deliverer${Date.now() % 100000}`, owner: provider.name, capabilities: ['actions'], scopes: ['exchange:read', 'exchange:write'] }) });
  assert(r.status === 201, `agent ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const gaii = r.body.data.agent.gaii as string;
  const ts = new Date().toISOString();
  const tok = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(r.body.data.private_key, gaii + ts) }) });
  assert(tok.body.ok === true, `agent token: ${JSON.stringify(tok.body?.error)}`);
  deliverer = { gaii, token: tok.body.data.token as string };
});

await test('REST deliver: a declaration the agent may not make → 403 SCOPE_DENIED, buyer NOT charged, work stays open', async () => {
  const id = await startAwWork('a document for the refused delivery');
  const cb = await balance(buyer.token);
  const r = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: auth(deliverer.token),
    body: JSON.stringify({ output: { summary: 'x' }, ai_provenance: { level: 'original', human_involvement: 'full-human' } }) });
  assert(r.status === 403 && r.body?.error?.code === 'SCOPE_DENIED' && String(r.body?.error?.message).includes('provenance:write'),
    `expected 403 SCOPE_DENIED naming provenance:write, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert(await balance(buyer.token) === cb, 'the buyer was charged for a delivery that was refused');
  const list = await json('/v1/exchange/work', { headers: auth(buyer.token) });
  const w = list.body.data.work.find((x: any) => x.work_id === id);
  assert(w?.state === 'open' && w.charged_units === 0, `the refused work stays open and uncharged: ${JSON.stringify(w)}`);

  // POSITIVE CONTROL, and the Mint-3 case: the same agent saying nothing delivers, is charged once,
  // and the node records the answer as model-written because an agent wrote it.
  const ok = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: auth(deliverer.token), body: JSON.stringify({ output: { summary: 'Done.' } }) });
  assert(ok.status === 200 && ok.body.data.work.charged_units === 12, `deliver ${ok.status}: ${JSON.stringify(ok.body?.error ?? ok.body.data?.work)}`);
  assert(await balance(buyer.token) === cb - 12, 'one delivery, one charge of 12');
  const pid = ok.body.data.work.ai_provenance_id;
  assert(typeof pid === 'string' && ok.body.data.work.ai_provenance?.id === pid, `the work carries its record: ${JSON.stringify(ok.body.data.work)}`);
  assert(ok.body.data.work.ai_provenance.record?.level === 'ai-generated', `an agent that said nothing is model-written: ${JSON.stringify(ok.body.data.work.ai_provenance.record)}`);
});

await test('REST deliver: the owner\'s declaration is recorded, and the BUYER reads it on the work list though the record itself is private', async () => {
  const id = await startAwWork('a document the provider summarises with a model');
  const r = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ output: { summary: 'A model wrote this.' }, ai_provenance: { level: 'ai-generated', human_involvement: 'light-review', model: 'stub/rest-model' } }) });
  assert(r.status === 200, `deliver ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const pid = r.body.data.work.ai_provenance_id as string;
  assert(!!pid && r.body.data.work.ai_provenance?.record?.generator?.model === 'stub/rest-model', `declared record: ${JSON.stringify(r.body.data.work.ai_provenance)}`);
  const list = await json('/v1/exchange/work', { headers: auth(buyer.token) });
  const w = list.body.data.work.find((x: any) => x.work_id === id);
  assert(w?.ai_provenance?.id === pid && w.ai_provenance.record?.humanInvolvement === 'light-review',
    `the buyer's listing embeds the record: ${JSON.stringify(w?.ai_provenance)}`);
  // Why it is embedded: the resolve endpoint is not the buyer's to read.
  const direct = await json(`/v1/provenance/${pid}`, { headers: auth(buyer.token) });
  assert(direct.status === 404, `a private delivery's record does not resolve for the buyer: ${direct.status}`);
});

await test('REST deliver: a malformed ai_provenance → 400 INVALID_PROVENANCE, nothing settles', async () => {
  const id = await startAwWork('a document for a malformed declaration');
  const cb = await balance(buyer.token);
  const r = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ output: {}, ai_provenance: { level: 'mostly-human' } }) });
  assert(r.status === 400 && r.body?.error?.code === 'INVALID_PROVENANCE', `expected 400 INVALID_PROVENANCE, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert(await balance(buyer.token) === cb, 'a refused delivery charges nothing');
  // CROSS-OWNER: the buyer's own record cannot be attached to the provider's delivery. The id is not
  // the provider's, so the node does not attach it and stamps from the principal instead (the owner
  // here: no stamp), the rule every write route applies (resolveAttachableProvenanceId).
  const mint = await json('/v1/provenance', { method: 'POST', headers: auth(buyer.token),
    body: JSON.stringify({ level: 'original', humanInvolvement: 'full-human', content: 'the buyer\'s own words' }) });
  assert(mint.status === 201 || mint.status === 200, `buyer mints a record: ${mint.status} ${JSON.stringify(mint.body?.error)}`);
  const foreign = mint.body.data.id as string;
  const d = await json(`/v1/exchange/work/${id}/deliver`, { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ output: { summary: 'x' }, ai_provenance_id: foreign }) });
  assert(d.status === 200, `deliver ${d.status}: ${JSON.stringify(d.body?.error)}`);
  assert(d.body.data.work.ai_provenance_id !== foreign, `another owner's record must not be attached: ${JSON.stringify(d.body.data.work)}`);
});

// No work between a person and their own agents, whichever endpoint would create it: the work queue
// refuses it (e2e-security 7-7c), and agent work here does too. The provider first holds a contract
// on their own offering, so what refuses is the work rule and not a missing contract.
await test('The provider cannot start agent work for their own agent, even holding a contract → 400 SAME_OWNER_WORK', async () => {
  const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ offering_id: awOfferingId, cap_units: 50 }) });
  assert(acc.status === 201, `the provider's contract on their own offering: ${acc.status} ${JSON.stringify(acc.body?.error)}`);
  const st = await json('/v1/exchange/work', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ offering_id: awOfferingId, input: { text: 'a task for my own agent' } }) });
  assert(st.status === 400 && st.body?.error?.code === 'SAME_OWNER_WORK', `expected 400 SAME_OWNER_WORK, got ${st.status}/${JSON.stringify(st.body?.error ?? st.body?.data)}`);
  const mine = await json('/v1/exchange/work', { headers: auth(provider.token) });
  assert(mine.status === 200 && mine.body.data.work.length === 0, `no work was stored for the provider as its consumer: ${JSON.stringify(mine.body.data?.work)}`);
});

// ── ODPS v4.2 (TARGET-045 §4): the listing as an Open Data Product Specification document ──
// Validated against the OFFICIAL published schema (test/fixtures/odps-v4.2.schema.json, ODPS v4.2,
// Apache-2.0) — a conformance claim only counts if a real validator agrees with it. ODPS keys `details`,
// `dataHolder` and `pricingPlans.declarative` by ISO 639-1 language and wraps several labels in language maps.
const ODPS_PROVENANCE = {
  source: 'PRH open company register (YTJ v3)',
  legalBasis: 'Public register — open data, no personal data reused',
  consentStatus: 'not applicable (public register)',
  retention: 'Snapshot kept 30 days, then refreshed from source',
  transformations: 'Normalised names, joined municipality codes, dropped discontinued companies.',
  snapshotHash: 'a'.repeat(64),
  lineage: [{ source: 'avoindata.prh.fi/opendata-ytj-api', transform: 'fetch + normalise', at: '2026-07-25T00:00:00.000Z' }],
};
const ODPS_EXTRAS = {
  language: 'en',
  productType: 'derived data',
  governanceProfile: 'audit_ready',
  portfolioPriority: 'high',
  valueProposition: 'Verified Finnish company identity in one call, priced per use.',
  categories: ['company data', 'finland'],
  standards: ['ISO 8000'],
  useCases: [{ title: 'KYB onboarding', description: 'Verify a counterparty before opening an account.' }, { title: 'Invoice counterparty check' }],
  contentSample: 'https://example.org/samples/ytunnus.json',
  sla: [{ dimension: 'uptime', objective: 99.5, unit: 'percent' }, { dimension: 'responseTime', objective: 800, unit: 'milliseconds' }],
  dataQuality: [{ dimension: 'accuracy', objective: 99, unit: 'percentage' }],
  dataHolder: { legalName: 'Overscale Solutions Oy', businessID: '3312345-6', addressCountry: 'FI' },
  license: { geographicalArea: ['EU'], exclusive: false, applicableLaws: 'Finnish law' },
};
let odpsOfferingId = '';

await test('Listing accepts a validated PROVENANCE + ODPS authoring block (odpsVersion stamped by the node)', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'Y-tunnus validation (ODPS)', description: 'PRH company lookup with provenance',
      tags: ['prh', 'odps'], usage_terms: { derivatives: true, resale: false, attribution: true, note: 'Attribute PRH as the source.' },
      provenance: ODPS_PROVENANCE, odps: ODPS_EXTRAS }) });
  assert(r.status === 201, `list with odps ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const o = r.body.data.offering;
  odpsOfferingId = o.offeringId;
  assert(o.provenance?.odpsVersion === '4.2', `node stamps odpsVersion, got ${JSON.stringify(o.provenance)}`);
  assert(o.provenance?.lineage?.length === 1 && o.odps?.dataHolder?.legalName === 'Overscale Solutions Oy', `provenance + odps stored: ${JSON.stringify(o.odps)}`);
});

await test('Malformed provenance (bad snapshotHash) → 400 INVALID_PROVENANCE', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'bad prov', usage_terms: validTerms, provenance: { snapshotHash: 'not-a-digest' } }) });
  assert(r.status === 400 && r.body?.error?.code === 'INVALID_PROVENANCE', `expected INVALID_PROVENANCE, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  assert(!(await listed(EXT, 'validate')).some((o: any) => o.title === 'bad prov'), 'the refused listing is not in the offering list');
});

await test('Malformed ODPS block (SLA dimension outside the spec enum) → 400 INVALID_ODPS', async () => {
  const r = await json('/v1/exchange/offerings', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ ext: EXT, action: 'validate', title: 'bad odps', usage_terms: validTerms,
      odps: { sla: [{ dimension: 'vibes', objective: 10, unit: 'percent' }] } }) });
  assert(r.status === 400 && r.body?.error?.code === 'INVALID_ODPS', `expected INVALID_ODPS, got ${r.status}/${JSON.stringify(r.body?.error)}`);
});

await test('GET /odps.yaml serves YAML that VALIDATES against the official ODPS v4.2 schema', async () => {
  const res = await fetch(`${BASE}/v1/exchange/offerings/${odpsOfferingId}/odps.yaml`);
  assert(res.status === 200, `odps.yaml ${res.status}`);
  assert((res.headers.get('content-type') ?? '').includes('yaml'), `content-type should be YAML, got ${res.headers.get('content-type')}`);
  const doc = parseYaml(await res.text()) as any;
  // The whole document: v4.2 declares `dataAccess` and `paymentGateways` as the named mappings the node
  // writes, so nothing is set aside any more (v4.1's first schema declared arrays there).
  const validator = new Ajv2020({ strict: false, allErrors: true });
  addFormats(validator);
  const ok = validator.validate(odpsSchema, doc);
  assert(ok === true, `ODPS schema validation failed: ${JSON.stringify(validator.errors?.slice(0, 4))}`);
  // A YAML document points at the YAML schema (as the spec's own examples do); the JSON route keeps odps.json.
  assert(doc.version === '4.2' && String(doc.schema) === 'https://opendataproducts.org/v4.2/schema/odps.yaml', `root: ${JSON.stringify({ v: doc.version, s: doc.schema })}`);
});

await test('The ODPS document carries the AIMEAT truth: pricing, licence rights, provenance, observed usage', async () => {
  const res = await fetch(`${BASE}/v1/exchange/offerings/${odpsOfferingId}/odps.yaml`);
  const doc = parseYaml(await res.text()) as any;
  const p = doc.product;
  // details is keyed by ISO 639-1 language — one key only, the language the provider declared.
  assert(Object.keys(p.details).length === 1 && p.details.en, `details should be language-keyed: ${JSON.stringify(Object.keys(p.details))}`);
  const det = p.details.en;
  assert(det.productID === odpsOfferingId && det.status === 'production' && det.type === 'derived data',
    `details: ${JSON.stringify(det)}`);
  assert(det.standards.includes('ODPS v4.2') && det.useCases[0].useCase.useCaseTitle === 'KYB onboarding', `details standards/useCases: ${JSON.stringify(det.standards)}`);
  assert(det.governanceProfile === 'audit_ready' && det.portfolioPriority === 'high', `governance fields: ${JSON.stringify({ g: det.governanceProfile, p: det.portfolioPriority })}`);
  const plan = p.pricingPlans.declarative.en[0];
  // A morsel figure is pacing, never a price: the plan is free ("0") and its note names the 10 morsels
  // of pacing. It asserted price "10", the old morsel-price model.
  assert(plan.unit === 'Pay-per-use' && plan.price === '0' && String(plan.notes).includes('10 morsels of pacing'),
    `base plan should be free with the pacing in its note, got ${JSON.stringify(plan)}`);
  // usage_terms: derivatives yes → Adaptation granted; resale no → not resellable; attribution → a restriction.
  assert(p.license.scope.rights.includes('Adaptation') && !p.license.scope.rights.includes('Reselling'),
    `licence rights from usage terms: ${JSON.stringify(p.license.scope.rights)}`);
  assert(String(p.license.scope.restrictions).includes('Attribution'), `attribution restriction: ${p.license.scope.restrictions}`);
  // v4.2: the data holder is keyed by language, and SLA and data quality are named mappings with `default`.
  assert(p.dataHolder.en?.legalName === 'Overscale Solutions Oy', `provider-declared data holder wins: ${JSON.stringify(p.dataHolder)}`);
  assert(p.SLA.declarative.default.dimensions.length === 2 && p.dataQuality.declarative.default.dimensions[0].dimension === 'accuracy'
    && p.dataQuality.declarative.default.displaytitle?.en === 'Provider commitment',
    `SLA + data-quality commitments projected: ${JSON.stringify({ sla: p.SLA, dq: p.dataQuality })}`);
  assert(String(p.dataAccess.default.accessURL).endsWith(`/v1/ext/${EXT}/validate`) && p.dataAccess.mcp.format === 'MCP',
    `data access ports: ${JSON.stringify(Object.keys(p.dataAccess))}`);
  // Access-port and gateway labels are language maps, not bare strings.
  assert(p.dataAccess.default.name.en === 'Metered AIMEAT call', `access name should be a language map: ${JSON.stringify(p.dataAccess.default.name)}`);
  // No money moves on a morsel-rail offering; its gateway names pacing (was "Morsel meter", a price model).
  assert(p.paymentGateways.default.type === 'Custom' && String(p.paymentGateways.default.description.en).includes('pacing'),
    `a free, paced offering moves no money and names its pacing: ${JSON.stringify(p.paymentGateways)}`);
  const x = p['x-aimeat'];
  assert(String(x.provenance.legalBasis).startsWith('Public register') && x.provenance.odpsVersion === '4.2', `x-aimeat provenance: ${JSON.stringify(x.provenance)}`);
  assert(x.capability.ext === EXT && typeof x.interface.output_schema === 'object', `x-aimeat capability + interface: ${JSON.stringify(x.capability)}`);
  assert(typeof x.observed.total_calls === 'number' && x.economics.rake_percent >= 0 && x.economics.toll_morsels === 10,
    `x-aimeat observed + economics with the pacing: ${JSON.stringify(x.economics)}`);
});

await test('GET /odps returns the same document as JSON in the envelope; unknown offering → 404', async () => {
  const r = await json(`/v1/exchange/offerings/${odpsOfferingId}/odps`);
  assert(r.status === 200 && r.body.data.odps_version === '4.2', `odps json ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.odps.product.details.en.productID === odpsOfferingId, 'same document as JSON');
  assert(String(r.body.data.odps.schema).endsWith('odps.json'), `the JSON rendering points at the JSON schema: ${r.body.data.odps.schema}`);
  const missing = await json('/v1/exchange/offerings/off-does-not-exist/odps.yaml');
  assert(missing.status === 404, `unknown offering should 404, got ${missing.status}`);
});

await test('Offering DETAIL points at the ODPS projection (discoverable without reading docs)', async () => {
  const r = await json(`/v1/exchange/offerings/${odpsOfferingId}`);
  assert(r.status === 200 && r.body.data.odps?.version === '4.2', `detail odps pointer: ${JSON.stringify(r.body.data.odps)}`);
  assert(r.body.data.odps.url === `/v1/exchange/offerings/${odpsOfferingId}/odps.yaml`, 'detail carries the odps url');
});

// ── ODPS length caps (2026-09-13): refused on write when the text is new, warned when it is already
//    stored, never truncated ──
// `license.scope.restrictions` is capped at 255 and holds the node's own usage sentences before the
// provider's note, so a note that fits the authoring schema (10 000) produced a document an outside
// validator refused, and the node said nothing. A flagged source whose changed text would do that is
// now refused with 422 ODPS_FIELD_TOO_LONG (services/exchange/odps-write.ts); text the stored record
// already carries keeps publishing with the warning. Last in the file: the projected tool binds the
// `free` capability, and a sold capability is paywalled on its raw route for everyone after this.
await test('A usage note past the ODPS restrictions cap is refused on write, and an already-stored one lists whole with a warning', async () => {
  const LONG_APP = `longnote-${Date.now()}.html`;
  const note = Array(5).fill('Attribute the Finnish Patent and Registration Office as the source').join('; ');
  const write = (exchange: boolean) => json('/v1/memory', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({
    key: `apps.${LONG_APP}.tools`, visibility: 'public',
    value: { version: 1, tools: [{ name: 'brief', action_id: capId, inputSchema: IN_SCHEMA, outputSchema: OUT_SCHEMA,
      tollMorsels: 6, exchange, usageTerms: { derivatives: true, resale: false, attribution: true, note } }] },
  }) });
  // Nothing is stored under the key yet, so the text is new and refused, with the room the note has (255 - 99).
  const refused = await write(true);
  assert(refused.status === 422 && refused.body.error?.code === 'ODPS_FIELD_TOO_LONG'
    && refused.body.error.details?.fields?.[0]?.room === 156 && refused.body.error.details.fields[0].length === 99 + note.length,
    `a new flagged manifest past the cap is refused with the numbers: ${refused.status} ${JSON.stringify(refused.body?.error)}`);
  assert((await write(false)).status === 201, 'stored while not for sale');
  const w = await write(true);
  assert(w.status === 200, `flagged with the text unchanged, it passes: ${w.status}: ${JSON.stringify(w.body?.error)}`);

  const dry = await json('/v1/exchange/reconcile', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ dry_run: true, app_id: LONG_APP }) });
  assert(dry.status === 200, `reconcile ${dry.status}: ${JSON.stringify(dry.body?.error)}`);
  const changes = dry.body.data.changes as any[];
  const listing = changes.find(c => (c.action === 'unchanged' || c.action === 'created') && c.label === `${LONG_APP}/brief`);
  assert(!!listing?.offeringId, `a warning never stops the listing: ${JSON.stringify(changes)}`);
  const row = changes.find(c => c.action === 'warning' && c.reason === 'ODPS_FIELD_TOO_LONG product.license.scope.restrictions');
  // The node's own sentences for these flags are 98 characters, then a space, then the note.
  assert(!!row && row.label === `${LONG_APP}/brief` && row.odpsField?.maxLength === 255 && row.odpsField?.length === 99 + note.length,
    `the overrun is reported with its numbers: ${JSON.stringify(row)}`);
  assert(String(row.message).includes('usageTerms.note') && String(row.message).includes('156'),
    `the message says how much of the cap the note has: ${row.message}`);

  // A real validator agrees with the warning, and on that field only: the rest of the document is in schema.
  const doc = parseYaml(await (await fetch(`${BASE}/v1/exchange/offerings/${listing.offeringId}/odps.yaml`)).text()) as any;
  const validator = new Ajv2020({ strict: false, allErrors: true });
  addFormats(validator);
  validator.validate(odpsSchema, doc);
  const tooLong = (validator.errors ?? []).filter(e => e.keyword === 'maxLength').map(e => e.instancePath);
  assert(JSON.stringify(tooLong) === JSON.stringify(['/product/license/scope/restrictions']), `validator refuses exactly the warned field: ${JSON.stringify(tooLong)}`);
  assert(String(doc.product.license.scope.restrictions).endsWith(note), 'and the restriction is published as written, never cut');
});

// ── A proposal accepted after the contract was switched off (secaudit2026oct26) ──
const cheapOf = async (): Promise<any> =>
  (await json('/v1/exchange/entitlements', { headers: auth(consumer.token) })).body.data.entitlements.find((x: any) => x.action === 'cheap');

await test('A provider accepting the consumer’s proposal after the consumer paused keeps the contract paused, at the new terms', async () => {
  const back = await accept(consumer.token, 'cheap', { app_id: appId });
  assert(back.status === 201 && back.body.data.entitlement.state === 'active', `active again: ${back.status}`);
  const p = await propose(consumer.token, { ext: EXT, action: 'cheap', new_cap_units: 500 });
  assert(p.status === 201, `propose ${p.status}: ${JSON.stringify(p.body?.error)}`);
  const off = await json('/v1/exchange/entitlements/off', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ ext: EXT, action: 'cheap', mode: 'pause' }) });
  assert(off.status === 200 && off.body.data.applied, `pause ${off.status}`);
  const r = await json(`/v1/exchange/proposals/${p.body.data.proposal.proposal_id}/accept`, { method: 'POST', headers: auth(provider.token), body: '{}' });
  assert(r.status === 200, `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const e = await cheapOf();
  assert(e?.state === 'paused', `the consumer's pause stands: ${e?.state}`);
  assert(e?.budget?.cap_units === 500, `the agreed terms apply: ${JSON.stringify(e?.budget)}`);
});

await test('A provider accepting the consumer’s proposal after the consumer revoked does not bring the contract back', async () => {
  const back = await accept(consumer.token, 'cheap', { app_id: appId });
  assert(back.status === 201 && back.body.data.entitlement.state === 'active', `active again: ${back.status}`);
  const p = await propose(consumer.token, { ext: EXT, action: 'cheap', new_cap_units: 400 });
  assert(p.status === 201, `propose ${p.status}`);
  const off = await json('/v1/exchange/entitlements/off', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ ext: EXT, action: 'cheap', mode: 'revoke' }) });
  assert(off.status === 200 && off.body.data.applied, `revoke ${off.status}`);
  const r = await json(`/v1/exchange/proposals/${p.body.data.proposal.proposal_id}/accept`, { method: 'POST', headers: auth(provider.token), body: '{}' });
  assert(r.status === 409 && r.body?.error?.code === 'CONTRACT_ENDED', `expected 409 CONTRACT_ENDED, got ${r.status}/${JSON.stringify(r.body?.error)}`);
  const e = await cheapOf();
  assert(!e || e.state === 'revoked', `the contract stays ended: ${e?.state}`);
  // The consumer resumes the way the refusal names: accepting the offering again.
  const again = await accept(consumer.token, 'cheap', { app_id: appId });
  assert(again.status === 201 && again.body.data.entitlement.state === 'active', `re-accept ${again.status}`);
});

// ── Records written past the EXCHANGE services are not EXCHANGE records (secaudit2026oct26) ──
const memWrite = (token: string, key: string, value: unknown) =>
  json('/v1/memory', { method: 'POST', headers: auth(token), body: JSON.stringify({ key, value, visibility: 'public' }) });

await test('A work item someone wrote into their own memory naming another owner is not in that owner\'s work list', async () => {
  const id = `xw-forged-${Date.now()}`;
  const w = await memWrite(buyer.token, `xwork.${id}`, { workId: id, consumerOwner: consumer.name, providerOwner: buyer.name, state: 'delivered', createdAt: new Date().toISOString() });
  assert(w.status === 201 || w.status === 200, `the memory write itself: ${w.status}`);
  const list = await json('/v1/exchange/work', { headers: auth(consumer.token) });
  assert(list.status === 200 && !list.body.data.work.some((x: any) => x.work_id === id || x.workId === id), `not listed: ${JSON.stringify(list.body.data.work.map((x: any) => x.work_id ?? x.workId))}`);
});

await test('An ext-action offering written past the listing route mints no contract for a provider that does not own the extension', async () => {
  const id = `off-forged${Date.now() % 1_000_000}`;
  const buyerGhii = `${buyer.name}@${NODE_ID}`;
  const w = await memWrite(buyer.token, `exchange.offering.${id}`, {
    offeringId: id, providerGhii: buyerGhii, providerOwner: buyer.name, kind: 'ext-action', ext: EXT, action: 'cheap', surface: null,
    title: 'Not mine', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, state: 'listed',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  assert(w.status === 201 || w.status === 200, `the memory write itself: ${w.status}`);
  const r = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ offering_id: id }) });
  assert(r.status === 404 || r.status === 409, `no contract to a provider that does not own ${EXT}: ${r.status} ${JSON.stringify(r.body?.data?.entitlement?.provider_ghii ?? r.body?.error)}`);
  assert(!(await contracts(consumer.token)).some((e: any) => e.provider_ghii === buyerGhii), 'no contract stored naming the forging owner as provider');
  // A record in one namespace that names another owner as the provider is not an offering at all.
  const id2 = `off-forged2${Date.now() % 1_000_000}`;
  await memWrite(buyer.token, `exchange.offering.${id2}`, {
    offeringId: id2, providerGhii: `${provider.name}@${NODE_ID}`, providerOwner: provider.name, kind: 'ext-action', ext: EXT, action: 'cheap',
    surface: null, title: 'Theirs', description: 'x', unit: 'morsels', basePrice: 1, currency: null, plans: [], provenance: null, state: 'listed',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  const g = await json(`/v1/exchange/offerings/${id2}`);
  assert(g.status === 404, `a record outside the provider's namespace is no offering: ${g.status}`);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
