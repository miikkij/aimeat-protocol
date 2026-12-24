/**
 * @file test/unit/ucp-guest-money.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The guest checkout (commerce/ucp-guest-checkout.ts, commerce/ucp-guest-session.ts) on the
 *   real storage, the real Stripe handler and a stand-in for Stripe: a payment ends in an order, a
 *   refund or a record; what is charged is what the claimed checkout holds; a changed price is refused;
 *   a checkout opened signed takes signed calls only; and no stranger uses up a seller's checkouts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ucp-guest-money.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (F-b05bb53981, F-2312a46215, F-8cb5cbeb36, F-74227e8da0, F-a16734915b).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
/** The order snapshots the platform's webhook received, and what it does while it receives one. */
const hooks: Array<{ line_items: Array<{ id: string; status: string }> }> = [];
let whileReceiving: (() => Promise<void>) | null = null;
const PROFILE = 'https://platform.example/ucp.json';
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    if (url.startsWith('https://api.stripe.com/')) return stripe.fetch(url, init);
    if (url === 'https://platform.example/hooks') {
      hooks.push(JSON.parse(String(init.body)) as never);
      const act = whileReceiving; whileReceiving = null;
      if (act) await act();
      return new Response('{}', { status: 200 });
    }
    return new Response(JSON.stringify({ ucp: { version: '2026-08-25', capabilities: { 'dev.ucp.shopping.order': [{ config: { webhook_url: 'https://platform.example/hooks' } }] } }, keys: [] }), { status: 200 });
  },
}));

const { checkoutShop, recordOf, noticesOf, ALICE, CAROL } = await import('../helpers/checkout-fixture.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const g = await import('../../src/commerce/ucp-guest-checkout.js');
type Shop = Awaited<ReturnType<typeof checkoutShop>>;
type Session = Awaited<ReturnType<typeof g.createGuestCheckout>>;

let shop: Shop;
const prices = new Map<string, number>();
beforeEach(async () => {
  stripe.reset(); hooks.length = 0; whileReceiving = null; prices.clear();
  shop = await checkoutShop();
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const b64 = (v: string): string => Buffer.from(v, 'base64url').toString('base64');
  await shop.storage.setNodeKey(b64((publicKey.export({ format: 'jwk' }) as { x: string }).x), b64((privateKey.export({ format: 'jwk' }) as { d: string }).d));
  registerSellableResolver({
    kind: 'offer',
    async resolve(_s, _c, ref) {
      const offerId = ref.offer_id ?? '';
      return { kind: 'offer', agentGaii: `claude#${ALICE}`, agentName: 'claude', offerId, title: `The ${offerId}`, sellerOwner: 'alice', sellerGhii: ALICE, unitPrice: prices.get(offerId) ?? 5_000_000, tollMorsels: 0 };
    },
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const lines = (...things: string[]) => things.map((t) => ({ item: { id: `offer:claude#${ALICE}:${t}` }, quantity: 1 }));
const open = (things: string[], email = 'erin@example.com', extra: Record<string, unknown> = {}): Promise<Session> =>
  g.createGuestCheckout(shop.storage, shop.config, { profileUrl: PROFILE, lineItems: lines(...things), buyer: { email }, currency: 'EUR', ...extra });
const card = (token = 'spt_erin1234') => ({ instruments: [{ selected: true, credential: { type: 'stripe_payment_token', token } }] });
const complete = (id: string, token?: string) => g.completeGuestCheckout(shop.storage, shop.config, id, PROFILE, card(token)).then(
  (s) => ({ ok: true as const, session: s }), (e: { code?: string; message: string }) => ({ ok: false as const, code: e.code, message: e.message }));
const stored = async (id: string) => (await shop.storage.getMemory(ALICE, `commerce.ucp.session.${id}`))!.value as unknown as Session;
const orders = () => recordOf(shop.storage, ALICE, 'commerce.order.');
const charges = () => stripe.calls.filter((c) => c.method === 'POST' && c.path === 'payment_intents').length;
const upkeep = async (minutesLater: number) => { await g.sweepStuckCheckouts(shop.storage, shop.config, Date.now() + minutesLater * 60_000); };
/** Fail every write of a key that starts with `prefix`, until it is released. */
function writesFail(prefix: string): { end: () => void } {
  let on = true;
  const real = { set: shop.storage.setMemory.bind(shop.storage), ver: shop.storage.setMemoryIfVersion.bind(shop.storage), abs: shop.storage.createMemoryIfAbsent.bind(shop.storage) };
  const stop = (r: { key: string }): void => { if (on && r.key.startsWith(prefix)) throw new Error('disk full'); };
  vi.spyOn(shop.storage, 'setMemory').mockImplementation(async (r) => { stop(r); return real.set(r); });
  vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { stop(r); return real.ver(r, v); });
  vi.spyOn(shop.storage, 'createMemoryIfAbsent').mockImplementation(async (r) => { stop(r); return real.abs(r); });
  return { end: () => { on = false; } };
}
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('a guest payment ends in an order, a refund or a record', () => {
  it('use kept: a guest buys, the seller gets the order, its task and the money, once', async () => {
    const s = await open(['map']);
    const done = await complete(s.id);
    expect(done).toMatchObject({ ok: true, session: { status: 'completed' } });
    expect((await orders()).map((o) => [o.status, o.total, (o.fulfillment as { taskIds: string[] }).taskIds.length])).toEqual([['completed', 5_000_000, 1]]);
    expect(stripe.held()).toBe(500);
    expect(await recordOf(shop.storage, CAROL, 'commerce.platform-fee.')).toHaveLength(1);
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'checkout_closed' });
    expect(charges()).toBe(1);
  });

  it('an order that cannot be written now is written by the upkeep, and nothing is charged again', async () => {
    const s = await open(['map']);
    const broken = writesFail('commerce.order.');
    expect(await complete(s.id)).toMatchObject({ ok: false, message: 'disk full' });
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'checkout_locked' });
    broken.end();
    await upkeep(6);
    expect((await stored(s.id)).status).toBe('completed');
    expect(await orders()).toHaveLength(1);
    expect(await recordOf(shop.storage, CAROL, 'commerce.platform-fee.')).toHaveLength(1);
    expect([charges(), stripe.held()]).toEqual([1, 500]);
    await upkeep(12);
    expect(await orders()).toHaveLength(1);
  });

  it('an order that cannot be written for an hour is refunded, and is not written afterwards', async () => {
    const s = await open(['map']);
    const broken = writesFail('commerce.order.');
    await complete(s.id);
    await upkeep(61);
    expect(stripe.held()).toBe(0);
    expect(await stored(s.id)).toMatchObject({ status: 'canceled', lastError: { code: 'payment_failed' } });
    broken.end();
    await upkeep(70);
    expect(await orders()).toHaveLength(0);
  });

  it('a payment the checkout cannot keep is refunded, and the next try charges once', async () => {
    const s = await open(['map']);
    const real = stripe.fetch.bind(stripe);
    let broken: { end: () => void } | null = null;
    vi.spyOn(stripe, 'fetch').mockImplementation(async (url, init) => {
      const answer = await real(url, init);
      if (url.endsWith('/payment_intents') && !broken) broken = writesFail('commerce.ucp.session.');
      return answer;
    });
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'payment_failed', message: expect.stringContaining('refunded') });
    expect(stripe.held()).toBe(0);
    broken!.end();
    await upkeep(11);
    expect((await stored(s.id)).status).toBe('ready_for_complete');
    expect(await complete(s.id, 'spt_erin5678')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(await orders()).toHaveLength(1);
  });

  it('a charge with no answer is asked about again, not made twice', async () => {
    const s = await open(['map']);
    stripe.failures.push({ match: /^POST payment_intents$/, how: 'lost', times: 2 });
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'payment_failed' });
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toHaveLength(1);
    expect(await noticesOf(shop.storage, ALICE)).toHaveLength(1);
    expect(await complete(s.id, 'spt_erin5678')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
  });

  it('a completion that stopped while it was charging opens again, and the next one finds the charge', async () => {
    const s = await open(['map']);
    const real = stripe.fetch.bind(stripe);
    let reached: () => void = () => undefined;
    const charged = new Promise<void>((r) => { reached = r; });
    // The provider takes the money and the process never hears of it: the completion stays where it was.
    const spy = vi.spyOn(stripe, 'fetch').mockImplementation(async (url, init) => {
      if (!url.endsWith('/payment_intents')) return real(url, init);
      await real(url, init);
      reached();
      return new Promise<Response>(() => undefined);
    });
    void complete(s.id);
    await charged;
    spy.mockRestore();
    await upkeep(6);
    expect((await stored(s.id)).status).toBe('complete_in_progress');
    await upkeep(11);
    expect((await stored(s.id)).status).toBe('ready_for_complete');
    expect(await recordOf(shop.storage, ALICE, 'commerce.possible.')).toHaveLength(1);
    expect(await complete(s.id, 'spt_erin5678')).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(500);
    expect(await orders()).toHaveLength(1);
  });

  it('a deactivated seller sells nothing: neither a new checkout nor an open one charges', async () => {
    const s = await open(['map']);
    await shop.closeSeller(true);
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'item_unavailable' });
    await expect(open(['map'])).rejects.toMatchObject({ code: 'item_unavailable' });
    expect(charges()).toBe(0);
    await shop.closeSeller(false);
    expect(await complete(s.id)).toMatchObject({ ok: true });
  });
});

describe('what is charged is what the claimed checkout holds', () => {
  it('a change that lands before the claim is in the order', async () => {
    const s = await open(['map']);
    // The completion has read the checkout; the update lands before it claims it.
    const real = shop.storage.setMemoryIfVersion.bind(shop.storage);
    let done = false;
    vi.spyOn(shop.storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => {
      if (!done && r.key.startsWith('commerce.ucp.session.')) {
        done = true;
        await g.updateGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { lineItems: lines('map', 'globe'), buyer: { email: 'dave@example.com' } });
      }
      return real(r, v);
    });
    expect(await complete(s.id)).toMatchObject({ ok: true });
    const [order] = await orders();
    expect(order).toMatchObject({ total: 10_000_000, guest: { email: 'dave@example.com' } });
    expect(stripe.held()).toBe(1000);
  });

  it('a refused completion does not open a checkout that was completed or canceled meanwhile', async () => {
    const s = await open(['map']);
    const real = shop.storage.getMemory.bind(shop.storage);
    let read = 0;
    vi.spyOn(shop.storage, 'getMemory').mockImplementation(async (o, k) => {
      const rec = await real(o, k);
      if (k === `commerce.ucp.session.${s.id}` && ++read === 1) {
        vi.mocked(shop.storage.getMemory).mockImplementation(real);
        await g.cancelGuestCheckout(shop.storage, shop.config, s.id, PROFILE);
      }
      return rec;
    });
    await expect(g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, {})).rejects.toMatchObject({ httpStatus: 200 });
    expect((await stored(s.id)).status).toBe('canceled');
  });

  it('a price that changed since the platform read it is refused; the next completion charges the new one', async () => {
    const s = await open(['map']);
    prices.set('map', 9_000_000);
    expect(await complete(s.id)).toMatchObject({ ok: false, code: 'price_changed' });
    expect(charges()).toBe(0);
    const now = await stored(s.id);
    expect(now).toMatchObject({ status: 'ready_for_complete', lines: [{ unitPrice: 9_000_000 }] });
    expect(await complete(s.id)).toMatchObject({ ok: true });
    expect(stripe.held()).toBe(900);
  });
});

describe('who may call a checkout, and how many one caller opens', () => {
  const signed = (address = 'a') => ({ signed: true, address });
  const unsigned = (address = 'a') => ({ signed: false, address });

  it('a checkout opened signed refuses every unsigned call, and its order id does not follow from its id', async () => {
    const s = await open(['map'], 'erin@example.com', { caller: signed() });
    const refused = { httpStatus: 401, code: 'signature_missing' };
    await expect(g.readGuestCheckout(shop.storage, shop.config, s.id, PROFILE, unsigned())).rejects.toMatchObject(refused);
    await expect(g.updateGuestCheckout(shop.storage, shop.config, s.id, PROFILE, { lineItems: lines('globe'), caller: unsigned() })).rejects.toMatchObject(refused);
    await expect(g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, card(), unsigned())).rejects.toMatchObject(refused);
    await expect(g.cancelGuestCheckout(shop.storage, shop.config, s.id, PROFILE, unsigned())).rejects.toMatchObject(refused);
    expect(await stored(s.id)).toMatchObject({ status: 'ready_for_complete', lines: [{ offerId: 'map' }] });
    const done = await g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, card(), signed());
    expect(done.status).toBe('completed');
    expect(done.orderId!.slice(-32)).not.toBe(s.id.slice(-32));
    expect(g.sellerOfOrderId(done.orderId!, shop.config)).toBe(ALICE);
  });

  it('strangers without a signature leave room for a platform that signs, and one address leaves room for another', async () => {
    const own = async (address: string, n: number) => { for (let i = 0; i < n; i++) await open(['map'], 'erin@example.com', { caller: unsigned(address) }); };
    await own('stranger-1', 100);
    await expect(open(['map'], undefined, { caller: unsigned('stranger-1') })).rejects.toMatchObject({ code: 'rate_limited' });
    for (const a of ['2', '3', '4', '5']) await own(`stranger-${a}`, 100);
    await expect(open(['map'], undefined, { caller: unsigned('stranger-6') })).rejects.toMatchObject({ code: 'rate_limited' });
    const s = await open(['map'], 'erin@example.com', { caller: signed('platform') });
    expect((await g.completeGuestCheckout(shop.storage, shop.config, s.id, PROFILE, card(), signed('platform'))).status).toBe('completed');
    expect((await stored(s.id)).opener, 'the address is kept as a digest').toMatch(/^[0-9a-f]{16}$/);
  }, 120_000);
});

describe('an order\'s tasks and webhooks', () => {
  it('a finished task marks its own line, also when an earlier line has no task', async () => {
    const s = await open(['map', 'globe']);
    const real = shop.storage.createAgentTask.bind(shop.storage);
    vi.spyOn(shop.storage, 'createAgentTask').mockImplementationOnce(async () => { throw new Error('busy'); }).mockImplementation(real);
    const done = await complete(s.id);
    if (!done.ok) throw new Error(done.message);
    const [order] = await orders() as unknown as Array<{ id: string; fulfillment: { taskIds: string[] } }>;
    expect(order!.fulfillment.taskIds).toHaveLength(1);
    await g.onUcpTaskDone(shop.storage, shop.config, { id: order!.fulfillment.taskIds[0], ownerGaii: ALICE, scope: [{ name: 'commerce_session', value: order!.id, type: 'text' }] } as never);
    expect(((await orders())[0]!.ucpOrder as { fulfilled: Record<string, number> }).fulfilled).toEqual({ li_2: 1 });
  });

  it('a webhook queued while another is being received is sent too', async () => {
    const s = await open(['map']);
    whileReceiving = async () => {
      const [order] = await orders() as unknown as Array<{ id: string; fulfillment: { taskIds: string[] } }>;
      // The send this starts sees nothing of the one in flight; it is stopped here, so only the record remains.
      const send = vi.spyOn(shop.storage, 'getNodeKey').mockRejectedValueOnce(new Error('stopped'));
      await g.onUcpTaskDone(shop.storage, shop.config, { id: order!.fulfillment.taskIds[0], ownerGaii: ALICE, scope: [{ name: 'commerce_session', value: order!.id, type: 'text' }] } as never);
      await settle();
      send.mockRestore();
    };
    await complete(s.id);
    await settle(); await settle();
    const pending = await shop.storage.listMemory(ALICE, { prefix: 'commerce.ucp.pending.' });
    expect(pending, 'the newer snapshot was deleted with the one that was sent').toHaveLength(1);
  });
});
