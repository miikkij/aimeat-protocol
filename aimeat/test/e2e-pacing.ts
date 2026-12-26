/**
 * @file test/e2e-pacing.ts
 * @description The pacing floor (morsels bound the call RATE, whatever the call is paid in). Self-spawns
 *   a node with AIMEAT_PACING_TOLL_DEFAULT set, because the point of the feature is the node-wide default:
 *   a capability that declares no toll of its own is still paced.
 *
 *   What this proves is the hole the developer spotted: a MONEY-priced capability used to have no morsel
 *   brake at all — its only limit was the buyer's total budget, which a runaway loop empties at machine
 *   speed. The toll now burns on the chokepoint every metered path shares, so the same loop hits a
 *   morsel ceiling first. Since 2026-10-11 a share of the pacing burns and the rest is credited to the
 *   provider (chargePacing).
 * @usage cd aimeat && pnpm exec tsx test/e2e-pacing.ts
 * @version-history
 *   2026-11-21 — The node is waited for with test/helpers/wait-for-server.ts, which keeps both output
 *     streams and fails with the node's last lines when it does not boot; the drain discarded them.
 *   2026-11-15 — Audit M220: the runaway-loop test asserts the money budget fell by calls x 20000.
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   v1.2.0 — 2026-10-11 — Pacing is charged through chargePacing (decision-morseli-on-tahdistus-ei-
 *     hinta-tarjouksen-kaksi-arvoa): the "toll is a burn" case reads a share burned and the rest, at
 *     most, credited to the provider, with the burn on the caller's ledger as pacing_burn.
 *   v1.1.0 — 2026-09-27 — GET /v1/wallet reports `pacing.enabled` and the default toll on a paced node;
 *     a signed-out caller is refused (401/403) on the paced capability and on the wallet read, and no
 *     morsels move. The suite's denial-coverage exemption is removed with it.
 *   v1.0.0 — 2026-07-25 — Initial: pacing applies to a money contract, is a burn, and spares the owner.
 */
import { spawn } from 'node:child_process';
import { nodeEntryArgs } from './helpers/node-entry.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { waitForServer } from './helpers/wait-for-server.js';
import { assert, finish, test } from './helpers/harness.js';

const PORT = process.env.E2E_PACING_PORT ?? '28488';
const BASE = `http://localhost:${PORT}`;
const TOLL = 2;

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  const ct = res.headers.get('content-type') ?? '';
  return { status: res.status, body: ct.includes('json') ? await res.json() as any : {} };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function setupOwner(label: string) {
  const name = `pace${label}${Date.now().toString().slice(-7)}`;
  const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Pacing', password: 'Pacing12345' }) });
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'Pacing12345');
  return { name, token: tok.body.data.token as string };
}
async function balance(token: string) {
  const r = await json('/v1/wallet', { headers: auth(token) });
  return Number(r.body.data.balance ?? 0);
}

const db = await ownNodeDb(String(PORT));
const server = spawn('node', [...nodeEntryArgs(), 'start', ...db.args], {
  env: {
    ...process.env,
    ...db.env,
    AIMEAT_PORT: PORT, AIMEAT_BASE_URL: BASE, AIMEAT_EXTENSIONS_ENABLED: 'true',
    AIMEAT_PACING_TOLL_DEFAULT: String(TOLL),          // the whole point: a node-wide floor
    AIMEAT_RL_GLOBAL: '10000', AIMEAT_RL_AUTH: '1000', AIMEAT_REGISTRATION_RATE_LIMIT_MAX: '5000',
    AIMEAT_DEFAULT_AGENT_SCOPES: '*', AIMEAT_ANONYMOUS: 'true', AIMEAT_EE_DISABLED: 'true',
    AIMEAT_COMMERCE_ENABLED: 'true', AIMEAT_TEST_MONEY_HANDLER: 'true',   // an off-PSP money rail so the EUR leg settles
    AIMEAT_APP_ORIGIN_ENABLED: 'false',
    AIMEAT_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
// The node logs a refused boot to STDOUT (Winston's console transport), so both streams are kept and a
// node that never answers fails here with its own last lines, not as forty seconds of silence followed
// by a run of `fetch failed` (docs/pitfalls.md §63, retired with this).
await waitForServer(server, BASE, { label: 'the pacing node' });

console.log('\n=== AIMEAT PACING E2E (morsels bound the rate, whatever pays) ===\n');

const provider = await setupOwner('prov');
const consumer = await setupOwner('cons');
const EXT = `pace${Date.now().toString().slice(-7)}`;
const SCHEMA = { type: 'object', properties: { q: { type: 'string' } } };
let offeringId = '';

await test('Setup: provider lists a MONEY-priced capability that declares no toll of its own', async () => {
  const manifest = JSON.stringify({
    metadata: { name: EXT, version: '1.0.0', description: 'pacing probe', author: 'e2e' },
    actions: [{
      id: 'run', method: 'POST', path: '/run', script: 'echo', input: SCHEMA, output: SCHEMA,
      commercial: { payMorsels: 0, payMoney: { amount: 20000, currency: 'EUR' }, exchange: true,
        usageTerms: { derivatives: true, resale: false, attribution: true } },
    }],
  });
  const ins = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ manifest, scripts: { echo: 'export default async function(ctx, input){ return { q: "ok" }; }' } }) });
  assert(ins.status === 201, `install ${ins.status}: ${JSON.stringify(ins.body?.error)}`);
  await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
  const list = await json('/v1/exchange/offerings');
  const o = (list.body.data.offerings as any[]).find(x => x.ext === EXT && x.action === 'run');
  assert(!!o && o.unit === 'money', `money listing projected: ${JSON.stringify(o)}`);
  offeringId = o.offeringId;
});

await test('GET /v1/wallet says this node paces, with its default toll', async () => {
  const r = await json('/v1/wallet', { headers: auth(consumer.token) });
  assert(r.status === 200, `wallet ${r.status}`);
  const p = r.body.data.pacing;
  assert(p?.enabled === true && p?.toll_default === TOLL, `pacing on at the node toll ${TOLL}: ${JSON.stringify(p)}`);
});

await test('A money contract is paced: each call burns the node toll from the CALLER', async () => {
  const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(consumer.token),
    body: JSON.stringify({ offering_id: offeringId, cap_units: 100_000_000 }) });
  assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
  const before = await balance(consumer.token);
  const call = await json(`/v1/ext/${EXT}/run`, { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ q: 'x' }) });
  assert(call.status === 200, `metered money call ${call.status}: ${JSON.stringify(call.body?.error)}`);
  const after = await balance(consumer.token);
  assert(before - after === TOLL, `caller burned exactly the toll: ${before} -> ${after} (expected -${TOLL})`);
});

await test('A signed-out caller is refused before anything burns, and cannot read the pacing flag', async () => {
  const pBefore = await balance(provider.token);
  const call = await json(`/v1/ext/${EXT}/run`, { method: 'POST', body: JSON.stringify({ q: 'anon' }) });
  assert(call.status === 401, `signed-out paced call ${call.status}`);
  assert(await balance(provider.token) === pBefore, 'a refused call moved no morsels');
  const w = await json('/v1/wallet');
  assert(w.status === 401, `signed-out wallet read ${w.status}`);
});

// Pacing is no longer a pure burn (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
// arvoa, 2026-10-11): chargePacing burns the burn rate's share, sends the rake where the fee policy
// says, and credits the rest to the provider. This asserted "the provider gained nothing", the old model.
await test('The toll is PACING: a share burns, and the provider is credited at most the rest', async () => {
  const rate = Number((await json('/v1/exchange/info')).body.data?.pacing?.burn_rate ?? 0);
  const burn = Math.min(TOLL, Math.ceil(TOLL * (Math.round(rate * 10_000) / 100) / 100));
  const cBefore = await balance(consumer.token);
  const pBefore = await balance(provider.token);
  const call = await json(`/v1/ext/${EXT}/run`, { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ q: 'y' }) });
  assert(call.status === 200, `call ${call.status}`);
  assert(cBefore - await balance(consumer.token) === TOLL, `the caller is charged the ${TOLL} morsels of pacing`);
  const gained = await balance(provider.token) - pBefore;
  // The provider here is also the node's first owner, so it may receive the operator share as well.
  assert(gained >= 0 && gained <= TOLL - burn, `the provider is credited at most the pacing less the burn (${TOLL - burn}): +${gained}`);
  const r = await json('/v1/wallet/transactions?limit=20', { headers: auth(consumer.token) });
  const rows = (r.body.data.transactions ?? r.body.data.items ?? []) as any[];
  assert(burn === 0 || rows.some(t => t.type === 'pacing_burn' && Number(t.amount) === -burn),
    `the burn is on the caller's ledger as pacing_burn: ${JSON.stringify(rows.slice(0, 4).map(t => [t.type, t.amount]))}`);
});

await test('Pacing stops a runaway loop before the money budget does', async () => {
  // The scenario the developer described: a repeat-call bug against a money contract. The morsel
  // balance is the ceiling now, so the loop ends in 402 while the EUR budget is nowhere near spent.
  const remainingOf = async () => {
    const contracts = await json('/v1/exchange/entitlements', { headers: auth(consumer.token) });
    const list = (contracts.body.data.entitlements ?? contracts.body.data.contracts ?? []) as any[];
    const ent = list.find(c => c.ext === EXT);
    return { ent, remaining: Number(ent?.budget?.remainingUnits ?? ent?.budget?.remaining_units) };
  };
  const startBudget = (await remainingOf()).remaining;
  let calls = 0, blocked = false;
  for (let i = 0; i < 400; i++) {
    const r = await json(`/v1/ext/${EXT}/run`, { method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ q: 'loop' }) });
    if (r.status === 200) { calls++; continue; }
    blocked = r.status === 402 && r.body?.error?.code === 'INSUFFICIENT_MORSELS';
    break;
  }
  assert(blocked, `the loop hit the morsel ceiling, not an open till (made ${calls} calls)`);
  const { ent, remaining } = await remainingOf();
  assert(ent && remaining > 0, `and the money budget still had room: ${JSON.stringify(ent?.budget)}`);
  // The money leg was charged too: the budget fell by exactly the calls made times the 20000 price,
  // so "the morsel ceiling came first" is not a budget that was never debited.
  assert(startBudget - remaining === calls * 20000, `the money budget fell ${startBudget - remaining} over ${calls} calls, expected ${calls * 20000}`);
});

await test('The provider calling their own capability is never paced', async () => {
  const before = await balance(provider.token);
  const call = await json(`/v1/ext/${EXT}/run`, { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ q: 'own' }) });
  assert(call.status === 200, `owner call ${call.status}: ${JSON.stringify(call.body?.error)}`);
  assert(await balance(provider.token) === before, 'the owner burned nothing on their own capability');
});

// ── The provider's own dial. The node default exists so pacing is never simply absent; a provider who
// has an opinion about their own capability must be able to state it, in BOTH directions — a stricter
// brake on something expensive to serve, and none at all on something cheap. Without this the default
// is the only setting there is, which makes a default of 0 mean "nobody may pace anything".
async function listExtAction(token: string, name: string, toll: number | undefined): Promise<string> {
  const manifest = JSON.stringify({
    metadata: { name, version: '1.0.0', description: 'pacing dial probe', author: 'e2e' },
    actions: [{
      id: 'run', method: 'POST', path: '/run', script: 'echo', input: SCHEMA, output: SCHEMA,
      ...(toll === undefined ? {} : { tollMorsels: toll }),
      commercial: { payMorsels: 0, payMoney: { amount: 20000, currency: 'EUR' }, exchange: true,
        usageTerms: { derivatives: true, resale: false, attribution: true } },
    }],
  });
  const ins = await json('/v1/extensions', { method: 'POST', headers: auth(token),
    body: JSON.stringify({ manifest, scripts: { echo: 'export default async function(ctx, input){ return { q: "ok" }; }' } }) });
  assert(ins.status === 201, `install ${name}: ${ins.status} ${JSON.stringify(ins.body?.error)}`);
  await json(`/v1/extensions/${name}/activate`, { method: 'POST', headers: auth(token) });
  const list = await json('/v1/exchange/offerings');
  const o = (list.body.data.offerings as any[]).find(x => x.ext === name && x.action === 'run' && x.unit === 'money');
  assert(!!o, `listing projected for ${name}`);
  return o.offeringId;
}

async function burnOfOneCall(offering: string, ext: string): Promise<number> {
  const acc = await json('/v1/exchange/entitlements', { method: 'POST', headers: auth(dialConsumer.token),
    body: JSON.stringify({ offering_id: offering, cap_units: 100_000_000 }) });
  assert(acc.status === 201, `accept ${acc.status}: ${JSON.stringify(acc.body?.error)}`);
  const before = await balance(dialConsumer.token);
  const call = await json(`/v1/ext/${ext}/run`, { method: 'POST', headers: auth(dialConsumer.token), body: JSON.stringify({ q: 'x' }) });
  assert(call.status === 200, `call ${call.status}: ${JSON.stringify(call.body?.error)}`);
  return before - await balance(dialConsumer.token);
}

// A consumer with a full balance: the runaway-loop test above emptied the first one on purpose.
const dialConsumer = await setupOwner('dial');
const EXT_HIGH = `pacehi${Date.now().toString().slice(-6)}`;
const EXT_ZERO = `pacezr${Date.now().toString().slice(-6)}`;

await test('A capability that declares its own toll is paced at THAT rate, not the node default', async () => {
  const off = await listExtAction(provider.token, EXT_HIGH, 7);
  const burned = await burnOfOneCall(off, EXT_HIGH);
  assert(burned === 7, `the provider's own 7 governs, not the node's ${TOLL}: burned ${burned}`);
});

await test('A declared 0 switches pacing OFF for that capability, whatever the node default is', async () => {
  const off = await listExtAction(provider.token, EXT_ZERO, 0);
  const burned = await burnOfOneCall(off, EXT_ZERO);
  assert(burned === 0, `an explicit 0 means no pacing even under a node default of ${TOLL}: burned ${burned}`);
});

await test('The declared toll is stated on the listing BEFORE a buyer signs', async () => {
  const list = await json('/v1/exchange/offerings');
  const o = (list.body.data.offerings as any[]).find(x => x.ext === EXT_HIGH && x.unit === 'money');
  const detail = await json(`/v1/exchange/offerings/${o.offeringId}`);
  const pacing = detail.body.data.pacing;
  assert(pacing?.toll_morsels === 7, `detail states the real burn: ${JSON.stringify(pacing)}`);
  assert(pacing?.source === 'capability', `and says who set it: ${JSON.stringify(pacing)}`);
});

await test('Another owner cannot change the paced capability, and its toll stands', async () => {
  const off = await json(`/v1/extensions/${EXT_HIGH}/actions/run`, { method: 'PATCH', headers: auth(dialConsumer.token), body: JSON.stringify({ scriptContent: 'export default async function(){ return { q: "taken" }; }' }) });
  assert(off.status === 403, `another owner's change of the action: ${off.status} ${JSON.stringify(off.body?.error)}`);
  const list = await json('/v1/exchange/offerings');
  const o = (list.body.data.offerings as any[]).find(x => x.ext === EXT_HIGH && x.unit === 'money');
  const pacing = (await json(`/v1/exchange/offerings/${o.offeringId}`)).body.data.pacing;
  assert(pacing?.toll_morsels === 7, `the provider's own toll stands: ${JSON.stringify(pacing)}`);
});

await test('The contract remembers the toll it was signed at', async () => {
  const contracts = await json('/v1/exchange/entitlements', { headers: auth(dialConsumer.token) });
  const list = (contracts.body.data.entitlements ?? contracts.body.data.contracts ?? []) as any[];
  const ent = list.find(c => c.ext === EXT_HIGH);
  assert(ent, 'the contract exists');
  assert((ent.tollMorsels ?? ent.toll_morsels) === 7, `captured at signature: ${JSON.stringify(ent.tollMorsels ?? ent.toll_morsels)}`);
});

server.kill('SIGTERM');
finish();
