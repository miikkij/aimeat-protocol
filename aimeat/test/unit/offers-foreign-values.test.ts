/**
 * @file test/unit/offers-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent's offers document is a memory record any agent with memory:write can write in a
 *   shape of its own. A wrong shape is left out, field by field and offer by offer, and stops no list that
 *   others read: the product feed, an app's hosted agents, the owner's own feed and offers list, the
 *   checkout. A money price nobody can read never makes an offer free. What a real offer says reads back
 *   unchanged, in every script.
 *
 *   FAIL FIRST, 2026-12-30: red on the code before the fix (security review portion 98, V2-3, V2-11,
 *   V2-12, V4-3).
 * @usage cd aimeat && pnpm exec vitest run test/unit/offers-foreign-values.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-31 — The limit on one line of text is 2 seconds: 200 ms was a slow CI machine's own time.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { productFeed, FEED_PAGE } from '../../src/commerce/product-feed.js';
import { moneyPricesOf } from '../../src/commerce/money.js';
import { offerSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import { registerPaymentHandler, resetPaymentHandlers } from '../../src/commerce/payment-handlers.js';
import { listOwnerProducts, oneLine, type FeedSettings } from '../../src/services/visibility/merchant-feed.js';
import { appAgentInstances } from '../../src/services/app/agent-deploy.js';
import { registerOffersRoutes } from '../../src/routes/agents/offers.js';
import { cpuNow } from '../helpers/cpu-time.js';

const NODE = 'test-node';
const at = '2026-12-01T10:00:00.000Z';
const ALICE = `alice@${NODE}`;
const VENDOR = `vendor#${ALICE}`;
const BROKEN = `broken#bob@${NODE}`;
const EUR = (amount: number) => ({ amount, currency: 'EUR' });
const TEXTS = ['我能吞下玻璃而不傷身體', 'أنا قادر على أكل الزجاج', '👩‍👩‍👧‍👦 𠜎𠜱 café', 'Ääkkösiä & "lainaus" 5 < 6'];

let raw: SqliteStorage;
let s: Storage;
let config: AimeatConfig;
let server: Server | null = null;

const put = (ownerGaii: string, key: string, value: unknown, visibility = 'public') => s.setMemory({
  key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
} as unknown as MemoryRecord);
const offer = (id: string, more: object = {}) => ({ id, title: `The ${id}`, ask: 'Send it.', visibility: 'public', priceMoney: EUR(2_000_000), ...more });
/** A public capability of alice's that backs an offer. */
const capability = () => s.createCapability({
  id: 'cap-1', name: 'cap-1', summary: '', ownerGhii: ALICE, visibility: 'public', scope: 'local', status: 'active',
  rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'manual', ref: 'manual-1', version: '1' },
  authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
  examples: [], dependencies: [], schemaHash: '', webhookUrl: null, cost: null, trustRequired: null,
  trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
  redactedFields: [], operatorOverride: null,
  stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
  tags: [], createdAt: at, updatedAt: at,
} as never);
const feedIds = async () => (await productFeed(s, config, { offset: 0, limit: FEED_PAGE })).products.map((p) => p.id);

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'https://place.example', commerceEnabled: true } as AimeatConfig;
  raw = new SqliteStorage(':memory:');
  s = raw as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await s.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, totpEnabled: false } as never);
  }
  for (const [name, owner] of [['vendor', 'alice'], ['broken', 'bob']]) {
    await s.createAgent({ name, owner, gaii: `${name}#${owner}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [], createdAt: at, lastSeen: at } as never);
  }
  resetPaymentHandlers();
  registerPaymentHandler({ id: 'test.card', currencies: ['EUR', 'USD'] } as never);
});
afterEach(async () => {
  if (server) { await new Promise((ok) => server!.close(ok)); server = null; }
  resetPaymentHandlers();
  raw.close();
});

/** The routes as an owner session of `owner` calls them. */
async function api(owner: string): Promise<(method: string, path: string, body?: object) => Promise<{ status: number; data: any; error?: any }>> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: owner, owner, role: 'owner', roles: ['owner'], scopes: ['*'], type: 'owner' } as never; next(); });
  const router = express.Router();
  registerOffersRoutes(router, config, s);
  app.use(router);
  if (server) await new Promise((ok) => server!.close(ok));
  server = await new Promise<Server>((ok) => { const h = app.listen(0, '127.0.0.1', () => ok(h)); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method, path, body) => {
    const res = await fetch(`${base}${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    const json = text.startsWith('{') ? JSON.parse(text) : {};
    return { status: res.status, data: json.data, error: json.error };
  };
}

/** Documents no publish writes. */
const DOCUMENTS: Array<[string, unknown]> = [
  ['a price list that is a number', { offers: [offer('x', { pricesMoney: 5 })] }],
  ['a price list that holds null and texts', { offers: [offer('x', { priceMoney: null, pricesMoney: [null, 'EUR', { amount: '5', currency: 'EUR' }] })] }],
  ['an id that is an object', { offers: [offer('x', { id: { toString: 1 } })] }],
  ['an id that is an object without a prototype text', { offers: [offer('x', { id: { toString: null, valueOf: null } })] }],
  ['null, numbers and lists as offers', { offers: [null, 5, 'x', [], [[]]] }],
  ['offers that are a text', { offers: 'offers' }],
  ['offers that are a number', { offers: 7 }],
  ['a document that is a list', [1, 2]],
  ['a document that is null', null],
  ['title and tags of a wrong type', { offers: [offer('x', { title: { a: 1 }, ask: 9, tags: 'abc', visibility: 'public' })] }],
];

describe('the public product feed', () => {
  it.each(DOCUMENTS)('answers the other sellers beside %s', async (_name, value) => {
    await put(BROKEN, 'agents.broken.offers', value);
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map')] });
    expect(await feedIds()).toContain(`offer:${VENDOR}:map`);
  });

  it('one bad offer does not hide the same agent\'s others, and a shown product is text', async () => {
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('bad', { id: 5 }), null, offer('odd', { title: { a: 1 }, ask: null, tags: [5, 'maps'] }), offer('map')] });
    const { products } = await productFeed(s, config, { offset: 0, limit: FEED_PAGE });
    expect(products.map((p) => p.id)).toEqual([`offer:${VENDOR}:odd`, `offer:${VENDOR}:map`]);
    expect(products[0]).toMatchObject({ title: 'odd', description: '', tags: ['maps'] });
  });

  it('use kept: a real offer is listed as written, in every script, with one or two currencies', async () => {
    const offers = TEXTS.map((text, n) => offer(`o${n}`, { title: text, ask: text, tags: [text] }));
    await put(VENDOR, 'agents.vendor.offers', { version: 3, updatedAt: at, offers: [
      ...offers,
      offer('two', { priceMoney: EUR(1_000_000), pricesMoney: [EUR(1_000_000), { amount: 1_100_000, currency: 'USD' }] }),
      offer('list-only', { priceMoney: undefined, pricesMoney: [{ amount: 3_000_000, currency: 'USD' }] }),
      offer('old', { priceMoney: undefined, price: { morsels: 5 } }),
      offer('mine', { visibility: 'private' }),
    ] });
    const { products } = await productFeed(s, config, { offset: 0, limit: FEED_PAGE });
    expect(products.slice(0, TEXTS.length).map((p) => [p.title, p.description, p.tags])).toEqual(TEXTS.map((t) => [t, t, [t]]));
    expect(products.slice(TEXTS.length).map((p) => [p.id, p.price])).toEqual([
      [`offer:${VENDOR}:two`, { amount: 1_000_000, currency: 'EUR', unit: 'per-call', scale: 6 }],
      [`offer:${VENDOR}:list-only`, { amount: 3_000_000, currency: 'USD', unit: 'per-call', scale: 6 }],
    ]);
  });
});

describe('the money prices of a source', () => {
  it('takes whole positive amounts in a currency the node prices in, and nothing else', () => {
    const read = moneyPricesOf as (a: unknown, b: unknown) => unknown;
    for (const extra of [5, 'EUR', {}, true, null]) expect(read(EUR(5), extra)).toEqual([EUR(5)]);
    expect(read('EUR', [null, 5, [], { amount: 1.5, currency: 'EUR' }, { amount: 1e300, currency: 'EUR' }, { amount: 5, currency: { a: 1 } }, { amount: 5, currency: 'XXX' }])).toEqual([]);
    expect(read(EUR(5), [EUR(9), { amount: 6, currency: 'USD', note: 'x' }])).toEqual([EUR(5), { amount: 6, currency: 'USD' }]);
  });
});

describe('a money price nobody can read', () => {
  const bad = [{ priceMoney: { amount: 'much', currency: 'EUR' } }, { priceMoney: 'EUR 5' }, { priceMoney: null, pricesMoney: [{ amount: -5, currency: 'EUR' }] }, { priceMoney: undefined, pricesMoney: 9 }];

  it('never makes the offer free or open for another account', async () => {
    await capability();
    for (const more of bad) {
      await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map', { tollMorsels: 1, callable: { action_id: 'cap-1' }, ...more })] });
      await expect(offerSellableResolver().resolve(s, config, { kind: 'offer', agent: VENDOR, offer_id: 'map', currency: 'EUR' }, 'carol')).rejects.toMatchObject({ code: 'OFFER_NOT_FOUND' });
      const call = await api('carol');
      expect((await call('POST', `/v1/agents/${encodeURIComponent(VENDOR)}/offers/map/invoke`, {})).status).toBe(404);
    }
  });

  it('use kept: the owner still sees the offer and uses it', async () => {
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map', { priceMoney: 'EUR 5' })] });
    expect(await offerSellableResolver().resolve(s, config, { kind: 'offer', agent: VENDOR, offer_id: 'map', currency: 'EUR' }, 'alice')).toMatchObject({ title: 'The map', unitPrice: 0 });
    expect((await (await api('alice'))('GET', '/v1/agents/vendor/offers')).data.offers).toMatchObject([{ id: 'map', visibility: 'private' }]);
  });

  it('an offer priced only in its price list is refused to another account that calls it directly', async () => {
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map', { priceMoney: undefined, pricesMoney: [EUR(3_000_000)], callable: { action_id: 'cap-1' } })] });
    await capability();
    const out = await (await api('carol'))('POST', `/v1/agents/${encodeURIComponent(VENDOR)}/offers/map/invoke`, {});
    expect([out.status, out.error?.code]).toEqual([402, 'PAYMENT_REQUIRED']);
  });
});

describe('the offers routes', () => {
  it.each(DOCUMENTS)('answer beside %s', async (_name, value) => {
    await put(VENDOR, 'agents.vendor.offers', value);
    const call = await api('alice');
    expect((await call('GET', '/v1/agents/vendor/offers')).status).toBe(200);
    expect((await call('GET', '/v1/offers')).status).toBe(200);
    expect((await call('POST', '/v1/agents/vendor/offers/none/invoke', {})).status).toBe(404);
  });

  it('use kept: an owner reads the whole offer back, with a field no schema knows', async () => {
    const full = offer('map', { title: TEXTS[0], ask: TEXTS[1], example: TEXTS[2], tags: ['maps'], cost: 'cheap', deliverable: { format: 'json', sample: { a: [1, TEXTS[3]] } }, my_own_field: { deep: [1, { x: TEXTS[0] }] }, inputSchema: { type: 'object' } });
    await put(VENDOR, 'agents.vendor.offers', { version: 4, updatedAt: at, note: 'kept', offers: [full] });
    const call = await api('alice');
    const own = await call('GET', '/v1/agents/vendor/offers');
    expect(own.data).toEqual({ version: 4, updatedAt: at, note: 'kept', record_version: 1, offers: [full] });
    const all = await call('GET', '/v1/offers');
    expect(all.data.total).toBe(1);
    expect(all.data.agents[0].offers[0]).toMatchObject(full);
  });
});

describe('the hosted agents of an app', () => {
  const app = (): AppRecord => {
    const content = '<!doctype html><h1>shop</h1>';
    return {
      ownerGaii: ALICE, ownerName: 'alice', filename: 'shop.html', versionNumber: 1,
      manifest: { name: 'shop.html', description: 'an app', version: '1.0.0', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [], cortex: { agents: [{ agent_name: 'helper' }] } } as never,
      mimeType: 'text/html', size: content.length, data: Buffer.from(content), createdAt: at,
    };
  };
  it.each(DOCUMENTS)('are listed beside an instance with %s', async (_name, value) => {
    await s.createApp(app());
    const { deployedAgentName } = await import('../../src/models/crew-def-schemas.js');
    const name = deployedAgentName('helper', 'alice/shop.html');
    for (const [owner, doc] of [['bob', value], ['carol', { offers: [offer('map', { deliverable: { format: 'json' } })] }]] as const) {
      const gaii = `${name}#${owner}@${NODE}`;
      await s.createAgent({ name, owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [], createdAt: at, lastSeen: at } as never);
      await put(gaii, `agents.${name}.offers`, doc);
    }
    const out = await appAgentInstances(s, config, { appOwner: 'alice', filename: 'shop.html', agentName: 'helper', callerOwner: 'alice', auth: null, viewerIdentity: ALICE });
    if (!out.ok) throw new Error(out.message);
    const carols = out.view.instances.find((i) => i.owner === 'carol');
    expect(out.view.instances).toHaveLength(2);
    expect(carols?.offers).toEqual([{ id: 'map', title: 'The map', ask: 'Send it.', cost: undefined, deliverable: { format: 'json' }, toll_morsels: 0, price: null, price_money: EUR(2_000_000), callable: false }]);
  });
});

describe('the owner\'s merchant feed', () => {
  const settings: FeedSettings = { enabled: true, brand: null, returnPolicyLabel: null, productLinks: {}, storeUrl: null, currency: 'EUR' };

  it.each(DOCUMENTS)('answers beside %s', async (_name, value) => {
    await s.createAgent({ name: 'second', owner: 'alice', gaii: `second#${ALICE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [], createdAt: at, lastSeen: at } as never);
    await put(`second#${ALICE}`, 'agents.second.offers', value);
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map')] });
    expect((await listOwnerProducts(s, config, ALICE, settings, 'EUR')).products.map((p) => p.sku)).toContain(`offer:${VENDOR}:map`);
  });

  it('a shop catalogue and shelf counts of a wrong type stop nothing', async () => {
    await s.createExtension({
      name: 'shop', version: '1.0.0', description: 'a shop', author: 'alice', status: 'active', requiredApis: [], actions: [], config: {},
      limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: at,
    } as never);
    await put('ext:shop', 'catalog', { currency: { toString: null }, items: [null, 5, { sku: 'a', name: 'A cup', priceMinor: 500 }] });
    await put('ext:shop', 'availability', { units: { a: { valueOf: null, toString: null } } });
    await put(VENDOR, 'agents.vendor.offers', { offers: [offer('map')] });
    expect((await listOwnerProducts(s, config, ALICE, settings, 'EUR')).products.map((p) => p.sku)).toEqual([`offer:${VENDOR}:map`]);
    await put('ext:shop', 'catalog', { currency: 'eur', items: [{ sku: 'a', name: 'A cup', priceMinor: 500 }] });
    await put('ext:shop', 'availability', { units: { a: 0 } });
    expect((await listOwnerProducts(s, config, ALICE, settings, 'EUR')).products.map((p) => [p.sku, p.inStock])).toEqual([[`offer:${VENDOR}:map`, true], ['shop-product:shop:a', false]]);
  });

  it('one line of text is made in linear time from nested angle brackets of 1 MB', () => {
    const half = 512 * 1024;
    for (const text of ['<'.repeat(half) + '>'.repeat(half), '<a'.repeat(half / 2) + '>'.repeat(half), '<'.repeat(2 * half), '>'.repeat(2 * half), '<>'.repeat(half), ' '.repeat(2 * half)]) {
      const start = cpuNow();
      oneLine(`cup ${text} tea`, 5000);
      // One pass takes some 60 ms here and 200 on a slow CI machine; the code before it took over 6 seconds.
      expect(cpuNow() - start).toBeLessThan(2000);
    }
  });

  it('use kept: one line of text is what it was', () => {
    expect(oneLine('a\tb\r\nc   d', 100)).toBe('a b c d');
    expect(oneLine('<scr<b>ipt>alert(1)</scr<b>ipt>', 100)).toBe('alert(1)');
    expect(oneLine('<p>Hello <b>big</b> cup</p>', 100)).toBe('Hello big cup');
    expect(oneLine('5 < 6 and 7 > 2', 100)).toBe('5 2');
    expect(oneLine('5 < 6', 100)).toBe('5 6');
    expect(oneLine('a > b', 100)).toBe('a b');
    expect(oneLine('<<b>>x', 100)).toBe('x');
    expect(oneLine('x < y <b>z', 100)).toBe('x y z');
    for (const text of TEXTS.slice(0, 3)) expect(oneLine(text, 100)).toBe(text);
    expect(oneLine('abcdef', 3)).toBe('abc');
  });
});
