/**
 * @file test/e2e-membership-purchase-safety.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a purchase of a membership or of an extension's plan may do, over HTTP on a node in
 *   this process, with money on the test money rail (security review portion 34):
 *     1. A quantity above 1 is refused and opens no checkout; one is sold.
 *     2. A membership bought for the address of somebody who holds another role changes nothing for them;
 *        their own yes on the invitation gives it. A full role is refused before the payment.
 *     3. A deactivated seller sells nothing and renews nothing: the renewal waits, the buyer reads why, and
 *        it is made when the account is active again.
 *     4. The plan of an app the operator hid is not sold, and a running subscription to it renews.
 *     5. A refund on the seller's webhook ends the membership its payment bought, and nothing another payment
 *        bought.
 *     6. A purchase paid with a test payment opens nothing once the seller has a live key: the buyer reads
 *        why, and the seller's sale check says it for each kind.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-membership-purchase-safety
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-eb40a40a3c, F-902f326320, F-c64d9ed2c1,
 *     F-d8e0a997ad, coherence C1, C4, C7, C11).
 */
import { createHmac, randomBytes } from 'node:crypto';
import { runSubscriptionRenewals } from '../src/commerce/subscriptions.js';
import { membershipExt } from '../src/commerce/membership-sale.js';
import { emailHashOf } from '../src/services/owner/provisioning.js';
import { runAsNode } from '../src/utils/gaii.js';
import { bootNode } from './helpers/boot-node.js';
import { ownerToken, registerOwner } from './helpers/owner-login.js';
import { BASE as RUNNER_BASE, assert, expectHiddenFromOther, expectRefusal, finish, json as runnerJson, test } from './helpers/harness.js';

const PORT = Number(new URL(RUNNER_BASE).port || '40251') + 281;
const BASE = `http://127.0.0.1:${PORT}`;
const NODE_ID = `memsafe-${PORT}`;
const DAY = 86_400_000;

const json = (path: string, opts: RequestInit = {}) => runnerJson(`${BASE}${path}`, opts);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const short = (v: unknown) => JSON.stringify(v)?.slice(0, 400);
const daysTo = (iso: unknown) => Math.round((Date.parse(String(iso)) - Date.now()) / DAY);

console.log('\n=== What a membership or plan purchase may do ===\n');
const node = await bootNode({ port: PORT, nodeId: NODE_ID, configure: (c) => { c.testMoneyHandler = true; } });
const renew = (at: number) => runAsNode(NODE_ID, () => runSubscriptionRenewals(node.storage, node.config, at));

const stamp = Date.now().toString(36);
const APP = 'club.html';
const EXT = `studio${stamp}`;
const PLAN = 'monthly';
const PRICE = 5_000_000;
const WEBHOOK_SECRET = `whsec_${randomBytes(12).toString('hex')}`;
type Person = { name: string; ghii: string; token: string };
let operator!: Person, seller!: Person, bob!: Person, carol!: Person, dave!: Person, erin!: Person;

const reg = async (n: string): Promise<Person> => { const o = await registerOwner(BASE, `${n}${stamp}`); return { name: o.name, ghii: o.ghii, token: o.token }; };
const app = () => `${seller.name}/${APP}`;
const roleItem = (tool: string, more: Record<string, unknown> = {}) => ({ kind: 'membership', app: app(), tool, input: { auto_renew: true }, ...more });
const planItem = (more: Record<string, unknown> = {}) => ({ kind: 'subscription', app: EXT, tool: PLAN, input: { auto_renew: true }, ...more });
const open = (p: Person, item: Record<string, unknown>) => json('/v1/commerce/checkout-sessions', {
  method: 'POST', headers: auth(p.token), body: JSON.stringify({ currency: 'EUR', items: [item] }) });
/** Buy one line on the test money rail; answers the payment's reference. */
async function buy(p: Person, item: Record<string, unknown>): Promise<string> {
  const s = await open(p, item);
  assert(s.status === 201, `open ${s.status}: ${short(s.body?.error)}`);
  const done = await json(`/v1/commerce/checkout-sessions/${s.body.data.session.id}/complete`, {
    method: 'POST', headers: auth(p.token), body: JSON.stringify({ payment: { handler: 'test.money', instrument: 'testpm' } }) });
  assert(done.status === 200, `complete ${done.status}: ${short(done.body?.error)}`);
  return done.body.data.session.receipt.trackingCode as string;
}
const sessionsOf = async (p: Person) => ((await json('/v1/commerce/checkout-sessions', { headers: auth(p.token) })).body.data.sessions as unknown[]).length;
const standing = async (p: Person) => (await json(`/v1/apps/${app()}/membership`, { headers: auth(p.token) })).body.data.me;
const subsOf = async (p: Person) => (await json('/v1/commerce/subscriptions', { headers: auth(p.token) })).body.data.subscriptions as any[];
const planOf = async (p: Person) => (await subsOf(p)).find(s => s.ext === EXT);
const noticesOf = async (p: Person, type: string) => ((await json('/v1/notifications?limit=200', { headers: auth(p.token) })).body.data.notifications as any[]).filter(n => n.type === type);
const setPlan = (seats: Record<string, number> = {}) => json(`/v1/apps/${app()}/members/plan`, { method: 'PUT', headers: auth(seller.token), body: JSON.stringify({
  roles: {}, seats, terms: { member: { days: 30, renewal: 'self-serve' }, gold: { days: 30, renewal: 'self-serve' } },
  sale: { member: { amount: PRICE, currency: 'EUR', renews: true }, gold: { amount: 4 * PRICE, currency: 'EUR', renews: true } } }) });
/** Buy `role` for an address, as somebody with no session does. */
const guestOpen = (role: string, email: string) => json(`/v1/apps/${app()}/membership/guest`, { method: 'POST',
  body: JSON.stringify({ role, email, return_url: `${BASE}/v1/app-join?app=${app()}` }) });
const guestComplete = (purchase: string) => json(`/v1/apps/${app()}/membership/guest/complete`, { method: 'POST',
  body: JSON.stringify({ purchase, handler: 'test.money', instrument: 'testpm' }) });
const stripeKey = (key: string) => json('/v1/commerce/payout/stripe', { method: 'PUT', headers: auth(seller.token), body: JSON.stringify({ secret_key: key, webhook_secret: WEBHOOK_SECRET }) });
function stripeDelivery(event: Record<string, unknown>) {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  return json(`/v1/commerce/webhooks/stripe/${seller.name}`, { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body });
}

try {
  await test('Setup: a club that sells two roles, a plan of its extension, and three buyers', async () => {
    operator = await reg('safeop');   // the first account of a fresh node is its operator
    seller = await reg('safealice');
    bob = await reg('safebob');
    carol = await reg('safecarol');
    dave = await reg('safedave');
    erin = await reg('safeerin');
    const pub = await json('/v1/apps', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({
      filename: APP, name: 'Club', description: 'purchase safety e2e', content: Buffer.from('<!doctype html><title>club</title><p>club', 'utf8').toString('base64') }) });
    assert(pub.status === 201, `publish ${pub.status}: ${short(pub.body?.error)}`);
    const inst = await json('/v1/extensions', { method: 'POST', headers: auth(seller.token), body: JSON.stringify({
      manifest: JSON.stringify({ metadata: { name: EXT, version: '1.0.0', description: 'purchase safety e2e', author: 'e2e' },
        config: { app: { type: 'string', default: app() } },
        actions: [{ id: 'plans', method: 'POST', path: '/plans', script: 'plans' }], limits: { timeout_ms: 5000, max_api_calls: 5 } }),
      scripts: { plans: `export default async function(ctx){
        await ctx.memory.set('subscription.plans', { plans: [{ id: 'monthly', title: 'Monthly reading', amount: 4000000, currency: 'EUR', period_days: 30 }] });
        return { ok: true };
      }` } }) });
    assert(inst.status === 201, `install ${inst.status}: ${short(inst.body?.error)}`);
    assert((await json(`/v1/extensions/${EXT}/activate`, { method: 'POST', headers: auth(seller.token) })).status === 200, 'activate');
    assert((await json(`/v1/ext/${EXT}/plans`, { method: 'POST', headers: auth(seller.token), body: '{}' })).status === 200, 'plans');
    const plan = await setPlan();
    assert(plan.status === 200, `plan ${plan.status}: ${short(plan.body?.error)}`);
  });

  console.log('\n1. A line is one period');
  await test('1. Another buyer neither sees nor pays the checkout bob opened', async () => {
    const s = await open(bob, roleItem('member'));
    assert(s.status === 201, `open ${s.status}: ${short(s.body?.error)}`);
    const path = `/v1/commerce/checkout-sessions/${s.body.data.session.id}`;
    expectHiddenFromOther(await json(path, { headers: auth(erin.token) }), 'erin reads bob\'s checkout');
    expectHiddenFromOther(await json(`${path}/complete`, { method: 'POST', headers: auth(erin.token), body: JSON.stringify({ payment: { handler: 'test.money', instrument: 'testpm' } }) }), 'erin pays bob\'s checkout');
    const mine = await json(path, { headers: auth(bob.token) });
    assert(mine.status === 200 && mine.body.data.session.status !== 'completed', `bob's checkout is as it was: ${short(mine.body)}`);
    const closed = await json(path, { method: 'DELETE', headers: auth(bob.token) });
    assert(closed.status === 200, `bob closes it: ${closed.status} ${short(closed.body?.error)}`);
  });

  await test('1a. ATTACK: three of one period are refused, and no checkout is opened', async () => {
    const before = await sessionsOf(bob);
    expectRefusal(await open(bob, roleItem('member', { quantity: 3 })), 400, 'INVALID_ITEM');
    expectRefusal(await open(bob, planItem({ quantity: 3 })), 400, 'INVALID_ITEM');
    assert(await sessionsOf(bob) === before, 'no checkout was opened');
  });

  await test('1b. USE KEPT: one period of each is bought, runs 30 days and renews', async () => {
    await buy(bob, roleItem('gold'));
    await buy(carol, planItem());
    const me = await standing(bob);
    assert(me.member?.role === 'gold' && daysTo(me.member.paid_until) === 30 && me.member.renews === true, `the membership: ${short(me)}`);
    const plan = await planOf(carol);
    assert(plan?.active === true && daysTo(plan.active_until) === 30 && plan.test === true, `the plan: ${short(plan)}`);
  });

  console.log('\n2. A membership bought for somebody else\'s address');
  const bobMail = `bob.${stamp}@example.com`;
  await test('2a. ATTACK: another role bought for a member\'s address changes neither their role, its end nor its renewal', async () => {
    await node.storage.updateGHII(bob.ghii, { emailHash: emailHashOf(bobMail), emailVerifiedAt: new Date().toISOString(), notificationEmail: bobMail, verificationLevel: 1, verificationMethod: 'email' });
    const before = await standing(bob);
    const o = await guestOpen('member', bobMail);
    assert(o.status === 201, `open ${o.status}: ${short(o.body?.error)}`);
    const done = await guestComplete(o.body.data.purchase);
    assert(done.status === 200 && done.body.data.next === 'email', `complete ${done.status}: ${short(done.body)}`);
    const after = await standing(bob);
    assert(after.member?.role === 'gold' && after.member.paid_until === before.member.paid_until && after.member.renews === true, `unchanged: ${short(after)}`);
    const gold = (await subsOf(bob)).find(s => s.role === 'gold');
    assert(gold?.auto_renew === true && gold.active_until === before.member.paid_until, `the kept card's subscription: ${short(gold)}`);
  });

  await test('2b. USE KEPT: the person takes the paid membership with their own yes on the invitation', async () => {
    const told = await noticesOf(bob, 'app_member_paid_invitation');
    assert(told.length === 1, `told once: ${short(told)}`);
    const token = new URL(String(told[0].link), BASE).searchParams.get('token');
    assert(!!token, `the notice carries the invitation: ${short(told[0].link)}`);
    const yes = await json(`/v1/invitations/${token}/accept`, { method: 'POST', headers: auth(bob.token), body: '{}' });
    assert(yes.status === 200, `accept ${yes.status}: ${short(yes.body?.error)}`);
    const me = await standing(bob);
    assert(me.member?.role === 'member' && daysTo(me.member.paid_until) === 30, `the bought role: ${short(me)}`);
  });

  await test('2c. ATTACK: a role with no free seat is refused before the payment, with an account and without', async () => {
    assert((await setPlan({ member: 1 })).status === 200, 'one seat');
    expectRefusal(await open(dave, roleItem('member')), 409, 'SEATS_FULL');
    expectRefusal(await guestOpen('member', `full.${stamp}@example.com`), 409, 'SEATS_FULL');
    assert((await standing(dave)).member === null, 'not a member');
    assert((await setPlan()).status === 200, 'no seat limit');
    await buy(dave, roleItem('member'));
    assert((await standing(dave)).member?.role === 'member', 'USE KEPT: a free seat is sold');
  });

  console.log('\n3. A deactivated seller');
  await test('3a. ATTACK: nothing is sold and nothing is renewed; the buyer reads that the renewal waits', async () => {
    const off = await json(`/v1/admin/owners/${seller.name}/disable`, { method: 'POST', headers: auth(operator.token), body: '{}' });
    assert(off.status === 200, `disable ${off.status}: ${short(off.body?.error)}`);
    expectRefusal(await open(dave, planItem()), 403, 'ACCOUNT_DISABLED');
    expectRefusal(await guestOpen('member', `closed.${stamp}@example.com`), 403, 'ACCOUNT_DISABLED');
    const end = (await planOf(carol)).active_until;
    const outs = await renew(Date.parse(end) - DAY);
    assert(outs.length > 0 && outs.every(o => o.result !== 'renewed'), `nothing renewed: ${short(outs)}`);
    const plan = await planOf(carol);
    assert(plan.active_until === end && plan.auto_renew === true && plan.renewal_waits?.for === 'seller', `the plan waits: ${short(plan)}`);
  });

  await test('3b. USE KEPT: when the account is active again the renewal is made, once', async () => {
    const on = await json(`/v1/admin/owners/${seller.name}/enable`, { method: 'POST', headers: auth(operator.token), body: '{}' });
    assert(on.status === 200, `enable ${on.status}: ${short(on.body?.error)}`);
    // The deactivation ended the seller's sessions.
    seller.token = await ownerToken(BASE, seller.name);
    const end = Date.parse((await planOf(carol)).active_until);
    const outs = await renew(end - DAY);
    assert(outs.find(o => o.buyer === carol.ghii && o.ext === EXT)?.result === 'renewed', `renewed: ${short(outs)}`);
    const plan = await planOf(carol);
    assert(Math.round((Date.parse(plan.active_until) - end) / DAY) === 30 && !plan.renewal_waits, `one more period: ${short(plan)}`);
    assert((await renew(end - DAY)).every(o => !(o.buyer === carol.ghii && o.ext === EXT && o.result === 'renewed')), 'not twice');
    assert((await noticesOf(carol, 'subscription_renewed')).length === 1, 'the buyer is told once');
  });

  console.log('\n4. The plan of a hidden app');
  await test('4a. ATTACK: it is not sold; USE KEPT: a running subscription to it renews', async () => {
    const hide = await json(`/v1/admin/apps/${app()}/moderate`, { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ hidden: true, reason: 'purchase safety suite' }) });
    assert(hide.status === 200, `hide ${hide.status}: ${short(hide.body?.error)}`);
    expectRefusal(await open(dave, planItem()), 404, 'APP_NOT_FOUND');
    assert(!(await planOf(dave)), 'no subscription');
    const end = Date.parse((await planOf(carol)).active_until);
    const outs = await renew(end - DAY);
    assert(outs.find(o => o.buyer === carol.ghii && o.ext === EXT)?.result === 'renewed', `renewed: ${short(outs)}`);
    const show = await json(`/v1/admin/apps/${app()}/moderate`, { method: 'POST', headers: auth(operator.token), body: JSON.stringify({ hidden: false, reason: 'purchase safety suite' }) });
    assert(show.status === 200, `show ${show.status}`);
    await buy(dave, planItem());
    assert((await planOf(dave))?.active === true, 'USE KEPT: the plan of a visible app is sold');
  });

  console.log('\n5. A refund');
  await test('5a. A refund ends the membership its payment bought, and nothing another payment bought', async () => {
    assert((await stripeKey('sk_test_e2e_not_used_here')).status === 200, 'the webhook secret is stored');
    const code = (await node.storage.getMemory(dave.ghii, `commerce.subscription.${membershipExt(app())}.member`))?.value as { charges: string[] };
    const r = await stripeDelivery({ id: `evt_safe_${stamp}`, type: 'charge.refunded', data: { object: {
      id: `ch_${stamp}`, object: 'charge', amount_refunded: 500, currency: 'eur', refunded: true, payment_intent: code.charges[0] } } });
    assert(r.status === 200, `webhook ${r.status}: ${short(r.body?.error)}`);
    assert((await standing(dave)).member === null, 'the refunded membership ended');
    assert((await planOf(dave))?.active === true, 'USE KEPT: the plan another payment bought goes on');
    assert((await standing(bob)).member?.role === 'member', 'USE KEPT: another member stays');
  });

  console.log('\n6. A test payment and a live key');
  await test('6a. ATTACK: once the seller has a live key, a test purchase opens nothing, and the buyer reads why', async () => {
    // Dave's plan and Erin's membership: the renewals above ran on a clock a month ahead, which moved the
    // test marks of the others there too. The seller's key is a test key again after step 5, so Erin's
    // purchase is made with the key taken away, as the test money rail needs.
    const off = await json('/v1/commerce/payout/stripe', { method: 'DELETE', headers: auth(seller.token) });
    assert(off.status === 200, `the key is removed: ${off.status}`);
    await buy(erin, roleItem('member'));
    assert((await standing(erin)).member?.role === 'member', 'a member while the seller takes test money');
    assert((await stripeKey('sk_live_e2e_not_used_here')).status === 200, 'the live key is stored');
    assert((await standing(erin)).member === null, 'no longer a member');
    const plan = await planOf(dave);
    assert(plan.active === false && plan.test === true && plan.reason === 'TEST_PURCHASE', `the plan: ${short(plan)}`);
    const check = await json(`/v1/apps/${app()}/sale-check`, { headers: auth(seller.token) });
    const says = (check.body.data?.lines as any[] | undefined)?.find(l => l.id === 'test_purchases')?.says ?? '';
    assert(/membership/.test(says) && /plan of an extension/.test(says) && /package/.test(says) && /TEST_PURCHASE/.test(says), `the sale check: ${short(check.body)}`);
  });

  await test('6b. USE KEPT: back on a test key the purchases count again', async () => {
    assert((await stripeKey('sk_test_e2e_not_used_here')).status === 200, 'the test key is stored');
    assert((await standing(erin)).member?.role === 'member', 'a member again');
    assert((await planOf(dave)).active === true, 'the plan is active again');
  });
} finally {
  node.server.close();
}
finish();
