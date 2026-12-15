/**
 * @file test/e2e-ext-paywall.ts
 * @description E2E for the priced raw-call paywall (design notes doc-r6tyr3o, roadmap
 *   rm-commercial-raw-calls). Proves the runtime invariants of services/extension-access/paywall.ts:
 *   owner-free (both direct paths); a cross-owner call's morsels (`tollMorsels`, a 3.x `payMorsels`)
 *   are PACING: one charge, the burn rate's share burned and the rest credited to the owner;
 *   money channel → 402 (Phase 3 pending); insufficient balance → 402 with no partial debit;
 *   free (non-commercial) public call; refund-on-throw; and install-time C1/no-mint validation.
 * @usage cd aimeat && AIMEAT_EXTENSIONS_ENABLED=true pnpm exec tsx test/e2e-ext-paywall.ts
 * @version-history
 *   2026-12-15 — Rule 2b: a token refused for the wrong action still pays for its own action.
 *   v1.5.0 — 2026-11-15 — Audit L050: a forged x-aimeat-internal-pass header from outside is charged the
 *     toll as if absent; single use and randomness are held in test/unit/internal-pass.test.ts.
 *   v1.4.0 — 2026-10-12 — Node 4.0.0 refuses `commercial.payMorsels` (MORSEL_PRICE_REMOVED), so the shared
 *     extension states `tollMorsels` (the unaffordable action at the per-call ceiling of 100, which the
 *     old 9 999 was clamped to). The case whose subject is the 3.x figure installs its own extension and
 *     is version-aware: one pacing charge on 3.x, the install refused and nothing installed on 4.0.0.
 *   v1.3.0 — 2026-10-11 — A morsel is pacing, never a price (decision-morseli-on-tahdistus-ei-hinta-
 *     tarjouksen-kaksi-arvoa): `payMorsels` and `tollMorsels` are one pacing charge, part burned and
 *     the rest credited to the owner. The two economics assertions read that; every refusal stays.
 *   v1.2.0 — 2026-10-09 — A wrong-buyer attempt leaves the token spendable by its buyer, and the
 *     seller's order list carries no pay token (secrets audit 2026-10-09, S-3).
 *   v1.1.0 — 2026-08-10 — The unaffordable action is priced at 9 999 rather than 10 million. What
 *     the test needs is a price above the welcome bonus (100), and the node now caps manifest prices.
 *   v1.0.0 — 2026-07-17 — Initial (Phase 4 — morsel paywall runtime proof)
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
import { createHash, randomBytes } from 'node:crypto';
import { authorizeParams, mcpPkce, tokenParams } from './helpers/mcp-oauth-pkce.js';
import { ownerSignIn } from './helpers/owner-login.js';
import { removedOn } from './helpers/node-release.js';
import { MORSEL_PRICE_FIELDS_REMOVED_IN } from '../src/config/pacing.js';
ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
async function sign(privB64: string, msg: string): Promise<string> {
  return Buffer.from(await ed.signAsync(new TextEncoder().encode(msg), Buffer.from(privB64, 'base64'))).toString('base64');
}
async function setupOwner(label: string) {
  const name = `pw${label}${Date.now()}`;
  let reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Paywall', password: 'Paywall1234' }) });
  for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: name, display_name: 'Paywall', password: 'Paywall1234' }) }); }
  assert(reg.status === 201, `ghii ${reg.status}: ${JSON.stringify(reg.body?.error)}`);
  const tok = await ownerSignIn(BASE, name, 'Paywall1234');
  return { name, token: tok.body.data.token as string };
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function balance(token: string): Promise<number> {
  const r = await json('/v1/wallet', { headers: auth(token) });
  assert(r.status === 200, `wallet ${r.status}`);
  return Number(r.body.data.balance ?? r.body.data.total ?? 0);
}

console.log('\n=== AIMEAT Extension Paywall E2E (rm-commercial-raw-calls) ===\n');

const EXT = `paywall${Date.now()}`;
const SCRIPTS = {
  echo: 'export default async function(ctx, input){ return { echo: input, caller: ctx.caller.owner }; }',
  boom: 'export default async function(ctx, input){ throw new Error("boom after payment"); }',
};
const manifest = (name: string) => JSON.stringify({
  metadata: { name, version: '1.0.0', description: 'paywall e2e', author: 'e2e' },
  actions: [
    { id: 'freecall', method: 'POST', path: '/freecall', script: 'echo' },
    { id: 'paidcall', method: 'POST', path: '/paidcall', script: 'echo', tollMorsels: 5 },
    { id: 'tollcall', method: 'POST', path: '/tollcall', script: 'echo', tollMorsels: 2 },
    { id: 'moneycall', method: 'POST', path: '/moneycall', script: 'echo', commercial: { payMoney: { amount: 500000, currency: 'EUR' } } },
    // A SECOND money-priced action, identical in price, so a token bought for one can be offered to
    // the other. Without it the suite can only ever spend a token on the action it was bought for,
    // which is the half of the binding it already proved.
    { id: 'moneycall2', method: 'POST', path: '/moneycall2', script: 'echo', commercial: { payMoney: { amount: 500000, currency: 'EUR' } } },
    // Paced at the node's per-call ceiling (AIMEAT_EXT_MAX_DEBIT, 100 here), which is the welcome
    // bonus (100), and the caller has spent some of it by then: the point is that the caller cannot
    // afford it. (The 3.x `payMorsels: 9 999` this replaced was clamped to the same 100 per call.)
    { id: 'expensivecall', method: 'POST', path: '/expensivecall', script: 'echo', tollMorsels: 100 },
    { id: 'paidthrow', method: 'POST', path: '/paidthrow', script: 'boom', tollMorsels: 3 },
  ],
  config: { public_access: { default: true } },
  limits: { timeout_ms: 5000, max_api_calls: 1 },
}, null, 2);

let owner: Awaited<ReturnType<typeof setupOwner>>;
let caller: Awaited<ReturnType<typeof setupOwner>>;

await test('Setup: two owners; owner installs + activates the priced extension', async () => {
  await setupOwner('neutral'); // absorb any first-owner operator self-heal on a fresh DB
  owner = await setupOwner('own');
  caller = await setupOwner('call');
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: manifest(EXT), scripts: SCRIPTS }) });
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(owner.token) });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
});

const invoke = (token: string, action: string) =>
  json(`/v1/ext/${EXT}/${action}`, { method: 'POST', headers: auth(token), body: JSON.stringify({ hi: 1 }) });

await test('Owner calls a PAID action free (owner-free, no charge)', async () => {
  const before = await balance(owner.token);
  const r = await invoke(owner.token, 'paidcall');
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(await balance(owner.token) === before, 'owner must not be charged for their own tool');
});

// A morsel is pacing, never a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-
// arvoa, 2026-10-11). A 3.x `payMorsels` and a `tollMorsels` are both pacing, charged as ONE pacing
// charge: the burn rate's share burns and the rest is credited to the owner. The two tests below
// asserted the old model (payMorsels = revenue credited in full, toll = all burned, owner unchanged).
/** What chargePacing burns of `amount` on this node: percentFee at the burn rate, which ceils. */
async function burnOf(amount: number): Promise<number> {
  const rate = Number((await json('/v1/exchange/info')).body?.data?.pacing?.burn_rate ?? 0);
  return Math.min(amount, Math.ceil(amount * (Math.round(rate * 10_000) / 100) / 100));
}

// The 3.x figure (`commercial.payMorsels`) is this test's subject, so it has an extension of its own:
// on 3.x it installs and one call is one pacing charge; on 4.0.0 the install is refused with 400
// MORSEL_PRICE_REMOVED and nothing is installed.
await test('Cross-owner call with a 3.x morsel figure = pacing on 3.x (caller debited 5, owner credited 5 less the burn); 4.0.0 refuses the install', async () => {
  const LEGACY = `${EXT}legacy`;
  const legacyManifest = JSON.stringify({
    metadata: { name: LEGACY, version: '1.0.0', description: 'paywall e2e, 3.x morsel figure', author: 'e2e' },
    actions: [{ id: 'paidcall', method: 'POST', path: '/paidcall', script: 'echo', commercial: { payMorsels: 5 } }],
    config: { public_access: { default: true } },
    limits: { timeout_ms: 5000, max_api_calls: 1 },
  }, null, 2);
  const inst = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: legacyManifest, scripts: { echo: SCRIPTS.echo } }) });
  if (await removedOn(BASE, MORSEL_PRICE_FIELDS_REMOVED_IN)) {
    assert(inst.status === 400 && inst.body?.error?.code === 'MORSEL_PRICE_REMOVED',
      `4.0.0 refuses commercial.payMorsels with 400 MORSEL_PRICE_REMOVED, got ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
    const got = await json(`/v1/extensions/${LEGACY}`, { headers: auth(owner.token) });
    assert(got.status === 404, `nothing was installed: ${got.status}`);
    return;
  }
  assert(inst.status === 201 || inst.status === 200, `install ${inst.status}: ${JSON.stringify(inst.body?.error)}`);
  const act = await json(`/v1/extensions/${LEGACY}/activate`, { method: 'POST', headers: auth(owner.token) });
  assert(act.status === 200, `activate ${act.status}: ${JSON.stringify(act.body?.error)}`);
  const burn = await burnOf(5);
  const cb = await balance(caller.token);
  const ob = await balance(owner.token);
  const r = await json(`/v1/ext/${LEGACY}/paidcall`, { method: 'POST', headers: auth(caller.token), body: JSON.stringify({ hi: 1 }) });
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(await balance(caller.token) === cb - 5, 'caller debited the 5 morsels of pacing');
  assert(await balance(owner.token) === ob + 5 - burn, `owner credited 5 less the burn of ${burn}`);
});

await test('Cross-owner TOLL is pacing: caller debited 2, the burn share burns, the rest reaches the owner', async () => {
  const burn = await burnOf(2);
  const cb = await balance(caller.token);
  const ob = await balance(owner.token);
  const r = await invoke(caller.token, 'tollcall');
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(await balance(caller.token) === cb - 2, 'caller debited the 2 morsels of pacing');
  assert(await balance(owner.token) === ob + 2 - burn, `owner credited 2 less the burn of ${burn}`);
});

// The paywall stands down on a pass it minted itself; the header is read off the client request, so a
// value sent from outside must be charged as if it were absent (test/unit/internal-pass.test.ts holds
// single use and randomness).
await test('A forged x-aimeat-internal-pass from outside is charged normally', async () => {
  const cb = await balance(caller.token);
  const r = await json(`/v1/ext/${EXT}/tollcall`, { method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-internal-pass': randomBytes(24).toString('base64url') }, body: JSON.stringify({ hi: 1 }) });
  assert(r.status === 200, `status ${r.status}: ${JSON.stringify(r.body?.error)}`);
  assert(await balance(caller.token) === cb - 2, `a forged pass skipped the toll: ${cb} -> ${await balance(caller.token)}`);
});

await test('Owner is free of toll too', async () => {
  const before = await balance(owner.token);
  const r = await invoke(owner.token, 'tollcall');
  assert(r.status === 200, `status ${r.status}`);
  assert(await balance(owner.token) === before, 'owner pays no toll');
});

await test('Money call WITHOUT a pay token → 402, no morsels moved', async () => {
  const cb = await balance(caller.token);
  const r = await invoke(caller.token, 'moneycall');
  assert(r.status === 402, `expected 402, got ${r.status}`);
  assert(await balance(caller.token) === cb, 'no morsels moved on a money 402');
});

// Money rail detection: EE Stripe in prod, or the AIMEAT_TEST_MONEY_HANDLER double in E2E.
let moneyEnabled = false;
try {
  // The node's own handlers are on the profile of the signed-in checkout (UCP 2026-04-08).
  const ucp = await fetch(`${BASE}/.well-known/ucp/2026-04-08`).then((r) => r.json()) as any;
  moneyEnabled = (ucp.ucp?.payment_handlers || []).some((h: any) =>
    Array.isArray(h.currencies) ? h.currencies.includes('EUR') : String(h.id) !== 'io.aimeat.morsels');
} catch { /* leave false */ }

if (!moneyEnabled) {
  console.log('  ⏭  money-token chain skipped — no EUR handler (set AIMEAT_TEST_MONEY_HANDLER=true, or EE Stripe in prod)');
} else {
  let payToken = '';
  await test('Money chain: settle ext-call checkout (EUR) → one-time token minted', async () => {
    const open = await json('/v1/commerce/checkout-sessions', { method: 'POST', headers: auth(caller.token),
      body: JSON.stringify({ currency: 'EUR', items: [{ kind: 'ext-call', app: EXT, tool: 'moneycall' }] }) });
    assert(open.status === 201, `open ${open.status}: ${JSON.stringify(open.body?.error)}`);
    const s = open.body.data.session;
    assert(s.total === 500000 && s.currency === 'EUR', `quote: ${JSON.stringify(s)}`);
    const done = await json(`/v1/commerce/checkout-sessions/${s.id}/complete`, { method: 'POST', headers: auth(caller.token), body: JSON.stringify({ payment: { handler: 'test.money' } }) });
    assert(done.status === 200, `complete ${done.status}: ${JSON.stringify(done.body?.error)}`);
    payToken = done.body.data.session.fulfillment?.results?.[0]?.result?.pay_token;
    assert(typeof payToken === 'string' && payToken.length > 0, `no pay_token: ${JSON.stringify(done.body.data.session.fulfillment)}`);
  });

  await test('Money chain: retry the raw call WITH the token → 200 (money off-ledger, morsels unchanged)', async () => {
    const cb = await balance(caller.token);
    const r = await json(`/v1/ext/${EXT}/moneycall`, { method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': payToken }, body: JSON.stringify({ hi: 1 }) });
    assert(r.status === 200, `expected 200 with token, got ${r.status}: ${JSON.stringify(r.body?.error)}`);
    assert(await balance(caller.token) === cb, 'money settles off-ledger — morsels unchanged');
  });

  await test('Money chain: REPLAY the same token → 402 (single-use)', async () => {
    const r = await json(`/v1/ext/${EXT}/moneycall`, { method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': payToken }, body: JSON.stringify({ hi: 1 }) });
    assert(r.status === 402, `expected 402 on replay, got ${r.status}`);
  });

  // WHAT THE TOKEN IS BOUND TO. Single use was proved; the binding was not. consumeExtPayToken
  // (services/ext-pay-token.ts) checks buyerOwner, ext and action, and this suite only ever spent the
  // moneycall token on moneycall, as its own buyer. Delete that comparison and one 0.50 EUR checkout
  // settles any priced action of any extension, for anybody — with every test in this file green,
  // because none of them ever offers a token anywhere else.
  /** Buy one pay token for `moneycall` as the caller. Each binding case gets its own, so a refusal
   *  that also consumes the token cannot be mistaken for the binding holding. */
  const buyToken = async (): Promise<string> => {
    const open = await json('/v1/commerce/checkout-sessions', {
      method: 'POST', headers: auth(caller.token),
      body: JSON.stringify({ currency: 'EUR', items: [{ kind: 'ext-call', app: EXT, tool: 'moneycall' }] }),
    });
    assert(open.status === 201, `open ${open.status}: ${JSON.stringify(open.body?.error)}`);
    const done = await json(`/v1/commerce/checkout-sessions/${open.body.data.session.id}/complete`, {
      method: 'POST', headers: auth(caller.token), body: JSON.stringify({ payment: { handler: 'test.money' } }),
    });
    const t = done.body.data.session.fulfillment?.results?.[0]?.result?.pay_token as string;
    assert(typeof t === 'string' && t.length > 0, `pay token: ${JSON.stringify(done.body.data.session.fulfillment)}`);
    return t;
  };

  await test('Money chain: a token bought for one action does not pay for another', async () => {
    const t = await buyToken();
    const wrongAction = await json(`/v1/ext/${EXT}/moneycall2`, {
      method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': t }, body: JSON.stringify({ hi: 1 }),
    });
    assert(wrongAction.status === 402, `a moneycall token paid for moneycall2: ${wrongAction.status}`);
    // Rule 2b: the refused spend did not burn the token; it still pays for the action it was bought for.
    const stillGood = await json(`/v1/ext/${EXT}/moneycall`, {
      method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': t }, body: JSON.stringify({ hi: 1 }),
    });
    assert(stillGood.status === 200, `the refused spend burned the token: ${stillGood.status} ${JSON.stringify(stillGood.body?.error)}`);
  });

  await test('Money chain: a token bought by one buyer does not pay for another buyer', async () => {
    // The token is the buyer's receipt, not a bearer coupon: whoever holds the string must not be
    // able to spend somebody else's purchase.
    const t = await buyToken();
    const third = await setupOwner('third');
    const wrongBuyer = await json(`/v1/ext/${EXT}/moneycall`, {
      method: 'POST', headers: { ...auth(third.token), 'x-aimeat-pay-token': t }, body: JSON.stringify({ hi: 1 }),
    });
    assert(wrongBuyer.status === 402, `another owner spent the caller's token: ${wrongBuyer.status}`);
    // Secrets audit 2026-10-09, S-3: the refused attempt must not burn the buyer's purchase. The
    // token was deleted before the buyer was compared, so whoever held the string destroyed the
    // call the buyer had paid for, and this spend answered 402.
    const stillGood = await json(`/v1/ext/${EXT}/moneycall`, {
      method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': t }, body: JSON.stringify({ hi: 1 }),
    });
    assert(stillGood.status === 200, `the buyer could not spend their token after another owner tried it: ${stillGood.status}`);
  });

  await test("Money chain: the seller's order record carries no pay token", async () => {
    // S-3: the seller's copy of the completed session (commerce.order.<id>) held the buyer's
    // one-time token. The seller has no use for it, and a copy is one more place it can leak from.
    const t = await buyToken();
    const orders = await json('/v1/commerce/orders?limit=200', { headers: auth(owner.token) });
    assert(orders.status === 200, `orders ${orders.status}: ${JSON.stringify(orders.body?.error)}`);
    const text = JSON.stringify(orders.body.data.orders);
    assert((orders.body.data.orders as unknown[]).length > 0, 'the seller sees the orders');
    assert(!text.includes(t), 'the seller order list contains the buyer pay token');
    assert(!text.includes('pay_token'), 'the seller order list carries a pay_token field');
  });

  await test('Money chain: and a token IS good for what it was bought for (the control)', async () => {
    // Without this the two refusals above are satisfied by a token that never worked at all.
    const t = await buyToken();
    const right = await json(`/v1/ext/${EXT}/moneycall`, {
      method: 'POST', headers: { ...auth(caller.token), 'x-aimeat-pay-token': t }, body: JSON.stringify({ hi: 1 }),
    });
    assert(right.status === 200, `a freshly bought token did not pay for its own action: ${right.status}`);
  });
}

await test('Insufficient morsels → 402 with NO partial debit', async () => {
  const cb = await balance(caller.token);
  const r = await invoke(caller.token, 'expensivecall');
  assert(r.status === 402, `expected 402, got ${r.status}`);
  assert(await balance(caller.token) === cb, 'balance untouched when payment cannot be collected');
});

await test('Free (non-commercial) public call: anyone, no charge', async () => {
  const cb = await balance(caller.token);
  const r = await invoke(caller.token, 'freecall');
  assert(r.status === 200, `status ${r.status}`);
  assert(await balance(caller.token) === cb, 'free call charges nothing');
});

await test('Refund-on-throw: paid action whose script throws refunds the caller', async () => {
  const cb = await balance(caller.token);
  const ob = await balance(owner.token);
  const r = await invoke(caller.token, 'paidthrow');
  assert(r.status === 500, `expected 500, got ${r.status}`);
  assert(await balance(caller.token) === cb, 'caller refunded after the script threw');
  assert(await balance(owner.token) === ob, 'owner not left holding revenue for an undelivered call');
});

await test('Install validation: commercial:{} (C1) and payMorsels:-1 rejected 400', async () => {
  const bad1 = JSON.stringify({ metadata: { name: `${EXT}c1`, version: '1.0.0', description: 'x', author: 'e2e' },
    actions: [{ id: 'a', method: 'POST', path: '/a', script: 'echo', commercial: {} }], limits: {} }, null, 2);
  const r1 = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: bad1, scripts: { echo: SCRIPTS.echo } }) });
  assert(r1.status === 400, `C1 should reject, got ${r1.status}`);
  const bad2 = JSON.stringify({ metadata: { name: `${EXT}neg`, version: '1.0.0', description: 'x', author: 'e2e' },
    actions: [{ id: 'a', method: 'POST', path: '/a', script: 'echo', commercial: { payMorsels: -1 } }], limits: {} }, null, 2);
  const r2 = await json('/v1/extensions', { method: 'POST', headers: auth(owner.token), body: JSON.stringify({ manifest: bad2, scripts: { echo: SCRIPTS.echo } }) });
  assert(r2.status === 400, `negative payMorsels should reject, got ${r2.status}`);
});

// ── The same money question, through the agent door ──────────────────────────────────────────────
//
// The paywall runs on both doors since 2026-08-10, but two things after it lived only in the HTTP
// handler: the REFUND when a paid script throws, and the ACCRUAL of the provider's beneficiary
// designation. So the same failure cost the buyer money through one door and nothing through the
// other, and a seller who promised a third party a share got it credited for HTTP calls and not for
// agent calls. Same money, different answer, decided by which road the call came down.

/** An MCP session for an agent under `ownerToken`, with the scopes the invoke door asks for. */
async function mcpSessionFor(ownerToken: string, ownerName: string, label: string) {
  const ag = await json('/v1/agents', {
    method: 'POST', headers: auth(ownerToken),
    body: JSON.stringify({ name: label, owner: ownerName, capabilities: ['extensions'], model: 'gpt-4o',
      scopes: ['ext:invoke', 'wallet:read'] }),
  });
  assert(ag.status === 201, `agent ${ag.status}: ${JSON.stringify(ag.body?.error)}`);
  const gaii = ag.body.data.agent.gaii as string;
  const key = ag.body.data.private_key as string;

  const client = await json('/v1/mcp/register', { method: 'POST', body: JSON.stringify({ client_name: 'paywall mcp', redirect_uris: [] }) });
  const ts = new Date().toISOString();
  const pkce = mcpPkce(BASE);
  const params = new URLSearchParams({
    response_type: 'code', client_id: client.body.client_id, gaii,
    signature: await sign(key, gaii + NODE_ID + ts), timestamp: ts,
    ...authorizeParams(pkce),
  });
  const authRes = await json(`/v1/mcp/authorize?${params}`);
  const tok = await json('/v1/mcp/token', {
    method: 'POST',
    body: JSON.stringify({ grant_type: 'authorization_code', code: authRes.body.code,
      client_id: client.body.client_id, client_secret: client.body.client_secret, ...tokenParams(pkce) }),
  });
  assert(tok.status === 200, `mcp token ${tok.status}: ${JSON.stringify(tok.body)}`);

  let sessionId = '';
  let nextId = 1;
  const rpc = async (method: string, p: Record<string, any> = {}) => {
    const id = nextId++;
    const res = await fetch(`${BASE}/v1/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${tok.body.access_token}`,
        ...(sessionId ? { 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26' } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params: p }),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) sessionId = sid;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.includes('text/event-stream')) return await res.json() as any;
    for (const evt of (await res.text()).split('\n\n')) {
      for (const line of evt.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        try { const m = JSON.parse(line.slice(6)); if (m.id === id) return m; } catch { /* partial */ }
      }
    }
    return {};
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'paywall mcp e2e', version: '1.0.0' } });
  await fetch(`${BASE}/v1/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${tok.body.access_token}`, 'mcp-session-id': sessionId, 'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  return {
    async call(name: string, args: Record<string, unknown>) {
      const body = await rpc('tools/call', { name, arguments: args });
      const text = body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? body ?? {});
      return { isError: body?.result?.isError === true || body?.error !== undefined, text };
    },
  };
}

await test('MCP: a paid action whose script throws refunds the caller, as the HTTP door does', async () => {
  const s = await mcpSessionFor(caller.token, caller.name, 'pwbot');
  const cb = await balance(caller.token);
  const ob = await balance(owner.token);

  const r = await s.call('aimeat_extension_invoke', { extension_name: EXT, action_id: 'paidthrow', input: {} });
  assert(r.isError, `the throwing action must report failure, got: ${r.text.slice(0, 200)}`);

  assert(await balance(caller.token) === cb,
    `the caller was not refunded after the script threw: ${cb} -> ${await balance(caller.token)}`);
  assert(await balance(owner.token) === ob,
    'the owner must not be left holding revenue for an undelivered call');
});

await test('MCP: the same action delivering DOES charge, so the refund above is not a free call', async () => {
  const s = await mcpSessionFor(caller.token, caller.name, 'pwbot2');
  const cb = await balance(caller.token);
  const r = await s.call('aimeat_extension_invoke', { extension_name: EXT, action_id: 'paidcall', input: {} });
  assert(!r.isError, `the paid action should succeed: ${r.text.slice(0, 200)}`);
  assert(await balance(caller.token) < cb,
    'a delivered paid call must cost the caller — otherwise the refund test proves nothing');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed > 0 ? 1 : 0);
