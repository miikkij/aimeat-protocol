/**
 * @file e2e-package-place-purchase.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person on an AIMEAT place buys a paid package from Get apps (app catalogue task B5,
 *   decision-a-paid-catalogue-package-is-sold-to-every-place-by-the-store). R is the package
 *   repository, S the store's selling node (test money on), P the place, which names R as its
 *   repository. The person has an account on P only.
 * @structure
 *   - Setup: boot R, S and P; R and S are each other's peers; R publishes a private package with
 *     catalogue fields and sells it for money; S prices and reviews it
 *   - Phase 1: R's public catalogue lists the package only once a node sells it, with its seller
 *   - Phase 2: P's Get apps shows S's price; a purchase is refused until S's seller details are set
 *   - Phase 3: the purchase with test money: S grants P on R, the card is charged once, the order is
 *     S's; P's Get apps says bought, by whom and until when; a second purchase is refused
 *   - Phase 4: P pulls and installs the bought package
 *   - Phase 5: a grant R refuses refunds the payment
 *   - Phase 5b: two purchases opened on one place: the first buyer finishes his, the second paid one is refunded
 *   - Phase 6: a renewal by hand and an automatic one move the end of updates; no notice is left for
 *     an account S does not have
 *   - Phase 6b: only the person who paid or the operator stops the automatic renewal or turns it on again;
 *     a stopped one charges nothing; a renewal by hand with it on keeps the new payer's card; another node's
 *     key is refused
 *   - Phase 7: when the updates ended, a newer version is not offered and the install keeps working
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-place-purchase
 * @version-history
 *   2026-12-26 — Phase 6b: another node's key that names P reads nothing of P's purchase in the offers.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-12 — Phase 8: a full refund told by the seller's signed Stripe webhook revokes the place's grant and
 *     ends its renewal; a partial one ends nothing (Jouni's decision after the real-node test).
 *   2026-12-12 — Phase 6b, stopping the automatic renewal and turning it on again; a renewal the seller finishes
 *     by itself and an old purchase finished again (change-prover findings 1 and 2).
 *   2026-12-11 — Nodes boot through helpers/boot-node.ts; phase 5b, two purchases opened on one place before
 *     either is paid (moved from a unit file the change-prover run wrote).
 *   2026-12-11 — The shared harness (test, assert, expectRefusal, finish); an agent without commerce:buy and a
 *     non-operator's read of the seller details are refused; the place's routes are under /v1/federation/package-place/.
 *   v1.0.0 — 2026-12-11 — Initial (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-).
 */
import { createHmac } from 'node:crypto';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import type { Storage } from '../src/storage/interface.js';
import type { PeerInfo } from '../src/services/federation.js';
import { runAutoRenewals } from '../src/services/packages/sale/package-renewals.js';
import { nodeHolder, subscriptionFor } from '../src/services/packages/sale/package-sale-catalogue.js';
import { signedSaleHeaders } from '../src/services/package-grants/package-sale-auth.js';
import { PLACE_PURCHASE_PURPOSE } from '../src/services/packages/sale/package-place-purchase.js';
import { forgetCatalogue } from '../src/services/packages/catalogue/default-repository.js';
import { ownerSignIn, setupOperator } from './helpers/owner-login.js';
import { bootNode as bootShared } from './helpers/boot-node.js';
import { test, assert, expectRefusal, finish } from './helpers/harness.js';

interface NodeState {
    server: Server; config: AimeatConfig; storage: Storage; baseUrl: string; nodeId: string; adminPw: string;
    json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
}

function makeJson(baseUrl: string) {
    return async (path: string, opts: RequestInit = {}) => {
        const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
        const ct = res.headers.get('content-type') ?? '';
        const body = ct.includes('json') ? await res.json() as any : { _raw: await res.text() };
        return { status: res.status, body };
    };
}

/** A node through the shared helper (helpers/boot-node.ts); every token is minted after the last boot. */
async function bootNode(port: number, nodeId: string, repository: boolean, extra: Partial<AimeatConfig> = {}): Promise<NodeState> {
    const n = await bootShared({
        port, nodeId,
        configure: c => { Object.assign(c, { packagesEnabled: true, packageFederationEnabled: true, packageCreateRole: 'owner', packageRepository: repository, testMoneyHandler: true }, extra); },
    });
    return { server: n.server, config: n.config, storage: n.storage, baseUrl: n.baseUrl, nodeId: n.nodeId, adminPw: n.adminPw, json: makeJson(n.baseUrl) };
}

async function signUp(node: NodeState, name: string): Promise<string> {
    const body = JSON.stringify({ username: name, display_name: name, password: 'PlacePurchase1234' });
    let reg = await node.json('/v1/ghii', { method: 'POST', body });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await node.json('/v1/ghii', { method: 'POST', body }); }
    assert(reg.status === 201, `sign up ${name}: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(node.baseUrl, name, 'PlacePurchase1234');
    assert(tok.body.ok === true, `token ${name}: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

/** An agent of `owner` with the scopes given, and its token. */
async function registerAgent(node: NodeState, ownerToken: string, owner: string, name: string, scopes: string[]): Promise<string> {
    const reg = await node.json('/v1/agents', {
        method: 'POST', headers: auth(ownerToken), body: JSON.stringify({ name, owner, capabilities: ['memory'], mode: 'interactive', scopes }),
    });
    assert(reg.status === 201, `agent ${name}: ${reg.status} ${JSON.stringify(reg.body)}`);
    const gaii = reg.body.data.agent.gaii as string;
    const at = new Date().toISOString();
    const tok = await node.json('/v1/auth/token', { method: 'POST', body: JSON.stringify({ gaii, timestamp: at, signature: await sign(reg.body.data.private_key, gaii + at) }) });
    assert(tok.body.ok === true, `agent token ${name}: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

async function peer(from: NodeState, fromToken: string, to: NodeState): Promise<void> {
    const key = (await to.json('/.well-known/aimeat')).body.data?.public_key;
    const add = await from.json('/v1/federation/peers', {
        method: 'POST', headers: auth(fromToken), body: JSON.stringify({ node_id: to.nodeId, url: to.baseUrl, public_key: key }),
    });
    assert(add.status === 201, `add peer: ${add.status} ${JSON.stringify(add.body)}`);
    const act = await from.json(`/v1/federation/peers/${encodeURIComponent(to.nodeId)}`, {
        method: 'PUT', headers: auth(fromToken), body: JSON.stringify({ status: 'active', share_catalogue: true }),
    });
    assert(act.status === 200, `activate: ${act.status} ${JSON.stringify(act.body)}`);
}

const ts = Date.now() % 1000000;
const EUR = (n: number) => ({ amount: n * 1_000_000, currency: 'EUR' });
const DAY = 86_400_000;
const catalog = {
    spec: 'aimeat-apps.catalog/1',
    name: { en: 'Ledger Kit', fi: 'Kirjanpitopakki' },
    summary: { en: 'Books for a small business.', fi: 'Pienyrityksen kirjat.' },
    about: { en: '## What you get\nYour books.', fi: '## Mitä saat\nKirjasi.' },
    audience: ['team'], category: 'business',
};
const components = [{ id: 'csm-main', type: 'csm', label: 'Books', content: '{"fields":[]}' }];
const TERMS = {
    grant: 'payment', price: EUR(20), updates: { included_days: 2, renewal: { ...EUR(5), period_days: 30 } },
    channel: 'stable', licence: { spdx: 'LicenseRef-Kit-1.0', terms_url: 'https://example.org/kit-licence' },
    tax: { prices_include_tax: true, category: 'saas' }, support: { email: 'help@example.org', security_email: 'security@example.org' },
};
const PROFILE = { legal_name: 'Example Store Ltd', business_id: '1234567-8', contact_email: 'sales@example.org', terms_url: 'https://example.org/terms', refund_terms_url: 'https://example.org/refunds' };

let R: NodeState, S: NodeState, P: NodeState;
let vendorToken = '', opsToken = '', placeOpsToken = '', bobToken = '';
let kit = '', desk = '';
const vendor = `vendor${ts}`;
const ops = `ops${ts}`;
const bob = `bob${ts}`;

const peersOf = async (node: NodeState): Promise<Map<string, PeerInfo>> =>
    new Map((await node.storage.listFederationPeers()).map(p => [p.nodeId, p as unknown as PeerInfo]));
const grantsOn = async (group: string) =>
    (await R.json(`/v1/packages/${encodeURIComponent(group)}/entitlements`, { headers: auth(vendorToken) })).body.data.entitlements as any[];
const getApps = async (token = bobToken) => {
    forgetCatalogue();
    const r = await P.json('/v1/package-catalogue?fresh=true', { headers: auth(token) });
    assert(r.status === 200, `Get apps: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    return r.body.data.packages as any[];
};
async function booksOnS(instrument: string): Promise<{ charged: number; refunded: number }> {
    const r = await S.json(`/v1/admin/test-money/ledger?instrument=${encodeURIComponent(instrument)}`, { headers: auth(opsToken) });
    assert(r.status === 200, `S's books: ${r.status} ${JSON.stringify(r.body.error ?? r.body).slice(0, 200)}`);
    const card = (r.body.data.instruments as any[]).find(x => x.instrument === instrument && x.currency === 'EUR');
    return { charged: card?.charged ?? 0, refunded: card?.refunded ?? 0 };
}
const buyOnP = (body: Record<string, unknown>) => P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(bobToken), body: JSON.stringify(body) });
const completeOnP = (body: Record<string, unknown>) => P.json('/v1/package-catalogue/buy/complete', { method: 'POST', headers: auth(bobToken), body: JSON.stringify(body) });

console.log('Setup');

await test('Boot R, S and P; R and S are peers; R sells a private package with catalogue fields; S prices and reviews it', async () => {
    // 28791-28793: no other suite names them.
    R = await bootNode(28791, `aimeat-test-001-placerepo${ts}`, true);
    S = await bootNode(28792, `aimeat-test-001-placeshop${ts}`, false);
    const rKey = (await R.json('/.well-known/aimeat')).body.data.public_key as string;
    P = await bootNode(28793, `aimeat-test-001-place${ts}`, false, {
        packageRepositoryUrl: R.baseUrl, packageRepositoryNodeId: R.nodeId, packageRepositoryPublicKey: rKey,
    } as Partial<AimeatConfig>);
    vendorToken = (await setupOperator(R.baseUrl, R.adminPw, vendor)).token;
    opsToken = (await setupOperator(S.baseUrl, S.adminPw, ops)).token;
    placeOpsToken = (await setupOperator(P.baseUrl, P.adminPw, `placeops${ts}`)).token;
    bobToken = await signUp(P, bob);
    await peer(S, opsToken, R);
    await peer(R, vendorToken, S);
    const publish = async (name: string) => {
        const r = await R.json('/v1/packages', {
            method: 'POST', headers: auth(vendorToken),
            body: JSON.stringify({ name, description: 'For sale', category: 'business', visibility: 'private', components, catalog }),
        });
        assert(r.status === 201, `publish ${name}: ${r.status} ${JSON.stringify(r.body)}`);
        const g = r.body.data.packageGroupId as string;
        const offer = await R.json(`/v1/packages/${encodeURIComponent(g)}/offer`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms: TERMS }) });
        assert(offer.status === 200 && offer.body.data.state === 'on_sale', `offer ${name}: ${offer.status} ${JSON.stringify(offer.body)}`);
        return g;
    };
    kit = await publish(`kit${ts}`);
    desk = await publish(`desk${ts}`);
});

console.log('\nPhase 1 — R lists a package on sale once a node sells it');

await test('Before R names a seller, its public catalogue does not list the private package', async () => {
    const r = await R.json('/v1/packages/catalogue');
    assert(r.status === 200 && !(r.body.data.packages as any[]).some(p => p.group_id === kit), `listed too early: ${JSON.stringify(r.body.data.packages.map((p: any) => p.group_id))}`);
});

await test('R names S a seller; S prices and reviews both; R lists them with S as the seller and the author\'s price', async () => {
    const s = await R.json(`/v1/package-sellers/${S.nodeId}`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'the store' }) });
    assert(s.status === 200, `seller: ${s.status} ${JSON.stringify(s.body)}`);
    for (const g of [kit, desk]) {
        const set = await S.json('/v1/package-sales/catalogue', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: g, price: EUR(25), renewal: { ...EUR(6), period_days: 30 }, title: 'Ledger Kit' }) });
        assert(set.status === 200, `price ${g}: ${set.status} ${JSON.stringify(set.body)}`);
        const rev = await S.json('/v1/package-sales/catalogue/review', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: g }) });
        assert(rev.status === 200, `review ${g}: ${rev.status} ${JSON.stringify(rev.body)}`);
    }
    const r = await R.json('/v1/packages/catalogue');
    const e = (r.body.data.packages as any[]).find(p => p.group_id === kit);
    assert(!!e && e.sellers?.[0]?.node_id === S.nodeId && e.sellers[0].url === S.baseUrl && !!e.sellers[0].public_key && e.price?.once?.amount === 20_000_000,
        `entry: ${JSON.stringify(e)}`);
    // The listing only: the content is still served to a granted node alone.
    const exp = await R.json(`/v1/packages/${encodeURIComponent(kit)}/export`);
    assert(exp.status === 404, `the content of a private package is not served to anyone: ${exp.status}`);
});

console.log('\nPhase 2 — P shows S\'s price; no sale before the seller\'s details');

await test('P\'s Get apps shows S\'s price and renewal; with no seller details, Buy is refused before any money', async () => {
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(!!e?.place_sale && e.place_sale.state === 'on_sale' && e.place_sale.price.amount === 25_000_000 && e.place_sale.renewal.period_days === 30
        && e.place_sale.seller === null && e.place_sale.bought === null, `place_sale: ${JSON.stringify(e?.place_sale)}`);
    const r = await buyOnP({ group_id: kit });
    expectRefusal(r, 409, 'SELLER_DETAILS_MISSING');
});

await test('Only S\'s operator sets the seller details; P then shows them', async () => {
    const bobOnS = await signUp(S, `notops${ts}`);
    const denied = await S.json('/v1/package-sales/seller-profile', { method: 'PUT', headers: auth(bobOnS), body: JSON.stringify(PROFILE) });
    assert(denied.status === 403, `a non-operator sets the seller details: ${denied.status}`);
    const peek = await S.json('/v1/package-sales/seller-profile', { headers: auth(bobOnS) });
    assert(peek.status === 403, `a non-operator reads the seller details: ${peek.status}`);
    const bad = await S.json('/v1/package-sales/seller-profile', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ ...PROFILE, terms_url: 'http://example.org/terms' }) });
    expectRefusal(bad, 400);
    const set = await S.json('/v1/package-sales/seller-profile', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify(PROFILE) });
    assert(set.status === 200 && set.body.data.profile.legal_name === PROFILE.legal_name, `set: ${set.status} ${JSON.stringify(set.body)}`);
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.seller?.legal_name === PROFILE.legal_name && e.place_sale.seller.terms_url === PROFILE.terms_url, `seller: ${JSON.stringify(e.place_sale)}`);
});

console.log('\nPhase 3 — The purchase');

let purchase = '';
await test('Bob buys with test money: S grants P on R with the author\'s terms, the card is charged once, and the order is S\'s', async () => {
    const open = await buyOnP({ group_id: kit, auto_renew: true });
    assert(open.status === 201 && open.body.data.test_money === true && /^pp_/.test(open.body.data.purchase) && open.body.data.url === null
        && open.body.data.return_url.startsWith(`${P.baseUrl}/v1/appcat?view=get&entry=`), `open: ${open.status} ${JSON.stringify(open.body)}`);
    purchase = open.body.data.purchase;
    const before = await booksOnS('card-ok');
    const done = await completeOnP({ group_id: kit, purchase, test_money: true });
    assert(done.status === 200 && done.body.data.already === false && typeof done.body.data.updates_until === 'string', `complete: ${done.status} ${JSON.stringify(done.body)}`);
    const after = await booksOnS('card-ok');
    assert(after.charged - before.charged === 25_000_000, `charged ${after.charged - before.charged}, expected 25000000`);
    const grant = (await grantsOn(kit)).find(g => g.nodeId === P.nodeId);
    assert(!!grant && grant.terms?.offerTermsId === 't1' && /sold by/.test(grant.note ?? ''), `R's grant: ${JSON.stringify(grant)}`);
    // Twice is once: the same purchase finished again charges nothing more.
    const again = await completeOnP({ group_id: kit, purchase, test_money: true });
    assert(again.status === 200 && again.body.data.already === true, `again: ${again.status} ${JSON.stringify(again.body)}`);
    assert((await booksOnS('card-ok')).charged === after.charged, 'the second finish charged the card again');
    const order = await S.storage.getMemory(`${ops}@${S.nodeId}`, `commerce.order.${purchase}`);
    assert(!!order && (order.value as any).buyerIdentity.includes(P.nodeId) && (order.value as any).total === 25_000_000, `S's order: ${JSON.stringify(order?.value)}`);
});

await test('P\'s Get apps says bought, by Bob, with the update date; a second purchase is refused', async () => {
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.bought?.by === `${bob}@${P.nodeId}` && typeof e.place_sale.held?.updates_until === 'string' && e.distribution?.source === 'bought',
        `entry: ${JSON.stringify({ place_sale: e.place_sale, distribution: e.distribution })}`);
    const second = await buyOnP({ group_id: kit });
    expectRefusal(second, 409, 'ALREADY_HELD');
    // An agent of Bob's without commerce:buy neither buys nor finishes a purchase.
    const reader = await registerAgent(P, bobToken, bob, 'reader', ['memory:read']);
    const agentBuys = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(reader), body: JSON.stringify({ group_id: kit, act: 'renew' }) });
    assert(agentBuys.status === 403, `an agent without commerce:buy buys: ${agentBuys.status} ${JSON.stringify(agentBuys.body).slice(0, 200)}`);
    const agentFinishes = await P.json('/v1/package-catalogue/buy/complete', { method: 'POST', headers: auth(reader), body: JSON.stringify({ group_id: kit, purchase, test_money: true }) });
    assert(agentFinishes.status === 403, `an agent without commerce:buy finishes a purchase: ${agentFinishes.status}`);
});

console.log('\nPhase 4 — Install');

let instanceId = '';
await test('Bob pulls the bought package from R and installs it', async () => {
    const pull = await P.json('/v1/federation/packages/pull', { method: 'POST', headers: auth(bobToken), body: JSON.stringify({ group_id: kit, repository: true }) });
    assert(pull.status === 201, `pull: ${pull.status} ${JSON.stringify(pull.body)}`);
    const local = `${kit.split('::')[0]}::${bob}`;
    const inst = await P.json(`/v1/packages/${encodeURIComponent(local)}/install`, { method: 'POST', headers: auth(bobToken), body: JSON.stringify({}) });
    assert(inst.status === 201, `install: ${inst.status} ${JSON.stringify(inst.body)}`);
    instanceId = inst.body.data.instance?.id ?? inst.body.data.id;
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.state.instance_id === instanceId && e.state.update_available === false, `state: ${JSON.stringify(e.state)}`);
});

console.log('\nPhase 5 — A refused grant refunds');

await test('A purchase for a node whose card does not match is refused by R after the payment, and S refunds it', async () => {
    // A node id P's own card does not answer to, signing with a key of its own: R's card check refuses the grant.
    const fake = await generateKeyPair();
    const fakeId = `aimeat-test-001-forged${ts}`;
    const signer = { getNodeKey: async () => ({ publicKey: fake.publicKey, privateKey: fake.privateKey }) } as unknown as Storage;
    const send = async (path: string, body: Record<string, unknown>) => {
        const full = { node_id: fakeId, url: P.baseUrl, public_key: fake.publicKey, ...body };
        const headers = await signedSaleHeaders(signer, { nodeId: fakeId } as AimeatConfig, S.nodeId, 'POST', path, full, PLACE_PURCHASE_PURPOSE);
        return S.json(path, { method: 'POST', headers, body: JSON.stringify(full) });
    };
    const open = await send('/v1/federation/package-place/purchases', { repository: R.nodeId, group_id: desk, act: 'buy', return_url: `${P.baseUrl}/v1/appcat`, by: 'mallory' });
    assert(open.status === 201 && open.body.data.test_money === true, `open: ${open.status} ${JSON.stringify(open.body)}`);
    const card = `card-forged-${ts}`;
    const done = await send(`/v1/federation/package-place/purchases/${open.body.data.purchase}/complete`, { handler: 'test.money', instrument: card });
    expectRefusal(done, 502, 'FULFILLMENT_FAILED');
    assert(/refunded/.test(done.body.error.message), `the refusal says the payment was refunded: ${done.body.error.message}`);
    const books = await booksOnS(card);
    assert(books.charged === 25_000_000 && books.refunded === 25_000_000, `S's books: ${JSON.stringify(books)}`);
    assert(!(await grantsOn(desk)).some(g => g.nodeId === fakeId), 'R granted the forged node');
    // A return address on another site is refused before anything opens.
    const elsewhere = await send('/v1/federation/package-place/purchases', { repository: R.nodeId, group_id: desk, act: 'buy', return_url: 'https://elsewhere.example/', by: 'mallory' });
    expectRefusal(elsewhere, 400);
    // An unsigned request is refused.
    const unsigned = await S.json('/v1/federation/package-place/offers', { method: 'POST', body: JSON.stringify({ node_id: fakeId, repository: R.nodeId, group_ids: [desk] }) });
    expectRefusal(unsigned, 401);
});

console.log('\nPhase 5b — Two purchases opened on one place before either is paid');

await test('Bob and Carol both open a purchase of DESK; Bob finishes his after Carol opened hers; Carol\'s, paid too, is refunded with 409 ALREADY_HELD', async () => {
    const carolToken = await signUp(P, `carol${ts}`);
    const a = await buyOnP({ group_id: desk });
    assert(a.status === 201, `Bob opens: ${a.status} ${JSON.stringify(a.body)}`);
    const b = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(carolToken), body: JSON.stringify({ group_id: desk }) });
    assert(b.status === 201, `Carol opens: ${b.status} ${JSON.stringify(b.body)}`);
    const first = a.body.data.purchase as string;
    const second = b.body.data.purchase as string;
    // The first buyer comes back after the second opened: the place kept both (change-prover finding 1).
    const done = await completeOnP({ group_id: desk, purchase: first, test_money: true });
    assert(done.status === 200 && done.body.data.already === false, `Bob finishes: ${done.status} ${JSON.stringify(done.body)}`);
    // Carol paid hers on her card page; S finishes it, as its Stripe webhook does (change-prover finding 2).
    const key = await P.storage.getNodeKey();
    const path = `/v1/federation/package-place/purchases/${second}/complete`;
    const card = `card-second-${ts}`;
    const body = { node_id: P.nodeId, url: P.baseUrl, public_key: key!.publicKey, handler: 'test.money', instrument: card };
    const headers = await signedSaleHeaders(P.storage, P.config, S.nodeId, 'POST', path, body, PLACE_PURCHASE_PURPOSE);
    const c = await S.json(path, { method: 'POST', headers, body: JSON.stringify(body) });
    expectRefusal(c, 409, 'ALREADY_HELD');
    const books = await booksOnS(card);
    assert(books.charged - books.refunded === 0, `Carol's payment was kept: ${JSON.stringify(books)}`);
    // Bob's own purchase finished once more charges nothing again.
    const again = await completeOnP({ group_id: desk, purchase: first, test_money: true });
    assert(again.status === 200 && again.body.data.already === true, `again: ${again.status} ${JSON.stringify(again.body)}`);
});

console.log('\nPhase 6 — Renewal');

await test('A renewal by hand moves the end of updates by 30 days, on R and on P', async () => {
    const before = (await grantsOn(kit)).find(g => g.nodeId === P.nodeId).updatesUntil as string;
    const open = await buyOnP({ group_id: kit, act: 'renew' });
    assert(open.status === 201 && open.body.data.test_money === true, `open: ${open.status} ${JSON.stringify(open.body)}`);
    const done = await completeOnP({ group_id: kit, purchase: open.body.data.purchase, test_money: true });
    assert(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.body)}`);
    const after = (await grantsOn(kit)).find(g => g.nodeId === P.nodeId).updatesUntil as string;
    assert(Date.parse(after) - Date.parse(before) === 30 * DAY, `moved by ${(Date.parse(after) - Date.parse(before)) / DAY} days`);
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.held.updates_until === after, `P shows ${e.place_sale.held.updates_until}, R holds ${after}`);
});

await test('The automatic renewal charges the kept card and moves the date once; no notice is left on S', async () => {
    const before = (await grantsOn(kit)).find(g => g.nodeId === P.nodeId).updatesUntil as string;
    const out = await runAutoRenewals({ storage: S.storage, config: S.config, peers: await peersOf(S) }, Date.parse(before) - DAY);
    const mine = out.filter(o => o.node_id === P.nodeId);
    assert(mine.length === 1 && mine[0].result === 'renewed', `renewals: ${JSON.stringify(out)}`);
    const after = (await grantsOn(kit)).find(g => g.nodeId === P.nodeId).updatesUntil as string;
    assert(Date.parse(after) - Date.parse(before) === 30 * DAY, `moved by ${(Date.parse(after) - Date.parse(before)) / DAY} days`);
    const again = await runAutoRenewals({ storage: S.storage, config: S.config, peers: await peersOf(S) }, Date.parse(before) - DAY);
    assert(!again.some(o => o.node_id === P.nodeId && o.result === 'renewed'), `renewed twice: ${JSON.stringify(again)}`);
    const orphans = await S.storage.listAllMemory({ ownerPrefix: `place.${P.nodeId}`, limit: 10, offset: 0 });
    assert(orphans.items.length === 0, `a notice for an account S does not have: ${JSON.stringify(orphans.items.map(i => `${i.ownerGaii}/${i.key}`))}`);
});

console.log('\nPhase 6b — Stopping the automatic renewal');

const autoRenewOnP = (token: string, on: boolean) =>
    P.json('/v1/package-catalogue/auto-renew', { method: 'POST', headers: auth(token), body: JSON.stringify({ group_id: kit, auto_renew: on }) });
const untilOnR = async (): Promise<string> => (await grantsOn(kit)).find(g => g.nodeId === P.nodeId).updatesUntil as string;
const dave = `dave${ts}`;
let daveToken = '';

await test('Only the person who paid, or P\'s operator, changes the renewal; another person, an agent without commerce:buy and another node\'s key are refused', async () => {
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.held?.auto_renew === true && e.place_sale.held.card_kept === true && e.place_sale.held.renews_by === `${bob}@${P.nodeId}`,
        `the renewal Get apps shows: ${JSON.stringify(e.place_sale)}`);
    daveToken = await signUp(P, dave);
    const daveTries = await autoRenewOnP(daveToken, false);
    assert(daveTries.status === 403 && daveTries.body.error?.code === 'NOT_YOUR_CARD', `another person stops Bob's renewal: ${daveTries.status} ${JSON.stringify(daveTries.body.error)}`);
    const agent = await registerAgent(P, bobToken, bob, 'renewreader', ['memory:read']);
    const agentStops = await autoRenewOnP(agent, false);
    assert(agentStops.status === 403, `an agent without commerce:buy stops the renewal: ${agentStops.status}`);
    // Another node signs with its own key and names P: S refuses, because the package was granted to P's key.
    const fake = await generateKeyPair();
    const signer = { getNodeKey: async () => ({ publicKey: fake.publicKey, privateKey: fake.privateKey }) } as unknown as Storage;
    const path = '/v1/federation/package-place/auto-renew';
    const body = { node_id: P.nodeId, url: P.baseUrl, public_key: fake.publicKey, repository: R.nodeId, group_id: kit, auto_renew: false };
    const headers = await signedSaleHeaders(signer, { nodeId: P.nodeId } as AimeatConfig, S.nodeId, 'POST', path, body, PLACE_PURCHASE_PURPOSE);
    const forged = await S.json(path, { method: 'POST', headers, body: JSON.stringify(body) });
    assert(forged.status === 403 && forged.body.error?.code === 'NOT_THE_PLACE', `another node's key stops P's renewal: ${forged.status} ${JSON.stringify(forged.body.error)}`);
    const still = (await getApps()).find(p => p.group_id === kit);
    assert(still.place_sale.held.auto_renew === true, 'a refused request changed the renewal');
    // The same key names P in the read of the offers: the state of P's purchase stays untold.
    const offersPath = '/v1/federation/package-place/offers';
    const ask = { node_id: P.nodeId, url: P.baseUrl, public_key: fake.publicKey, repository: R.nodeId, group_ids: [kit] };
    const read = await S.json(offersPath, {
        method: 'POST', body: JSON.stringify(ask),
        headers: await signedSaleHeaders(signer, { nodeId: P.nodeId } as AimeatConfig, S.nodeId, 'POST', offersPath, ask, PLACE_PURCHASE_PURPOSE),
    });
    const told = read.body.data?.offers?.[0];
    assert(read.status === 200 && told?.group_id === kit && told.held?.renews_by === null && told.held.updates_until === null && told.held.card_kept === false && told.held.auto_renew === false,
        `another node's key reads P's purchase: ${read.status} ${JSON.stringify(told ?? read.body.error)}`);
});

await test('Bob stops it: the renewal job charges nothing, and the updates paid for stay', async () => {
    const off = await autoRenewOnP(bobToken, false);
    assert(off.status === 200 && off.body.data.auto_renew === false, `stop: ${off.status} ${JSON.stringify(off.body)}`);
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.held.auto_renew === false && e.place_sale.held.card_kept === true, `held: ${JSON.stringify(e.place_sale.held)}`);
    const before = await untilOnR();
    const out = await runAutoRenewals({ storage: S.storage, config: S.config, peers: await peersOf(S) }, Date.parse(before) - DAY);
    assert(!out.some(o => o.node_id === P.nodeId), `a stopped renewal ran: ${JSON.stringify(out)}`);
    assert(await untilOnR() === before, 'the date moved after the renewal was stopped');
});

await test('P\'s operator turns it on again with the kept card, and the next renewal charges it', async () => {
    const on = await autoRenewOnP(placeOpsToken, true);
    assert(on.status === 200 && on.body.data.auto_renew === true, `turn on: ${on.status} ${JSON.stringify(on.body)}`);
    const before = await untilOnR();
    const out = await runAutoRenewals({ storage: S.storage, config: S.config, peers: await peersOf(S) }, Date.parse(before) - DAY);
    assert(out.some(o => o.node_id === P.nodeId && o.result === 'renewed'), `renewals: ${JSON.stringify(out)}`);
    assert(Date.parse(await untilOnR()) - Date.parse(before) === 30 * DAY, 'the date did not move by 30 days');
});

await test('A renewal by hand keeps who bought it; one with automatic renewal that the seller finishes keeps the new payer\'s card; an old purchase finished again changes nothing', async () => {
    const off = await autoRenewOnP(placeOpsToken, false);
    assert(off.status === 200 && off.body.data.auto_renew === false, `stop: ${off.status} ${JSON.stringify(off.body)}`);
    // Dave renews by hand without automatic renewal, on P: Bob stays the buyer.
    const plain = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(daveToken), body: JSON.stringify({ group_id: kit, act: 'renew' }) });
    assert(plain.status === 201, `open: ${plain.status} ${JSON.stringify(plain.body)}`);
    const plainDone = await P.json('/v1/package-catalogue/buy/complete', { method: 'POST', headers: auth(daveToken), body: JSON.stringify({ group_id: kit, purchase: plain.body.data.purchase, test_money: true }) });
    assert(plainDone.status === 200, `complete: ${plainDone.status} ${JSON.stringify(plainDone.body)}`);
    let e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.bought?.by === `${bob}@${P.nodeId}` && e.place_sale.held.auto_renew === false, `after Dave's plain renewal: ${JSON.stringify(e.place_sale)}`);
    // Dave renews with automatic renewal and closes the page: S finishes it, as its Stripe webhook does
    // (change-prover finding 1), and keeps Dave's card.
    const open = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(daveToken), body: JSON.stringify({ group_id: kit, act: 'renew', auto_renew: true }) });
    assert(open.status === 201 && open.body.data.test_money === true, `open: ${open.status} ${JSON.stringify(open.body)}`);
    const key = await P.storage.getNodeKey();
    const path = `/v1/federation/package-place/purchases/${open.body.data.purchase}/complete`;
    const body = { node_id: P.nodeId, url: P.baseUrl, public_key: key!.publicKey, handler: 'test.money', instrument: `card-dave-${ts}` };
    const headers = await signedSaleHeaders(P.storage, P.config, S.nodeId, 'POST', path, body, PLACE_PURCHASE_PURPOSE);
    const atSeller = await S.json(path, { method: 'POST', headers, body: JSON.stringify(body) });
    assert(atSeller.status === 200 && atSeller.body.data.already === false, `S finishes Dave's renewal: ${atSeller.status} ${JSON.stringify(atSeller.body)}`);
    e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.held.auto_renew === true && e.place_sale.held.renews_by === `${dave}@${P.nodeId}`, `after Dave's renewal: ${JSON.stringify(e.place_sale)}`);
    // Bob's purchase from phase 3 finished again (an old tab reloads): no new payment, nothing changes (finding 2).
    const reload = await completeOnP({ group_id: kit, purchase, test_money: true });
    assert(reload.status === 200 && reload.body.data.already === true, `reload: ${reload.status} ${JSON.stringify(reload.body)}`);
    e = (await getApps()).find(p => p.group_id === kit);
    assert(e.place_sale.held.renews_by === `${dave}@${P.nodeId}`, `after the reload: ${JSON.stringify(e.place_sale.held)}`);
    const bobStops = await autoRenewOnP(bobToken, false);
    assert(bobStops.status === 403 && bobStops.body.error?.code === 'NOT_YOUR_CARD', `Bob stops Dave's card: ${bobStops.status} ${JSON.stringify(bobStops.body.error)}`);
    const daveStops = await autoRenewOnP(daveToken, false);
    assert(daveStops.status === 200 && daveStops.body.data.auto_renew === false, `Dave stops it: ${daveStops.status} ${JSON.stringify(daveStops.body)}`);
});

console.log('\nPhase 7 — When the updates end');

await test('With the updates ended, a newer version is not offered, and the install stays', async () => {
    // The updates end now: after the version P holds (made a moment ago in this run), before the next one.
    const past = new Date().toISOString();
    await new Promise(r => setTimeout(r, 50));
    const end = await S.json('/v1/package-sales/entitlements', {
        method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, node_id: P.nodeId, updates_until: past }),
    });
    assert(end.status === 200, `end the updates: ${end.status} ${JSON.stringify(end.body)}`);
    const v2 = await R.json(`/v1/packages/${encodeURIComponent(kit)}/versions`, {
        method: 'POST', headers: auth(vendorToken), body: JSON.stringify({ changelog: 'Second.', status: 'published' }),
    });
    assert(v2.status === 201 && v2.body.data.packageGroupId === kit, `v2: ${v2.status} ${JSON.stringify(v2.body)}`);
    const e = (await getApps()).find(p => p.group_id === kit);
    assert(e.state.updates_ended === true && e.state.update_available === false && e.state.instance_id === instanceId, `state: ${JSON.stringify(e.state)}, distribution: ${JSON.stringify(e.distribution)}, published_at: ${e.published_at}`);
    const inst = await P.json(`/v1/instances/${encodeURIComponent(instanceId)}`, { headers: auth(bobToken) });
    assert(inst.status === 200 && (inst.body.data.instance?.status ?? inst.body.data.status) === 'installed', `the install: ${inst.status} ${JSON.stringify(inst.body).slice(0, 300)}`);
    void placeOpsToken;
});

console.log('\nPhase 8 — A full refund');

await test('A full refund of P\'s payment, told by S\'s signed Stripe webhook, revokes P\'s grant and ends its renewal; the node is free to buy again', async () => {
    // Bob's DESK payment from phase 5b, as S's order names it.
    const orders = await S.json('/v1/commerce/orders?limit=200', { headers: auth(opsToken) });
    assert(orders.status === 200, `S's orders: ${orders.status} ${JSON.stringify(orders.body.error)}`);
    const order = (orders.body.data.orders as any[]).find(o => o.guest?.source === 'place' && o.guest?.node === P.nodeId && o.items?.[0]?.app === desk);
    assert(order?.receipt?.trackingCode, `Bob's DESK order on S: ${JSON.stringify(orders.body.data.orders.map((o: any) => [o.id, o.items?.[0]?.app, o.guest]))}`);
    assert((await grantsOn(desk)).some(g => g.nodeId === P.nodeId), 'P holds DESK before the refund');
    // The seller's webhook secret, which a Stripe delivery is signed with.
    const whsec = `whsec_e2e_${ts}`;
    const psp = await S.json('/v1/commerce/payout/stripe', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ secret_key: `sk_test_e2e${ts}`, webhook_secret: whsec }) });
    assert(psp.status === 200, `S's payment settings: ${psp.status} ${JSON.stringify(psp.body.error)}`);
    const deliver = async (refunded: boolean) => {
        const raw = JSON.stringify({ id: `evt_e2e_${refunded ? 'full' : 'part'}_${ts}`, type: 'charge.refunded', created: Math.floor(Date.now() / 1000),
            data: { object: { object: 'charge', id: `ch_e2e_${ts}`, amount_refunded: refunded ? 2000 : 500, currency: 'eur', payment_intent: order.receipt.trackingCode, refunded } } });
        const t = Math.floor(Date.now() / 1000);
        const v1 = createHmac('sha256', whsec).update(`${t}.${raw}`).digest('hex');
        const res = await fetch(`${S.baseUrl}/v1/commerce/webhooks/stripe/${ops}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${t},v1=${v1}` }, body: raw });
        return { status: res.status, body: await res.json() as any };
    };
    // A partial refund ends nothing.
    const part = await deliver(false);
    assert(part.status === 200 && !String(part.body.data?.detail ?? '').includes('place purchase ended'), `partial: ${part.status} ${JSON.stringify(part.body)}`);
    assert((await grantsOn(desk)).some(g => g.nodeId === P.nodeId), 'a partial refund revoked the grant');
    const full = await deliver(true);
    assert(full.status === 200 && String(full.body.data?.detail ?? '').includes(`place purchase ended: ${desk}`), `full: ${full.status} ${JSON.stringify(full.body)}`);
    assert(!(await grantsOn(desk)).some(g => g.nodeId === P.nodeId), `P still holds DESK on R: ${JSON.stringify(await grantsOn(desk))}`);
    const e = (await getApps()).find(p => p.group_id === desk);
    assert(!e.place_sale?.held, `P's Get apps still shows DESK held: ${JSON.stringify(e.place_sale)}`);
    // P's own record still names the buyer, but nothing is held, so the entry no longer reads as bought.
    assert(!e.place_sale?.bought, `P's Get apps still says DESK was bought: ${JSON.stringify(e.place_sale?.bought)}`);
    const out = await runAutoRenewals({ storage: S.storage, config: S.config, peers: await peersOf(S) }, Date.now() + 365 * DAY);
    assert(!out.some(o => o.node_id === P.nodeId && o.group_id === desk), `a refunded purchase still renews: ${JSON.stringify(out)}`);
    // The node is free again, so Buy is not refused as held. (S now has a Stripe key, so a new purchase
    // would open a real card page; the holder and the subscription are read on S instead.)
    assert(await nodeHolder(S.storage, R.nodeId, desk, P.nodeId) === null, 'S still holds P\'s node for DESK');
    assert(await subscriptionFor(S.storage, `place.${P.nodeId}`, R.nodeId, desk, P.nodeId) === null, 'S still keeps P\'s DESK subscription');
});

console.log('\nCleanup');
// Close and exit without awaiting: the nodes fetched each other over keep-alive (see e2e-federation-packages.ts).
try { R!.server.close(); S!.server.close(); P!.server.close(); } catch { /* the process is going away regardless */ }
await new Promise<void>(r => process.stdout.write('', () => r()));
finish();
