/**
 * @file test/e2e-beneficiary-money-safety.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Revenue shares and their payouts when something goes wrong, and the uses that stay
 *   (security review portion 43). Over REST, the node MCP and the CLI handler:
 *
 *   - a split's weights, texts and count have limits, and a normal split divides as before;
 *   - a share is paid only to a beneficiary who is verified at that moment, and of two signed payouts
 *     at once one settles;
 *   - a paid share reads paid on the beneficiary's own earnings too;
 *   - a right that two apps gave ends when the last of them takes it back;
 *   - a test payment is not in the operator's sales sum;
 *   - an erased beneficiary leaves the seller's split, the seller is told, the books keep the share
 *     without the name, and a later account of the same name is owed nothing;
 *   - a share paid outside the server is marked with a reference by the one who owes it, and the
 *     receiver's report that the money did not arrive makes it owed again.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-beneficiary-money-safety
 * @version-history
 *   2026-12-24 — t13, t14: a share paid outside the server, on REST, MCP and the CLI (Jouni, 2026-12-24).
 *   2026-12-23 — Initial (security review portion 43).
 */
import { BASE, test, assert, json, expectRefusal, finish } from './helpers/harness.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { makeAgent, openSession, callTool, type McpAgent, type McpSession } from './helpers/mcp-session.js';
import { callToolOnCli } from './helpers/cli-surface.js';

type Body = Record<string, any>;
type Answer = { status: number; body: Body };

const stamp = Date.now().toString(36);
const EXT = `shares${stamp}`;
const PRICE = 500_000;
const POOL = 40;
const ALICE_ADDRESS = '0x1111111111111111111111111111111111111111';

const call = (path: string, token: string | null, body?: unknown, method?: string): Promise<Answer> => json<Body>(path, {
    method: method ?? (body === undefined ? 'GET' : 'POST'),
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const show = (r: Answer) => `${r.status} ${JSON.stringify(r.body).slice(0, 500)}`;

console.log('\n=== Beneficiary money safety E2E ===\n');

let op!: RegisteredOwner, alice!: RegisteredOwner, bob!: RegisteredOwner, carol!: RegisteredOwner, dave!: RegisteredOwner;
let bobAgent!: McpAgent;
let bobMcp!: McpSession;
let offering = '';

const splits = async (): Promise<Body[]> => (await call('/v1/commerce/beneficiary-splits', bob.token)).body.data.splits as Body[];
const splitOf = async (action: string): Promise<Body | undefined> => (await splits()).find(s => s.ext === EXT && s.action === action);
const declare = (body: Body) => call('/v1/commerce/beneficiary-splits', bob.token, { ext: EXT, ...body });
const earnings = async (token: string): Promise<Body> => {
    const r = await call('/v1/commerce/beneficiary/earnings', token);
    assert(r.status === 200, `earnings ${show(r)}`);
    return r.body.data;
};
const obligations = async (): Promise<Body[]> => (await call('/v1/commerce/beneficiary/obligations', bob.token)).body.data.entries as Body[];
const verify = (ghii: string, state: 'verified' | 'rejected') => call('/v1/commerce/beneficiary/approvals', op.token, { ghii, state, method: 'manual-operator', evidence: 'e2e' });
const release = (tracking: string, ghii: string) => call('/v1/commerce/beneficiary/release', bob.token, { tracking_code: tracking, beneficiary: ghii });
const quote = async (ghii: string): Promise<Body> => (await call(`/v1/commerce/beneficiary/payout?beneficiary=${encodeURIComponent(ghii)}`, bob.token)).body.data;
const notices = async (token: string): Promise<Body[]> => (await call('/v1/notifications', token)).body.data.notifications as Body[];
const signed = (reqs: Body, nonce: string): Body => ({
    x402Version: 1, scheme: 'exact', network: reqs.network,
    payload: {
        signature: '0x' + 'ab'.repeat(65),
        authorization: {
            from: '0x2222222222222222222222222222222222222222', to: reqs.payTo, value: reqs.maxAmountRequired,
            validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 3600), nonce: '0x' + nonce.padStart(64, '0'),
        },
    },
});
/** dave makes one paid call of the shared action. */
const sell = async (): Promise<void> => {
    const r = await call(`/v1/ext/${EXT}/shared`, dave.token, { hi: 1 });
    assert(r.status === 200, `paid call ${show(r)}`);
};

await test('t01 setup: bob sells an action, dave buys it, alice and carol are to be paid a part', async () => {
    op = await registerOwner(BASE, `opb${stamp}`);
    alice = await registerOwner(BASE, `aliceb${stamp}`);
    bob = await registerOwner(BASE, `bobb${stamp}`);
    carol = await registerOwner(BASE, `carolb${stamp}`);
    dave = await registerOwner(BASE, `daveb${stamp}`);
    const manifest = JSON.stringify({
        metadata: { name: EXT, version: '1.0.0', description: 'shares', author: 'bob' },
        actions: [
            { id: 'shared', method: 'POST', path: '/shared', script: 'echo', commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
            { id: 'carried', method: 'POST', path: '/carried', script: 'echo',
                input: { type: 'object', properties: { q: { type: 'string' } } }, output: { type: 'object', properties: { echo: { type: 'object' } } }, commercial: { payMoney: { amount: PRICE, currency: 'EUR' } } },
        ],
        config: { public_access: { default: true } }, limits: { timeout_ms: 5000, max_api_calls: 1 },
    });
    const inst = await call('/v1/extensions', bob.token, { manifest, scripts: { echo: 'export default async function(ctx, input){ return { echo: input }; }' } });
    assert(inst.status === 201, `install ${show(inst)}`);
    assert((await call(`/v1/extensions/${EXT}/activate`, bob.token, {})).status === 200, 'activate');
    bobAgent = await makeAgent(BASE, bob, ['commerce:sell', 'exchange:beneficiary', 'exchange:read', 'exchange:grant', 'wallet:read']);
    bobMcp = await openSession(BASE, bobAgent.token, 'money-safety');
});

// ── Limits of a split ────────────────────────────────────────────────────────

await test('t02 a weight above the limit is refused on REST, MCP and the CLI, and nothing is stored', async () => {
    const body = { action: 'shared', pool_percent: POOL, beneficiaries: [{ ghii: alice.ghii, weight: 1e300 }, { ghii: carol.ghii, weight: 1 }] };
    const rest = await declare(body);
    expectRefusal(rest, 400);
    const args = { ext: EXT, ...body };
    const mcp = await callTool(bobMcp, 'aimeat_commerce_beneficiary_split_set', args);
    assert(mcp.isError, `MCP: ${mcp.text.slice(0, 300)}`);
    const cli = await callToolOnCli(bobMcp, 'aimeat_commerce_beneficiary_split_set', args);
    assert(cli?.isError === true, `CLI: ${cli?.text.slice(0, 300)}`);
    assert(await splitOf('shared') === undefined, 'no split is stored');
});

await test('t03 a text above the limit is refused, and a text at the limit is stored whole', async () => {
    const parts = [{ ghii: alice.ghii, weight: 3 }, { ghii: carol.ghii, weight: 1 }];
    expectRefusal(await declare({ action: 'shared', pool_percent: POOL, beneficiaries: parts, capability: 'x'.repeat(2001) }), 400);
    assert(await splitOf('shared') === undefined, 'no split is stored');
    const ok = await declare({ action: 'shared', pool_percent: POOL, beneficiaries: parts, capability: 'x'.repeat(2000) });
    assert(ok.status === 200, `at the limit: ${show(ok)}`);
    assert((await splitOf('shared'))?.beneficiaries.length === 2, 'the split names both');
});

await test('t04 use kept: bob\'s agent declares over MCP and the CLI, and a sale is divided 3 to 1', async () => {
    const args = { ext: EXT, action: 'shared', pool_percent: POOL, beneficiaries: [{ ghii: alice.ghii, weight: 3 }, { ghii: carol.ghii, weight: 1 }], capability: 'Shared lookup' };
    const mcp = await callTool(bobMcp, 'aimeat_commerce_beneficiary_split_set', args);
    assert(!mcp.isError, `MCP: ${mcp.text.slice(0, 300)}`);
    const cli = await callToolOnCli(bobMcp, 'aimeat_commerce_beneficiary_split_set', args);
    assert(cli?.isError === false, `CLI: ${cli?.text.slice(0, 300)}`);
    const contract = await call('/v1/exchange/entitlements', dave.token, { ext: EXT, action: 'shared', contract_ref: 'c-shares', cap_units: 50_000_000 });
    assert(contract.status === 201, `contract ${show(contract)}`);
    await sell();
    const a = Number((await earnings(alice.token)).totals.EUR.accrued), c = Number((await earnings(carol.token)).totals.EUR.accrued);
    const pool = Math.floor((PRICE - Number(contract.body.data.entitlement.rake_per_call)) * POOL / 100);
    assert(a + c === pool && Math.abs(a - 3 * c) <= 4, `alice ${a} and carol ${c} of ${pool}`);
});

// ── Release and payout ───────────────────────────────────────────────────────

await test('t05 a share released to a verified beneficiary is not paid after the operator withdraws the verification', async () => {
    assert((await verify(alice.ghii, 'verified')).status === 200, 'verified');
    const entry = (await obligations()).find(e => e.beneficiary === alice.ghii)!;
    const r = await release(entry.tracking_code, alice.ghii);
    assert(r.status === 200, `release ${show(r)}`);
    assert((await call('/v1/commerce/payout/x402', alice.token, { address: ALICE_ADDRESS }, 'PUT')).status === 200, 'alice\'s address');
    const good = await quote(alice.ghii);
    assert(good.payable === true && good.pay_to === ALICE_ADDRESS, `payable: ${JSON.stringify(good)}`);

    assert((await verify(alice.ghii, 'rejected')).status === 200, 'withdrawn');
    const no = await quote(alice.ghii);
    assert(no.payable === false && no.reason === 'BENEFICIARY_UNVERIFIED', `quote: ${JSON.stringify(no)}`);
    const pay = await call('/v1/commerce/beneficiary/payout', bob.token, { beneficiary: alice.ghii, payment: signed(good.accepts[0], `a1${stamp.length}`) });
    expectRefusal(pay, 409, 'BENEFICIARY_UNVERIFIED');
    const args = { beneficiary: alice.ghii };
    const mcp = await callTool(bobMcp, 'aimeat_commerce_beneficiary_payout', { ...args, payment: signed(good.accepts[0], 'a2') });
    assert(mcp.isError && mcp.text.startsWith('BENEFICIARY_UNVERIFIED'), `MCP: ${mcp.text.slice(0, 300)}`);
    const cli = await callToolOnCli(bobMcp, 'aimeat_commerce_beneficiary_payout', { ...args, payment: signed(good.accepts[0], 'a3') });
    assert(cli?.isError === true && cli.text.startsWith('BENEFICIARY_UNVERIFIED'), `CLI: ${cli?.text.slice(0, 300)}`);
    const t = (await earnings(alice.token)).totals.EUR;
    assert(Number(t.released) === good.amount && Number(t.paid ?? 0) === 0, `released and not paid: ${JSON.stringify(t)}`);
});

await test('t06 two signed payouts at once: one settles, the other is refused, and the share is paid once', async () => {
    assert((await verify(alice.ghii, 'verified')).status === 200, 'verified again');
    const q = await quote(alice.ghii);
    assert(q.payable === true, `payable: ${JSON.stringify(q)}`);
    const pay = (nonce: string) => call('/v1/commerce/beneficiary/payout', bob.token, { beneficiary: alice.ghii, payment: signed(q.accepts[0], nonce) });
    const both = await Promise.all([pay('b1'), pay('b2'), pay('b3')]);
    const paid = both.filter(r => r.status === 200);
    assert(paid.length === 1, `one settles: ${both.map(show).join(' | ')}`);
    for (const r of both.filter(x => x !== paid[0])) {
        assert(['PAYOUT_IN_PROGRESS', 'POSSIBLE_PAYMENT_OPEN', 'NOTHING_OWED'].includes(r.body.error?.code), `the other is refused: ${show(r)}`);
    }
    const t = (await earnings(alice.token)).totals.EUR;
    assert(Number(t.paid) === q.amount && Number(t.released) === 0, `paid once: ${JSON.stringify(t)}`);
    const after = await quote(alice.ghii);
    assert(after.payable === false && after.reason === 'NOTHING_OWED' && !after.possible_payments?.length, `nothing is left open: ${JSON.stringify(after)}`);
});

await test('t07 the paid share reads settled in alice\'s own list of what she is to receive, not pending', async () => {
    const r = await call('/v1/exchange/earnings', alice.token);
    assert(r.status === 200, `earnings ${show(r)}`);
    const rows = (r.body.data.entries as Body[]).filter(e => e.method === 'beneficiary-share');
    assert(rows.length === 1 && rows[0].status === 'settled', `one row, settled: ${JSON.stringify(rows)}`);
});

// ── One right from two apps ──────────────────────────────────────────────────

await test('t08 a right two apps gave carol goes on when one takes it back, and ends when the other does', async () => {
    const listed = await call('/v1/exchange/offerings', bob.token, { ext: EXT, action: 'carried', title: 'Carried', usage_terms: { derivatives: true, resale: false, attribution: true } });
    assert(listed.status === 201, `listed ${show(listed)}`);
    offering = listed.body.data.offering.offeringId as string;
    for (const [app, role] of [['club.html', 'member'], ['choir.html', 'singer']]) {
        const g = await call('/v1/exchange/grants', bob.token, { offering_id: offering, consumer: carol.name, app_id: app, reason: { app_id: app, role } });
        assert(g.status === 201, `grant under ${app}: ${show(g)}`);
    }
    const row = async (): Promise<Body> => ((await call('/v1/exchange/grants', bob.token)).body.data.grants as Body[]).find(g => g.action === 'carried')!;
    const given = await row();
    assert(given.given_by.length === 2, `both apps are named: ${JSON.stringify(given.given_by)}`);
    const reach = () => call(`/v1/ext/${EXT}/carried`, carol.token, {});
    assert((await reach()).status === 200, 'carol calls');

    const one = await call('/v1/exchange/grants/revoke', bob.token, { app_id: 'club.html', consumer: carol.name });
    assert(one.status === 200 && one.body.data.revoked === 1 && one.body.data.grants[0].still_carried === true, `the first app: ${show(one)}`);
    const left = await row();
    assert(left.state === 'active' && left.given_by.length === 1 && left.given_by[0].app_id.endsWith('choir.html'), `the second goes on: ${JSON.stringify(left)}`);
    assert((await reach()).status === 200, 'carol still calls');

    const two = await call('/v1/exchange/grants/revoke', bob.token, { app_id: 'choir.html', consumer: carol.name });
    assert(two.status === 200 && two.body.data.revoked === 1 && two.body.data.grants[0].still_carried === false, `the second app: ${show(two)}`);
    assert((await row()).state === 'revoked', 'the right is over');
    expectRefusal(await reach(), 402);
});

// ── Test payments and the operator's sum ─────────────────────────────────────

await test('t09 a test payment is in the operator\'s test sum and in neither the sales nor the fees', async () => {
    const sums = async (): Promise<Body> => {
        const r = await call('/v1/admin/dashboard', op.token);
        assert(r.status === 200, `dashboard ${show(r)}`);
        return r.body.data.economy.commerce;
    };
    const before = await sums();
    const open = await call('/v1/commerce/checkout-sessions', dave.token, { currency: 'EUR', items: [{ kind: 'ext-call', app: EXT, tool: 'shared' }] });
    assert(open.status === 201, `open ${show(open)}`);
    const done = await call(`/v1/commerce/checkout-sessions/${open.body.data.session.id}/complete`, dave.token, { payment: { handler: 'test.money' } });
    assert(done.status === 200 && done.body.data.session.status === 'completed', `complete ${show(done)}`);
    const after = await sums();
    assert(Number(after.money_test_volume.EUR ?? 0) === Number(before.money_test_volume.EUR ?? 0) + PRICE, `test sum: ${JSON.stringify(after)}`);
    assert(Number(after.money_volume.EUR ?? 0) === Number(before.money_volume.EUR ?? 0), `sales sum: ${JSON.stringify(after)}`);
    assert(Number(after.operator_money_fees.EUR ?? 0) === Number(before.operator_money_fees.EUR ?? 0), `fees: ${JSON.stringify(after)}`);
    expectRefusal(await call('/v1/admin/dashboard', bob.token), 403);
});

// ── A share paid outside the server ──────────────────────────────────────────

let shareCode = '';
const aliceShare = async (): Promise<Body> => ((await earnings(alice.token)).entries as Body[]).find(e => e.tracking_code === shareCode)!;
const owedShare = async (): Promise<Body> => (await obligations()).find(e => e.tracking_code === shareCode && e.beneficiary === alice.ghii)!;

await test('t13 bob marks alice\'s share paid by bank transfer: both read it paid with the reference, alice is told, and no payout asks for it again', async () => {
    const known = new Set((await obligations()).map(e => e.tracking_code));
    await sell();
    shareCode = (await obligations()).find(e => !known.has(e.tracking_code) && e.beneficiary === alice.ghii)!.tracking_code;
    const mark = (body: Body, token = bob.token) => call('/v1/commerce/beneficiary/paid-outside', token, { tracking_code: shareCode, beneficiary: alice.ghii, reference: 'RF18 5390', ...body });

    expectRefusal(await mark({ reference: '' }), 400, 'VALIDATION_ERROR');
    expectRefusal(await mark({}, dave.token), 404, 'NOT_FOUND');
    expectRefusal(await mark({ beneficiary: carol.ghii }), 409, 'BENEFICIARY_UNVERIFIED');
    const narrow = await makeAgent(BASE, bob, ['wallet:read']);
    const noWord = await call('/v1/commerce/beneficiary/paid-outside', narrow.token, { tracking_code: shareCode, beneficiary: alice.ghii, reference: 'RF18 5390' }, 'POST');
    expectRefusal(noWord, 403, 'SCOPE_DENIED');
    assert((await owedShare()).status === 'accrued' && (await owedShare()).outside_payment === null, 'the refused marks changed nothing');

    const ok = await mark({});
    assert(ok.status === 200 && ok.body.data.paid_outside === true && ok.body.data.already === false, `marked: ${show(ok)}`);
    for (const [who, e] of [['alice', await aliceShare()], ['bob', await owedShare()]] as const) {
        assert(e.status === 'paid' && e.payout_rail === 'outside' && e.outside_payment?.reference === 'RF18 5390' && e.outside_payment.contested === false, `${who} reads it paid: ${JSON.stringify(e)}`);
    }
    const told = (await notices(alice.token)).filter(n => n.type === 'share_paid_outside');
    assert(told.length === 1 && JSON.stringify(told).includes('RF18 5390'), `alice is told: ${JSON.stringify(told)}`);
    const again = await mark({});
    assert(again.status === 200 && again.body.data.already === true, `the same mark again: ${show(again)}`);
    assert((await notices(alice.token)).filter(n => n.type === 'share_paid_outside').length === 1, 'and she is not told twice');
    expectRefusal(await mark({ reference: 'another' }), 409, 'ALREADY_PAID');
    const q = await quote(alice.ghii);
    assert(q.payable === false && q.reason === 'NOTHING_OWED', `no payout asks for it: ${JSON.stringify(q)}`);
});

await test('t14 alice reports over REST, MCP and the CLI that the money did not arrive; it is owed again and bob is told; bob marks it over MCP and the CLI', async () => {
    const aliceAgent = await makeAgent(BASE, alice, ['exchange:beneficiary', 'wallet:read']);
    const aliceMcp = await openSession(BASE, aliceAgent.token, 'money-safety-alice');
    const contest = (token: string, body: Body = {}) => call('/v1/commerce/beneficiary/paid-outside/contest', token, { tracking_code: shareCode, provider: bob.ghii, ...body });
    const isOwed = async (reference: string) => {
        const e = await owedShare();
        assert(e.status === 'released' && e.outside_payment.contested === true && e.outside_payment.reference === reference, `owed again: ${JSON.stringify(e)}`);
        assert((await aliceShare()).status === 'released', 'alice reads the same');
    };
    const isPaid = async (reference: string) => {
        const e = await aliceShare();
        assert(e.status === 'paid' && e.outside_payment.contested === false && e.outside_payment.reference === reference, `paid: ${JSON.stringify(e)}`);
    };

    const readsOnly = await makeAgent(BASE, alice, ['wallet:read']);
    const noWord = await call('/v1/commerce/beneficiary/paid-outside/contest', readsOnly.token, { tracking_code: shareCode, provider: bob.ghii }, 'POST');
    expectRefusal(noWord, 403, 'SCOPE_DENIED');
    expectRefusal(await contest(dave.token), 404, 'NOT_FOUND');
    expectRefusal(await contest(bob.token), 404, 'NOT_FOUND');
    expectRefusal(await contest(carol.token), 409, 'NOT_PAID_OUTSIDE');
    await isPaid('RF18 5390');

    const rest = await contest(alice.token, { reason: 'nothing on my account' });
    assert(rest.status === 200 && rest.body.data.contested === true, `REST: ${show(rest)}`);
    await isOwed('RF18 5390');
    const told = (await notices(bob.token)).filter(n => n.type === 'share_payment_contested');
    assert(told.length === 1 && JSON.stringify(told).includes('nothing on my account'), `bob is told why: ${JSON.stringify(told)}`);
    assert((await quote(alice.ghii)).payable === true, 'a stablecoin payout can pay it now');

    const mcpMark = await callTool(bobMcp, 'aimeat_commerce_beneficiary_paid_outside', { tracking_code: shareCode, beneficiary: alice.ghii, reference: 'RF18 0002' });
    assert(!mcpMark.isError, `MCP mark: ${mcpMark.text.slice(0, 300)}`);
    const readByAlice = await call('/v1/commerce/beneficiary/earnings?status=paid', alice.token);
    assert((readByAlice.body.data.entries as Body[]).find(e => e.tracking_code === shareCode)?.outside_payment.reference === 'RF18 0002', `alice reads the mark: ${show(readByAlice)}`);
    const mcpContest = await callTool(aliceMcp, 'aimeat_commerce_beneficiary_paid_outside', { tracking_code: shareCode, contest: true, provider: bob.ghii });
    assert(!mcpContest.isError, `MCP contest: ${mcpContest.text.slice(0, 300)}`);
    await isOwed('RF18 0002');

    const cliMark = await callToolOnCli(bobMcp, 'aimeat_commerce_beneficiary_paid_outside', { tracking_code: shareCode, beneficiary: alice.ghii, reference: 'RF18 0003' });
    assert(cliMark?.isError === false, `CLI mark: ${cliMark?.text.slice(0, 300)}`);
    await isPaid('RF18 0003');
    const cliContest = await callToolOnCli(aliceMcp, 'aimeat_commerce_beneficiary_paid_outside', { tracking_code: shareCode, contest: true, provider: bob.ghii, reason: 'still nothing' });
    assert(cliContest?.isError === false, `CLI contest: ${cliContest?.text.slice(0, 300)}`);
    await isOwed('RF18 0003');

    const last = await call('/v1/commerce/beneficiary/paid-outside', bob.token, { tracking_code: shareCode, beneficiary: alice.ghii, reference: 'RF18 0004' });
    assert(last.status === 200, `the last mark: ${show(last)}`);
    await isPaid('RF18 0004');
});

// ── Erasure of a beneficiary ─────────────────────────────────────────────────

await test('t10 carol erases her account: the split names alice only, bob is told, and carol\'s share stays without her name', async () => {
    const before = (await obligations()).filter(e => e.beneficiary === carol.ghii);
    assert(before.length > 0, 'bob owes carol');
    const owed = before.reduce((sum, e) => sum + Number(e.amount), 0);
    const del = await call(`/v1/owners/${carol.name}`, carol.token, {}, 'DELETE');
    assert(del.status === 200 && del.body.data.deleted === true, `erase ${show(del)}`);

    const split = (await splitOf('shared'))!;
    assert(split.beneficiaries.length === 1 && split.beneficiaries[0].ghii === alice.ghii, `the split: ${JSON.stringify(split.beneficiaries)}`);
    assert(!JSON.stringify(await splits()).includes(carol.name), 'no split names carol');
    const now = await obligations();
    assert(!JSON.stringify(now).includes(carol.name), 'no obligation names carol');
    const kept = now.filter(e => String(e.beneficiary).startsWith('erased:'));
    assert(kept.length === before.length && kept.reduce((sum, e) => sum + Number(e.amount), 0) === owed, `the books keep the sum: ${JSON.stringify(kept)}`);
    const told = (await notices(bob.token)).filter(n => n.type === 'revenue_split_changed');
    assert(told.length === 1 && !JSON.stringify(told).includes(carol.name), `bob is told once, without the name: ${JSON.stringify(told)}`);
});

await test('t11 the erased share cannot be released, and a later sale owes alice and nobody else', async () => {
    const kept = (await obligations()).find(e => String(e.beneficiary).startsWith('erased:'))!;
    expectRefusal(await release(kept.tracking_code, kept.beneficiary), 409);
    assert((await obligations()).find(e => e.tracking_code === kept.tracking_code && e.beneficiary === kept.beneficiary)?.status === 'accrued', 'it stays as it was');
    const known = new Set((await obligations()).map(e => `${e.tracking_code}/${e.beneficiary}`));
    await sell();
    const fresh = (await obligations()).filter(e => !known.has(`${e.tracking_code}/${e.beneficiary}`));
    assert(fresh.length === 1 && fresh[0].beneficiary === alice.ghii, `the new sale: ${JSON.stringify(fresh)}`);
});

await test('t12 another account cannot read bob\'s splits, and bob removes his own', async () => {
    assert(((await call('/v1/commerce/beneficiary-splits', dave.token)).body.data.splits as Body[]).length === 0, 'dave reads his own empty list');
    const no = await call(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=shared`, dave.token, undefined, 'DELETE');
    expectRefusal(no, 404);
    assert(await splitOf('shared') !== undefined, 'bob\'s split stands');
    const yes = await call(`/v1/commerce/beneficiary-splits?ext=${EXT}&action=shared`, bob.token, undefined, 'DELETE');
    assert(yes.status === 200 && await splitOf('shared') === undefined, `removed: ${show(yes)}`);
});

finish();
