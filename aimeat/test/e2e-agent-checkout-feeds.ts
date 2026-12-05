/**
 * @file test/e2e-agent-checkout-feeds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sales feeds for buying agents in euros as well as dollars (services/visibility/
 *   merchant-feed.ts, merchant-feed-formats.ts, routes/visibility-feed.ts) and the currency of the
 *   place's own UCP guest checkout (commerce/ucp-guest-checkout.ts), past what e2e-agent-checkout.ts
 *   proves for the USD feeds:
 *   - one listing is made for one currency: USD until the owner chooses, then EUR; a product with no
 *     price in it is skipped with code other_currency and its currency, one in fractions of a cent with
 *     not_whole_cents;
 *   - the Google Merchant Center file (tab-delimited, a shipping row for the owner's country) and the
 *     OpenAI product feed (JSON Lines, the owner's country) answer only while switched on one by one;
 *   - `?currency=` names the currency of one fetch; one the payment setup does not take is refused 400
 *     CURRENCY_NOT_SUPPORTED, so a reader is never handed prices in another currency;
 *   - the UCP checkout fixes its currency at the create: the platform's preferred one when every line
 *     has a price in it, else the next one; lines with no common currency are refused; an update that
 *     adds a line with no price in the checkout's currency is refused and the currency stays.
 *   Refusals: a currency or country the settings do not take, another owner, an agent with only
 *   signals:read on REST and MCP, an unknown owner's address answering as a feed that is off.
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-agent-checkout-feeds
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12 #9, wish-myynti-ostoagenteille-euro-googlen-ja-openai-n-sy-tteet-kaup).
 */
import { generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signMessage } from '../src/services/ucp/http-signatures.js';
import { BASE, assert, finish, json, test } from './helpers/harness.js';
import { registerOwner } from './helpers/owner-login.js';
import { callTool, makeAgent, openSession, type McpSession } from './helpers/mcp-session.js';

type Body = Record<string, any>;
const stamp = Date.now().toString(36).slice(-5);
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

console.log('\n=== AIMEAT sales feeds in euros, Google and OpenAI feeds, UCP checkout currency E2E ===\n');

let alice = { name: '', token: '' }, bob = { name: '', token: '' };
let vendorName = '', vendorGaii = '';
let feeder!: McpSession, reader!: McpSession;
let readerToken = '';
const sku = (id: string) => `offer:${vendorGaii}:${id}`;
const feedPath = (file: string, owner = alice.name) => `/v1/visibility/feeds/${owner}/${file}`;
const feed = async (token = alice.token): Promise<Body> => {
    const r = await json('/v1/visibility/feed', { headers: auth(token) });
    assert(r.status === 200, `feed ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    return r.body.data;
};
const putFeed = (body: Body, token = alice.token) => json('/v1/visibility/feed', { method: 'PUT', headers: auth(token), body: JSON.stringify(body) });
const fetchText = async (path: string, ua?: string): Promise<{ status: number; type: string; text: string }> => {
    const res = await fetch(`${BASE}${path}`, ua ? { headers: { 'User-Agent': ua } } : {});
    return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
};
const rows = (tsv: string): Array<Record<string, string>> => {
    const [head, ...lines] = tsv.trimEnd().split('\n');
    const cols = head!.split('\t');
    return lines.map((l) => Object.fromEntries(l.split('\t').map((v, i) => [cols[i]!, v])));
};

await test('Setup: an operator, alice with an agent that offers four services, bob', async () => {
    await registerOwner(BASE, `fdop${stamp}`);
    const a = await registerOwner(BASE, `fdalice${stamp}`); alice = { name: a.name, token: a.token };
    const b = await registerOwner(BASE, `fdbob${stamp}`); bob = { name: b.name, token: b.token };
    vendorName = `fdvendor${stamp}`;
    const vendor = await makeAgent(BASE, alice, ['task:read', 'task:write'], vendorName);
    vendorGaii = vendor.gaii;
    feeder = await openSession(BASE, (await makeAgent(BASE, alice, ['signals:read', 'signals:write'])).token, 'feed-writer');
    readerToken = (await makeAgent(BASE, alice, ['signals:read'])).token;
    reader = await openSession(BASE, readerToken, 'feed-reader');
    const offer = (id: string, title: string, extra: Body) => ({ id, title, ask: `${title}.`, deliverable: { format: 'document', sample: 'untested' }, visibility: 'public', ...extra });
    const pub = await json(`/v1/agents/${vendorName}/offers`, {
        method: 'PUT', headers: auth(alice.token), body: JSON.stringify({ offers: [
            offer('audit', 'Accessibility audit', { priceMoney: { amount: 19_990_000, currency: 'USD' }, pricesMoney: [{ amount: 19_990_000, currency: 'USD' }, { amount: 18_500_000, currency: 'EUR' }] }),
            offer('eur-only', 'Euro review', { priceMoney: { amount: 5_000_000, currency: 'EUR' } }),
            offer('usd-only', 'Dollar review', { priceMoney: { amount: 7_000_000, currency: 'USD' } }),
            offer('tiny', 'Sub-cent check', { priceMoney: { amount: 1_500, currency: 'EUR' } }),
        ] }),
    });
    assert(pub.status === 200, `offers ${pub.status} ${JSON.stringify(pub.body).slice(0, 300)}`);
});

console.log('\nOne listing, one currency');

await test('1. USD until the owner chooses: the euro-only product is skipped with its currency', async () => {
    const f = await feed();
    assert(f.currency === 'USD' && f.enabled === false, `defaults: ${JSON.stringify({ c: f.currency, e: f.enabled })}`);
    const listed = Object.fromEntries((f.products as Body[]).map((p) => [p.sku, p.price]));
    assert(listed[sku('audit')] === '19.99 USD' && listed[sku('usd-only')] === '7.00 USD' && Object.keys(listed).length === 2, `listed: ${JSON.stringify(listed)}`);
    const eur = (f.skipped as Body[]).find((s) => s.sku === sku('eur-only'));
    assert(eur?.code === 'other_currency' && eur.currency === 'EUR', `skipped: ${JSON.stringify(f.skipped)}`);
});

await test('2. the owner chooses EUR and FI and switches Google and OpenAI on; a currency or country the settings do not take is refused', async () => {
    const sek = await putFeed({ currency: 'SEK' });
    // The contract (openapi.yaml) names EUR and USD, so the request validator refuses SEK before the route does.
    assert(sek.status === 400 && /currency/.test(JSON.stringify(sek.body.error)), `SEK ${sek.status} ${JSON.stringify(sek.body.error)}`);
    const fin = await putFeed({ country: 'F1' });
    assert(fin.status === 400 && fin.body.error?.code === 'INVALID_INPUT' && /two-letter/.test(fin.body.error.message), `F1 ${fin.status} ${JSON.stringify(fin.body.error)}`);
    const on = await putFeed({ enabled: true, currency: 'EUR', country: 'fi', feeds: { google: true, openai: true } });
    assert(on.status === 200, `on ${on.status} ${JSON.stringify(on.body).slice(0, 300)}`);
    const f = on.body.data;
    assert(f.currency === 'EUR', `currency ${f.currency}`);
    const listed = Object.fromEntries((f.products as Body[]).map((p) => [p.sku, p.price]));
    assert(listed[sku('audit')] === '18.50 EUR' && listed[sku('eur-only')] === '5.00 EUR' && Object.keys(listed).length === 2, `listed in EUR: ${JSON.stringify(listed)}`);
    const skipped = Object.fromEntries((f.skipped as Body[]).map((s) => [s.sku, s]));
    assert(skipped[sku('usd-only')]?.code === 'other_currency' && skipped[sku('usd-only')].currency === 'USD', `the dollar one: ${JSON.stringify(f.skipped)}`);
    assert(skipped[sku('tiny')]?.code === 'not_whole_cents', `the sub-cent one: ${JSON.stringify(skipped[sku('tiny')])}`);
    const byId = Object.fromEntries((f.feeds as Body[]).map((x) => [x.id, x]));
    assert(byId.google?.on === true && byId.openai?.on === true && byId.microsoft?.on === true && byId.openai.status === 'waits_for_approval', `the feeds: ${JSON.stringify(f.feeds).slice(0, 400)}`);
    assert(byId.microsoft.needs.includes('copilot_usd'), `the Microsoft feed says Copilot Checkout is USD: ${JSON.stringify(byId.microsoft.needs)}`);
});

console.log('\nThe files');

await test('3. the Google file is tab-delimited with prices in EUR and shipping 0 for FI', async () => {
    const g = await fetchText(feedPath('google-merchant.txt'));
    assert(g.status === 200 && g.type.startsWith('text/plain'), `google ${g.status} ${g.type}`);
    const head = g.text.split('\n')[0]!.split('\t');
    assert(['id', 'price', 'availability', 'shipping', 'google_product_category', 'condition'].every((c) => head.includes(c)), `columns: ${head.join(',')}`);
    const r = rows(g.text);
    assert(r.length === 2 && r.every((x) => x.price!.endsWith(' EUR') && x.shipping === 'FI:::0.00 EUR' && x.availability === 'in_stock'), `rows: ${JSON.stringify(r)}`);
});

await test('4. the OpenAI file is JSON Lines with the owner\'s country', async () => {
    const o = await fetchText(feedPath('openai-products.jsonl'));
    assert(o.status === 200 && o.type.startsWith('application/jsonl'), `openai ${o.status} ${o.type}`);
    const items = o.text.trim().split('\n').map((l) => JSON.parse(l) as Body);
    assert(items.length === 2 && items.every((i) => /^aim[0-9a-f]{20}$/.test(i.item_id) && i.price.endsWith(' EUR') && JSON.stringify(i.target_countries) === '["FI"]' && i.store_country === 'FI'), `items: ${JSON.stringify(items).slice(0, 400)}`);
    assert(items.some((i) => i.price === '18.50 EUR') && items.every((i) => typeof i.seller_url === 'string'), 'the euro price and the seller address');
});

await test('5. ?currency= names one fetch\'s currency; one the payment setup does not take is refused by name', async () => {
    const usd = rows((await fetchText(`${feedPath('merchant-center.txt')}?currency=usd`)).text);
    assert(usd.length === 2 && usd.some((x) => x.price === '19.99 USD') && usd.some((x) => x.price === '7.00 USD'), `USD rows: ${JSON.stringify(usd)}`);
    const eur = rows((await fetchText(feedPath('merchant-center.txt'))).text);
    assert(eur.every((x) => x.price!.endsWith(' EUR')), 'without the parameter the owner\'s currency');
    const sek = await json(`${feedPath('google-merchant.txt')}?currency=SEK`);
    assert(sek.status === 400 && sek.body.error?.code === 'CURRENCY_NOT_SUPPORTED' && /EUR/.test(sek.body.error.message), `SEK ${sek.status} ${JSON.stringify(sek.body.error)}`);
    const jpy = await json(`${feedPath('openai-products.jsonl')}?currency=JPY`);
    assert(jpy.status === 400 && !JSON.stringify(jpy.body).includes(' EUR"'), `no prices in another currency: ${jpy.status}`);
});

await test('6. a fetch is noted on the feed by reader, never with the raw header', async () => {
    await fetchText(feedPath('google-merchant.txt'), 'Mozilla/5.0 (compatible; Google-Merchant; e2e-secret-ua)');
    let g: Body | undefined;
    for (let i = 0; i < 30 && !g?.last_fetch; i++) {
        g = ((await feed()).feeds as Body[]).find((x) => x.id === 'google');
        if (!g?.last_fetch) await new Promise((r) => setTimeout(r, 100));
    }
    assert(g?.last_fetch && typeof g.last_fetch.at === 'string', `the fetch is noted: ${JSON.stringify(g?.last_fetch)}`);
    assert(!JSON.stringify(g.last_fetch).includes('e2e-secret-ua'), `the raw header is not kept: ${JSON.stringify(g.last_fetch)}`);
});

await test('7. a feed switched off answers 404 like an unknown owner, the others keep answering', async () => {
    const off = await putFeed({ feeds: { google: false } });
    assert(off.status === 200, `off ${off.status}`);
    const g = await json(feedPath('google-merchant.txt'));
    const unknown = await json(feedPath('google-merchant.txt', `nobody${stamp}x`));
    assert(g.status === 404 && unknown.status === 404 && g.body.error?.message === unknown.body.error?.message, `both 404 alike: ${g.status} ${unknown.status}`);
    assert((await fetchText(feedPath('openai-products.jsonl'))).status === 200 && (await fetchText(feedPath('merchant-center.txt'))).status === 200, 'the others answer');
});

console.log('\nWho may');

await test('8. an agent with signals:write changes the currency over MCP; one with signals:read is refused on REST and MCP', async () => {
    const out = await callTool(feeder, 'aimeat_visibility_feed', { currency: 'USD', feeds: { google: true } });
    assert(!out.isError && out.data.currency === 'USD', `MCP: ${out.text.slice(0, 300)}`);
    const back = await callTool(feeder, 'aimeat_visibility_feed', { currency: 'EUR' });
    assert(!back.isError && back.data.currency === 'EUR', `MCP back: ${back.text.slice(0, 200)}`);
    const put = await putFeed({ currency: 'USD' }, readerToken);
    assert(put.status === 403, `REST by a reader ${put.status}`);
    const tool = await callTool(reader, 'aimeat_visibility_feed', { currency: 'USD' });
    assert(tool.isError, `MCP by a reader: ${tool.text.slice(0, 200)}`);
    assert((await feed()).currency === 'EUR', 'the currency stayed');
});

await test('9. another owner changes only their own feed and sees none of alice\'s products', async () => {
    const theirs = await putFeed({ currency: 'EUR', enabled: true }, bob.token);
    assert(theirs.status === 200 && theirs.body.data.products.length === 0, `bob's own feed: ${JSON.stringify(theirs.body.data?.products)}`);
    assert(!JSON.stringify(theirs.body).includes('Accessibility audit'), 'no word of alice\'s products');
    const f = await feed();
    assert(f.enabled === true && f.currency === 'EUR' && f.products.length === 2, 'alice\'s feed is unchanged');
    const anon = await json('/v1/visibility/feed', { method: 'PUT', body: JSON.stringify({ currency: 'USD' }) });
    assert(anon.status === 401, `no token ${anon.status}`);
});

console.log('\nThe UCP checkout\'s currency');

const platformKeys = generateKeyPairSync('ed25519');
const platformJwk = { kty: 'OKP', crv: 'Ed25519', x: (platformKeys.publicKey.export({ format: 'jwk' }) as { x: string }).x, kid: 'plat-feeds', use: 'sig', alg: 'EdDSA' };
const platform = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
        if (req.url === '/.well-known/ucp') {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ucp: { version: '2026-08-25', capabilities: {} }, keys: [platformJwk] }));
            return;
        }
        res.statusCode = 404; res.end();
    });
});
await new Promise<void>((r) => platform.listen(0, '127.0.0.1', () => r()));
const PROFILE = `http://localhost:${(platform.address() as AddressInfo).port}/.well-known/ucp`;
const UCP = '/ucp/2026-08-25';
async function ucp(method: string, path: string, body?: unknown, sign = false): Promise<{ status: number; body: Body }> {
    const text = body === undefined ? null : JSON.stringify(body);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'UCP-Agent': `profile="${PROFILE}"` };
    if (sign) {
        const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
        Object.assign(headers, signMessage({ method, url: `${BASE}${path}`, headers: lower }, text, { kid: 'plat-feeds', privateKey: platformKeys.privateKey }));
    }
    const res = await fetch(`${BASE}${path}`, { method, headers, ...(text === null ? {} : { body: text }) });
    const t = await res.text();
    let b: Body;
    try { b = JSON.parse(t) as Body; } catch { b = { _raw: t }; }
    return { status: res.status, body: b };
}
const line = (id: string) => ({ item: { id: sku(id) }, quantity: 1 });
let eurCheckout = '';

await test('10. the platform\'s preferred currency is used when every line has a price in it', async () => {
    const r = await ucp('POST', `${UCP}/checkout-sessions`, { line_items: [line('audit')], context: { currency: 'EUR' } });
    assert(r.status === 201 && r.body.currency === 'EUR' && r.body.line_items[0].item.price === 1850, `EUR checkout: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    eurCheckout = r.body.id;
    const usd = await ucp('POST', `${UCP}/checkout-sessions`, { line_items: [line('audit')], context: { currency: 'USD' } });
    assert(usd.status === 201 && usd.body.currency === 'USD' && usd.body.line_items[0].item.price === 1999, `USD checkout: ${usd.status} ${JSON.stringify(usd.body).slice(0, 200)}`);
});

await test('11. a preferred currency the line has no price in, or one not taken here, gives way to one it has', async () => {
    const r = await ucp('POST', `${UCP}/checkout-sessions`, { line_items: [line('eur-only')], context: { currency: 'USD' } });
    assert(r.status === 201 && r.body.currency === 'EUR' && r.body.line_items[0].item.price === 500, `EUR in place of USD: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const sek = await ucp('POST', `${UCP}/checkout-sessions`, { line_items: [line('usd-only')], context: { currency: 'SEK' } });
    assert(sek.status === 201 && sek.body.currency === 'USD', `SEK is not taken: ${sek.status} ${JSON.stringify(sek.body).slice(0, 200)}`);
});

await test('12. lines with no common currency are refused, and nothing is created', async () => {
    const r = await ucp('POST', `${UCP}/checkout-sessions`, { line_items: [line('eur-only'), line('usd-only')] });
    assert(r.status === 200 && r.body.messages?.[0]?.code === 'item_unavailable' && !r.body.id, `mixed: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    assert(/no common currency/.test(r.body.messages[0].content ?? JSON.stringify(r.body.messages[0])), `it says why: ${JSON.stringify(r.body.messages[0])}`);
});

await test('13. an update keeps the checkout\'s currency: a line with no price in it is refused, and the checkout stays in EUR', async () => {
    const r = await ucp('PUT', `${UCP}/checkout-sessions/${eurCheckout}`, { line_items: [line('audit'), line('usd-only')] }, true);
    assert(r.body.messages?.some((m: Body) => m.code === 'item_unavailable') && /EUR/.test(JSON.stringify(r.body.messages)), `the update is refused: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const read = await ucp('GET', `${UCP}/checkout-sessions/${eurCheckout}`);
    assert(read.body.currency === 'EUR' && read.body.line_items.length === 1 && read.body.line_items[0].item.price === 1850, `still EUR with one line: ${JSON.stringify(read.body).slice(0, 300)}`);
});

platform.close();
finish();
