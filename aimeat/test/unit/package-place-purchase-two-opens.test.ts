/**
 * @file test/unit/package-place-purchase-two-opens.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two purchases of one Get apps package opened on one place before either is paid
 *   (wish-sovelluskatalogi-b5-maksullinen-paketti-ostetaan-get-apps-n-). R is the repository, S the
 *   selling node (test money), P the place, as in test/e2e-package-place-purchase.ts.
 *   1. The person who opened the first purchase comes back and finishes it on P.
 *   2. Once the first purchase is carried out, the second one, finished at S as S's webhook finishes it,
 *      is refunded and does not grant the place a second time (openapi: 409 ALREADY_HELD); the first one
 *      finished again answers `already`.
 * @version-history
 *   v1.1.1 — 2026-12-11 — Each node takes a port the system gives, not a fixed one (check:unit-ports).
 *   v1.1.0 — 2026-12-11 — Case 2 in the order the fix makes: the second purchase is refused and refunded.
 *   v1.0.0 — 2026-12-11 — Initial (change-prover run on the B5 change).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer } from '../../src/server.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import type { Server } from 'node:http';
import type { Storage } from '../../src/storage/interface.js';
import { signedSaleHeaders } from '../../src/services/packages/sale/package-sale-auth.js';
import { PLACE_PURCHASE_PURPOSE } from '../../src/services/packages/sale/package-place-purchase.js';
import { forgetCatalogue } from '../../src/services/packages/catalogue/default-repository.js';
import { ownerSignIn, setupOperator } from '../helpers/owner-login.js';
import { ownNodeDb } from '../helpers/own-node-db.js';

interface NodeState {
    server: Server; config: AimeatConfig; storage: Storage; baseUrl: string; nodeId: string; adminPw: string;
    json: (p: string, o?: RequestInit) => Promise<{ status: number; body: any }>;
}

const makeJson = (baseUrl: string) => async (path: string, opts: RequestInit = {}) => {
    const res = await fetch(`${baseUrl}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
    const ct = res.headers.get('content-type') ?? '';
    return { status: res.status, body: ct.includes('json') ? await res.json() as any : { _raw: await res.text() } };
};

async function bootNode(_unused: number, nodeId: string, repository: boolean, extra: Partial<AimeatConfig> = {}): Promise<NodeState> {
    // The node listens on a port the system gives (check:unit-ports); its address is written into the
    // config once the port is known, before anything reads it.
    let port = 0;
    const adminPw = randomBytes(16).toString('base64url');
    Object.assign(process.env, {
        AIMEAT_PORT: String(port), AIMEAT_DEV_MODE: 'true', AIMEAT_TEST_MODE: 'true', AIMEAT_ADMIN_PASSWORD: adminPw,
        AIMEAT_NODE_ID: nodeId, AIMEAT_BASE_URL: `http://127.0.0.1:${port}`,
    });
    const { config } = loadConfig({});
    Object.assign(config, {
        port, nodeId, baseUrl: `http://127.0.0.1:${port}`, devMode: true, testMode: true, adminPassword: adminPw,
        ...(await ownNodeDb(nodeId, { memory: true })).config, packagesEnabled: true, packageFederationEnabled: true, packageCreateRole: 'owner',
        packageRepository: repository, testMoneyHandler: true,
    }, extra);
    const { app, storage } = await createServer(config);
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    port = (server.address() as { port: number }).port;
    Object.assign(config, { port, baseUrl: `http://127.0.0.1:${port}` });
    return { server, config, storage, baseUrl: `http://127.0.0.1:${port}`, nodeId, adminPw, json: makeJson(`http://127.0.0.1:${port}`) };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function signUp(node: NodeState, name: string): Promise<string> {
    const body = JSON.stringify({ username: name, display_name: name, password: 'PlacePurchase1234' });
    let reg = await node.json('/v1/ghii', { method: 'POST', body });
    for (let i = 0; reg.status === 429 && i < 8; i++) { await new Promise(r => setTimeout(r, 1500)); reg = await node.json('/v1/ghii', { method: 'POST', body }); }
    if (reg.status !== 201) throw new Error(`sign up ${name}: ${reg.status}`);
    const tok = await ownerSignIn(node.baseUrl, name, 'PlacePurchase1234');
    return tok.body.data.token as string;
}

async function peer(from: NodeState, fromToken: string, to: NodeState): Promise<void> {
    const key = (await to.json('/.well-known/aimeat')).body.data?.public_key;
    await from.json('/v1/federation/peers', { method: 'POST', headers: auth(fromToken), body: JSON.stringify({ node_id: to.nodeId, url: to.baseUrl, public_key: key }) });
    await from.json(`/v1/federation/peers/${encodeURIComponent(to.nodeId)}`, { method: 'PUT', headers: auth(fromToken), body: JSON.stringify({ status: 'active', share_catalogue: true }) });
}

const ts = Date.now() % 1000000;
const EUR = (n: number) => ({ amount: n * 1_000_000, currency: 'EUR' });
const catalog = { spec: 'aimeat-apps.catalog/1', name: { en: 'Ledger Kit' }, summary: { en: 'Books.' }, about: { en: 'Books.' }, audience: ['team'], category: 'business' };
const components = [{ id: 'csm-main', type: 'csm', label: 'Books', content: '{"fields":[]}' }];
const TERMS = {
    grant: 'payment', price: EUR(20), updates: { included_days: 2, renewal: { ...EUR(5), period_days: 30 } },
    channel: 'stable', licence: { spdx: 'LicenseRef-Kit-1.0', terms_url: 'https://example.org/kit-licence' },
    tax: { prices_include_tax: true, category: 'saas' }, support: { email: 'help@example.org', security_email: 'security@example.org' },
};
const PROFILE = { legal_name: 'Example Store Ltd', terms_url: 'https://example.org/terms' };

let R: NodeState, S: NodeState, P: NodeState;
let vendorToken = '', opsToken = '', bobToken = '', carolToken = '';
let kit = '';
let first = '', second = '';

async function booksOnS(instrument: string): Promise<{ charged: number; refunded: number }> {
    const r = await S.json(`/v1/admin/test-money/ledger?instrument=${encodeURIComponent(instrument)}`, { headers: auth(opsToken) });
    const card = (r.body.data.instruments as any[]).find(x => x.instrument === instrument && x.currency === 'EUR');
    return { charged: card?.charged ?? 0, refunded: card?.refunded ?? 0 };
}

beforeAll(async () => {
    R = await bootNode(28797, `aimeat-test-001-prvrepo${ts}`, true);
    S = await bootNode(28798, `aimeat-test-001-prvshop${ts}`, false);
    const rKey = (await R.json('/.well-known/aimeat')).body.data.public_key as string;
    P = await bootNode(28799, `aimeat-test-001-prvplace${ts}`, false, {
        packageRepositoryUrl: R.baseUrl, packageRepositoryNodeId: R.nodeId, packageRepositoryPublicKey: rKey,
    } as Partial<AimeatConfig>);
    vendorToken = (await setupOperator(R.baseUrl, R.adminPw, `vendor${ts}`)).token;
    opsToken = (await setupOperator(S.baseUrl, S.adminPw, `ops${ts}`)).token;
    await setupOperator(P.baseUrl, P.adminPw, `placeops${ts}`);
    bobToken = await signUp(P, `bob${ts}`);
    carolToken = await signUp(P, `carol${ts}`);
    await peer(S, opsToken, R);
    await peer(R, vendorToken, S);
    const pub = await R.json('/v1/packages', { method: 'POST', headers: auth(vendorToken), body: JSON.stringify({ name: `kit${ts}`, description: 'For sale', category: 'business', visibility: 'private', components, catalog }) });
    kit = pub.body.data.packageGroupId as string;
    await R.json(`/v1/packages/${encodeURIComponent(kit)}/offer`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ terms: TERMS }) });
    await R.json(`/v1/package-sellers/${S.nodeId}`, { method: 'PUT', headers: auth(vendorToken), body: JSON.stringify({ note: 'the store' }) });
    await S.json('/v1/package-sales/catalogue', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit, price: EUR(25), renewal: { ...EUR(6), period_days: 30 }, title: 'Ledger Kit' }) });
    await S.json('/v1/package-sales/catalogue/review', { method: 'POST', headers: auth(opsToken), body: JSON.stringify({ repository: R.nodeId, group_id: kit }) });
    await S.json('/v1/package-sales/seller-profile', { method: 'PUT', headers: auth(opsToken), body: JSON.stringify(PROFILE) });
    forgetCatalogue();
}, 120_000);

afterAll(() => { try { R?.server.close(); S?.server.close(); P?.server.close(); } catch { /* going away */ } });

describe('two purchases of one package opened on one place', () => {
    it('the person who opened the first purchase finishes it after a second one was opened', async () => {
        const a = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(bobToken), body: JSON.stringify({ group_id: kit }) });
        expect(a.status, JSON.stringify(a.body)).toBe(201);
        first = a.body.data.purchase;
        const b = await P.json('/v1/package-catalogue/buy', { method: 'POST', headers: auth(carolToken), body: JSON.stringify({ group_id: kit }) });
        expect(b.status, JSON.stringify(b.body)).toBe(201);
        second = b.body.data.purchase;
        // openapi.yaml /v1/package-catalogue/buy/complete; acceptance: Buy -> card page -> back on the entry -> installs.
        const done = await P.json('/v1/package-catalogue/buy/complete', { method: 'POST', headers: auth(bobToken), body: JSON.stringify({ group_id: kit, purchase: first, test_money: true }) });
        expect(done.status, JSON.stringify(done.body)).toBe(200);
    }, 60_000);

    it('a second paid buy of a package the place already holds is refunded, never granted again', async () => {
        // Bob's purchase was carried out above: the place holds the package. Carol paid hers too (on
        // her card page), and S finishes it, as S's Stripe webhook finishes it (completePlacePurchase).
        const key = await P.storage.getNodeKey();
        const path = `/v1/federation/package-place/purchases/${second}/complete`;
        const card = `card-second-${ts}`;
        const body = { node_id: P.nodeId, url: P.baseUrl, public_key: key!.publicKey, handler: 'test.money', instrument: card };
        const headers = await signedSaleHeaders(P.storage, P.config, S.nodeId, 'POST', path, body, PLACE_PURCHASE_PURPOSE);
        const a = await S.json(path, { method: 'POST', headers, body: JSON.stringify(body) });
        // openapi.yaml /v1/federation/package-place/purchases: a place that holds the package renews it
        // instead of buying it again (409 ALREADY_HELD); a purchase is per place (plan decision 2).
        expect(a.status, JSON.stringify(a.body)).toBe(409);
        expect(a.body.error?.code).toBe('ALREADY_HELD');
        const books = await booksOnS(card);
        expect(books.charged - books.refunded, `the second payment was kept; S answered ${a.status} ${JSON.stringify(a.body)}`).toBe(0);
        // Bob's own purchase, finished once more from P, charges nothing again.
        const again = await P.json('/v1/package-catalogue/buy/complete', { method: 'POST', headers: auth(bobToken), body: JSON.stringify({ group_id: kit, purchase: first, test_money: true }) });
        expect(again.status, JSON.stringify(again.body)).toBe(200);
        expect(again.body.data.already).toBe(true);
    }, 60_000);
});
