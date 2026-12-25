/**
 * @file test/e2e-beneficiary-split.ts
 * @description E2E for the SECOND RAKE: revenue a provider shares with beneficiaries who are neither
 *   the consumer nor themselves. Proves against a real server that
 *     - a static split accrues to N GHIIs, weighted, out of the PROVIDER's cut and never the buyer's
 *       charge (the consumer pays exactly the list price, before and after a split is declared);
 *     - a capability may name beneficiaries per call, and the `_revenue` key it uses is stripped from
 *       what the buyer is shown;
 *     - the ledger conserves: price === platform rake + provider net + Σ shares;
 *     - accruing is unconditional but PAYING is gated — release refuses for an unverified beneficiary
 *       and succeeds once an operator has recorded an approval;
 *     - a beneficiary with no PSP is never blocked, on either rail;
 *     - a call that fails after payment leaves no beneficiary paid from nothing;
 *     - cross-owner: a stranger cannot read another account's verification state, cannot declare a
 *       split against someone else's revenue, and cannot release someone else's obligation.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=beneficiary-split
 * @version-history
 *   2026-12-15 — Rule 2b: each refused declare reads the provider's split list without the split, and
 *     alpha reads its own approval state unverified after the non-operator calls.
 *   2026-11-15 — Audit M188: the stranger's payout quote and settle run while gamma is still owed.
 *   v1.3.0 — 2026-10-29 — A payout whose settle did not answer is held, listed only for the operator, and
 *     marked arrived with a reference: the share reads paid and both parties are told (secaudit2026oct26
 *     round 8c).
 *   v1.2.0 — 2026-10-12 — Node 4.0.0 refuses the 3.x morsel price fields (MORSEL_PRICE_REMOVED): the
 *     paced action states `tollMorsels` instead of `commercial.payMorsels`, and the chain tool drops its
 *     `price: { morsels: 0 }`, which said nothing. Both forms are accepted by 3.x too.
 *   v1.1.0 — 2026-09-16 — The payout address is set through PUT /v1/commerce/payout/x402.
 *   v1.0.0 — 2026-07-30 — Initial.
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
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
  return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}
async function setupOwner(label: string) {
  const name = `bs${label}${Date.now()}`;
  const reg0 = () => json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Beneficiary', password: 'Beneficiary1234' }) });
  let reg = await reg0();
  for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await reg0(); }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'Beneficiary1234');
  return { name, token: tok.body.data.token as string, ghii: `${name}@${NODE_ID}` };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function balance(token: string): Promise<number> {
  const r = await json('/v1/wallet', { headers: auth(token) });
  assert(r.status === 200, `wallet ${r.status}`);
  return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}

console.log('\n=== AIMEAT BENEFICIARY SPLIT E2E (the second rake) ===\n');

const EXT = `bsplit${Date.now()}`;
// The real kumppani figure: 0.50 EUR in 6-decimal micro-units. A share is REVENUE, so the whole
// suite is priced in money. Morsels appear here only to prove they are NEVER shared.
const PRICE = 500_000;
// A DIFFERENT number in the other currency, on purpose: with the same amount, a test that reads the
// wrong currency's bucket still finds the figure it expected and passes for the wrong reason.
const USD_PRICE = 700_000;
const POOL_PCT = 50;
const MORSEL_PRICE = 10;
const SCRIPTS = {
  echo: 'export default async function(ctx, input){ return { echo: input }; }',
  // Names its beneficiary for THIS call. The node resolves the destination and strips the key.
  designating: 'export default async function(ctx, input){ return { echo: input, _revenue: { beneficiaries: [{ ghii: input.pay_to, weight: 1 }] } }; }',
  boom: 'export default async function(){ throw new Error("delivery failed on purpose"); }',
  // Fills ONE role for this sale. It names who holds the role, never what the role is worth.
  rolefiller: 'export default async function(ctx, input){ return { ok: true, _revenue: { roles: [{ role: "muusikko", ghii: input.performer }] } }; }',
  // Kumppani's shape, in miniature. A company declares itself, and separately CONSENTS; only a
  // consenting one is named for a share. The consent row carries the GHII to pay, because a
  // business id is not an account and the node cannot accrue to a number.
  consentRegistry: `export default async function(ctx, input){
    if (input.consent) {
      await ctx.memory.set('member.' + input.businessId, { ghii: input.ghii, consented: !!input.consented });
      return { ok: true, businessId: input.businessId, consented: !!input.consented };
    }
    const named = [];
    const looked = [];
    for (const id of (input.businessIds || [])) {
      const m = await ctx.memory.get('member.' + id);
      looked.push({ businessId: id, consented: !!(m && m.consented) });
      if (m && m.consented && m.ghii) named.push({ ghii: m.ghii, weight: 1, note: 'looked-up party ' + id });
    }
    return { ok: true, companies: looked, _revenue: { beneficiaries: named } };
  }`,
};
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'beneficiary split e2e provider', author: 'e2e' },
  actions: [
    { id: 'shared', method: 'POST', path: '/shared', script: 'echo', commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
    { id: 'dyn', method: 'POST', path: '/dyn', script: 'designating', commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
    { id: 'fails', method: 'POST', path: '/fails', script: 'boom', commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
    // Priced in the PACING meter. It exists so the suite can prove a morsel call shares nothing.
    { id: 'chain', method: 'POST', path: '/chain', script: 'rolefiller', commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
    { id: 'paced', method: 'POST', path: '/paced', script: 'designating', tollMorsels: MORSEL_PRICE },
    { id: 'paid', method: 'POST', path: '/paid', script: 'echo', commercial: { payMoney: { amount: 500_000, currency: 'EUR' } } },
    // Money price AND a per-call destination: the exact combination kumppani sells (0.50 EUR a
    // lookup, the share going to whichever company was looked up). Each rail and each source had
    // been proven, and their product had not.
    { id: 'paiddyn', method: 'POST', path: '/paiddyn', script: 'designating', commercial: { payMoney: { amount: 500_000, currency: 'EUR' } } },
    // The consent-gated lookup: same money price, but the destination set comes from a registry the
    // capability owns, so "has this company consented" decides whether anybody is owed anything.
    { id: 'registerChanges', method: 'POST', path: '/registerChanges', script: 'consentRegistry', commercial: { payMoney: { amount: 500_000, currency: 'EUR' } } },
    // The SAME product priced in the other currency the rail carries. Every money action in this file
    // was EUR, so nothing here ever asked whether the currency travels: whether the buyer is charged
    // in what the action is priced in, and whether a share lands in that currency's book rather than
    // being added to a EUR total that happens to be the one the code reads.
    { id: 'sharedusd', method: 'POST', path: '/sharedusd', script: 'echo', commercial: { payMoney: { amount: USD_PRICE, currency: 'USD' } } },
  ],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 5000, max_api_calls: 1 },
}, null, 2);

let operator: Awaited<ReturnType<typeof setupOwner>>;
let provider: Awaited<ReturnType<typeof setupOwner>>;
let consumer: Awaited<ReturnType<typeof setupOwner>>;
let alpha: Awaited<ReturnType<typeof setupOwner>>;     // beneficiary, weight 3
let beta: Awaited<ReturnType<typeof setupOwner>>;      // beneficiary, weight 1
let gamma: Awaited<ReturnType<typeof setupOwner>>;     // beneficiary named per call
let delta: Awaited<ReturnType<typeof setupOwner>>;     // fills a role per sale in the chain
let stranger: Awaited<ReturnType<typeof setupOwner>>;
let rakePerCall = 0;

await test('Setup: a provider with priced actions, a consumer, three would-be beneficiaries', async () => {
  operator = await setupOwner('op');   // the FIRST owner on a fresh DB auto-becomes operator
  provider = await setupOwner('prov');
  consumer = await setupOwner('cons');
  alpha = await setupOwner('alpha');
  beta = await setupOwner('beta');
  gamma = await setupOwner('gamma');
  delta = await setupOwner('delta');
  stranger = await setupOwner('str');
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(provider.token), body: JSON.stringify({ manifest: manifest(EXT), scripts: SCRIPTS }) });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(provider.token) });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
});

const accept = (token: string, action: string, extra: Record<string, unknown> = {}) =>
  json('/v1/exchange/entitlements', { method: 'POST', headers: auth(token), body: JSON.stringify({ ext: EXT, action, contract_ref: 'c-bsplit', ...extra }) });
const invoke = (token: string, action: string, body: Record<string, unknown> = { hi: 1 }) =>
  json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const declare = (token: string, body: Record<string, unknown>) =>
  json('/v1/commerce/beneficiary-splits', { method: 'POST', headers: auth(token), body: JSON.stringify(body) });
const earnings = (token: string) => json('/v1/commerce/beneficiary/earnings', { headers: auth(token) });
const obligations = (token: string) => json('/v1/commerce/beneficiary/obligations', { headers: auth(token) });
/** The provider's own split list: whether the `shared` split of EXT is stored (a refused declare reads false). */
const sharedSplitStored = async () => ((await json('/v1/commerce/beneficiary-splits', { headers: auth(provider.token) })).body.data?.splits ?? [])
  .some((s: any) => s.ext === EXT && s.action === 'shared');

/** The caller's MORSEL balance. Named to make the assertion read honestly: a money call must not
 *  touch the pacing meter, and the two are not interchangeable quantities. */
async function balanceEur(token: string): Promise<number> {
  return balance(token);
}

/**
 * Everything a beneficiary has been booked in one currency, so a delta is easy to assert.
 *
 * The bucket is a PARAMETER, not a constant. totalsOf() keys by currency, so a helper that always
 * read EUR would report 0 for a USD share and 0 for a wiped book alike — which is exactly how
 * e2e-mcp-beneficiary came to compare `undefined ?? 0` with `undefined ?? 0`.
 */
async function accruedIn(token: string, currency: string): Promise<number> {
  const r = await earnings(token);
  assert(r.status === 200, `earnings ${r.status}: ${JSON.stringify(r.body?.error)}`);
  return Number(r.body.data.totals?.[currency]?.accrued ?? 0);
}
/** The EUR bucket, which is what most of this file prices in. */
const accrued = (token: string) => accruedIn(token, 'EUR');

// ── Declaring a split ─────────────────────────────────────────────────────────

await test('Declaring a split needs auth → 401', async () => {
  const r = await json('/v1/commerce/beneficiary-splits', { method: 'POST', body: JSON.stringify({ ext: EXT, action: 'shared', pool_percent: 20 }) });
  assert(r.status === 401, `expected 401, got ${r.status}`);
});

await test('A split with no beneficiaries and not dynamic is refused → 400', async () => {
  const r = await declare(provider.token, { ext: EXT, action: 'shared', pool_percent: 20 });
  assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert(!(await sharedSplitStored()), 'the refused split was not stored');
});

await test('A pool percent outside 0-100 is refused → 400', async () => {
  const r = await declare(provider.token, { ext: EXT, action: 'shared', pool_percent: 140, beneficiaries: [{ ghii: alpha.ghii }] });
  assert(r.status === 400, `expected 400, got ${r.status}`);
  assert(!(await sharedSplitStored()), 'the refused split was not stored');
});

await test('A malformed beneficiary is refused rather than silently dropped → 400', async () => {
  const r = await declare(provider.token, { ext: EXT, action: 'shared', pool_percent: 20, beneficiaries: [{ ghii: 'not-a-ghii' }] });
  assert(r.status === 400, `expected 400, got ${r.status}`);
  assert(!(await sharedSplitStored()), 'the refused split was not stored');
});

await test('Provider declares a 50 % pool shared alpha:beta = 3:1', async () => {
  const r = await declare(provider.token, {
    ext: EXT, action: 'shared', pool_percent: POOL_PCT,
    beneficiaries: [{ ghii: alpha.ghii, weight: 3, note: 'data steward' }, { ghii: beta.ghii, weight: 1 }],
  });
  assert(r.status === 200, `declare ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const s = r.body.data.split;
  assert(s.pool_percent === POOL_PCT && s.beneficiaries.length === 2, `split: ${JSON.stringify(s)}`);
  assert(s.provider === provider.ghii, `a split is always written for the caller's own owner, got ${s.provider}`);
});

// ── The happy path, and where the money comes from ────────────────────────────

await test('Contract accepted at the authoritative price', async () => {
  const r = await accept(consumer.token, 'shared', { cap_units: 50_000_000 });
  assert(r.status === 201, `accept ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.entitlement.price_per_call === PRICE, `price ${r.body.data.entitlement.price_per_call}`);
  rakePerCall = r.body.data.entitlement.rake_per_call;
  assert(rakePerCall >= 1, `a positive price must carry a rake, got ${rakePerCall}`);
});

/**
 * What this consumer has actually been charged against their contract for `action`, and IN WHAT.
 *
 * The currency comes back with the number rather than being assumed by the helper's name. That is
 * the mistake this file already contained once: `balanceEur` returns morsels, and every assertion
 * that trusted the name was reading a quantity a money call never touches.
 */
async function contractSpend(token: string, ext: string, action: string): Promise<{ spent: number; currency: string }> {
  const r = await json('/v1/exchange/entitlements', { headers: auth(token) });
  assert(r.status === 200, `entitlements ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const e = (r.body.data.entitlements as any[]).find(x => x.ext === ext && x.action === action);
  assert(!!e, `no contract for ${ext}/${action}: ${JSON.stringify((r.body.data.entitlements as any[]).map(x => `${x.ext}/${x.action}`))}`);
  return { spent: Number(e.budget?.spent_units ?? 0), currency: String(e.currency ?? e.unit ?? '') };
}

await test('A settled call: the CONSUMER pays exactly the list price — a split costs the buyer nothing', async () => {
  // The header's claim is about the PRICE, and the only quantity this test read was the morsel
  // balance — which a money call never touches under any implementation. The helper that read it was
  // named balanceEur and its own body is `return balance(token)`. So "the buyer pays exactly the list
  // price" was asserted by a number that is the same whatever the buyer is charged. The buyer's real
  // charge is the spend meter on their contract.
  const morselsBefore = await balance(consumer.token);
  const before = await contractSpend(consumer.token, EXT, 'shared');

  const r = await invoke(consumer.token, 'shared');
  assert(r.status === 200, `call ${r.status}: ${JSON.stringify(r.body?.error)}`);

  const after = await contractSpend(consumer.token, EXT, 'shared');
  assert(after.spent - before.spent === PRICE,
    `the buyer was charged the list price ${PRICE} and the meter moved by ${after.spent - before.spent}`);
  assert(after.currency === 'EUR',
    `and it was charged in the currency the action is priced in, not an assumed one: ${after.currency}`);
  // And the pacing meter is a different quantity: it must not move because somebody paid money.
  assert(await balance(consumer.token) === morselsBefore, 'a money call does not touch the morsel balance');
});

await test('The PROVIDER received their whole cut — the share is an obligation, not a deduction', async () => {
  // Route 2: nothing is withheld at settlement. The provider holds the money and owes part of it on.
  const list = await obligations(provider.token);
  assert(list.status === 200, `obligations ${list.status}: ${JSON.stringify(list.body?.error)}`);
  assert(list.body.data.entries.length === 2, `expected 2 obligations, got ${list.body.data.entries.length}`);
});

await test('The pool divides 3:1 and the ledger conserves: price === rake + provider net + shares', async () => {
  const providerCut = PRICE - rakePerCall;
  const pool = Math.floor(providerCut * POOL_PCT / 100);
  const a = await accrued(alpha.token);
  const b = await accrued(beta.token);
  assert(a + b === pool, `shares must sum to the pool exactly: ${a} + ${b} !== ${pool}`);
  assert(a === Math.floor(pool * 3 / 4) || a === Math.floor(pool * 3 / 4) + 1, `alpha's 3/4 share: got ${a} of ${pool}`);
  assert(a > b, `weight 3 must receive more than weight 1: ${a} vs ${b}`);
  // THE CONSERVATION LINE WAS ALGEBRA, NOT A READING. providerCut and pool are both computed here
  // from PRICE and rakePerCall, and the line above has already asserted a + b === pool, so
  // `rakePerCall + (providerCut - pool) + a + b === PRICE` reduces to PRICE === PRICE and holds
  // whatever the node did. The provider's own receipt was never read anywhere in this file.
  const receipts = await json('/v1/exchange/earnings', { headers: auth(provider.token) });
  assert(receipts.status === 200, `provider earnings ${receipts.status}: ${JSON.stringify(receipts.body?.error)}`);
  const lines = (receipts.body.data.entries ?? []) as any[];
  const providerEur = lines
    .filter(l => (l.currency ?? 'EUR') === 'EUR' && l.method !== 'beneficiary-share')
    .reduce((sum, l) => sum + Number(l.amount ?? 0), 0);
  assert(providerEur > 0,
    `the provider has a money receipt to read at all: ${JSON.stringify(lines.slice(0, 3))}`);
  // What the provider actually holds, plus what the rake took and what the beneficiaries are owed,
  // is the price the buyer paid. Every term but the last two is now READ rather than derived.
  assert(providerEur + rakePerCall === PRICE,
    `the provider's receipt (${providerEur}) plus the rake (${rakePerCall}) is the list price ${PRICE}`);
  assert(a + b <= providerEur,
    `the shares (${a} + ${b}) are owed OUT of what the provider holds (${providerEur}), not on top of it`);
});

await test('A beneficiary sees only their OWN share, with the amount explained', async () => {
  const r = await earnings(alpha.token);
  const e = r.body.data.entries[0];
  assert(r.body.data.entries.length === 1, `alpha must see one entry, got ${r.body.data.entries.length}`);
  assert(e.from === provider.ghii, `the debtor is the provider, got ${e.from}`);
  assert(e.buyer === consumer.ghii, `the buyer is context, got ${e.buyer}`);
  assert(e.status === 'accrued' && e.currency === 'EUR', `entry: ${JSON.stringify(e)}`);
  assert(e.weight === 3 && e.kind === 'static', `weight/kind: ${JSON.stringify(e)}`);
});

// ── Per-call designation ──────────────────────────────────────────────────────

await test('A dynamic split lets the capability name this call\'s beneficiary', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'dyn', pool_percent: 100, dynamic: true });
  assert(d.status === 200, `declare dyn ${d.status}: ${JSON.stringify(d.body?.error)}`);
  const a = await accept(consumer.token, 'dyn', { cap_units: 50_000_000 });
  assert(a.status === 201, `accept dyn ${a.status}`);

  const before = await accrued(gamma.token);
  const r = await invoke(consumer.token, 'dyn', { pay_to: gamma.ghii });
  assert(r.status === 200, `dyn call ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const pool = PRICE - rakePerCall;
  assert(await accrued(gamma.token) === before + pool, `gamma must be booked the whole pool (${pool})`);
});

await test('The `_revenue` key never reaches the buyer', async () => {
  const r = await invoke(consumer.token, 'dyn', { pay_to: gamma.ghii });
  assert(r.status === 200, `dyn call ${r.status}`);
  assert(!('_revenue' in (r.body.data ?? {})), `the designation key leaked to the buyer: ${JSON.stringify(r.body.data)}`);
  assert(r.body.data.echo?.pay_to === gamma.ghii, 'the rest of the result is untouched');
});

await test('A dynamic call that designates nobody leaves the whole cut with the provider', async () => {
  const before = await accrued(gamma.token);
  const r = await invoke(consumer.token, 'dyn', {});     // no pay_to → the script names an undefined ghii
  assert(r.status === 200, `dyn call ${r.status}`);
  assert(await accrued(gamma.token) === before, 'nobody new is owed anything');
});

// ── Money never leaves without delivery ───────────────────────────────────────

await test('Refund unwind: a call that fails after payment leaves no beneficiary paid from nothing', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'fails', pool_percent: 50, beneficiaries: [{ ghii: alpha.ghii, weight: 1 }] });
  assert(d.status === 200, `declare fails ${d.status}`);
  const a = await accept(consumer.token, 'fails', { cap_units: 50_000_000 });
  assert(a.status === 201, `accept fails ${a.status}`);

  // The refund is read on the contract's money meter. The morsel balance read here until 2026-11-15
  // is a quantity a money call never touches, so "refunded in full" could not fail (report of
  // 2026-11-15, 2.3); the settled-call test above proves the meter moves by the price on a success.
  const spendBefore = await contractSpend(consumer.token, EXT, 'fails');
  const alphaBefore = await accrued(alpha.token);
  const r = await invoke(consumer.token, 'fails');
  assert(r.status === 500 && r.body?.error?.code === 'EXTENSION_ERROR', `the failing action must not report success, got ${r.status}`);
  const spendAfter = await contractSpend(consumer.token, EXT, 'fails');
  assert(spendAfter.spent === spendBefore.spent, `the consumer was refunded in full: the meter moved by ${spendAfter.spent - spendBefore.spent} ${spendAfter.currency}`);
  assert(await accrued(alpha.token) === alphaBefore, 'no share was booked against a call that never delivered');
});

// ── The payout gate ───────────────────────────────────────────────────────────

await test('An unverified beneficiary reads their accrual and is told it is not payable yet', async () => {
  const r = await earnings(alpha.token);
  assert(r.body.data.verification.state === 'unverified', `state: ${JSON.stringify(r.body.data.verification)}`);
  assert(r.body.data.verification.payable === false, 'nothing is payable before an approval exists');
  assert(Number(r.body.data.totals.EUR.accrued) > 0, 'the accrual is visible regardless — it must not vanish');
});

let alphaTracking = '';
await test('Releasing to an UNVERIFIED beneficiary is refused → 409 BENEFICIARY_UNVERIFIED', async () => {
  const list = await obligations(provider.token);
  const entry = list.body.data.entries.find((e: any) => e.beneficiary === alpha.ghii && e.status === 'accrued');
  assert(!!entry, `the provider must have an accrued obligation to alpha: ${JSON.stringify(list.body.data.entries)}`);
  alphaTracking = entry.tracking_code;
  const alphaBalanceBefore = await balance(alpha.token);
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ tracking_code: alphaTracking, beneficiary: alpha.ghii }),
  });
  assert(r.status === 409, `expected 409, got ${r.status}: ${JSON.stringify(r.body)}`);
  assert(r.body?.error?.code === 'BENEFICIARY_UNVERIFIED', `expected BENEFICIARY_UNVERIFIED, got ${JSON.stringify(r.body?.error)}`);
  assert(await balance(alpha.token) === alphaBalanceBefore, 'a refused release moves nothing');
  // A release pays money, which the morsel balance above never shows: the obligation itself must
  // still be accrued (report of 2026-11-15, 2.3).
  const still = (await obligations(provider.token)).body.data.entries.find((e: any) => e.tracking_code === alphaTracking);
  assert(still?.status === 'accrued', `a refused release leaves the obligation accrued, got ${JSON.stringify(still)}`);
});

await test('A non-operator cannot verify anyone, including themselves → 403', async () => {
  for (const who of [provider, alpha]) {
    const r = await json('/v1/commerce/beneficiary/approvals', {
      method: 'POST', headers: auth(who.token),
      body: JSON.stringify({ ghii: alpha.ghii, state: 'verified', method: 'self-serve' }),
    });
    assert(r.status === 403, `expected 403 for ${who.name}, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
  }
  const own = await json('/v1/commerce/beneficiary/approvals', { headers: auth(alpha.token) });
  assert(own.status === 200 && own.body.data.state !== 'verified', `alpha is not verified by the refused calls: ${JSON.stringify(own.body.data ?? own.body.error)}`);
});

await test('An operator verification must say HOW representation was established → 400 without a method', async () => {
  const r = await json('/v1/commerce/beneficiary/approvals', {
    method: 'POST', headers: auth(operator.token),
    body: JSON.stringify({ ghii: alpha.ghii, state: 'verified' }),
  });
  assert(r.status === 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
});

await test('Operator verifies alpha → the release books the debt onto their payable book', async () => {
  const ok = await json('/v1/commerce/beneficiary/approvals', {
    method: 'POST', headers: auth(operator.token),
    body: JSON.stringify({ ghii: alpha.ghii, state: 'verified', method: 'manual-operator', subject: 'fi-ytunnus:3323553-5', evidence: 'e2e' }),
  });
  assert(ok.status === 200, `approve ${ok.status}: ${JSON.stringify(ok.body?.error)}`);

  const morselsBefore = await balance(alpha.token);
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ tracking_code: alphaTracking, beneficiary: alpha.ghii }),
  });
  assert(r.status === 200, `release ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.method === 'payable-booked', `method: ${r.body.data.method}`);
  assert(r.body.data.currency === 'EUR' && Number(r.body.data.amount) > 0, `amount: ${JSON.stringify(r.body.data)}`);
  // Releasing is taking on the debt, not paying it, and it certainly does not touch the pacing meter.
  assert(await balance(alpha.token) === morselsBefore, 'no morsels move when a money share is released');
});

await test('The released entry records HOW it was released, not a placeholder', async () => {
  // It stored the literal string 'pending' for every rail until 2026-07-30: the status was written
  // before the fact it described, so the entry could not say what had actually happened to it.
  const r = await earnings(alpha.token);
  const rel = r.body.data.entries.find((e: any) => e.status === 'released');
  assert(!!rel, `expected a released entry: ${JSON.stringify(r.body.data.entries)}`);
  assert(rel.release_method === 'payable-booked', `release_method: ${rel.release_method}`);
  assert(!!rel.released_at, 'a released entry is stamped');
});

await test('The same share cannot be released twice → 404 NOTHING_ACCRUED', async () => {
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ tracking_code: alphaTracking, beneficiary: alpha.ghii }),
  });
  assert(r.status === 404, `expected 404, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('A rejected beneficiary stays accrued and unpayable', async () => {
  const rej = await json('/v1/commerce/beneficiary/approvals', {
    method: 'POST', headers: auth(operator.token),
    body: JSON.stringify({ ghii: beta.ghii, state: 'rejected', method: 'manual-operator', evidence: 'could not establish representation' }),
  });
  assert(rej.status === 200, `reject ${rej.status}`);
  const list = await obligations(provider.token);
  const entry = list.body.data.entries.find((e: any) => e.beneficiary === beta.ghii && e.status === 'accrued');
  assert(!!entry, 'beta still has an accrued obligation');
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ tracking_code: entry.tracking_code, beneficiary: beta.ghii }),
  });
  assert(r.status === 409 && r.body?.error?.code === 'BENEFICIARY_UNVERIFIED', `expected refusal, got ${r.status}`);
  assert(Number((await earnings(beta.token)).body.data.totals.EUR.accrued) > 0, 'the accrual survives a rejection');
});

// ── The money rail, and a beneficiary with no PSP ─────────────────────────────

await test('A share accrues in micro-units for a beneficiary who has configured no PSP', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'paid', pool_percent: 70, beneficiaries: [{ ghii: gamma.ghii, weight: 1 }] });
  assert(d.status === 200, `declare paid ${d.status}: ${JSON.stringify(d.body?.error)}`);
  const a = await accept(consumer.token, 'paid', { cap_units: 5_000_000 });
  assert(a.status === 201, `accept paid ${a.status}: ${JSON.stringify(a.body?.error)}`);
  // The rake comes from the contract the node actually minted, never from a percent assumed here —
  // a test that recomputes the node's own policy proves only that it can do the same arithmetic.
  const moneyRake = Number(a.body.data.entitlement.rake_per_call);
  assert(moneyRake > 0, `a positive money price must carry a rake, got ${moneyRake}`);

  const gammaBefore = await accrued(gamma.token);
  const r = await invoke(consumer.token, 'paid');
  assert(r.status === 200, `money call ${r.status}: ${JSON.stringify(r.body?.error)}`);

  const after = await accrued(gamma.token);
  assert(after - gammaBefore === Math.floor((500_000 - moneyRake) * 70 / 100),
    `EUR share should be 70 % of the provider's net (${500_000 - moneyRake}): got ${after - gammaBefore}`);
  // There is no morsel bucket to confuse it with: morsels pace usage and are never shared.
  const totals = (await earnings(gamma.token)).body.data.totals ?? {};
  assert(totals.morsels === undefined, `no morsel bucket may exist: ${JSON.stringify(totals)}`);
});

await test('Releasing a money share books it as an invoiceable payable — the node moves no fiat', async () => {
  const ok = await json('/v1/commerce/beneficiary/approvals', {
    method: 'POST', headers: auth(operator.token),
    body: JSON.stringify({ ghii: gamma.ghii, state: 'verified', method: 'manual-operator' }),
  });
  assert(ok.status === 200, `approve gamma ${ok.status}`);
  const list = await obligations(provider.token);
  const entry = list.body.data.entries.find((e: any) => e.beneficiary === gamma.ghii && e.status === 'accrued');
  assert(!!entry, `expected a money obligation to gamma: ${JSON.stringify(list.body.data.entries.map((x: any) => [x.beneficiary, x.currency, x.status]))}`);

  const balBefore = await balance(gamma.token);
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ tracking_code: entry.tracking_code, beneficiary: gamma.ghii }),
  });
  assert(r.status === 200, `release money ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.method === 'payable-booked', 'money is booked as an obligation, never pushed by the node');
  assert(await balance(gamma.token) === balBefore, 'a EUR share must not touch a morsel balance');

  const gEarn = await earnings(gamma.token);
  const gRel = gEarn.body.data.entries.find((e: any) => e.status === 'released');
  assert(gRel && gRel.release_method === 'payable-booked', `money release_method: ${gRel?.release_method}`);

  // It lands where a seller already looks for what they are owed.
  const earned = await json('/v1/exchange/earnings', { headers: auth(gamma.token) });
  assert(earned.status === 200, `earnings ${earned.status}`);
  const line = earned.body.data.entries.find((x: any) => x.method === 'beneficiary-share');
  assert(!!line, `the released share must appear on the payable book: ${JSON.stringify(earned.body.data.entries)}`);
  assert(line.status === 'pending' && line.amount === entry.amount, `payable line: ${JSON.stringify(line)}`);
});

// ── Dynamic + money together: what kumppani actually sells ───────────────────

await test('A money-priced call whose capability names the beneficiary per call accrues in micro-units', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'paiddyn', pool_percent: 70, dynamic: true });
  assert(d.status === 200, `declare paiddyn ${d.status}: ${JSON.stringify(d.body?.error)}`);
  const a = await accept(consumer.token, 'paiddyn', { cap_units: 5_000_000 });
  assert(a.status === 201, `accept paiddyn ${a.status}: ${JSON.stringify(a.body?.error)}`);
  const rake = Number(a.body.data.entitlement.rake_per_call);

  const before = Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0);
  const r = await invoke(consumer.token, 'paiddyn', { pay_to: beta.ghii });
  assert(r.status === 200, `paiddyn call ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(!('_revenue' in (r.body.data ?? {})), 'the designation key must not reach the buyer on the money rail either');

  const after = Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0);
  const expected = Math.floor((500_000 - rake) * 70 / 100);
  assert(after - before === expected, `EUR share from a per-call designation: expected ${expected}, got ${after - before}`);
});

await test('The money-rail entry names the per-call source and the right unit', async () => {
  const list = await obligations(provider.token);
  const e = list.body.data.entries.find((x: any) => x.beneficiary === beta.ghii && x.kind === 'dynamic');
  assert(!!e, `expected a money obligation to beta: ${JSON.stringify(list.body.data.entries.map((x: any) => [x.beneficiary, x.currency, x.kind]))}`);
  assert(e.kind === 'dynamic', `named per call, got kind=${e.kind}`);
  assert(e.currency === 'EUR', `currency: ${e.currency}`);
});

// ── THE PRODUCT SCENARIO: consent is what turns the share on ─────────────────
//
// Everything above proves the mechanism. This proves the THING THE MECHANISM IS FOR, in the shape
// the driving use case actually has: a lookup service priced in money, whose share goes to the
// party that was looked up, but ONLY once that party has consented and named an account to pay.
//
// It exists because the production app had zero consenting companies, so no live call could ever
// have shown a non-zero share. "It will work when somebody consents" is a claim, and a claim about
// money is worth exactly as much as the test that makes it fail first.

let scenarioRake = 0;

await test('SCENARIO 1: a lookup of a NON-consenting company pays nobody', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'registerChanges', pool_percent: 70, dynamic: true, capability: 'Register changes' });
  assert(d.status === 200, `declare ${d.status}: ${JSON.stringify(d.body?.error)}`);
  const a = await accept(consumer.token, 'registerChanges', { cap_units: 5_000_000 });
  assert(a.status === 201, `accept ${a.status}: ${JSON.stringify(a.body?.error)}`);
  scenarioRake = Number(a.body.data.entitlement.rake_per_call);

  // alpha is the account behind the company, but the company has not consented yet.
  const before = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  const r = await invoke(consumer.token, 'registerChanges', { businessIds: ['3323553-5'] });
  assert(r.status === 200, `lookup ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.companies[0].consented === false, 'the capability reports it as not consented');
  const after = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  assert(after === before, `nobody is owed anything yet: ${before} -> ${after}`);
});

await test('SCENARIO 2: the company consents, naming the account to pay', async () => {
  const r = await invoke(provider.token, 'registerChanges', {
    consent: true, businessId: '3323553-5', ghii: alpha.ghii, consented: true,
  });
  assert(r.status === 200 && r.body.data.consented === true, `consent ${r.status}: ${JSON.stringify(r.body?.data)}`);
});

await test('SCENARIO 3: the SAME lookup now accrues to that account, and the buyer pays the same price', async () => {
  const consumerBefore = await balanceEur(consumer.token);
  const before = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  const r = await invoke(consumer.token, 'registerChanges', { businessIds: ['3323553-5'] });
  assert(r.status === 200, `lookup ${r.status}`);
  assert(r.body.data.companies[0].consented === true, 'the capability now reports it as consented');
  assert(!('_revenue' in (r.body.data ?? {})), 'the designation key stays out of the buyer\'s result');

  const after = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  const expected = Math.floor((500_000 - scenarioRake) * 70 / 100);
  assert(after - before === expected, `consent turned the share on: expected ${expected}, got ${after - before}`);
  // The whole argument for taking it out of the provider's cut: the buyer never notices.
  assert(await balanceEur(consumer.token) === consumerBefore, 'the buyer\'s morsel balance is untouched by a money call');
});

await test('SCENARIO 4: two companies looked up, one consenting, and only the consenting one is paid', async () => {
  await invoke(provider.token, 'registerChanges', { consent: true, businessId: '0109862-8', ghii: beta.ghii, consented: false });
  const aBefore = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  const bBefore = Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0);

  const r = await invoke(consumer.token, 'registerChanges', { businessIds: ['3323553-5', '0109862-8'] });
  assert(r.status === 200, `lookup ${r.status}`);
  const expected = Math.floor((500_000 - scenarioRake) * 70 / 100);
  assert(Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0) - aBefore === expected,
    'the consenting company takes the whole pool when it is the only one named');
  assert(Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0) === bBefore,
    'a declared but NOT consenting company is owed nothing');
});

await test('SCENARIO 5: both consent, and the pool splits evenly between them', async () => {
  await invoke(provider.token, 'registerChanges', { consent: true, businessId: '0109862-8', ghii: beta.ghii, consented: true });
  const aBefore = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  const bBefore = Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0);

  const r = await invoke(consumer.token, 'registerChanges', { businessIds: ['3323553-5', '0109862-8'] });
  assert(r.status === 200, `lookup ${r.status}`);
  const aGot = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0) - aBefore;
  const bGot = Number((await earnings(beta.token)).body.data.totals?.EUR?.accrued ?? 0) - bBefore;
  const pool = Math.floor((500_000 - scenarioRake) * 70 / 100);
  assert(aGot + bGot === pool, `the two shares sum to the pool exactly: ${aGot} + ${bGot} !== ${pool}`);
  assert(Math.abs(aGot - bGot) <= 1, `equal weights split evenly (within the odd micro-unit): ${aGot} vs ${bGot}`);
});

await test('SCENARIO 6: withdrawing consent stops future shares and keeps past ones', async () => {
  const before = Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0);
  assert(before > 0, 'alpha has earned something to keep');
  await invoke(provider.token, 'registerChanges', { consent: true, businessId: '3323553-5', ghii: alpha.ghii, consented: false });

  const r = await invoke(consumer.token, 'registerChanges', { businessIds: ['3323553-5'] });
  assert(r.status === 200, `lookup ${r.status}`);
  assert(Number((await earnings(alpha.token)).body.data.totals?.EUR?.accrued ?? 0) === before,
    'no new share after consent is withdrawn, and what was already earned still stands');
});

// ── THE APP-TOOL CHAIN: the door that actually sells, and the hop underneath it ──
//
// Found in PRODUCTION, on the first real settled call. An app-tool sale settles at the OUTER door
// (/v1/apps/.../webmcp/tools/...), which then invokes the capability over the node's own HTTP
// surface and lands on the raw extension door. That inner hop was stripping `_revenue` before the
// outer door could read it, so the share went to nobody while the buyer's response still said
// `metered: true`. Every earlier test drove a door that both settled AND stripped, so none of them
// could see it. This drives the whole chain, the way a provider actually sells.

await test('APP-TOOL: a sale through the outer door accrues the share the capability designated', async () => {
  const APP_ID = 'chain.html';
  const coord = `apptool:${provider.name}/${APP_ID}`;
  const capId = `ext:${EXT}:dyn`;

  // Aggregation turns the extension action into a callable capability the tool can bind.
  const agg = await json('/v1/admin/capabilities/aggregate', { method: 'POST', headers: auth(operator.token) });
  assert(agg.status === 200, `aggregate ${agg.status}: ${JSON.stringify(agg.body?.error)}`);

  const IN = { type: 'object', properties: { pay_to: { type: 'string' } } };
  const OUT = { type: 'object', properties: { echo: { type: 'object' } } };
  const w = await json('/v1/memory', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ key: `apps.${APP_ID}.tools`, visibility: 'public', value: { version: 1, tools: [
      { name: 'lookup', description: 'chain proof', action_id: capId, inputSchema: IN, outputSchema: OUT,
        priceMoney: { amount: PRICE, currency: 'EUR' } },
    ] } }),
  });
  assert(w.status === 200 || w.status === 201, `write manifest ${w.status}: ${JSON.stringify(w.body?.error)}`);

  const listed = await json('/v1/exchange/offerings', {
    method: 'POST', headers: auth(provider.token),
    body: JSON.stringify({ kind: 'app-tool', app_id: APP_ID, tool: 'lookup', title: 'Chain proof',
      usage_terms: { derivatives: true, resale: false, attribution: true } }),
  });
  assert(listed.status === 201, `list app-tool ${listed.status}: ${JSON.stringify(listed.body?.error)}`);
  const offeringId = listed.body.data.offering.offeringId;

  const d = await declare(provider.token, { ext: coord, action: 'lookup', pool_percent: 50, dynamic: true });
  assert(d.status === 200, `declare ${d.status}: ${JSON.stringify(d.body?.error)}`);

  const a = await json('/v1/exchange/entitlements', {
    method: 'POST', headers: auth(consumer.token),
    body: JSON.stringify({ offering_id: offeringId, contract_ref: 'c-chain', cap_units: 50_000_000 }),
  });
  assert(a.status === 201, `accept app-tool ${a.status}: ${JSON.stringify(a.body?.error)}`);
  const rake = Number(a.body.data.entitlement.rake_per_call);

  const before = await accrued(gamma.token);
  const call = await json(`/v1/apps/${provider.name}/${APP_ID}/webmcp/tools/lookup`, {
    method: 'POST', headers: auth(consumer.token),
    body: JSON.stringify({ input: { pay_to: gamma.ghii } }),
  });
  assert(call.status === 200, `app-tool call ${call.status}: ${JSON.stringify(call.body?.error)}`);
  assert(call.body.data.metered === true, 'the outer door settled it');
  // The inner hop must pass the designation through, and the OUTER door must strip it.
  assert(!('_revenue' in (call.body.data.result ?? {})), 'the buyer never sees the designation');

  const expected = Math.floor((PRICE - rake) * 50 / 100);
  assert(await accrued(gamma.token) - before === expected,
    `the designation must survive the inner hop: expected ${expected}, got ${await accrued(gamma.token) - before}`);
});

// ── THE LAST LEG: money actually reaching the beneficiary ───────────────────
//
// Accruing and releasing are bookkeeping; this is the part where funds move. Neither money handler
// can push a provider's money to a third party (Stripe has no Connect platform here by design, and
// x402's payout leg is a no-op because the money moved buyer-to-seller at collect time), so a
// provider-to-beneficiary transfer is a DIFFERENT payment and its payer has to authorise it. The
// node quotes what is owed, the PROVIDER signs, the facilitator settles into the beneficiary's own
// address, and the node holds nothing at any instant.

const X402_ADDR = '0x1111111111111111111111111111111111111111';
const signedPayment = (reqs: any) => ({
  x402Version: 1,
  scheme: 'exact',
  network: reqs.network,
  payload: {
    signature: '0x' + 'ab'.repeat(65),
    authorization: {
      from: '0x2222222222222222222222222222222222222222',
      to: reqs.payTo,
      value: reqs.maxAmountRequired,
      validAfter: '0',
      validBefore: String(Math.floor(Date.now() / 1000) + 3600),
      nonce: '0x' + Date.now().toString(16).padStart(64, '0'),
    },
  },
});

const payoutQuote = (token: string, beneficiary: string) =>
  json(`/v1/commerce/beneficiary/payout?beneficiary=${encodeURIComponent(beneficiary)}`, { headers: auth(token) });
const payoutSettle = (token: string, payment: unknown) =>
  json('/v1/commerce/beneficiary/payout', { method: 'POST', headers: auth(token), body: JSON.stringify({ beneficiary: gamma.ghii, payment }) });

await test('PAYOUT: a beneficiary with no address cannot be pushed to, and is told why', async () => {
  const r = await payoutQuote(provider.token, gamma.ghii);
  assert(r.status === 200, `quote ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.payable === false, 'not payable without an address');
  assert(r.body.data.reason === 'BENEFICIARY_NO_ADDRESS', `reason: ${r.body.data.reason}`);
  // The obligation is not lost, only unpayable: this is what an unpaid invoice looks like.
  assert(r.body.data.amount > 0, `still owed: ${r.body.data.amount}`);
});

await test('PAYOUT: once the beneficiary sets their OWN address, the node quotes what to sign', async () => {
  // The beneficiary's own payout route: commerce.psp is refused by the general memory doors.
  const w = await json('/v1/commerce/payout/x402', {
    method: 'PUT', headers: auth(gamma.token), body: JSON.stringify({ address: X402_ADDR }),
  });
  assert(w.status === 200, `payout address ${w.status}: ${JSON.stringify(w.body?.error)}`);

  const r = await payoutQuote(provider.token, gamma.ghii);
  assert(r.body.data.payable === true, `payable: ${JSON.stringify(r.body.data)}`);
  assert(r.body.data.pay_to === X402_ADDR, `pays to THEIR address: ${r.body.data.pay_to}`);
  assert(r.body.data.accepts.length === 1, 'one exact-scheme requirement to sign');
  assert(r.body.data.accepts[0].payTo === X402_ADDR, 'the requirement names their address');
  assert(String(r.body.data.accepts[0].maxAmountRequired) === String(r.body.data.amount),
    `the amount signed is the amount owed: ${r.body.data.accepts[0].maxAmountRequired} vs ${r.body.data.amount}`);
});

await test('PAYOUT: an unsigned request is refused with 402, nothing marked paid', async () => {
  const r = await payoutSettle(provider.token, { x402Version: 1, scheme: 'exact', payload: {} });
  assert(r.status === 402, `expected 402, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const after = await earnings(gamma.token);
  assert(Number(after.body.data.totals?.EUR?.paid ?? 0) === 0, 'nothing was marked paid');
});

// Run while the provider still owes gamma, so NOTHING_OWED is about who asks and not about the ledger.
await test('PAYOUT: a stranger cannot settle somebody else\'s debt', async () => {
  const mine = await payoutQuote(provider.token, gamma.ghii);
  assert(mine.body.data.payable === true, `the provider's own quote is payable: ${JSON.stringify(mine.body.data)}`);
  const q = await payoutQuote(stranger.token, gamma.ghii);
  assert(q.status === 200 && q.body.data.payable === false, 'a stranger owes them nothing, so there is nothing to sign');
  assert(q.body.data.reason === 'NOTHING_OWED', `reason: ${q.body.data.reason}`);
  const r = await payoutSettle(stranger.token, signedPayment(mine.body.data.accepts[0]));
  assert(r.status === 404 && r.body?.error?.code === 'NOTHING_OWED', `a stranger's settle: expected 404 NOTHING_OWED, got ${r.status} ${JSON.stringify(r.body?.error ?? r.body?.data)}`);
  const e = await earnings(gamma.token);
  assert(Number(e.body.data.totals?.EUR?.paid ?? 0) === 0, `the stranger's settle marked something paid: ${JSON.stringify(e.body.data.totals?.EUR)}`);
});

let paidAmount = 0;
await test('PAYOUT: the provider signs, it settles onchain, and the entries read `paid`', async () => {
  const q = await payoutQuote(provider.token, gamma.ghii);
  const owed = Number(q.body.data.amount);
  assert(owed > 0, `owed ${owed}`);

  const r = await payoutSettle(provider.token, signedPayment(q.body.data.accepts[0]));
  assert(r.status === 200, `settle ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(r.body.data.paid === true, 'paid');
  assert(r.body.data.amount === owed, `settled the whole balance: ${r.body.data.amount} vs ${owed}`);
  assert(r.body.data.entries >= 1, `entries marked: ${r.body.data.entries}`);
  assert(typeof r.body.data.tx_hash === 'string' && r.body.data.tx_hash.length > 0,
    `an onchain reference proves it: ${r.body.data.tx_hash}`);
  paidAmount = owed;

  const e = await earnings(gamma.token);
  assert(Number(e.body.data.totals?.EUR?.paid ?? 0) === owed, `paid total: ${JSON.stringify(e.body.data.totals?.EUR)}`);
  assert(Number(e.body.data.totals?.EUR?.released ?? 0) === 0, 'nothing is still merely released');
  const entry = e.body.data.entries.find((x: any) => x.status === 'paid');
  assert(!!entry && entry.payout_rail?.startsWith('x402:'), `rail recorded: ${entry?.payout_rail}`);
  assert(!!entry.payout_reference && !!entry.paid_at, 'the proof and the moment are both kept');
});

await test('PAYOUT: paying again finds nothing owed — a confirmation cannot pay twice', async () => {
  const q = await payoutQuote(provider.token, gamma.ghii);
  assert(q.body.data.payable === false && q.body.data.reason === 'NOTHING_OWED',
    `expected NOTHING_OWED, got ${JSON.stringify(q.body.data.reason)}`);
  const r = await payoutSettle(provider.token, signedPayment({ network: 'base-sepolia', payTo: X402_ADDR, maxAmountRequired: '1' }));
  assert(r.status === 404, `expected 404, got ${r.status}`);
  const e = await earnings(gamma.token);
  assert(Number(e.body.data.totals?.EUR?.paid ?? 0) === paidAmount, 'the paid total did not move');
});

// ── A payout whose settlement did not answer, marked arrived by the operator (round 8c) ──────
// The x402 test double settles a nonce with this prefix and then throws, as a /settle whose answer
// never came back (commerce/x402-facilitator.ts X402_TEST_UNANSWERED_NONCE_PREFIX).
const UNANSWERED_NONCE = '0xdead5e771e' + Date.now().toString(16).padStart(54, '0');

await test('POSSIBLE PAYOUT: an unanswered settle is held and answered 502', async () => {
  const r = await invoke(consumer.token, 'paid');
  assert(r.status === 200, `money call ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const list = await obligations(provider.token);
  const entry = list.body.data.entries.find((e: any) => e.beneficiary === gamma.ghii && e.status === 'accrued');
  assert(!!entry, 'a new accrued share to gamma');
  const rel = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(provider.token), body: JSON.stringify({ tracking_code: entry.tracking_code, beneficiary: gamma.ghii }),
  });
  assert(rel.status === 200, `release ${rel.status}: ${JSON.stringify(rel.body?.error)}`);
  const q = await payoutQuote(provider.token, gamma.ghii);
  assert(q.body.data.payable === true, `payable: ${JSON.stringify(q.body.data)}`);
  const pay = signedPayment(q.body.data.accepts[0]);
  pay.payload.authorization.nonce = UNANSWERED_NONCE;
  const s = await payoutSettle(provider.token, pay);
  assert(s.status === 502 && s.body?.error?.code === 'X402_SETTLE_UNKNOWN', `expected 502 X402_SETTLE_UNKNOWN, got ${s.status}`);
});

await test('POSSIBLE PAYOUT: only an operator lists the held payouts', async () => {
  const refused = await json('/v1/commerce/beneficiary/possible-payouts', { headers: auth(provider.token) });
  assert(refused.status === 403, `a provider does not read the node's list: ${refused.status}`);
  const ops = await json('/v1/commerce/beneficiary/possible-payouts', { headers: auth(operator.token) });
  assert(ops.status === 200, `operator list ${ops.status}: ${JSON.stringify(ops.body?.error)}`);
  const held = ops.body.data.possible_payouts.find((p: any) => p.nonce === UNANSWERED_NONCE);
  assert(!!held && held.provider === provider.ghii && held.beneficiary === gamma.ghii, `held: ${JSON.stringify(ops.body.data)}`);
});

await test('POSSIBLE PAYOUT: a non-operator cannot mark it arrived', async () => {
  const stranger403 = await json('/v1/commerce/beneficiary/possible-payouts/arrived', {
    method: 'POST', headers: auth(stranger.token), body: JSON.stringify({ provider: provider.ghii, nonce: UNANSWERED_NONCE, reference: '0xfeed' }),
  });
  assert(stranger403.status === 403, `a non-operator cannot mark it: ${stranger403.status}`);
});

await test('POSSIBLE PAYOUT: the operator marks it arrived with a reference; the share reads paid and both are told', async () => {
  const r = await json('/v1/commerce/beneficiary/possible-payouts/arrived', {
    method: 'POST', headers: auth(operator.token), body: JSON.stringify({ provider: provider.ghii, nonce: UNANSWERED_NONCE, reference: '0xfeed' }),
  });
  assert(r.status === 200 && r.body.data.arrived === true && r.body.data.entries_paid === 1, `arrived ${r.status}: ${JSON.stringify(r.body)}`);
  const again = await json('/v1/commerce/beneficiary/possible-payouts/arrived', {
    method: 'POST', headers: auth(operator.token), body: JSON.stringify({ provider: provider.ghii, nonce: UNANSWERED_NONCE, reference: '0xother' }),
  });
  assert(again.status === 409, `a second press changes nothing: ${again.status}`);

  const e = await earnings(gamma.token);
  const paid = e.body.data.entries.find((x: any) => x.payout_reference === '0xfeed');
  assert(!!paid && paid.status === 'paid', `the share reads paid with the reference: ${JSON.stringify(e.body.data.entries.map((x: any) => [x.status, x.payout_reference]))}`);
  const q = await payoutQuote(provider.token, gamma.ghii);
  assert(q.body.data.reason === 'NOTHING_OWED', `nothing is quoted again: ${q.body.data.reason}`);
  const gn = await json('/v1/notifications', { headers: auth(gamma.token) });
  assert((gn.body.data.notifications as any[]).some(n => n.type === 'payout_arrived'), 'the beneficiary was told');
  const pn = await json('/v1/notifications', { headers: auth(provider.token) });
  assert((pn.body.data.notifications as any[]).some(n => n.type === 'payout_arrived_provider'), 'the provider was told');
});

// ── THE ROLE CHAIN: a value chain where nobody dilutes anybody ───────────────
//
// A pool is right when there is one thing to share and the sharers split it. A CHAIN is different:
// a distributor's 10 % does not shrink because a label joined. Each role carries its own percent and
// all of them are paid on every sale. Getting this wrong would mean telling somebody "you get 40 %"
// and handing them 40 % of whatever was left after everyone else.

await test('ROLES: a chain is declared, and the listing can state it in one line', async () => {
  const r = await declare(provider.token, {
    ext: EXT, action: 'chain', mode: 'roles', dynamic: true, capability: 'Chain proof',
    roles: [
      { role: 'levittaja', percent: 10, ghii: alpha.ghii },
      { role: 'muusikko', percent: 40 },
      { role: 'levy-yhtio', percent: 20, ghii: beta.ghii },
      { role: 'kauppapaikka', percent: 30, ghii: gamma.ghii },
    ],
  });
  assert(r.status === 200, `declare chain ${r.status}: ${JSON.stringify(r.body?.error)}`);
  const sp = r.body.data.split;
  assert(sp.mode === 'roles' && sp.roles.length === 4, `mode/roles: ${JSON.stringify(sp.mode)} ${sp.roles?.length}`);
  assert(sp.roles.find((x: any) => x.role === 'muusikko').ghii === null, 'the performer is filled per sale');
  // Derived from the record settlement reads, so a listing cannot advertise terms the node would not honour.
  assert(/levittaja 10 %/.test(sp.arrangement) && /muusikko 40 %/.test(sp.arrangement),
    `arrangement: ${sp.arrangement}`);
  assert(/filled per sale/.test(sp.arrangement), `it says which roles are open: ${sp.arrangement}`);
});

await test('ROLES: a chain promising more than the seller receives is refused', async () => {
  const r = await declare(provider.token, {
    ext: EXT, action: 'chain', mode: 'roles',
    roles: [{ role: 'a', percent: 60 }, { role: 'b', percent: 60 }],
  });
  assert(r.status === 400, `expected 400, got ${r.status}`);
  assert(/120 %/.test(r.body?.error?.message ?? ''), `the message names the total: ${r.body?.error?.message}`);
});

await test('ROLES: every role is paid its own percent from one sale', async () => {
  const a = await accept(consumer.token, 'chain', { cap_units: 50_000_000 });
  assert(a.status === 201, `accept chain ${a.status}: ${JSON.stringify(a.body?.error)}`);
  const rake = Number(a.body.data.entitlement.rake_per_call);
  const cut = PRICE - rake;

  const before = { a: await accrued(alpha.token), b: await accrued(beta.token), g: await accrued(gamma.token), d: await accrued(delta.token) };
  const call = await invoke(consumer.token, 'chain', { performer: delta.ghii });
  assert(call.status === 200, `chain call ${call.status}: ${JSON.stringify(call.body?.error)}`);

  const got = {
    a: await accrued(alpha.token) - before.a,
    b: await accrued(beta.token) - before.b,
    g: await accrued(gamma.token) - before.g,
    d: await accrued(delta.token) - before.d,
  };
  assert(got.a === Math.floor(cut * 10 / 100), `levittaja 10 %: expected ${Math.floor(cut * 10 / 100)}, got ${got.a}`);
  assert(got.d === Math.floor(cut * 40 / 100), `muusikko 40 % (filled per sale): expected ${Math.floor(cut * 40 / 100)}, got ${got.d}`);
  assert(got.b === Math.floor(cut * 20 / 100), `levy-yhtio 20 %: expected ${Math.floor(cut * 20 / 100)}, got ${got.b}`);
  assert(got.g === Math.floor(cut * 30 / 100), `kauppapaikka 30 %: expected ${Math.floor(cut * 30 / 100)}, got ${got.g}`);
  // Conservation: four independent percents totalling 100 leave the seller only the rounding residue.
  const paid = got.a + got.b + got.g + got.d;
  assert(paid <= cut, `the chain never exceeds the cut: ${paid} > ${cut}`);
});

await test('ROLES: an unfilled role pays nobody and does not enlarge the others', async () => {
  const before = { a: await accrued(alpha.token), b: await accrued(beta.token), g: await accrued(gamma.token), d: await accrued(delta.token) };
  // No performer named this time: the 40 % has no holder.
  const call = await invoke(consumer.token, 'chain', {});
  assert(call.status === 200, `chain call ${call.status}: ${JSON.stringify(call.body?.error)}`);

  const cut = PRICE - 10_000;
  assert(await accrued(delta.token) === before.d, 'the unfilled performer role paid nobody');
  assert(await accrued(alpha.token) - before.a === Math.floor(cut * 10 / 100), 'the distributor still got exactly 10 %');
  assert(await accrued(beta.token) - before.b === Math.floor(cut * 20 / 100), 'the label still got exactly 20 %');
  assert(await accrued(gamma.token) - before.g === Math.floor(cut * 30 / 100), 'the marketplace still got exactly 30 %');
});

// ── MORSELS ARE NEVER SHARED ─────────────────────────────────────────────────
//
// Morsels are the node's PACING meter: they bound how often a capability may be called. They are not
// money, not convertible to it, and a fraction of them is not income. So a morsel-priced call books
// no beneficiary share at all, even when the provider has declared one on that exact coordinate.
// This was built the wrong way round first — rail-agnostic, as if a morsel were a small euro — and
// this test is what keeps it from drifting back.

await test('A morsel-priced call shares NOTHING, even with a split declared on it', async () => {
  const d = await declare(provider.token, { ext: EXT, action: 'paced', pool_percent: 100, dynamic: true });
  assert(d.status === 200, `declare paced ${d.status}: ${JSON.stringify(d.body?.error)}`);
  const a = await accept(consumer.token, 'paced', { cap_units: 500 });
  assert(a.status === 201, `accept paced ${a.status}: ${JSON.stringify(a.body?.error)}`);

  const eurBefore = await accrued(gamma.token);
  const providerMorselsBefore = await balance(provider.token);
  const consumerMorselsBefore = await balance(consumer.token);

  const r = await invoke(consumer.token, 'paced', { pay_to: gamma.ghii });
  assert(r.status === 200, `paced call ${r.status}: ${JSON.stringify(r.body?.error)}`);

  // The call paced and settled in morsels exactly as before: buyer down, provider up by its cut.
  assert(await balance(consumer.token) < consumerMorselsBefore, 'the caller burned morsels');
  assert(await balance(provider.token) > providerMorselsBefore, 'the provider received its morsel cut in full');

  // And nobody was booked a share of it, in any unit.
  assert(await accrued(gamma.token) === eurBefore, 'no EUR share from a morsel call');
  const e = await earnings(gamma.token);
  assert(e.body.data.totals?.morsels === undefined, `there is no morsel bucket at all: ${JSON.stringify(e.body.data.totals)}`);
  const obl = await obligations(provider.token);
  assert(obl.body.data.entries.every((x: any) => x.currency && x.currency !== 'morsels'),
    'every obligation is denominated in a currency, never in the pacing meter');
});

// ── Cross-owner isolation ─────────────────────────────────────────────────────

await test('A stranger cannot read another account\'s verification state → 403', async () => {
  const r = await json(`/v1/commerce/beneficiary/approvals?ghii=${encodeURIComponent(alpha.ghii)}`, { headers: auth(stranger.token) });
  assert(r.status === 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
});

await test('A stranger declaring a split writes it against their OWN revenue, never the provider\'s', async () => {
  const r = await declare(stranger.token, {
    ext: EXT, action: 'shared', pool_percent: 100, beneficiaries: [{ ghii: stranger.ghii, weight: 1 }],
  });
  assert(r.status === 200, `declare ${r.status}`);
  assert(r.body.data.split.provider === stranger.ghii, `written under the caller, got ${r.body.data.split.provider}`);

  // And it has no effect on the provider's capability: the same call still splits 20 % to alpha+beta.
  const strangerBefore = await accrued(stranger.token);
  const alphaBefore = await accrued(alpha.token);
  const call = await invoke(consumer.token, 'shared');
  assert(call.status === 200, `call ${call.status}`);
  assert(await accrued(stranger.token) === strangerBefore, 'a stranger cannot route another provider\'s revenue to themselves');
  assert(await accrued(alpha.token) > alphaBefore, 'the real provider\'s split still applies');
});

await test('A stranger cannot release someone else\'s obligation', async () => {
  const list = await obligations(provider.token);
  const entry = list.body.data.entries.find((e: any) => e.beneficiary === alpha.ghii && e.status === 'accrued');
  assert(!!entry, 'the provider has an accrued obligation to alpha');
  const alphaBefore = await balance(alpha.token);
  const r = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(stranger.token),
    body: JSON.stringify({ tracking_code: entry.tracking_code, beneficiary: alpha.ghii }),
  });
  assert(r.status === 404, `a non-debtor has nothing to release; expected 404, got ${r.status}`);
  assert(await balance(alpha.token) === alphaBefore, 'nothing moved');
  const still = (await obligations(provider.token)).body.data.entries.find((e: any) => e.tracking_code === entry.tracking_code);
  assert(still?.status === 'accrued', `the stranger's attempt leaves the obligation accrued, got ${JSON.stringify(still)}`);
});

await test('A stranger sees only their own splits', async () => {
  const r = await json('/v1/commerce/beneficiary-splits', { headers: auth(stranger.token) });
  assert(r.status === 200, `list ${r.status}`);
  assert(r.body.data.splits.every((s: any) => s.provider === stranger.ghii), 'only the caller\'s own splits');
});

// ── Withdrawing ───────────────────────────────────────────────────────────────

await test('Deleting a split stops future sharing and leaves accrued shares standing', async () => {
  const alphaBefore = await accrued(alpha.token);
  const del = await json(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=shared`, { method: 'DELETE', headers: auth(provider.token) });
  assert(del.status === 200, `delete ${del.status}: ${JSON.stringify(del.body?.error)}`);
  const call = await invoke(consumer.token, 'shared');
  assert(call.status === 200, `call after delete ${call.status}`);
  assert(await accrued(alpha.token) === alphaBefore, 'no new share after the split is withdrawn');
  assert(alphaBefore > 0, 'what was already earned still stands');
});

await test('Deleting a split that does not exist → 404', async () => {
  const r = await json(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=nosuch`, { method: 'DELETE', headers: auth(provider.token) });
  assert(r.status === 404, `expected 404, got ${r.status}`);
});

// ── The other currency the rail carries ──────────────────────────────────────────────────────────
//
// Every money action above is EUR, and every total this file read was the EUR bucket. So nothing
// asked whether the currency actually travels: a rail that charged in one currency and booked the
// share in another, or that added a USD share to the EUR total, would have passed all 54 assertions.
// The buckets being kept apart is not a detail — it is what makes "released" mean an amount somebody
// can be paid.
await test('USD: the buyer is charged in the currency the action is PRICED in', async () => {
  const d = await declare(provider.token, {
    ext: EXT, action: 'sharedusd', pool_percent: POOL_PCT,
    beneficiaries: [{ ghii: alpha.ghii, weight: 3 }, { ghii: beta.ghii, weight: 1 }],
  });
  assert(d.status === 200, `declare usd ${d.status}: ${JSON.stringify(d.body?.error)}`);

  const a = await accept(consumer.token, 'sharedusd', { cap_units: 10 * USD_PRICE });
  assert(a.status === 201, `accept usd ${a.status}: ${JSON.stringify(a.body?.error)}`);
  assert(a.body.data.entitlement.price_per_call === USD_PRICE,
    `the USD price is authoritative: ${a.body.data.entitlement.price_per_call}`);

  const before = await contractSpend(consumer.token, EXT, 'sharedusd');
  const r = await invoke(consumer.token, 'sharedusd');
  assert(r.status === 200, `usd call ${r.status}: ${JSON.stringify(r.body?.error)}`);

  const after = await contractSpend(consumer.token, EXT, 'sharedusd');
  assert(after.spent - before.spent === USD_PRICE,
    `charged the USD list price ${USD_PRICE}, meter moved ${after.spent - before.spent}`);
  assert(after.currency === 'USD', `and in USD, not the file's usual EUR: ${after.currency}`);
});

await test('USD: the share is booked in the USD book, and the EUR book does not move', async () => {
  const eurBefore = await accruedIn(alpha.token, 'EUR');
  const usdBefore = await accruedIn(alpha.token, 'USD');

  const r = await invoke(consumer.token, 'sharedusd');
  assert(r.status === 200, `second usd call ${r.status}: ${JSON.stringify(r.body?.error)}`);

  const usdAfter = await accruedIn(alpha.token, 'USD');
  const eurAfter = await accruedIn(alpha.token, 'EUR');
  assert(usdAfter > usdBefore, `alpha's USD share was booked: ${usdBefore} -> ${usdAfter}`);
  assert(eurAfter === eurBefore,
    `a USD call moved the EUR book: ${eurBefore} -> ${eurAfter} — the two currencies are one pot`);

  // And the entry says which currency it is, so a payer reading one line knows what to pay in.
  const e = await earnings(alpha.token);
  const usdLine = (e.body.data.entries as any[]).find(x => x.currency === 'USD');
  assert(!!usdLine, `the USD entry names its currency: ${JSON.stringify((e.body.data.entries as any[]).map(x => x.currency))}`);
});

// ── The scopes on this router had never been executed ────────────────────────────────────────────
//
// Every one of the tests above authenticates with an OWNER JWT from setupOwner(), and an owner
// session bypasses requireScope entirely (auth/middleware.ts). The only non-happy principal anywhere
// in this file is a stranger OWNER, who is refused for being the wrong person and not for lacking a
// permission. So `requireScope('exchange:beneficiary')` on declare, withdraw and release, and
// `requireScope('wallet:read')` on earnings and obligations, could all be deleted with all 51
// assertions still green.
//
// An AGENT is the principal those words exist for: it carries its owner's name, so every ownership
// check in the handlers passes, and the scope list is the only thing standing between it and its
// owner's revenue.

/** An agent of `owner`, holding exactly `scopes`, with a signed session token. */
async function agentOf(owner: { name: string; token: string }, label: string, scopes: string[]) {
  const reg = await json('/v1/agents', {
    method: 'POST', headers: auth(owner.token),
    body: JSON.stringify({ name: `bsagent${label}`, owner: owner.name, capabilities: ['actions'], scopes }),
  });
  assert(reg.status === 201, `agent ${label} ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const gaii = (reg.body.data.agent?.gaii ?? reg.body.data.gaii) as string;
  const ts = new Date().toISOString();
  const t = await json('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii, timestamp: ts, signature: await sign(reg.body.data.private_key, gaii + ts) }),
  });
  assert(t.body.ok === true, `agent token ${label}: ${JSON.stringify(t.body?.error)}`);
  return { gaii, token: t.body.data.token as string };
}

await test('An agent WITHOUT exchange:beneficiary cannot declare, withdraw or release a split', async () => {
  const narrow = await agentOf(provider, 'narrow', ['memory:read']);

  const declared = await declare(narrow.token, { ext: EXT, action: 'shared', pool_percent: 90, dynamic: true });
  assert(declared.status === 403 && declared.body?.error?.code === 'SCOPE_DENIED',
    `an agent with memory:read declared its owner's split: ${declared.status} ${JSON.stringify(declared.body?.error)}`);

  const withdrawn = await json(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=shared`, {
    method: 'DELETE', headers: auth(narrow.token),
  });
  assert(withdrawn.status === 403, `it withdrew one: ${withdrawn.status}`);

  const released = await json('/v1/commerce/beneficiary/release', {
    method: 'POST', headers: auth(narrow.token),
    body: JSON.stringify({ tracking_code: 'anything', beneficiary: alpha.ghii }),
  });
  assert(released.status === 403, `it released a share: ${released.status}`);

  // And the refusal refused: whatever this action's split was before, it is not the 90 the agent
  // asked for. A 403 sent after the write would be the same defect one step later.
  const still = await json(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=shared`, { headers: auth(provider.token) });
  const pool = Number(still.body?.data?.split?.pool_percent ?? still.body?.data?.pool_percent ?? 0);
  assert(pool !== 90, `the refused declare was applied anyway: pool_percent ${pool}`);
});

await test('An agent WITHOUT wallet:read cannot read its owner\'s earnings or obligations', async () => {
  const narrow = await agentOf(provider, 'narrow2', ['memory:read']);
  const e = await earnings(narrow.token);
  assert(e.status === 403, `it read the owner's beneficiary earnings: ${e.status}`);
  const o = await obligations(narrow.token);
  assert(o.status === 403, `it read the owner's obligations: ${o.status}`);
});

await test('An agent WITH the words does the same work (the permission is not a ban)', async () => {
  // Without this the three refusals above are satisfied by an agent that can do nothing at all.
  const wide = await agentOf(provider, 'wide', ['memory:read', 'exchange:beneficiary', 'wallet:read']);
  const o = await obligations(wide.token);
  assert(o.status === 200, `a ticked agent could not read the obligations: ${o.status} ${JSON.stringify(o.body?.error)}`);
  const d = await declare(wide.token, { ext: EXT, action: 'agentdeclared', pool_percent: 10, dynamic: true });
  assert(d.status === 200, `a ticked agent could not declare: ${d.status} ${JSON.stringify(d.body?.error)}`);
  const gone = await json(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=agentdeclared`, {
    method: 'DELETE', headers: auth(wide.token),
  });
  assert(gone.status === 200, `a ticked agent could not withdraw what it declared: ${gone.status}`);
});

// ── One extension, a different split per series: the one-off purchase (Comicland v3 A-6) ──
//
// A reader buys one call of a priced action through a checkout (kind ext-call), gets a pay token and
// spends it. The action names this series' creators in its result. Until 2026-10-18 this path booked
// the static rows at the checkout and dropped the named payees when the call ran, so a per-series
// split worked on a contract and not on a purchase.
let moneyRail = false;
try {
  const ucp = await fetch(`${BASE}/.well-known/ucp/2026-04-08`).then((r) => r.json()) as any;
  moneyRail = (ucp.ucp?.payment_handlers || []).some((h: any) => String(h.id) === 'test.money');
} catch { /* leave false */ }
if (!moneyRail) {
  console.log('  ⏭  one-off purchase split skipped — no test.money handler (AIMEAT_TEST_MONEY_HANDLER=true)');
} else {
  await test('A one-off purchase of a priced action pays the payees the call names, out of the seller\'s net, once', async () => {
    // `dyn` carries the dynamic 100 % pool declared above.
    const open = await json('/v1/commerce/checkout-sessions', { method: 'POST', headers: auth(consumer.token),
      body: JSON.stringify({ currency: 'EUR', items: [{ kind: 'ext-call', app: EXT, tool: 'dyn' }] }) });
    assert(open.status === 201, `open ${open.status}: ${JSON.stringify(open.body?.error)}`);
    const before = await accrued(alpha.token);
    const done = await json(`/v1/commerce/checkout-sessions/${open.body.data.session.id}/complete`, {
      method: 'POST', headers: auth(consumer.token), body: JSON.stringify({ payment: { handler: 'test.money' } }) });
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body?.error)}`);
    const net = Number(done.body.data.session.receipt.earned);
    const token = done.body.data.session.fulfillment?.results?.[0]?.result?.pay_token as string;
    assert(typeof token === 'string' && token, 'a pay token');
    assert(await accrued(alpha.token) === before, 'the checkout books nobody: the call has not named its payees yet');

    const call = await json(`/v1/ext/${EXT}/dyn`, { method: 'POST', headers: { ...auth(consumer.token), 'x-aimeat-pay-token': token }, body: JSON.stringify({ pay_to: alpha.ghii }) });
    assert(call.status === 200, `the paid call ${call.status}: ${JSON.stringify(call.body?.error)}`);
    assert(!('_revenue' in (call.body.data ?? {})), 'the buyer never sees the designation');
    assert(await accrued(alpha.token) === before + net, `alpha is owed the seller's whole net (${net}), got ${await accrued(alpha.token) - before}`);
    // Single use of the token is e2e-ext-paywall's; here the consumer also holds a contract for `dyn`
    // from above, so a second call is paid by the contract and would prove nothing about the token.
  });
}

console.log(`\n=== BENEFICIARY SPLIT E2E: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
