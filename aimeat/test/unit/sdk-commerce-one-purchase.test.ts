/**
 * @file test/unit/sdk-commerce-one-purchase.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two presses of one purchase button are one purchase. buyOffer(), invokeAppTool() and
 *   buyPacingPack() called again with the same content while the first call runs get the first one's
 *   answer; `allowDuplicate: true` buys each time; another content is another purchase; a call after the
 *   first one has ended, also after a failure, is a new one; a call that costs no money runs each time.
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 56, decision of 2026-12-26).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Body = Record<string, any>;
type Answer = (body: Body | undefined) => unknown;
const OPEN = 'POST /v1/commerce/checkout-sessions';
const PAY = { payment: { handler: 'test-money' } };

let calls: Array<{ key: string; body: Body | undefined }>;
let routes: Record<string, Answer>;
let page: Body;
let commerce: Body;
let session: Body;
let heard: Record<string, Array<() => void>>;
/** What the opened session costs in micro-units. */
let total: number;

const person = (ghii: string): Body => ({ jwt: 'test', ghii, fetch: async (path: string, opts: RequestInit = {}) => {
  const key = `${(opts.method ?? 'GET').toUpperCase()} ${path}`;
  const body = opts.body ? JSON.parse(String(opts.body)) as Body : undefined;
  calls.push({ key, body });
  await new Promise(r => setTimeout(r, 0));
  const complete = /^POST \/v1\/commerce\/checkout-sessions\/(cs-\d+)\/complete$/.exec(key);
  const answer = routes[complete ? 'COMPLETE' : key];
  return answer ? answer(complete ? { id: complete[1] } : body) : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: `no route ${key}` } };
} });

beforeEach(async () => {
  calls = [];
  heard = {};
  total = 1_500_000;
  let opened = 0;
  session = person('alice@node.test');
  routes = {
    [OPEN]: () => ({ ok: true, data: { session: { id: `cs-${++opened}`, status: 'open', total, currency: 'EUR' } } }),
    COMPLETE: body => ({ ok: true, data: { session: { id: body!.id, status: 'completed', receipt: { charged: total } } } }),
    'GET /v1/wallet': () => ({ ok: true, data: { pacing_pack: { morsels: 100, price: { amount: 2_000_000, currency: 'EUR' } } } }),
  };
  page = {
    location: new URL('https://shop.apps.node.test/'), __AIMEAT_SDK_CFG__: { nodeId: 'node.test', baseUrl: 'https://node.test' },
    AIMEAT: { auth: { getSession: () => session, off() {}, on: (name: string, fn: () => void) => { (heard[name] ??= []).push(fn); } } },
  };
  vi.stubGlobal('window', page);
  vi.stubGlobal('location', page.location);
  vi.stubGlobal('document', { querySelector: () => null, getElementById: () => null, referrer: '' });
  vi.stubGlobal('navigator', {});
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/commerce/index.js');
  commerce = page.AIMEAT.commerce;
});
afterEach(() => { vi.unstubAllGlobals(); });

const opens = () => calls.filter(c => c.key === OPEN);
const paid = () => calls.filter(c => c.key.endsWith('/complete'));
const twice = (call: () => Promise<Body>) => Promise.all([call(), call()]);

/** Each purchase: the call, the same with other options, and one with another content. */
const BUYS: Array<[string, (o?: Body) => Promise<Body>, () => Promise<Body>]> = [
  ['buyOffer()', o => commerce.buyOffer('bot#bob@node.test', 'translate', { ...PAY, ...o }), () => commerce.buyOffer('bot#bob@node.test', 'summarise', PAY)],
  ['invokeAppTool()', o => commerce.invokeAppTool({ app: 'bob/shop.html', tool: 'draw', input: { q: 1 } }, { ...PAY, ...o }), () => commerce.invokeAppTool({ app: 'bob/shop.html', tool: 'draw', input: { q: 2 } }, PAY)],
  ['buyPacingPack()', o => commerce.buyPacingPack(2, { ...PAY, ...o }), () => commerce.buyPacingPack(3, PAY)],
];

describe.each(BUYS)('%s', (_name, buy, buyOther) => {
  it('two presses are one purchase, and both get its answer', async () => {
    const [a, b] = await twice(() => buy());
    expect(a.id).toBe('cs-1');
    expect(b).toEqual(a);
    expect([opens().length, paid().length]).toEqual([1, 1]);
  });

  it('a press while the payment is on its way joins it, and opens no checkout', async () => {
    let end: () => void = () => {};
    const waits = new Promise<void>(r => { end = r; });
    const works = routes.COMPLETE!;
    routes.COMPLETE = async (body) => { await waits; return works(body); };
    const first = buy();
    while (!paid().length) await new Promise(r => setTimeout(r, 0));
    const second = buy();
    await new Promise(r => setTimeout(r, 5));
    end();
    expect((await second).id).toBe((await first).id);
    expect([opens().length, paid().length]).toEqual([1, 1]);
  });

  it('allowDuplicate buys each time, and does not reach the node as a field', async () => {
    const [a, b] = await twice(() => buy({ allowDuplicate: true }));
    expect(new Set([a.id, b.id]).size).toBe(2);
    expect(paid()).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain('allowDuplicate');
  });

  it('another content is another purchase', async () => {
    await Promise.all([buy(), buyOther()]);
    expect(paid()).toHaveLength(2);
    await Promise.all([buy({ note: 'for Monday' }), buy({ note: 'for Tuesday' })]);
    expect(paid()).toHaveLength(4);
  });

  it('another price the person saw is another purchase, and one price written in two ways is the same', async () => {
    await Promise.all([buy({ expect: { price: 1_500_000, currency: 'EUR' } }), buy({ expect: { price: 1_400_000, currency: 'EUR' } })]);
    expect(paid()).toHaveLength(2);
    await Promise.all([buy({ expect: { price: 1_500_000, currency: 'EUR' } }), buy({ expect: { amount: 1_500_000, currency: 'EUR', formatted: '1.50 EUR' } })]);
    expect(paid()).toHaveLength(3);
  });

  it('a press after the first purchase has ended is a new purchase', async () => {
    expect((await buy()).id).toBe('cs-1');
    expect((await buy()).id).toBe('cs-2');
    expect(paid()).toHaveLength(2);
  });

  it.each([OPEN, 'COMPLETE'])('a failure at %s reaches both presses, and the next try buys', async (step) => {
    const works = routes[step]!;
    routes[step] = () => ({ ok: false, status: 402, error: { code: 'PAYMENT_DECLINED', message: 'The card was declined' } });
    const both = await Promise.allSettled([buy(), buy()]);
    expect(both.map(r => (r as PromiseRejectedResult).reason?.code)).toEqual(['PAYMENT_DECLINED', 'PAYMENT_DECLINED']);
    expect(opens()).toHaveLength(1);
    routes[step] = works;
    expect((await buy()).status).toBe('completed');
  });

  it('the press of another person who signed in on the page is that person\'s own purchase', async () => {
    const first = buy();
    session = person('bob@node.test');
    for (const fn of heard.login ?? []) fn();
    const second = buy();
    expect((await first).id).not.toBe((await second).id);
    expect(paid()).toHaveLength(2);
  });
});

describe('a call that costs no money', () => {
  const free: Array<[string, (o?: Body) => Promise<Body>]> = [BUYS[0]!, BUYS[1]!].map(([name, buy]) => [name, buy]);

  it.each(free)('%s: two presses run it twice', async (_name, buy) => {
    total = 0;
    const [a, b] = await twice(() => buy());
    expect(new Set([a.id, b.id]).size).toBe(2);
    expect([opens().length, paid().length]).toEqual([2, 2]);
  });

  it.each(free)('%s shown as free: two presses are two calls of their own from the start', async (_name, buy) => {
    total = 0;
    for (const expected of [null, { price: 0, currency: 'EUR' }]) {
      calls = [];
      const both = twice(() => buy({ expect: expected }));
      await Promise.resolve();
      expect(opens()).toHaveLength(2);
      const [a, b] = await both;
      expect(a.id).not.toBe(b.id);
    }
  });

  it('a priced tool that the person\'s contract carries is one call for two presses', async () => {
    total = 0;
    await twice(() => BUYS[1]![1]({ expect: { price: 1_500_000, currency: 'EUR' } }));
    expect(paid()).toHaveLength(1);
  });
});

it('an app tool on a node that sells none says so to both presses', async () => {
  routes[OPEN] = () => ({ ok: false, status: 422, error: { code: 'UNKNOWN_ITEM_KIND', message: 'no such kind' } });
  const both = await Promise.allSettled([BUYS[1]![1](), BUYS[1]![1]()]);
  expect(both.map(r => (r as PromiseRejectedResult).reason?.code)).toEqual(['APP_TOOL_NOT_AVAILABLE', 'APP_TOOL_NOT_AVAILABLE']);
});

it('a node without a pacing pack says so to both presses, and the next try asks again', async () => {
  routes['GET /v1/wallet'] = () => ({ ok: true, data: {} });
  const both = await Promise.allSettled([commerce.buyPacingPack(1), commerce.buyPacingPack(1)]);
  expect(both.map(r => (r as PromiseRejectedResult).reason?.code)).toEqual(['PACING_PACK_UNAVAILABLE', 'PACING_PACK_UNAVAILABLE']);
  await expect(commerce.buyPacingPack(1)).rejects.toMatchObject({ code: 'PACING_PACK_UNAVAILABLE' });
  expect(calls.filter(c => c.key === 'GET /v1/wallet')).toHaveLength(2);
});
