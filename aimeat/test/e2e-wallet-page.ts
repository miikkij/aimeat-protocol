/**
 * @file e2e-wallet-page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the Wallet page reads: GET /v1/wallet and GET /v1/wallet/overview carry a lifetime
 *   that counts every row kind (in, out, ledger_sum, unrecorded, by_type), the two doors agree, the
 *   daily-pace request credits and writes its row, and the doors refuse without a token. The
 *   lifetime had summed four legacy row kinds and said "earned 0" over a wallet that had earned 190
 *   through extension_earn rows (aimeat.io, 2026-09-04).
 * @version-history
 *   v1.3.0 — 2026-12-23 — The daily run gives the rest of the day after a smaller request; work in flight
 *     is held beside the balance; the tab's rows name the agent (security review portion 43).
 *   v1.2.0 — 2026-09-27 — `pacing` is read: off on this node (no default toll), and a signed-out read
 *     is refused.
 *   v1.1.0 — 2026-09-14 — The web registration door's welcome bonus is read too. Both doors that
 *     create an account now have a test over the credit, which is what lets the three copies of it
 *     collapse into creditWelcomeBonus().
 *   v1.0.0 — 2026-09-04 — Initial.
 */
import * as ed from '@noble/ed25519';
import { createHash } from 'node:crypto';
import { ownerSignIn } from './helpers/owner-login.js';
import { makeAgent } from './helpers/mcp-session.js';
import { seedPassword } from './helpers/seed-password.js';

ed.hashes.sha512 = (m: Uint8Array) => new Uint8Array(createHash('sha512').update(m).digest());
const signMsg = async (privateKeyB64: string, message: string): Promise<string> =>
  Buffer.from(await ed.signAsync(new TextEncoder().encode(message), Buffer.from(privateKeyB64, 'base64'))).toString('base64');

const BASE = process.env.E2E_BASE ?? 'http://localhost:40251';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

async function json(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...opts.headers },
  });
  const ct = res.headers.get('content-type') ?? '';
  const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text(), _ct: ct };
  return { status: res.status, body };
}

const username = `wallpage${Date.now()}`;
const password = 'WallPage123!';
let jwt = '';
const auth = () => ({ Authorization: `Bearer ${jwt}` });

console.log(`\n=== Wallet page E2E ===\n`);
console.log(`Server: ${BASE}`);

await test('Register and log in', async () => {
  const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username, display_name: 'Wallet Page', password }) });
  assert(reg.body.ok === true, `registration failed: ${JSON.stringify(reg.body.error)}`);
  const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username, password }) });
  jwt = login.body.data?.token;
  assert(typeof jwt === 'string' && jwt.length > 0, 'missing token');
});

// The SECOND door that creates an account. It writes the same welcome bonus, and until 2026-09-14
// it wrote it with its own copy of the transaction — no test read the result, so the copy could have
// drifted from the other two in silence. It is creditWelcomeBonus() now, and this is what says so.
await test('The web registration door credits the same welcome bonus', async () => {
  const webName = `wallweb${Date.now()}`;
  const reg = await json('/v1/ghii/register-web', {
    method: 'POST', body: JSON.stringify({ username: webName, display_name: 'Wallet Web' }),
  });
  assert(reg.status === 201, `register-web ${reg.status}: ${JSON.stringify(reg.body.error)}`);

  // No password on this door, and the owner-key sign-in that used to open its session is removed in
  // 4.0.0, so the account gets a password behind the server's back and signs in with it. The
  // password write adds no ledger row, so the wallet below is still exactly what the door made.
  await seedPassword(webName);
  const tok = await ownerSignIn(BASE, webName);
  assert(tok.status === 200, `owner token ${tok.status}: ${JSON.stringify(tok.body.error)}`);

  const { status, body } = await json('/v1/wallet', { headers: { Authorization: `Bearer ${tok.body.data.token}` } });
  assert(status === 200, `wallet ${status}: ${JSON.stringify(body.error)}`);
  const l = body.data.lifetime;
  const bonus = Number(l.welcome_bonus) || 0;
  assert(bonus === body.data.balance, `a web-registered wallet is its welcome bonus: balance ${body.data.balance}, welcome_bonus ${bonus}`);
  assert(l.total_rows === (bonus > 0 ? 1 : 0), `the bonus wrote exactly one row, got total_rows ${l.total_rows}`);
});

let welcome = 0;
await test('GET /v1/wallet: the welcome bonus is received, not earned, and the ledger explains the balance', async () => {
  const { status, body } = await json('/v1/wallet', { headers: auth() });
  assert(status === 200, `wallet ${status}: ${JSON.stringify(body.error)}`);
  const w = body.data;
  const l = w.lifetime;
  welcome = Number(l.welcome_bonus) || 0;
  assert(welcome === w.balance, `a fresh wallet is its welcome bonus: balance ${w.balance}, welcome_bonus ${welcome}`);
  assert(l.earned === 0, `nothing earned yet, got ${l.earned}`);
  assert(l.in === welcome, `in counts the bonus: ${l.in}`);
  assert(l.out === 0 && l.spent === 0, `nothing out yet: out ${l.out}, spent ${l.spent}`);
  assert(l.ledger_sum === welcome, `ledger_sum is the sum of the rows: ${l.ledger_sum}`);
  assert(l.unrecorded === 0, `every morsel so far has a row: unrecorded ${l.unrecorded}`);
  assert(l.by_type?.welcome_bonus?.count === (welcome > 0 ? 1 : undefined) || welcome === 0, `by_type.welcome_bonus: ${JSON.stringify(l.by_type)}`);
  assert(l.total_rows === (welcome > 0 ? 1 : 0), `total_rows ${l.total_rows}`);
  assert(w.daily_allowance?.amount > 0 && w.daily_allowance?.accumulation_cap > 0, 'the pace and its cap are served');
  // This node sets no AIMEAT_PACING_TOLL_DEFAULT, so it does not pace: the consent page reads this
  // flag to decide whether to explain morsels at all. The paced case is in e2e-pacing.ts.
  assert(w.pacing?.enabled === false && w.pacing?.toll_default === 0,
    `a node with no default toll reports pacing off: ${JSON.stringify(w.pacing)}`);
});

await test('GET /v1/wallet signed out is refused and says nothing about the node', async () => {
  const r = await json('/v1/wallet');
  assert(r.status === 401, `signed-out wallet read ${r.status}`);
  assert(r.body?.data?.pacing === undefined, `no wallet data leaks on a refusal: ${JSON.stringify(r.body?.data)}`);
});

let granted = 0;
await test('POST /v1/wallet/request credits the pace and writes its row', async () => {
  const r = await json('/v1/wallet/request', { method: 'POST', headers: auth(), body: JSON.stringify({ amount: 30 }) });
  assert(r.status === 200, `request ${r.status}: ${JSON.stringify(r.body.error)}`);
  granted = Number(r.body.data.granted) || 0;
  assert(granted === 30, `granted 30, got ${granted}`);
  const { body } = await json('/v1/wallet', { headers: auth() });
  const l = body.data.lifetime;
  assert(l.received_allowance === 30, `received_allowance 30, got ${l.received_allowance}`);
  assert(l.earned === 0, `the pace is not earnings: earned ${l.earned}`);
  assert(l.ledger_sum === welcome + 30, `ledger_sum ${l.ledger_sum}`);
  assert(l.unrecorded === 0, `the request wrote its row: unrecorded ${l.unrecorded}`);
  assert(body.data.balance === welcome + 30, `balance ${body.data.balance}`);
});

await test('GET /v1/wallet/overview carries the same lifetime as GET /v1/wallet', async () => {
  const [a, b] = await Promise.all([json('/v1/wallet', { headers: auth() }), json('/v1/wallet/overview', { headers: auth() })]);
  assert(a.status === 200 && b.status === 200, `statuses ${a.status} ${b.status}`);
  const x = a.body.data.lifetime, y = b.body.data.wallet.lifetime;
  for (const k of ['earned', 'spent', 'received_allowance', 'welcome_bonus', 'in', 'out', 'ledger_sum', 'unrecorded', 'total_rows']) {
    assert(x[k] === y[k], `${k} differs: wallet ${x[k]}, overview ${y[k]}`);
  }
  assert(b.body.data.transactions.total === x.total_rows, `overview total ${b.body.data.transactions.total} vs rows ${x.total_rows}`);
});

// Security review portion 43, F-a9c35fb385: the first grant closed the day whatever its size.
await test('The daily run gives the rest of the day after a smaller request, once, and a second request still adds nothing', async () => {
  const amount = Number((await json('/v1/wallet', { headers: auth() })).body.data.daily_allowance.amount);
  assert(amount > 30, `the day's amount of this node is above the 30 that was asked: ${amount}`);
  const again = await json('/v1/wallet/request', { method: 'POST', headers: auth(), body: JSON.stringify({ amount: 5 }) });
  assert(again.status === 409 && again.body.error?.code === 'ALREADY_GRANTED_TODAY' && again.body.error.message.includes(String(amount - 30)),
    `second request ${again.status}: ${JSON.stringify(again.body.error)}`);
  assert((await json('/v1/wallet', { headers: auth() })).body.data.balance === welcome + 30, 'the refused request moved the balance');
  // The first account of the node is its operator, who runs the job by hand here.
  for (let run = 0; run < 2; run++) {
    const r = await json('/v1/admin/scheduler/jobs/core:daily-allowance/trigger', { method: 'POST', headers: auth() });
    assert(r.status === 200, `the daily run ${r.status}: ${JSON.stringify(r.body.error)}`);
  }
  const w = (await json('/v1/wallet', { headers: auth() })).body.data;
  assert(w.balance === welcome + amount && w.lifetime.received_allowance === amount && w.lifetime.unrecorded === 0,
    `one day's amount and no more: balance ${w.balance}, received ${w.lifetime.received_allowance}, amount ${amount}`);
});

// F-c8e09a4c97 and coherence C9: held work has left the balance, so it is not taken off a second time.
await test('Work in flight is held beside the balance, and the tab names the agent that asked for it', async () => {
  const me = (await json('/v1/wallet', { headers: auth() })).body.data;
  // Work between two agents of one owner is refused, so the worker belongs to somebody else.
  const other = `wallwork${Date.now()}`;
  const reg = await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: other, display_name: 'Wallet Worker', password }) });
  assert(reg.status === 201, `the other owner ${reg.status}: ${JSON.stringify(reg.body.error)}`);
  const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: other, password }) });
  assert(login.status === 200, `the other owner's login ${login.status}: ${JSON.stringify(login.body.error)}`);
  const agentOf = async (name: string, owner: string, ownerJwt: string, capabilities: string[]) => {
    const made = await json('/v1/agents', { method: 'POST', headers: { Authorization: `Bearer ${ownerJwt}` }, body: JSON.stringify({ name, owner, capabilities }) });
    assert(made.status === 201, `agent ${name} ${made.status}: ${JSON.stringify(made.body.error)}`);
    const gaii = made.body.data.agent.gaii as string;
    const timestamp = new Date().toISOString();
    const token = await json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp, signature: await signMsg(made.body.data.private_key, gaii + timestamp) }) });
    assert(token.status === 200, `token ${name} ${token.status}: ${JSON.stringify(token.body.error)}`);
    return { gaii, headers: { Authorization: `Bearer ${token.body.data.token}` } };
  };
  const asker = await agentOf('asker', username, jwt, ['work']);
  const worker = await agentOf('worker', other, login.body.data.token, ['work', 'actions']);
  const action = await json('/v1/actions', {
    method: 'POST', headers: worker.headers,
    body: JSON.stringify({
      id: `wallet-hold-${Date.now()}`, display_name: 'Wallet hold', description: 'Work the wallet page shows as held',
      input_schema: { type: 'object', properties: { text: { type: 'string' } } }, output_schema: { type: 'object', properties: { text: { type: 'string' } } },
      pricing: { toll_morsels: 10 },
    }),
  });
  assert(action.status === 201, `action ${action.status}: ${JSON.stringify(action.body.error)}`);
  const work = await json('/v1/work/request', {
    method: 'POST', headers: asker.headers,
    body: JSON.stringify({ action_id: action.body.data.action?.id ?? action.body.data.id, provider_gaii: worker.gaii, input: { text: 'hello' } }),
  });
  assert(work.status === 201, `work ${work.status}: ${JSON.stringify(work.body.error)}`);

  const w = (await json('/v1/wallet', { headers: auth() })).body.data;
  assert(w.in_escrow >= 10 && w.balance === me.balance - w.in_escrow, `the hold left the balance: ${me.balance} → ${w.balance}, held ${w.in_escrow}`);
  assert(w.available === w.balance, `available ${w.available} is the balance ${w.balance}`);
  const tab = (await json('/v1/wallet/overview', { headers: auth() })).body.data;
  assert(tab.wallet.available === w.available && tab.wallet.in_escrow === w.in_escrow, `the tab says the same: ${JSON.stringify(tab.wallet).slice(0, 200)}`);
  const list = (await json('/v1/wallet/transactions?type=escrow_hold&per_page=1', { headers: auth() })).body.data;
  assert(list.total === 1 && list.transactions[0].initiator_gaii === asker.gaii, `the list names the agent: ${JSON.stringify(list)}`);
  const row = tab.transactions.transactions.find((t: any) => t.id === list.transactions[0].id);
  assert(row?.initiator_gaii === asker.gaii, `the tab's row names the agent too: ${JSON.stringify(row)}`);
});

await test('Without a token the wallet doors refuse → 401', async () => {
  const w = await json('/v1/wallet');
  assert(w.status === 401, `wallet without a token: expected 401, got ${w.status}`);
  const o = await json('/v1/wallet/overview');
  assert(o.status === 401, `overview without a token: expected 401, got ${o.status}`);
  const r = await json('/v1/wallet/request', { method: 'POST', body: JSON.stringify({ amount: 10 }) });
  assert(r.status === 401, `request without a token: expected 401, got ${r.status}`);
});

await test('Another owner reads their own wallet, never this one', async () => {
  const other = `wallother${Date.now()}`;
  await json('/v1/ghii', { method: 'POST', body: JSON.stringify({ username: other, display_name: 'Other', password }) });
  const login = await json('/v1/ghii/login', { method: 'POST', body: JSON.stringify({ username: other, password }) });
  const { body } = await json('/v1/wallet', { headers: { Authorization: `Bearer ${login.body.data.token}` } });
  assert(body.data.gaii.startsWith(other + '@'), `the wallet answers for the caller: ${body.data.gaii}`);
  assert(body.data.lifetime.received_allowance === 0, 'the other owner has not received this owner\'s pace');
});

await test('An agent without wallet:read reads no wallet and asks for no pace; one with it reads its owner\'s', async () => {
  const owner = { name: username, token: jwt };
  const without = await makeAgent(BASE, owner, ['memory:read'], 'nowallet');
  const bearer = { Authorization: `Bearer ${without.token}` };
  assert((await json('/v1/wallet', { headers: bearer })).status === 403, 'the wallet');
  const asked = await json('/v1/wallet/request', { method: 'POST', headers: bearer, body: JSON.stringify({ amount: 1 }) });
  assert(asked.status === 403, `the request: expected 403, got ${asked.status}`);
  const reader = await makeAgent(BASE, owner, ['wallet:read'], 'walletreader');
  assert((await json('/v1/wallet', { headers: { Authorization: `Bearer ${reader.token}` } })).status === 200, 'use kept: the agent the owner allowed');
});

await test('The beneficiary split list answers 200 for an owner with no splits', async () => {
  const { status, body } = await json('/v1/commerce/beneficiary-splits', { headers: auth() });
  assert(status === 200, `splits ${status}: ${JSON.stringify(body.error)}`);
  assert(Array.isArray(body.data.splits) && body.data.count === 0, `an empty list: ${JSON.stringify(body.data)}`);
});

console.log(`\n--- Results: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
