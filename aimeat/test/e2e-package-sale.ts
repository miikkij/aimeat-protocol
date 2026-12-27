/**
 * @file e2e-package-sale.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package sold through a selling node's own checkout (https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44ppuzmw8e,
 *   phase 3). R is the package repository, S the selling node (a shop's own AIMEAT, test money on), B a
 *   node that is to receive a package. The buyer has an account on S only, never on R.
 * @structure
 *   - Setup: boot R, B and S (S last: the payment handlers and the sale resolver are process-wide, and
 *     the resolver must close over S's peers); R and S are each other's peers; R publishes two private
 *     packages, KIT (sold for money) and DESK (granted on approval)
 *   - Phase 1: the author's offer: refusals, the author's own read, a stranger learns nothing
 *   - Phase 2: S prices the package: refused before R names S a seller, the operator only, the buyer's view
 *   - Phase 3: a purchase without a node gives a claim code; B redeems it once and pulls the package
 *     with package exchange switched off
 *   - Phase 4: a purchase for a named node grants it with the author's terms and keeps the card
 *   - Phase 5: a price change reaches new sales only; a renewal at the accepted price moves the date
 *   - Phase 6: automatic renewal: charged and moved once; a declined card is told once
 *   - Phase 7: a grant the repository refuses refunds the payment; when the refund fails, the buyer is
 *     told the money was not returned and the seller gets an undelivered-payment record
 *   - Phase 8: an offer granted on approval: refused, then approved, the buyer told each time; two
 *     approvals at the same moment grant once; two buyers naming one node at the same moment, and one
 *     buyer naming two nodes, leave one holder per node
 *   - Phase 8b: a version R withdraws reaches B's copy at B's check (phase 5, T6)
 *   - Phase 8c: a new version that can do more waits for S's review; renewals go on (phase 5)
 *   - Phase 8d: discovery finds the package for sale; the packages-only peer cap (phase 5, finding F)
 *   - Phase 8e: a refunded claim-code sale: S's signed request to R ends its code, another order's works
 *   - Phase 9: a paused offer sells nothing new, and renewals go on
 *   - Phase 10: an unused packages-only peer is removed after 30 days; a seller is kept (finding F)
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=package-sale
 * @version-history
 *   2026-12-27 — The card is not charged for a renewal while the repository has packages turned off.
 *   2026-12-26 — A wrong claim code reads the same for a package that exists and for one that does not.
 *   2026-12-25 — A stranger setting terms on a private package is answered as for a missing one, 404 (consumer accounts phase 1, row 7).
 *   2026-12-22 — Phase 8e: DELETE /v1/federation/package-sales/:groupId/orders/:order, from the refund on S to
 *     R's answer to the code; unsigned it is refused (security review portion 34, coherence C3).
 *   2026-12-16 — Values compared as JSON go through sameJson, so the key order PostgreSQL gives a JSONB value no longer counts (check:json-text-compare).
 *   2026-12-15 — Rule 2b: the known node's purchase is read back as a grant on R's entitlements.
 *   2026-12-14 — Phase 11: aimeat_package_sale grant and revoke by S's operator's agent read back on R's
 *     entitlements, a non-operator's agent refused; aimeat_package_sellers remove and add by the author's agent
 *     read back on R's REST list and S's read of the terms, a stranger's agent removes nothing.
 *   2026-12-14 — Phase 8: B's operator's agent redeems the claim code an approved request minted over
 *     aimeat_package_claim, R reads the grant to B, the same code again is CLAIM_NOT_FOUND, and an agent
 *     without operator:admin is refused (Rule 2b, stub scan round 2 B16).
 *   2026-11-15 — The test money provider's books (GET /v1/admin/test-money/ledger on S): phase 3's sale
 *     charges the card the total and pays the seller its net; phase 7's refunded sale returns the whole
 *     charge, and the sale whose refund fails returns nothing (audit M139).
 *   2026-10-25 — Phase 7: a payment refunded after a refused sale is not taken again when the buyer
 *     retries with the same payment (402 PAYMENT_REFUNDED); paying again completes (secaudit2026oct22).
 *   2026-10-23 — setupOwner uses setupOperator (a password and the password sign-in); POST
 *     /v1/admin/setup/token answers 410 from 4.0.0 (secaudit2026oct22).
 *   2026-10-18 —Phase 8: three sales and decisions fired at the same moment, each failing on the code
 *     before the holder and request records were written on their version (wish-rahapolkujen-kilpatilanteet).
 *   2026-10-16 — The node(s) this suite starts follow the run's backend (test/helpers/own-node-db.ts); they were SQLite on both runs (QA audit P1-02).
 *   2026-10-16 — Phase 7: the refused-sale assertion matched only the word "refunded", which the old
 *     fixed text "Payment refunded" carried whatever the rail did; it now asserts the sentence for a
 *     confirmed refund and that no undelivered record is written. New case: the instrument
 *     "refund-fails" makes the test rail's refund fail, and the buyer is told the money was NOT
 *     returned, the seller reads the record and is notified (QA audit F5-01, F7e-01, S8-05).
 *   v1.1.0 — 2026-10-02 — Phase 5: S reviews before it sells, a withdrawn version on B, a new version
 *     that waits for review, discovery, the peer cap and the cleanup.
 *   v1.0.0 — 2026-10-02 — Initial (package sale design, phase 3).
 */
import { randomBytes } from 'node:crypto';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { generateKeyPair, sign } from '../src/auth/keypair.js';
import type { AimeatConfig } from '../src/config.js';
import type { Server } from 'node:http';
import type { Storage } from '../src/storage/interface.js';
import type { PeerInfo } from '../src/services/federation.js';
import { runAutoRenewals } from '../src/services/packages/sale/package-renewals.js';
import { endPlaceSaleByCharge } from '../src/services/packages/sale/package-place-refund.js';
import { runAsNode } from '../src/utils/gaii.js';
import { assert, expectRefusal, finish, test } from './helpers/harness.js';
import { cleanupPackagePeers } from '../src/services/packages/peer/package-peer-limits.js';
import { ownerSignIn, setupOperator } from './helpers/owner-login.js';
import { ownNodeDb } from './helpers/own-node-db.js';
import { callTool, makeAgent, openSession } from './helpers/mcp-session.js';
import { sameJson } from './helpers/same-json.js';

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

async function bootNode(port: number, nodeId: string, repository: boolean, extra: Partial<AimeatConfig> = {}): Promise<NodeState> {
    const adminPw = randomBytes(16).toString('base64url');
    process.env.AIMEAT_PORT = String(port);
    process.env.AIMEAT_DEV_MODE = 'true';
    process.env.AIMEAT_TEST_MODE = 'true';
    process.env.AIMEAT_ADMIN_PASSWORD = adminPw;
    process.env.AIMEAT_NODE_ID = nodeId;
    process.env.AIMEAT_BASE_URL = `http://127.0.0.1:${port}`;
    const { config } = loadConfig({});
    Object.assign(config, {
        port, nodeId, baseUrl: `http://127.0.0.1:${port}`, devMode: true, testMode: true, adminPassword: adminPw,
        ...(await ownNodeDb(String(port), { memory: true })).config, packagesEnabled: true, packageFederationEnabled: true, packageCreateRole: 'owner',
        packageRepository: repository, testMoneyHandler: true,
    }, extra);
    const { app, storage } = await createServer(config);
    const server = await new Promise<Server>((resolve) => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
    return { server, config, storage, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, json: makeJson(`http://127.0.0.1:${port}`) };
}

/** An account through the admin setup door, and a token for it. The first one on a node is its operator. */
async function setupOwner(node: NodeState, ownerName: string): Promise<string> {
    return (await setupOperator(node.baseUrl, node.adminPw, ownerName)).token;
}

/** A person who signs up on the node: an owner, never an operator (the admin setup route makes operators). */
async function signUp(node: NodeState, name: string): Promise<string> {
    const body = JSON.stringify({ username: name, display_name: name, password: 'PackageSale1234' });
    let reg = await node.json('/v1/ghii', { method: 'POST', body });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await node.json('/v1/ghii', { method: 'POST', body }); }
    assert(reg.status === 201, `sign up ${name}: ${reg.status} ${JSON.stringify(reg.body?.error)}`);
    const tok = await ownerSignIn(node.baseUrl, name, 'PackageSale1234');
    assert(tok.body.ok === true, `token ${name}: ${JSON.stringify(tok.body.error)}`);
    return tok.body.data.token as string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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

const ts = Date.now() % 1000000;
const EUR = (n: number) => ({ amount: n * 1_000_000, currency: 'EUR' });
const DAY = 86_400_000;
const APP_HTML = '<!DOCTYPE html><html><head><title>Kit</title></head><body><h1>Kit</h1></body></html>';

let R: NodeState, S: NodeState, B: NodeState;
let vendorToken = '', strangerToken = '', opsToken = '', buyerToken = '', bOpsToken = '';
let kit = '', desk = '';
/** The claim code phase 8's concurrent approval mints for a desk request that names no node. */
let approvedClaimCode = '';
const vendor = `vendor${ts}`;
const ops = `ops${ts}`;
const buyer = `buyer${ts}`;
// Nodes the repository has never seen and that do not answer: a grant to one stands with peer_pending.
const fakeNode = async (tag: string) => ({ node_id: `aimeat-test-001-${tag}${ts}`, url: 'http://127.0.0.1:28498', public_key: (await generateKeyPair()).publicKey });
let n1: { node_id: string; url: string; public_key: string };
let n2: { node_id: string; url: string; public_key: string };

const peersOf = async (node: NodeState): Promise<Map<string, PeerInfo>> =>
    new Map((await node.storage.listFederationPeers()).map(p => [p.nodeId, p as unknown as PeerInfo]));

/** Open a checkout for one package line on S and complete it with test money. */
async function buy(line: { app: string; offer_id?: string; input?: Record<string, unknown> }, instrument = 'card-ok', currency = 'EUR', token = buyerToken) {
    const create = await S.json('/v1/commerce/checkout-sessions', {
        method: 'POST', headers: auth(token),
        body: JSON.stringify({ currency, items: [{ kind: 'package', agent: R.nodeId, app: line.app, offer_id: line.offer_id ?? 'buy', input: line.input ?? {} }] }),
    });
    if (create.status !== 201) return { create, done: null as any };
    const done = await S.json(`/v1/commerce/checkout-sessions/${create.body.data.session.id}/complete`, {
        method: 'POST', headers: auth(token), body: JSON.stringify({ payment: { handler: 'test.money', instrument } }),
    });
    return { create, done };
}
const resultOf = (done: any) => done.body.data.session.fulfillment.results[0].result;
/** What S's test money books say in EUR for one buyer card (charged, refunded) or one payee (paid out). */
async function booksOnS(q: { instrument: string } | { seller: string }): Promise<{ charged: number; refunded: number; paid_out: number }> {
    const [name, value] = 'instrument' in q ? ['instrument', q.instrument] : ['seller', q.seller];
    const r = await S.json(`/v1/admin/test-money/ledger?${name}=${encodeURIComponent(value)}`, { headers: auth(opsToken) });
    assert(r.status === 200, `S's books: ${r.status} ${JSON.stringify(r.body.error ?? r.body).slice(0, 200)}`);
    const card = (r.body.data.instruments as any[]).find(x => x.instrument === value && x.currency === 'EUR');
    const payee = (r.body.data.sellers as any[]).find(x => x.seller === value && x.currency === 'EUR');
    return { charged: card?.charged ?? 0, refunded: card?.refunded ?? 0, paid_out: payee?.paid_out ?? 0 };
}
const grantsOn = async (group: string) =>
    (await R.json(`/v1/packages/${encodeURIComponent(group)}/entitlements`, { headers: auth(vendorToken) })).body.data.entitlements as any[];
const subscriptions = async () => (await S.json('/v1/package-sales/subscriptions', { headers: auth(buyerToken) })).body.data;
const notifsOf = async (type: string) =>
    ((await S.json('/v1/notifications?limit=200', { headers: auth(buyerToken) })).body.data.notifications as any[]).filter(n => n.type === type);

console.log('Setup');

await test('Boot R, B and S; R and S are each other\'s peers; R publishes two private packages', async () => {
    // 28741-28743: no other suite names them.
    R = await bootNode(28741, `aimeat-test-001-salerepo${ts}`, true);
    B = await bootNode(28743, `aimeat-test-001-salebuy${ts}`, false, { packageFederationEnabled: false });
    S = await bootNode(28742, `aimeat-test-001-saleshop${ts}`, false);
    vendorToken = await setupOwner(R, vendor);
    strangerToken = await signUp(R, `stranger${ts}`);
    opsToken = await setupOwner(S, ops);
    buyerToken = await signUp(S, buyer);
    bOpsToken = await setupOwner(B, `bops${ts}`);
    await peer(S, opsToken, R);
    await peer(R, vendorToken, S);
    const publish = async (name: string) => {
        const r = await R.json('/v1/packages', {
            method: 'POST', headers: auth(vendorToken),
            body: JSON.stringify({ name, description: 'For sale', category: 'utility', visibility: 'private',
                components: [{ id: 'app-kit', type: 'app', label: 'Kit', content: APP_HTML, dependencies: [] }] }),
        });
        assert(r.status === 201, `publish ${name}: ${r.status} ${JSON.stringify(r.body)}`);
        return r.body.data.packageGroupId as string;
    };
    kit = await publish(`kit${ts}`);
    desk = await publish(`desk${ts}`);
    n1 = await fakeNode('n1');
    n2 = await fakeNode('n2');
});

console.log('\nPhase 1 — The author\'s offer');

const KIT_TERMS = {
    grant: 'payment', price: EUR(20), updates: { included_days: 2, renewal: { ...EUR(5), period_days: 30 } },
    channel: 'stable', licence: { spdx: 'LicenseRef-Kit-1.0', terms_url: 'https://example.org/kit-licence' },
    tax: { prices_include_tax: true, category: 'saas' }, support: { email: 'help@example.org', security_email: 'security@example.org' },
};

await test('A paid offer without a security contact, or priced in morsels, is refused', async () => {
    const put = (terms: unknown) => R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms }) });
    const noSec = await put({ ...KIT_TERMS, support: { email: 'help@example.org' } });
    assert(noSec.status === 400 && /security_email/.test(noSec.body.error?.message), `no security contact: ${noSec.status} ${JSON.stringify(noSec.body)}`);
    const morsel = await put({ ...KIT_TERMS, price: { amount: 5, currency: 'morsel' } });
    assert(morsel.status === 400 && /money/.test(morsel.body.error?.message), `morsels: ${morsel.status} ${JSON.stringify(morsel.body)}`);
});

await test('The author sets the terms; another account on R cannot set or read them', async () => {
    const set = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms: KIT_TERMS }) });
    assert(set.status === 200 && set.body.data.terms.id === 't1' && set.body.data.state === 'on_sale', `set: ${set.status} ${JSON.stringify(set.body)}`);
    const other = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { method: 'PUT', headers: auth(strangerToken), body: JSON.stringify({ terms: KIT_TERMS }) });
    assert(other.status === 404 && other.body.error?.code === 'NOT_FOUND', `a stranger's set: ${other.status} ${JSON.stringify(other.body)}`);
    const own = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { headers: auth(vendorToken) });
    assert(own.status === 200 && own.body.data.terms.price.amount === 20_000_000, `the author's read: ${own.status} ${JSON.stringify(own.body)}`);
    // The private package's existence and author stay hidden: the answer of a package with no offer.
    const peek = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { headers: auth(strangerToken) });
    assert(peek.status === 404 && peek.body.error?.code === 'NO_OFFER', `a stranger's read: ${peek.status} ${JSON.stringify(peek.body)}`);
    const anon = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`);
    assert(anon.status === 401, `an anonymous read: ${anon.status}`);
    const deskOffer = await R.json(`/v1/packages/${encodeURIComponent(desk)}/offer`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms: { grant: 'approval', updates: { included_days: 365 } } }),
    });
    assert(deskOffer.status === 200 && deskOffer.body.data.terms.grant === 'approval' && deskOffer.body.data.terms.price === null, `desk: ${deskOffer.status} ${JSON.stringify(deskOffer.body)}`);
});

console.log('\nPhase 2 — The selling node prices it');

await test('Before R names S a seller, S cannot read the author\'s terms', async () => {
    const r = await S.json(`/v1/package-sales/author-offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(opsToken) });
    assert(r.status === 403 && r.body.error?.code === 'NOT_A_SELLER', `expected NOT_A_SELLER: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('R names S a seller; S\'s operator reads every terms version, signed', async () => {
    const s = await R.json(`/v1/package-sellers/${S.nodeId}`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'the shop' }) });
    assert(s.status === 200, `seller: ${s.status} ${JSON.stringify(s.body)}`);
    const r = await S.json(`/v1/package-sales/author-offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(opsToken) });
    assert(r.status === 200 && r.body.data.terms.id === 't1' && r.body.data.all_terms.length === 1 && r.body.data.author === vendor, `offer: ${r.status} ${JSON.stringify(r.body)}`);
});

await test('Only S\'s operator prices; the buyer sees S\'s price, the author\'s terms and who sells', async () => {
    const before = await S.json(`/v1/package-sales/offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(buyerToken) });
    assert(before.status === 404 && before.body.error?.code === 'NOT_FOR_SALE', `not priced yet: ${before.status} ${JSON.stringify(before.body)}`);
    const price = (token: string, body: Record<string, unknown>) =>
        S.json('/v1/package-sales/catalogue', { method: 'PUT', headers: auth(token), body: JSON.stringify({ repository: R.nodeId, ...body }) });
    const notOps = await price(buyerToken, { group_id: kit, price: EUR(25) });
    assert(notOps.status === 403, `the buyer cannot price: ${notOps.status}`);
    const set = await price(opsToken, { group_id: kit, price: EUR(25), renewal: { ...EUR(6), period_days: 30 }, title: 'Kit' });
    assert(set.status === 200 && set.body.data.entry.seller_of_record === ops && set.body.data.entry.price.amount === 25_000_000, `price: ${set.status} ${JSON.stringify(set.body)}`);
    const deskSet = await price(opsToken, { group_id: desk, price: null, title: 'Desk' });
    assert(deskSet.status === 200, `desk: ${deskSet.status} ${JSON.stringify(deskSet.body)}`);
    // Priced but not reviewed: nothing sells yet (phase 5, review on a selling node).
    const unreviewed = await S.json(`/v1/package-sales/offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(buyerToken) });
    assert(unreviewed.body.data.state === 'needs_review', `needs review: ${JSON.stringify(unreviewed.body.data)}`);
    const early = await buy({ app: kit });
    assert(early.create.status === 409 && early.create.body.error?.code === 'NEEDS_REVIEW', `no sale before review: ${early.create.status} ${JSON.stringify(early.create.body)}`);
    for (const g of [kit, desk]) {
        const rev = await S.json('/v1/package-sales/catalogue/review', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: g }) });
        assert(rev.status === 200 && rev.body.data.entry.reviewed?.capabilities_hash === rev.body.data.reviewed.hash && rev.body.data.reviewed.items.length > 0, `review ${g}: ${rev.status} ${JSON.stringify(rev.body)}`);
    }
    const buyerReview = await S.json('/v1/package-sales/catalogue/review', { method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit }) });
    assert(buyerReview.status === 403, `only the operator reviews: ${buyerReview.status}`);
    const view = await S.json(`/v1/package-sales/offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(buyerToken) });
    const v = view.body.data;
    assert(view.status === 200 && v.price.amount === 25_000_000 && v.renewal.amount === 6_000_000 && v.updates_included_days === 2
        && v.licence.spdx === 'LicenseRef-Kit-1.0' && v.support.security_email === 'security@example.org' && v.author === vendor
        && v.seller_of_record.account === ops && v.seller_of_record.node_id === S.nodeId && v.buy.currency === 'EUR', `view: ${JSON.stringify(v)}`);
});

await test('An agent of the buyer without commerce:buy reads nothing', async () => {
    const reader = await registerAgent(S, buyerToken, buyer, 'reader', ['memory:read']);
    const r = await S.json(`/v1/package-sales/offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(reader) });
    assert(r.status === 403, `expected 403, got ${r.status} ${JSON.stringify(r.body)}`);
    const subs = await S.json('/v1/package-sales/subscriptions', { headers: auth(reader) });
    assert(subs.status === 403, `subscriptions: expected 403, got ${subs.status}`);
});

console.log('\nPhase 3 — A claim code, redeemed once');

let claimCode = '';
await test('A checkout in another currency is refused; one without a node pays and gives a claim code', async () => {
    const usd = await buy({ app: kit }, 'card-ok', 'USD');
    assert(usd.create.status === 422 && usd.create.body.error?.code === 'CURRENCY_NOT_SUPPORTED', `USD: ${usd.create.status} ${JSON.stringify(usd.create.body)}`);
    const card = `card-claim-${ts}`;
    const sellerAccount = `${ops}@${S.nodeId}`;
    const [cardBefore, sellerBefore] = [await booksOnS({ instrument: card }), await booksOnS({ seller: sellerAccount })];
    const { create, done } = await buy({ app: kit }, card);
    assert(create.body.data.session.total === 25_000_000, `the price is S's: ${JSON.stringify(create.body.data.session)}`);
    assert(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.body)}`);
    const r = resultOf(done);
    claimCode = r.claim_code;
    assert(/^pkgc_/.test(claimCode) && r.seller_of_record.account === ops && r.supplier.author === vendor && r.supplier.terms_id === 't1'
        && r.supplier_cost.amount === 20_000_000 && r.paid.amount === 25_000_000, `result: ${JSON.stringify(r)}`);
    // The test money provider's books: the card is charged the total, and the seller is paid its net.
    const receipt = done.body.data.session.receipt;
    const [cardAfter, sellerAfter] = [await booksOnS({ instrument: card }), await booksOnS({ seller: sellerAccount })];
    assert(cardAfter.charged - cardBefore.charged === 25_000_000, `the card was charged ${cardAfter.charged - cardBefore.charged}, expected 25000000`);
    assert(receipt.earned > 0 && sellerAfter.paid_out - sellerBefore.paid_out === receipt.earned,
        `the seller was paid out ${sellerAfter.paid_out - sellerBefore.paid_out}, the receipt says it earned ${receipt.earned}`);
});

await test('B\'s operator redeems the code once; R grants B, sold by S, on the terms paid for', async () => {
    const rKey = (await R.json('/.well-known/aimeat')).body.data.public_key as string;
    const claim = (code: string, group = kit) => B.json('/v1/package-claims', {
        method: 'POST', headers: auth(bOpsToken), body: JSON.stringify({ repository: { node_id: R.nodeId, url: R.baseUrl, public_key: rKey }, group_id: group, code }),
    });
    const wrong = await claim('pkgc_notarealcode');
    assert(wrong.status === 404 && wrong.body.error?.code === 'CLAIM_NOT_FOUND', `a wrong code: ${wrong.status} ${JSON.stringify(wrong.body)}`);
    // Without a code of the package a node learns nothing of it, not even that it is there.
    const none = await claim('pkgc_notarealcode', `${kit}-none`);
    assert(none.status === wrong.status && sameJson(none.body.error, wrong.body.error),
        `a package that does not exist: ${none.status} ${JSON.stringify(none.body.error)}, one that does: ${JSON.stringify(wrong.body.error)}`);
    const ok = await claim(claimCode);
    assert(ok.status === 200 && ok.body.data.entitlement.soldBy === S.nodeId && ok.body.data.entitlement.terms?.offerTermsId === 't1', `redeem: ${ok.status} ${JSON.stringify(ok.body)}`);
    const again = await claim(claimCode);
    assert(again.status === 404 && again.body.error?.code === 'CLAIM_NOT_FOUND', `a second redemption: ${again.status} ${JSON.stringify(again.body)}`);
    const e = (await grantsOn(kit)).find(x => x.nodeId === B.nodeId);
    assert(!!e && Date.parse(e.updatesUntil) > Date.now() + DAY && Date.parse(e.updatesUntil) <= Date.now() + 2 * DAY, `B's grant: ${JSON.stringify(e)}`);
});

await test('B pulls the package with package exchange switched off, because its operator claimed it there', async () => {
    const pull = await B.json('/v1/federation/packages/pull', {
        method: 'POST', headers: auth(bOpsToken), body: JSON.stringify({ group_id: kit, node_id: R.nodeId }),
    });
    assert(pull.status === 201 && pull.body.data.applied === true, `pull: ${pull.status} ${JSON.stringify(pull.body)}`);
});

console.log('\nPhase 4 — A purchase for a named node');

await test('The buyer buys for n1 with automatic renewal; R grants n1 with the terms; the card is kept, never shown', async () => {
    const { done } = await buy({ app: kit, input: { node: n1, auto_renew: true } });
    assert(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.body)}`);
    const r = resultOf(done);
    assert(r.entitlement.nodeId === n1.node_id && r.peer_pending === true && r.auto_renew === true, `result: ${JSON.stringify(r)}`);
    const e = (await grantsOn(kit)).find(x => x.nodeId === n1.node_id);
    assert(e?.soldBy === S.nodeId && e?.terms?.offerTermsId === 't1' && e?.terms?.price?.amount === 20_000_000, `n1 on R: ${JSON.stringify(e)}`);
    const sub = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id);
    assert(sub?.auto_renew === true && sub?.renewal.amount === 6_000_000 && sub?.payment?.handler === 'test.money'
        && sub?.payment?.payment_method === undefined && sub?.payment?.customer === undefined, `subscription: ${JSON.stringify(sub)}`);
});

// Secaudit 2026-10, PKG-2: R cannot tell S's buyers apart, so a second buyer naming n1 used to reach
// R as S's own sale, and R wrote its date, channel and terms over the first buyer's grant.
await test('Another buyer on S cannot buy for n1, which the first buyer holds; the payment is refunded and R\'s grant stays', async () => {
    const otherToken = await signUp(S, `buyer2${ts}`);
    const before = (await grantsOn(kit)).find(x => x.nodeId === n1.node_id);
    const { done } = await buy({ app: kit, input: { node: n1 } }, 'card-ok', 'EUR', otherToken);
    assert(done.status === 502 && done.body.error?.code === 'FULFILLMENT_FAILED' && /another buyer/.test(done.body.error.message) && /refunded/i.test(done.body.error.message),
        `refused: ${done.status} ${JSON.stringify(done.body)}`);
    const after = (await grantsOn(kit)).find(x => x.nodeId === n1.node_id);
    assert(sameJson(after, before), `n1's grant is unchanged: ${JSON.stringify(after)}`);
});

console.log('\nPhase 5 — Price changes and a renewal by hand');

let n1Until = '';
await test('S raises its renewal price and the author sets new terms; the renewal n1 accepted costs what it did', async () => {
    const raise = await S.json('/v1/package-sales/catalogue', {
        method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, renewal: { ...EUR(9), period_days: 30 } }),
    });
    assert(raise.status === 200 && raise.body.data.entry.renewal.amount === 9_000_000 && raise.body.data.entry.price.amount === 25_000_000, `raise: ${JSON.stringify(raise.body)}`);
    const t2 = await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, {
        method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms: { ...KIT_TERMS, price: EUR(30) } }),
    });
    assert(t2.status === 200 && t2.body.data.terms.id === 't2' && t2.body.data.earlier_terms[0] === 't1', `t2: ${JSON.stringify(t2.body)}`);
    const before = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id).updates_until as string;
    const { create, done } = await buy({ app: kit, offer_id: `renew:${n1.node_id}` });
    assert(create.body.data.session.total === 6_000_000, `the accepted renewal price: ${JSON.stringify(create.body.data.session)}`);
    assert(done.status === 200 && resultOf(done).renewed === true && resultOf(done).supplier_cost.amount === 5_000_000, `renew: ${done.status} ${JSON.stringify(done.body)}`);
    n1Until = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id).updates_until;
    assert(Date.parse(n1Until) - Date.parse(before) === 30 * DAY, `moved by the period: ${before} → ${n1Until}`);
    const e = (await grantsOn(kit)).find(x => x.nodeId === n1.node_id);
    assert(e?.updatesUntil === n1Until && e?.terms?.offerTermsId === 't1', `R keeps the accepted terms: ${JSON.stringify(e)}`);
});

await test('A renewal of a node the buyer did not buy for is refused before payment', async () => {
    const { create } = await buy({ app: kit, offer_id: 'renew:aimeat-test-001-nobody' });
    assert(create.status === 404 && create.body.error?.code === 'NO_RENEWAL', `expected NO_RENEWAL: ${create.status} ${JSON.stringify(create.body)}`);
});

console.log('\nPhase 6 — Automatic renewal');

await test('Three days before the end, the kept card is charged once and the date moves; nothing is due twice', async () => {
    const peers = await peersOf(S);
    const at = Date.parse(n1Until) - DAY;
    const first = await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at));
    const mine = first.find(o => o.node_id === n1.node_id);
    assert(mine?.result === 'renewed', `renewal: ${JSON.stringify(first)}`);
    const after = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id).updates_until as string;
    assert(Date.parse(after) - Date.parse(n1Until) === 30 * DAY, `moved: ${n1Until} → ${after}`);
    const again = await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at));
    assert(!again.some(o => o.node_id === n1.node_id && o.result === 'renewed'), `not twice: ${JSON.stringify(again)}`);
    assert((await notifsOf('package_renewed')).length === 1, 'the buyer is told once');
    const e = (await grantsOn(kit)).find(x => x.nodeId === n1.node_id);
    assert(e?.updatesUntil === after, `R moved too: ${JSON.stringify(e)}`);
});

await test('The buyer turns automatic renewal off and on again; on needs a kept card', async () => {
    const set = (node_id: string, auto_renew: boolean) => S.json('/v1/package-sales/subscriptions/auto-renew', {
        method: 'PUT', headers: auth(buyerToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, node_id, auto_renew }),
    });
    const off = await set(n1.node_id, false);
    assert(off.status === 200 && off.body.data.auto_renew === false, `off: ${off.status} ${JSON.stringify(off.body)}`);
    const on = await set(n1.node_id, true);
    assert(on.status === 200 && on.body.data.auto_renew === true, `on: ${on.status} ${JSON.stringify(on.body)}`);
    const none = await set('aimeat-test-001-nobody', true);
    assert(none.status === 404, `no such subscription: ${none.status}`);
});

await test('A declined card fails the renewal, and the buyer is told once per period', async () => {
    const { done } = await buy({ app: kit, input: { node: n2, auto_renew: true } }, 'decline');
    assert(done.status === 200 && resultOf(done).auto_renew === true, `buy for n2: ${done.status} ${JSON.stringify(done.body)}`);
    const until = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n2.node_id).updates_until as string;
    const peers = await peersOf(S);
    const at = Date.parse(until) - DAY;
    const first = await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at));
    assert(first.find(o => o.node_id === n2.node_id)?.result === 'failed', `declined: ${JSON.stringify(first)}`);
    await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at + 3_600_000));
    assert((await notifsOf('package_renewal_failed')).length === 1, 'told once');
    const sub = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n2.node_id);
    assert(sub.updates_until === until && /CARD_DECLINED|declined/.test(sub.last_failure?.reason ?? ''), `unchanged, failure kept: ${JSON.stringify(sub)}`);
});

// Secaudit 2026-10 follow-up, A6: a renewal charged on the kept card went through no purchase limit, so
// an agent that turned automatic renewal on committed its owner to charges past the daily limit the
// owner set for it. On the old code the first renewal below was charged with no limit set.
await test('An agent that turns automatic renewal on renews only within its own daily purchase limit', async () => {
    const name = `renewer${ts}`;
    const agentToken = await registerAgent(S, buyerToken, buyer, name, ['commerce:buy']);
    const on = await S.json('/v1/package-sales/subscriptions/auto-renew', {
        method: 'PUT', headers: auth(agentToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, node_id: n1.node_id, auto_renew: true }),
    });
    assert(on.status === 200 && on.body.data.auto_renew === true, `the agent turns it on: ${on.status} ${JSON.stringify(on.body)}`);
    const until = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id).updates_until as string;
    const peers = await peersOf(S);
    const at = Date.parse(until) - DAY;
    const refused = (await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at))).find(o => o.node_id === n1.node_id);
    assert(refused?.result === 'failed' && /PURCHASE_LIMIT_NOT_SET/.test(refused.detail ?? ''), `no limit, no charge: ${JSON.stringify(refused)}`);
    const unchanged = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id);
    assert(unchanged.updates_until === until, `the date stays: ${JSON.stringify(unchanged)}`);

    const limit = await S.json(`/v1/agents/${name}/purchase-limit`, { method: 'PUT', headers: auth(buyerToken), body: JSON.stringify({ currency: 'EUR', per_day: 10 }) });
    assert(limit.status === 200, `the owner sets 10 EUR a day: ${limit.status} ${JSON.stringify(limit.body)}`);
    const renewed = (await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at + 3_600_000))).find(o => o.node_id === n1.node_id);
    assert(renewed?.result === 'renewed', `within the limit it renews: ${JSON.stringify(renewed)}`);
    const card = await S.json(`/v1/agents/${name}/purchase-limit`, { headers: auth(buyerToken) });
    assert(card.body.data.limits.find((l: any) => l.currency === 'EUR')?.spent_today === 6, `6 EUR counted today: ${JSON.stringify(card.body.data)}`);

    // The owner turning it on in person takes the agent's mark away: the renewal is then the owner's own.
    const mine = await S.json('/v1/package-sales/subscriptions/auto-renew', {
        method: 'PUT', headers: auth(buyerToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, node_id: n1.node_id, auto_renew: true }),
    });
    assert(mine.status === 200, `the owner turns it on: ${mine.status}`);
    const sub = (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id);
    assert(sub.auto_renew_by === undefined, `the owner's own renewal names no agent: ${JSON.stringify(sub)}`);
});

await test('While the repository has packages turned off the kept card is not charged; turned on again, the renewal is made', async () => {
    const mine = async () => (await subscriptions()).subscriptions.find((x: any) => x.node_id === n1.node_id);
    const until = (await mine()).updates_until as string;
    const peers = await peersOf(S);
    const renewAt = async (at: number) => (await runAsNode(S.nodeId, () => runAutoRenewals({ storage: S.storage, config: S.config, peers }, at))).find(o => o.node_id === n1.node_id);
    const at = Date.parse(until) - 2 * DAY;
    const card = () => booksOnS({ instrument: 'card-ok' });
    const before = await card();
    R.config.packagesEnabled = false;
    try {
        const off = await renewAt(at);
        assert(off?.result === 'failed' && /FEATURE_DISABLED/.test(off.detail ?? ''), `the repository does not sell: ${JSON.stringify(off)}`);
    } finally { R.config.packagesEnabled = true; }
    const books = await card();
    assert(books.charged === before.charged && books.refunded === before.refunded, `nothing charged, nothing refunded: ${JSON.stringify([before, books])}`);
    assert((await mine()).updates_until === until && (await mine()).auto_renew === true, 'the date and automatic renewal stay');
    const on = await renewAt(at + DAY);
    assert(on?.result === 'renewed' && (await card()).charged > before.charged, `sold again: ${JSON.stringify([on, await card()])}`);
});

console.log('\nPhase 7 — A refusal on the repository refunds');

await test('A sale the repository refuses (a known node under another key) answers FULFILLMENT_FAILED and grants nothing', async () => {
    const before = (await grantsOn(kit)).find(x => x.nodeId === B.nodeId);
    const wrongKey = { node_id: B.nodeId, url: B.baseUrl, public_key: (await generateKeyPair()).publicKey };
    const card = `card-refunded-${ts}`;
    const booksBefore = await booksOnS({ instrument: card });
    const { create, done } = await buy({ app: kit, input: { node: wrongKey } }, card);
    // The refund the test rail confirmed is the only case that may say "refunded" (QA audit F5-01).
    assert(done.status === 502 && done.body.error?.code === 'FULFILLMENT_FAILED' && /The payment was refunded\./.test(done.body.error?.message), `refused: ${done.status} ${JSON.stringify(done.body)}`);
    // The provider's books: the card was charged the total and the whole of it returned.
    const total = create.body.data.session.total as number;
    const booksAfter = await booksOnS({ instrument: card });
    assert(total > 0 && booksAfter.charged - booksBefore.charged === total && booksAfter.refunded - booksBefore.refunded === total,
        `the card's books: charged ${booksAfter.charged - booksBefore.charged}, refunded ${booksAfter.refunded - booksBefore.refunded}, expected ${total} each`);
    const after = (await grantsOn(kit)).find(x => x.nodeId === B.nodeId);
    assert(sameJson(after, before), `B's grant is unchanged: ${JSON.stringify(after)}`);
    const rec = await S.json(`/v1/memory/${encodeURIComponent(`commerce.undelivered.${create.body.data.session.id}`)}`, { headers: auth(opsToken) });
    assert(rec.status === 404, `a refunded payment leaves no undelivered record: ${rec.status} ${JSON.stringify(rec.body)}`);
});

// QA audit F5-01, F7e-01, S8-05: the checkout said "Payment refunded" whatever the rail did. A refund
// the rail refuses must say the money was NOT returned and leave a record the seller can read.
await test('A refused sale whose refund fails says the payment was not returned, and the seller and the operator get the record', async () => {
    const wrongKey = { node_id: B.nodeId, url: B.baseUrl, public_key: (await generateKeyPair()).publicKey };
    const booksBefore = await booksOnS({ instrument: 'refund-fails' });
    const { create, done } = await buy({ app: kit, input: { node: wrongKey } }, 'refund-fails');
    const id = create.body.data.session.id as string;
    const msg = String(done.body.error?.message ?? '');
    assert(done.status === 502 && done.body.error?.code === 'FULFILLMENT_FAILED', `refused: ${done.status} ${JSON.stringify(done.body)}`);
    // The provider's books: charged, and nothing returned, because the card refused the refund.
    const booksAfter = await booksOnS({ instrument: 'refund-fails' });
    assert(booksAfter.charged - booksBefore.charged === create.body.data.session.total && booksAfter.refunded === booksBefore.refunded,
        `the card's books: charged ${booksAfter.charged - booksBefore.charged}, refunded ${booksAfter.refunded - booksBefore.refunded}`);
    assert(!/was refunded/i.test(msg) && /NOT returned/.test(msg) && msg.includes(id) && /Contact the seller/.test(msg), `the message says the money was not returned: ${msg}`);
    const rec = await S.json(`/v1/memory/${encodeURIComponent(`commerce.undelivered.${id}`)}`, { headers: auth(opsToken) });
    const v = rec.body.data?.value ?? rec.body.data?.memory?.value;
    assert(rec.status === 200 && v?.type === 'aimeat:UndeliveredPayment' && v.sessionId === id && v.rail === 'test.money'
        && v.refund?.outcome === 'failed' && v.amount === create.body.data.session.total && v.amount > 0 && v.currency === 'EUR' && v.buyer === `${buyer}@${S.nodeId}`
        && v.seller === `${ops}@${S.nodeId}` && /^testmoney_refundfails_/.test(v.trackingCode) && v.status === 'open',
        `the seller reads the record: ${rec.status} ${JSON.stringify(rec.body)}`);
    const notes = ((await S.json('/v1/notifications?limit=200', { headers: auth(opsToken) })).body.data.notifications as any[])
        .filter(n => n.type === 'payment_not_delivered');
    assert(notes.some(n => String(n.body ?? '').includes(id)), `the seller is notified: ${JSON.stringify(notes)}`);
    // S's operator (here also the seller of record) gets the node's own message naming the checkout.
    const inbox = await S.json('/v1/messages/inbox?per_page=100', { headers: auth(opsToken) });
    assert(JSON.stringify(inbox.body.data?.messages ?? []).includes(id), `the operator is told: ${inbox.status} ${JSON.stringify(inbox.body).slice(0, 400)}`);
    const back = await S.json(`/v1/commerce/checkout-sessions/${id}`, { headers: auth(buyerToken) });
    assert(back.body.data?.session?.status === 'open', `the session stays open: ${JSON.stringify(back.body.data?.session?.status)}`);
});

// secaudit2026oct22: a payment refunded after a failed fulfilment is not accepted again for the same
// checkout. Stripe answers the same PaymentIntent when a hosted card page is read back again, and an
// idempotent replay of the same charge; the "replay" test instrument answers the same way.
await test('A payment refunded after a failed sale is not taken again on a retry; paying again completes', async () => {
    const wrongKey = { node_id: B.nodeId, url: B.baseUrl, public_key: (await generateKeyPair()).publicKey };
    const { create, done } = await buy({ app: kit, input: { node: wrongKey } }, 'replay');
    const id = create.body.data.session.id as string;
    assert(done.status === 502 && /The payment was refunded\./.test(done.body.error?.message ?? ''), `refused and refunded: ${done.status} ${JSON.stringify(done.body)}`);
    const fixed = await S.json(`/v1/commerce/checkout-sessions/${id}`, {
        method: 'PATCH', headers: auth(buyerToken),
        body: JSON.stringify({ items: [{ kind: 'package', agent: R.nodeId, app: kit, offer_id: 'buy', input: { node: await fakeNode('rr') } }] }),
    });
    assert(fixed.status === 200, `the buyer corrects the line: ${fixed.status} ${JSON.stringify(fixed.body)}`);
    const complete = (instrument: string) => S.json(`/v1/commerce/checkout-sessions/${id}/complete`, {
        method: 'POST', headers: auth(buyerToken), body: JSON.stringify({ payment: { handler: 'test.money', instrument } }),
    });
    const again = await complete('replay');
    assert(again.status === 402 && again.body.error?.code === 'PAYMENT_REFUNDED', `the refunded payment was taken again: ${again.status} ${JSON.stringify(again.body)}`);
    const open = await S.json(`/v1/commerce/checkout-sessions/${id}`, { headers: auth(buyerToken) });
    assert(open.body.data?.session?.status === 'open', `the session stays open to pay again: ${JSON.stringify(open.body.data?.session?.status)}`);
    const paid = await complete('card-ok');
    assert(paid.status === 200 && paid.body.data?.session?.status === 'completed', `paying again completes: ${paid.status} ${JSON.stringify(paid.body)}`);
});

console.log('\nPhase 8 — An offer granted on approval');

await test('A request waits; refused, the buyer is told and nothing is granted; approved, R grants it', async () => {
    const n3 = await fakeNode('n3');
    const first = await buy({ app: desk, input: { node: n3 } });
    assert(first.create.body.data.session.total === 0, `no money: ${JSON.stringify(first.create.body.data.session)}`);
    const r1 = resultOf(first.done);
    assert(r1.status === 'awaiting_seller' && typeof r1.request_id === 'string', `waiting: ${JSON.stringify(r1)}`);
    const waiting = await S.json('/v1/package-sales/requests', { headers: auth(opsToken) });
    assert((waiting.body.data.requests as any[]).some(x => x.id === r1.request_id && x.state === 'waiting'), `listed: ${JSON.stringify(waiting.body)}`);
    const decide = (id: string, token: string, decision: string) => S.json(`/v1/package-sales/requests/${encodeURIComponent(id)}/decision`, {
        method: 'POST', headers: auth(token), body: JSON.stringify({ decision }),
    });
    assert((await decide(r1.request_id, buyerToken, 'approve')).status === 403, 'the buyer cannot decide');
    const refused = await decide(r1.request_id, opsToken, 'refuse');
    assert(refused.status === 200 && refused.body.data.request.state === 'refused', `refuse: ${JSON.stringify(refused.body)}`);
    assert(!(await grantsOn(desk)).some(x => x.nodeId === n3.node_id), 'nothing granted');
    const second = resultOf((await buy({ app: desk, input: { node: n3 } })).done);
    const approved = await decide(second.request_id, opsToken, 'approve');
    assert(approved.status === 200 && approved.body.data.request.state === 'approved', `approve: ${approved.status} ${JSON.stringify(approved.body)}`);
    const e = (await grantsOn(desk)).find(x => x.nodeId === n3.node_id);
    assert(e?.soldBy === S.nodeId && Date.parse(e.updatesUntil) > Date.now() + 364 * DAY, `granted: ${JSON.stringify(e)}`);
    const twice = await decide(second.request_id, opsToken, 'approve');
    assert(twice.status === 409 && twice.body.error?.code === 'ALREADY_DECIDED', `decided once: ${twice.status}`);
    assert((await notifsOf('package_sale_request_decided')).length === 2, 'the buyer is told each time');
});

// Quality round 2026-10-18 (wish-rahapolkujen-kilpatilanteet): the decision read the request, asked
// R for the grant, then wrote `approved`, so two approvals at the same moment each minted a claim code.
await test('Two approvals of one request at the same moment: one approves with one claim code, the other is 409 ALREADY_DECIDED', async () => {
    const asked = resultOf((await buy({ app: desk })).done);
    assert(asked.status === 'awaiting_seller', `waiting: ${JSON.stringify(asked)}`);
    const approve = () => S.json(`/v1/package-sales/requests/${encodeURIComponent(asked.request_id)}/decision`, {
        method: 'POST', headers: auth(opsToken), body: JSON.stringify({ decision: 'approve' }),
    });
    const results = await Promise.all([approve(), approve()]);
    const done = results.filter(r => r.status === 200);
    const refused = results.filter(r => r.status === 409 && r.body.error?.code === 'ALREADY_DECIDED');
    assert(done.length === 1 && refused.length === 1, `one approves, one is refused: ${JSON.stringify(results.map(r => [r.status, r.body.error?.code, r.body.data?.request?.outcome?.claim_code]))}`);
    assert(typeof done[0]!.body.data.request.outcome?.claim_code === 'string', `a claim code: ${JSON.stringify(done[0]!.body.data.request)}`);
    approvedClaimCode = done[0]!.body.data.request.outcome.claim_code as string;
});

// Rule 2b (stub scan round 2 B16): aimeat_package_claim was driven only to a single node's refusal
// (e2e-mcp-package-tools). Here B's operator's agent redeems the claim code the approval above minted.
await test('B\'s operator\'s agent redeems the approval\'s claim code over aimeat_package_claim; R grants B the package; the same code again is refused', async () => {
    assert(approvedClaimCode.startsWith('pkgc_'), `the approval minted a claim code: ${approvedClaimCode}`);
    assert(!(await grantsOn(desk)).some(x => x.nodeId === B.nodeId), 'B holds nothing of desk before the claim');
    const agent = await makeAgent(B.baseUrl, { name: `bops${ts}`, token: bOpsToken }, ['operator:admin']);
    const s = await openSession(B.baseUrl, agent.token, 'package-sale-claim');
    const claimed = await callTool(s, 'aimeat_package_claim', { repository: R.nodeId, group_id: desk, code: approvedClaimCode });
    assert(!claimed.isError && claimed.data.entitlement?.soldBy === S.nodeId, `the agent's claim: ${claimed.text.slice(0, 300)}`);
    const e = (await grantsOn(desk)).find(x => x.nodeId === B.nodeId);
    assert(!!e && e.soldBy === S.nodeId, `R reads the grant to B: ${JSON.stringify(e)}`);
    const again = await callTool(s, 'aimeat_package_claim', { repository: R.nodeId, group_id: desk, code: approvedClaimCode });
    assert(again.isError && again.text.startsWith('CLAIM_NOT_FOUND'), `a second redemption: ${again.text.slice(0, 300)}`);
    const plain = await makeAgent(B.baseUrl, { name: `bops${ts}`, token: bOpsToken }, ['packages:write']);
    const ps = await openSession(B.baseUrl, plain.token, 'package-sale-claim-plain');
    const refused = await callTool(ps, 'aimeat_package_claim', { repository: R.nodeId, group_id: kit, code: 'pkgc_notarealcode' });
    assert(refused.isError, `an agent without operator:admin claims nothing: ${refused.text.slice(0, 200)}`);
    // S takes the desk grant back, so phase 10 reads B holding only what it held before this test.
    const del = await S.json(`/v1/package-sales/entitlements?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(desk)}&node_id=${encodeURIComponent(B.nodeId)}`, {
        method: 'DELETE', headers: auth(opsToken),
    });
    assert(del.status === 200 && !(await grantsOn(desk)).some(x => x.nodeId === B.nodeId), `revoke B's desk grant: ${del.status} ${JSON.stringify(del.body)}`);
});

// The holder was read before the grant and written after it, so two buyers naming one node at the
// same moment both passed the check and both reached R (secaudit 2026-10, PKG-2, at the same moment).
await test('Two buyers buy for one node at the same moment: one holds it, the other is refused and refunded', async () => {
    const one = await fakeNode('race1');
    const otherToken = await signUp(S, `buyer3${ts}`);
    const results = await Promise.all([
        buy({ app: kit, input: { node: one } }),
        buy({ app: kit, input: { node: one } }, 'card-ok', 'EUR', otherToken),
    ]);
    const done = results.filter(r => r.done?.status === 200);
    const refused = results.filter(r => r.done && r.done.status !== 200 && /another buyer/.test(r.done.body.error?.message ?? '') && /refunded/i.test(r.done.body.error?.message ?? ''));
    assert(done.length === 1 && refused.length === 1, `one sale, one refusal: ${JSON.stringify(results.map(r => [r.done?.status, r.done?.body.error?.message?.slice(0, 60)]))}`);
});

// The holders record was written as a stale copy plus one node, so two sales for two nodes at the
// same moment could leave one of them out, and that node could then be sold to another buyer.
await test('One buyer buys for two nodes at the same moment: both are theirs in the holders record', async () => {
    const [two, three] = [await fakeNode('race2'), await fakeNode('race3')];
    const results = await Promise.all([buy({ app: kit, input: { node: two } }), buy({ app: kit, input: { node: three } })]);
    assert(results.every(r => r.done?.status === 200), `both sold: ${JSON.stringify(results.map(r => [r.done?.status, r.done?.body.error]))}`);
    const nodes = ((await S.storage.getMemory('package-sales', 'holders'))?.value as { nodes?: Record<string, string> } | undefined)?.nodes ?? {};
    for (const n of [two, three]) {
        assert(nodes[`${R.nodeId}|${kit}|${n.node_id}`] === buyer, `${n.node_id} is held by the buyer: ${JSON.stringify(nodes)}`);
    }
});

console.log('\nPhase 8b — A withdrawn version reaches the customer node');

const bLocalKit = () => `${kit.split('::')[0]}::bops${ts}`;
await test('B installs the version it pulled; R withdraws it; B\'s check tells B\'s owner once, with the reason', async () => {
    const inst = await B.json(`/v1/packages/${encodeURIComponent(bLocalKit())}/install`, { method: 'POST', headers: auth(bOpsToken), body: JSON.stringify({ label: 'Kit here' }) });
    assert(inst.status === 201, `install on B: ${inst.status} ${JSON.stringify(inst.body)}`);
    const versions = (await R.json(`/v1/packages/${encodeURIComponent(kit)}/versions`, { headers: auth(vendorToken) })).body.data.versions as any[];
    const v1 = versions[0].version as string;
    const w = await R.json(`/v1/packages/${encodeURIComponent(kit)}/versions/${encodeURIComponent(v1)}/withdraw`, {
        method: 'POST', headers: auth(vendorToken), body: JSON.stringify({ reason: 'The first kit leaks its settings. A fixed version follows.' }),
    });
    assert(w.status === 200, `withdraw on R: ${w.status} ${JSON.stringify(w.body)}`);
    for (let i = 0; i < 2; i++) {
        const check = await B.json('/v1/instances/check-updates', { method: 'POST', headers: auth(bOpsToken), body: '{}' });
        assert(check.status === 200, `check on B: ${check.status} ${JSON.stringify(check.body)}`);
    }
    const notes = ((await B.json('/v1/notifications?limit=100', { headers: auth(bOpsToken) })).body.data.notifications as any[]).filter(n => n.type === 'package_version_withdrawn');
    assert(notes.length === 1 && String(notes[0].body).includes('leaks its settings'), `told once on B: ${JSON.stringify(notes)}`);
});

console.log('\nPhase 8c — A new version that can do more waits for the seller\'s review');

await test('R publishes a version with a part more; new sales wait for S\'s review, renewals go on', async () => {
    const v2 = await R.json(`/v1/packages/${encodeURIComponent(kit)}/versions`, {
        method: 'POST', headers: auth(vendorToken),
        body: JSON.stringify({ status: 'published', changelog: 'Fixed, and seeds a record', components: [
            { id: 'app-kit', type: 'app', label: 'Kit', content: APP_HTML.replace('Kit</h1>', 'Kit 2</h1>'), dependencies: [] },
            { id: 'seed', type: 'memory', label: 'Seed', content: JSON.stringify({ entries: [{ key: `kit.seed.${ts}`, value: { n: 1 } }] }), dependencies: [] },
        ] }),
    });
    assert(v2.status === 201, `v2: ${v2.status} ${JSON.stringify(v2.body)}`);
    const view = await S.json(`/v1/package-sales/offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(buyerToken) });
    assert(view.body.data.state === 'needs_review', `needs review again: ${JSON.stringify(view.body.data.state)}`);
    const sale = await buy({ app: kit, input: { node: await fakeNode('n5') } });
    assert(sale.create.status === 409 && sale.create.body.error?.code === 'NEEDS_REVIEW', `no new sale: ${sale.create.status} ${JSON.stringify(sale.create.body)}`);
    const renew = await buy({ app: kit, offer_id: `renew:${n1.node_id}` });
    assert(renew.create.status === 201 && renew.done.status === 200, `the renewal goes on: ${renew.create.status} ${JSON.stringify(renew.done?.body ?? renew.create.body)}`);
    const rev = await S.json('/v1/package-sales/catalogue/review', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit }) });
    assert(rev.status === 200 && (rev.body.data.reviewed.items as string[]).some(i => i.includes('kit.seed')), `reviewed with the new part: ${JSON.stringify(rev.body.data.reviewed)}`);
    const after = await buy({ app: kit, input: { node: await fakeNode('n6') } });
    assert(after.create.status === 201 && after.done.status === 200, `sells again: ${after.create.status} ${JSON.stringify(after.done?.body ?? after.create.body)}`);
});

console.log('\nPhase 8d — Discovery and the peer cap');

await test('An agent searching S finds the package for sale, with its price and the tool that buys it', async () => {
    const r = await S.json(`/v1/discover?scope=public&q=Kit&per_page=50`);
    const e = (r.body.data.entries as any[]).find(x => x.type === 'offering' && x.segment === 'package' && x.id === `${R.nodeId}/${kit}`);
    assert(!!e && /25\.00 EUR/.test(e.description) && /aimeat_package_buy/.test(e.description), `found: ${JSON.stringify(r.body.data.entries)}`);
});

await test('At the packages-only peer cap R refuses a new node, writes nothing, and a node already known still gets its grant', async () => {
    const before = R.config.packagePeerCap;
    R.config.packagePeerCap = 1;
    try {
        const nNew = await fakeNode('capped');
        const refused = await buy({ app: kit, input: { node: nNew } });
        assert(refused.done?.status === 502 && /PACKAGE_PEER_CAP|as many nodes/.test(JSON.stringify(refused.done.body)), `refused and refunded: ${JSON.stringify(refused.done?.body ?? refused.create.body)}`);
        assert(!(await grantsOn(kit)).some(x => x.nodeId === nNew.node_id), 'no grant for the refused node');
        const known = await buy({ app: kit, input: { node: { node_id: B.nodeId, url: B.baseUrl, public_key: (await B.json('/.well-known/aimeat')).body.data.public_key } } });
        assert(known.done?.status === 200, `a known node is not refused: ${JSON.stringify(known.done?.body ?? known.create.body)}`);
        assert((await grantsOn(kit)).some(x => x.nodeId === B.nodeId), 'the known node\'s grant reads back on the entitlements');
    } finally {
        R.config.packagePeerCap = before;
    }
});

console.log('\nPhase 8e — A refunded sale with a claim code');

await test('The refund of one claim-code sale ends its code at R and no other; the request unsigned is refused', async () => {
    const rKey = (await R.json('/.well-known/aimeat')).body.data.public_key as string;
    const claim = (code: string) => B.json('/v1/package-claims', {
        method: 'POST', headers: auth(bOpsToken), body: JSON.stringify({ repository: { node_id: R.nodeId, url: R.baseUrl, public_key: rKey }, group_id: kit, code }),
    });
    const [gone, kept] = [await buy({ app: kit }, `card-gone-${ts}`), await buy({ app: kit }, `card-kept-${ts}`)];
    assert(gone.done?.status === 200 && kept.done?.status === 200, `two sales: ${gone.done?.status} ${kept.done?.status}`);
    const order = gone.create.body.data.session.id as string;
    const unsigned = await R.json(`/v1/federation/package-sales/${encodeURIComponent(kit)}/orders/${encodeURIComponent(order)}`, { method: 'DELETE' });
    assert(unsigned.status === 401, `unsigned: ${unsigned.status} ${JSON.stringify(unsigned.body)}`);
    const peers = await peersOf(S);
    const refund = () => runAsNode(S.nodeId, () => endPlaceSaleByCharge({ storage: S.storage, config: S.config, peers }, `${ops}@${S.nodeId}`, gone.done.body.data.session.receipt.trackingCode));
    assert(!!(await refund())?.includes(kit), 'the refund names the package it ended');
    const refused = await claim(resultOf(gone.done).claim_code);
    assert(refused.status === 404 && refused.body.error?.code === 'CLAIM_NOT_FOUND', `the refunded sale's code: ${refused.status} ${JSON.stringify(refused.body)}`);
    const works = await claim(resultOf(kept.done).claim_code);
    assert(works.status === 200 && (await grantsOn(kit)).some(x => x.nodeId === B.nodeId), `the other sale's code: ${works.status} ${JSON.stringify(works.body)}`);
});

console.log('\nPhase 9 — A paused offer');

await test('Paused on S, no new sale opens, and a renewal still does', async () => {
    const pause = await S.json('/v1/package-sales/catalogue', {
        method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, state: 'paused' }),
    });
    assert(pause.status === 200 && pause.body.data.entry.state === 'paused', `pause: ${JSON.stringify(pause.body)}`);
    const sale = await buy({ app: kit, input: { node: await fakeNode('n4') } });
    assert(sale.create.status === 404 && sale.create.body.error?.code === 'NOT_FOR_SALE', `no new sale: ${sale.create.status} ${JSON.stringify(sale.create.body)}`);
    const renew = await buy({ app: kit, offer_id: `renew:${n1.node_id}` });
    assert(renew.create.status === 201 && renew.done.status === 200, `renewal: ${renew.create.status} ${renew.done?.status} ${JSON.stringify(renew.done?.body ?? renew.create.body)}`);
});

console.log('\nPhase 10 — An unused packages-only peer is removed');

await test('When B holds no grant any more, R\'s daily cleanup removes it after 30 days, and keeps S, its seller', async () => {
    const del = await S.json(`/v1/package-sales/entitlements?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}&node_id=${encodeURIComponent(B.nodeId)}`, {
        method: 'DELETE', headers: auth(opsToken),
    });
    assert(del.status === 200, `revoke B: ${del.status} ${JSON.stringify(del.body)}`);
    const peers = await peersOf(R);
    const soon = await cleanupPackagePeers({ storage: R.storage, config: R.config, peers }, Date.now() + 86_400_000);
    assert(!soon.includes(B.nodeId), `not before 30 days: ${JSON.stringify(soon)}`);
    const later = await cleanupPackagePeers({ storage: R.storage, config: R.config, peers: await peersOf(R) }, Date.now() + 31 * 86_400_000);
    assert(later.includes(B.nodeId) && !later.includes(S.nodeId), `B removed, S kept: ${JSON.stringify(later)}`);
    const left = (await R.storage.listFederationPeers()).map(p => p.nodeId);
    assert(!left.includes(B.nodeId) && left.includes(S.nodeId), `stored peers: ${JSON.stringify(left)}`);
});

console.log('\nPhase 11 — The seller\'s and the author\'s tools over MCP (Rule 2b, 2026-12-14)');

await test('S\'s operator\'s agent grants and revokes a customer node over aimeat_package_sale; R reads both; a non-operator\'s agent grants nothing', async () => {
    const n5 = await fakeNode('n5');
    const has5 = async () => (await grantsOn(desk)).some(x => x.nodeId === n5.node_id);
    const plain = await makeAgent(S.baseUrl, { name: buyer, token: buyerToken }, ['operator:admin']);
    const refused = await callTool(await openSession(S.baseUrl, plain.token, 'sale-plain'), 'aimeat_package_sale',
        { action: 'grant', repository: R.nodeId, group_id: desk, node_id: n5.node_id, node: { url: n5.url, public_key: n5.public_key } });
    assert(refused.isError, `a non-operator's agent granted: ${refused.text.slice(0, 200)}`);
    assert(!(await has5()), 'the refused grant reached R');
    const agent = await makeAgent(S.baseUrl, { name: ops, token: opsToken }, ['operator:admin']);
    const s = await openSession(S.baseUrl, agent.token, 'sale-ops');
    const granted = await callTool(s, 'aimeat_package_sale',
        { action: 'grant', repository: R.nodeId, group_id: desk, node_id: n5.node_id, node: { url: n5.url, public_key: n5.public_key }, note: 'mcp-order' });
    assert(!granted.isError, `the operator's agent's grant: ${granted.text.slice(0, 300)}`);
    const e = (await grantsOn(desk)).find(x => x.nodeId === n5.node_id);
    assert(!!e && e.soldBy === S.nodeId, `R reads the grant S made over MCP: ${JSON.stringify(e)}`);
    const revoked = await callTool(s, 'aimeat_package_sale', { action: 'revoke', repository: R.nodeId, group_id: desk, node_id: n5.node_id });
    assert(!revoked.isError, `the operator's agent's revoke: ${revoked.text.slice(0, 300)}`);
    assert(!(await has5()), `R still serves the node S revoked over MCP: ${JSON.stringify(await grantsOn(desk))}`);
});

await test('The author\'s agent removes S as a seller and adds it back over aimeat_package_sellers; R\'s REST list and S\'s read follow; a stranger\'s agent removes nothing', async () => {
    const sellers = async () => JSON.stringify((await R.json('/v1/package-sellers', { headers: auth(vendorToken) })).body.data ?? {});
    const offerOnS = () => S.json(`/v1/package-sales/author-offer?repository=${encodeURIComponent(R.nodeId)}&group_id=${encodeURIComponent(kit)}`, { headers: auth(opsToken) });
    assert((await sellers()).includes(S.nodeId), 'S is a seller before the test');
    const strangerAgent = await makeAgent(R.baseUrl, { name: `stranger${ts}`, token: strangerToken }, ['packages:write']);
    const other = await callTool(await openSession(R.baseUrl, strangerAgent.token, 'sellers-stranger'), 'aimeat_package_sellers', { action: 'remove', node_id: S.nodeId });
    assert(other.isError || !(other.text.includes(`"removed":"${S.nodeId}"`)), `a stranger's agent removed the author's seller: ${other.text.slice(0, 200)}`);
    assert((await sellers()).includes(S.nodeId), 'the stranger\'s call removed S');
    const agent = await makeAgent(R.baseUrl, { name: vendor, token: vendorToken }, ['packages:write']);
    const s = await openSession(R.baseUrl, agent.token, 'sellers-author');
    const removed = await callTool(s, 'aimeat_package_sellers', { action: 'remove', node_id: S.nodeId });
    assert(!removed.isError, `remove: ${removed.text.slice(0, 300)}`);
    assert(!(await sellers()).includes(S.nodeId), `R still lists S: ${await sellers()}`);
    const listed = await callTool(s, 'aimeat_package_sellers', { action: 'list' });
    assert(!listed.isError && !listed.text.includes(S.nodeId), `the list tool still names S: ${listed.text.slice(0, 300)}`);
    const shut = await offerOnS();
    expectRefusal(shut, 403);
    const added = await callTool(s, 'aimeat_package_sellers', { action: 'add', node_id: S.nodeId });
    assert(!added.isError, `add: ${added.text.slice(0, 300)}`);
    assert((await sellers()).includes(S.nodeId), 'R does not list S after the add');
    const open = await offerOnS();
    assert(open.status === 200, `S reads the author's terms again: ${open.status} ${JSON.stringify(open.body?.error)}`);
});

console.log('\nCleanup');
// Close and exit without awaiting: the nodes fetched each other over keep-alive (see e2e-federation-packages.ts).
try { R!.server.close(); S!.server.close(); B!.server.close(); } catch { /* the process is going away regardless */ }

finish();
