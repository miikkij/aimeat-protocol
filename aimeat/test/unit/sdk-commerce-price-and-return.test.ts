/**
 * @file test/unit/sdk-commerce-price-and-return.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person pays through AIMEAT.commerce and the WebMCP bridge is what they saw, and a
 *   card payment has one answer.
 *     - `expect` on buyOffer, invokeAppTool and buyPacingPack goes to the node on the line item, a call
 *       without it sends nothing new, and a refused price reaches the app with both prices;
 *     - a WebMCP tool pays the price its description named, and describes the new one after a refusal;
 *     - finishCardPayment() answers completed, completing or the node's refusal, takes the parameters out of
 *       the address after the answer, and a page that lost its connection can try again.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 56).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Body = Record<string, any>;
const OPEN = 'POST /v1/commerce/checkout-sessions';
const COMPLETE = 'POST /v1/commerce/checkout-sessions/cs-1/complete';
const READ = 'GET /v1/commerce/checkout-sessions/cs-1';

let calls: Array<{ key: string; body: Body | undefined }>;
let routes: Record<string, () => unknown>;
let page: Body;
let listing: Body;

async function load(href = 'https://shop.apps.node.test/') {
  calls = [];
  routes = {
    [OPEN]: () => ({ ok: true, data: { session: { id: 'cs-1', status: 'open' } } }),
    [COMPLETE]: () => ({ ok: true, data: { session: { id: 'cs-1', status: 'completed', receipt: {}, fulfillment: { results: [{ result: 42 }] } } } }),
    'GET /v1/wallet': () => ({ ok: true, data: { pacing_pack: { morsels: 100, price: { amount: 2_000_000, currency: 'EUR' } } } }),
  };
  const at = (url: string) => { page.location = Object.assign(new URL(url), { assign() {} }); vi.stubGlobal('location', page.location); };
  page = {
    history: { state: null, replaceState: vi.fn((_s: unknown, _t: string, url: string) => at(url)) },
    __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' },
    AIMEAT: { auth: { on() {}, off() {}, getSession: () => ({ jwt: 'test', ghii: 'alice@node.test', fetch: async (path: string, opts: RequestInit = {}) => {
      const key = `${(opts.method ?? 'GET').toUpperCase()} ${path}`;
      calls.push({ key, body: opts.body ? JSON.parse(String(opts.body)) as Body : undefined });
      const answer = routes[key];
      if (!answer) return { ok: false, status: 404, error: { code: 'NOT_FOUND', message: `no route ${key}` } };
      return answer();
    } }) } },
  };
  vi.stubGlobal('window', page);
  vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null, referrer: '' });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(listing), { status: 200 }));
  at(href);
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/commerce/index.js');
  return page.AIMEAT.commerce;
}
beforeEach(() => { listing = { tools: [] }; });
afterEach(() => { vi.unstubAllGlobals(); });

const line = () => calls.find(c => c.key === OPEN)!.body!.items[0] as Body;
const changed = (price: number, now: number) => () => ({ ok: false, status: 409, error: {
  code: 'PRICE_CHANGED', message: 'The price has changed', details: { expected: { price, currency: 'EUR' }, current: { price: now, currency: 'EUR' } },
} });

describe('the price the person saw', () => {
  it('goes to the node on the line item, as { price, currency } or as priceOf() answered it', async () => {
    const commerce = await load();
    await commerce.buyOffer('bot#bob@node.test', 'translate', { expect: { price: 1_500_000, currency: 'EUR' } });
    expect(line()).toMatchObject({ agent: 'bot#bob@node.test', offer_id: 'translate', expected_price: 1_500_000, expected_currency: 'EUR' });
    calls = [];
    await commerce.invokeAppTool({ app: 'bob/shop.html', tool: 'draw', input: { q: 1 } }, { expect: commerce.priceOf({ pricesMoney: [{ amount: 300_000, currency: 'USD' }] }) });
    expect(line()).toMatchObject({ kind: 'app-tool', tool: 'draw', expected_price: 300_000, expected_currency: 'USD' });
    calls = [];
    await commerce.buyPacingPack(2, { expect: { amount: 1_000_000, currency: 'EUR' } });
    expect(line()).toMatchObject({ kind: 'pacing-pack', quantity: 2, expected_price: 1_000_000, expected_currency: 'EUR' });
  });

  it('an item shown as free states a price of 0', async () => {
    const commerce = await load();
    await commerce.buyOffer('bot#bob@node.test', 'translate', { expect: commerce.priceOf({}) });
    expect(line().expected_price).toBe(0);
  });

  it('a purchase that names no price sends what it always sent', async () => {
    const commerce = await load();
    await commerce.buyOffer('bot#bob@node.test', 'translate');
    expect(line()).toEqual({ offer_id: 'translate', agent: 'bot#bob@node.test', quantity: 1 });
    expect(calls.map(c => c.key)).toEqual([OPEN, COMPLETE]);
  });

  it('a refused price reaches the app with its code and both prices, and nothing is completed', async () => {
    const commerce = await load();
    routes[OPEN] = changed(1_500_000, 2_000_000);
    await expect(commerce.buyOffer('bot#bob@node.test', 'translate', { expect: { price: 1_500_000, currency: 'EUR' } })).rejects.toMatchObject({
      code: 'PRICE_CHANGED', details: { expected: { price: 1_500_000 }, current: { price: 2_000_000, currency: 'EUR' } },
    });
    expect(calls.map(c => c.key)).toEqual([OPEN]);
  });
});

describe('a paid WebMCP tool', () => {
  const expose = async (payment: Body, surface: Body) => {
    listing = { tools: [{ name: 'draw', description: 'Draws', payment: { required: true, ...payment }, invoke: { url: 'https://node.test/x' } }] };
    await load();
    vi.stubGlobal('navigator', { modelContext: surface });
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/webmcp/index.js');
    await page.AIMEAT.webmcp.exposeAppTools({ owner: 'bob', appId: 'shop.html' });
  };
  const own = () => (page.AIMEAT.webmcp.tools as Body[]).find(t => t.name === 'draw')!;
  const answer = async (out: Promise<Body>) => JSON.parse((await out).content[0].text) as Body;

  it('pays the price its description named', async () => {
    await expose({ priceMoney: { amount: 1_500_000, currency: 'EUR' } }, { registerTool() {} });
    expect(own().description).toBe('[PAID: 1.5 EUR/call] Draws');
    expect(await answer(own().execute({ q: 1 }))).toMatchObject({ tool: 'draw', result: 42 });
    expect(line()).toMatchObject({ expected_price: 1_500_000, expected_currency: 'EUR' });
  });

  it('sold in two currencies it pays the euro price, as the node charges it', async () => {
    await expose({ pricesMoney: [{ amount: 1_700_000, currency: 'USD' }, { amount: 1_500_000, currency: 'EUR' }] }, { registerTool() {} });
    await own().execute({});
    expect(line()).toMatchObject({ expected_price: 1_500_000, expected_currency: 'EUR' });
  });

  it('a description with pacing alone states a price of 0', async () => {
    await expose({ tollMorsels: 3 }, { registerTool() {} });
    await own().execute({});
    expect(line().expected_price).toBe(0);
  });

  it('a changed price buys nothing, tells the agent the new one, and is in the description from then on', async () => {
    const registered: Body[] = [];
    const removed: string[] = [];
    await expose({ priceMoney: { amount: 1_500_000, currency: 'EUR' } }, {
      registerTool(t: Body) { registered.push({ name: t.name, description: t.description }); }, unregisterTool(n: string) { removed.push(n); },
    });
    routes[OPEN] = changed(1_500_000, 4_000_000);
    const said = await answer(own().execute({}));
    expect(said).toMatchObject({ tool: 'draw', code: 'PRICE_CHANGED', price: { price: 4_000_000, currency: 'EUR' } });
    expect(calls.map(c => c.key)).toEqual([OPEN]);
    expect(removed).toEqual(['draw']);
    expect(registered.at(-1)).toEqual({ name: 'draw', description: '[PAID: 4 EUR/call] Draws' });
    calls = [];
    routes[OPEN] = () => ({ ok: true, data: { session: { id: 'cs-1' } } });
    await own().execute({});
    expect(line()).toMatchObject({ expected_price: 4_000_000, expected_currency: 'EUR' });
  });

  it('a browser that refuses the name a second time keeps the tool on the page', async () => {
    const seen = new Set<string>();
    await expose({ priceMoney: { amount: 1_500_000, currency: 'EUR' } }, {
      registerTool(t: Body) { if (seen.has(t.name)) throw new Error('already registered'); seen.add(t.name); },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    routes[OPEN] = changed(1_500_000, 4_000_000);
    expect((await answer(own().execute({}))).code).toBe('PRICE_CHANGED');
    expect(own().description).toBe('[PAID: 4 EUR/call] Draws');
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('finishCardPayment() on the return page', () => {
  const BACK = 'https://shop.apps.node.test/?tab=2&aimeat_checkout=cs-1&stripe_session=cs_test_1';
  const CLEAN = 'https://shop.apps.node.test/?tab=2';
  const notOpen = (status: string) => {
    routes[COMPLETE] = () => ({ ok: false, status: 409, error: { code: 'SESSION_NOT_OPEN', message: `Checkout session is ${status}; only open sessions can change` } });
    routes[READ] = () => ({ ok: true, data: { session: { id: 'cs-1', status } } });
  };

  it('completes the checkout with the payment and cleans the address after the answer', async () => {
    const commerce = await load(BACK);
    routes[COMPLETE] = () => { expect(page.location.href).toBe(BACK); return { ok: true, data: { session: { id: 'cs-1', status: 'completed' } } }; };
    expect(await commerce.finishCardPayment()).toEqual({ id: 'cs-1', status: 'completed' });
    expect(calls[0]!.body).toEqual({ payment: { handler: 'com.stripe.checkout', instrument: 'cs_test_1' } });
    expect(page.location.href).toBe(CLEAN);
    expect(await commerce.finishCardPayment()).toBeNull();
  });

  it('a checkout the node completed itself is the purchase', async () => {
    const commerce = await load(BACK);
    notOpen('completed');
    expect(await commerce.finishCardPayment()).toEqual({ id: 'cs-1', status: 'completed' });
  });

  it('a checkout that is being completed says so', async () => {
    const commerce = await load(BACK);
    notOpen('completing');
    expect(await commerce.finishCardPayment()).toEqual({ id: 'cs-1', status: 'completing', completing: true });
    expect(page.location.href).toBe(CLEAN);
  });

  it.each(['cancelled', 'expired'])('a checkout that is %s throws the refusal of the node', async (status) => {
    const commerce = await load(BACK);
    notOpen(status);
    await expect(commerce.finishCardPayment()).rejects.toMatchObject({ code: 'SESSION_NOT_OPEN', message: `Checkout session is ${status}; only open sessions can change` });
    expect(page.location.href).toBe(CLEAN);
  });

  it('with no connection the address stays, and the next try completes the purchase', async () => {
    const commerce = await load(BACK);
    const works = routes[COMPLETE]!;
    routes[COMPLETE] = () => { throw new TypeError('Failed to fetch'); };
    await expect(commerce.finishCardPayment()).rejects.toThrow('Failed to fetch');
    expect(page.location.href).toBe(BACK);
    routes[COMPLETE] = works;
    expect((await commerce.finishCardPayment()).status).toBe('completed');
  });

  it.each(['AUTH_REQUIRED', 'INVALID_TOKEN'])('with a sign-in that has ended (%s) the address stays, and the purchase is completed after a new one', async (code) => {
    const commerce = await load(BACK);
    const works = routes[COMPLETE]!;
    // session.fetch answers the refusal of the node; it does not throw.
    routes[COMPLETE] = () => ({ ok: false, status: 401, error: { code, message: 'Sign in' } });
    await expect(commerce.finishCardPayment()).rejects.toMatchObject({ code });
    expect(page.location.href).toBe(BACK);
    routes[COMPLETE] = works;
    expect((await commerce.finishCardPayment()).status).toBe('completed');
    expect(page.location.href).toBe(CLEAN);
  });

  it('two components that ask at once complete it once and get the same answer', async () => {
    const commerce = await load(BACK);
    const [a, b] = await Promise.all([commerce.finishCardPayment(), commerce.finishCardPayment()]);
    expect(a).toEqual(b);
    expect(calls.map(c => c.key)).toEqual([COMPLETE]);
  });

  it('a person who gave up is answered so, and a membership bought without an account is left alone', async () => {
    const gaveUp = await load('https://shop.apps.node.test/?aimeat_checkout=cs-1&cancelled=1');
    expect(await gaveUp.finishCardPayment()).toEqual({ cancelled: true, id: 'cs-1' });
    expect(calls).toEqual([]);
    const guest = 'https://shop.apps.node.test/?aimeat_checkout=gm_1&stripe_session=cs_test_1';
    const other = await load(guest);
    expect(await other.finishCardPayment()).toBeNull();
    expect(page.location.href).toBe(guest);
  });

  it('a new card payment returns to the page without the earlier parameters', async () => {
    const commerce = await load('https://shop.apps.node.test/?tab=2&aimeat_checkout=cs-0&cancelled=1#pay');
    routes['POST /v1/commerce/checkout-sessions/cs-1/card'] = () => ({ ok: true, data: { url: 'https://checkout.stripe.example/x' } });
    await commerce.payByCard('cs-1', { redirect: false });
    expect(calls[0]!.body).toEqual({ return_url: CLEAN });
  });
});
