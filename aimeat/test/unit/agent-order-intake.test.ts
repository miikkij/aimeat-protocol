/**
 * @file test/unit/agent-order-intake.test.ts
 * @description An AI shopping agent's order through Stripe's Agentic Commerce Suite becoming the
 *   seller's order here (commerce/agent-order-intake.ts), against a stand-in for Stripe: the session
 *   is read with the documented expansion and version, a line is matched to the seller's product by
 *   its feed id, the order and one fulfilment task are written once, the purchase is counted under
 *   the agent, and a checkout that is not from the feed is left alone.
 * @version-history
 *   2026-12-13 — The fake storage answers getAgentsByOwner and the catalog mock ownPublicManifests: the
 *     listing reads the owner's own agents and manifests (finding F-72cdbc0389). No assertion changed.
 *   v1.1.1 — 2026-12-06 — A Stripe payment handler is registered, as on a node that sells: a product
 *     is listed only in a currency a payment handler here takes (services/visibility/merchant-feed.ts).
 *   v1.1.0 — 2026-10-10 — Two concurrent deliveries create one set of tasks (secaudit 2026-10-10 I1).
 *   v1.0.0 — 2026-10-08 — Initial (AI visibility, layer E).
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';

beforeAll(() => { registerPaymentHandler({ id: 'com.stripe.spt', currencies: ['USD', 'EUR'] } as unknown as PaymentHandler); });

const fetched: Array<{ url: string; headers: Record<string, string> }> = [];
let stripeSession: Record<string, unknown> = {};
const tasks: Array<{ item: { kind: string; agent: string; offerId: string }; assignee?: string }> = [];
const purchases: Array<Record<string, unknown>> = [];

vi.mock('../../src/utils/url-validator.js', () => ({
  safeFetch: async (url: string, init: { headers?: Record<string, string> }) => {
    fetched.push({ url, headers: init.headers ?? {} });
    return new Response(JSON.stringify(stripeSession), { status: 200 });
  },
}));
vi.mock('../../src/commerce/app-tool-catalog.js', () => ({ listPricedAppTools: async () => [], ownPublicManifests: async () => [] }));
vi.mock('../../src/commerce/fulfillment.js', () => ({
  createFulfillmentTask: async (_s: unknown, _o: unknown, item: { kind: string; agent: string; offerId: string }, assignee?: string) => {
    tasks.push({ item, assignee });
    return `task-${tasks.length}`;
  },
}));
vi.mock('../../src/services/account/events.js', () => ({ recordAccountEvent: async () => undefined }));
vi.mock('../../src/services/visibility/visibility-counter.js', () => ({ recordPurchase: (_s: unknown, _c: unknown, p: Record<string, unknown>) => { purchases.push(p); } }));

const { intakeAgentOrder, ACS_STRIPE_VERSION } = await import('../../src/commerce/agent-order-intake.js');
const { feedIdOf } = await import('../../src/services/visibility/merchant-feed.js');

const SELLER = 'shop@node-1';
const AGENT = 'vendor#shop@node-1';
const SKU = `offer:${AGENT}:audit`;

function fakeStorage() {
  const mem = new Map<string, { value: unknown; key: string; ownerGaii: string; version: number; createdAt: string }>();
  const put = (ownerGaii: string, key: string, value: unknown) => mem.set(`${ownerGaii}|${key}`, { value, key, ownerGaii, version: 1, createdAt: '' });
  put(SELLER, 'commerce.psp', { secretKey: 'sk_test_owner' });
  put(AGENT, 'agents.vendor.offers', { offers: [{ id: 'audit', title: 'Audit', ask: 'An audit.', priceMoney: { amount: 19_990_000, currency: 'USD' }, visibility: 'public' }] });
  return {
    mem,
    getMemory: async (o: string, k: string) => mem.get(`${o}|${k}`) ?? null,
    setMemory: async (r: { ownerGaii: string; key: string; value: unknown }) => { put(r.ownerGaii, r.key, r.value); return r; },
    createMemoryIfAbsent: async (r: { ownerGaii: string; key: string; value: unknown }) => {
      if (mem.has(`${r.ownerGaii}|${r.key}`)) return null;
      put(r.ownerGaii, r.key, r.value);
      return r;
    },
    listAllMemory: async ({ prefix }: { prefix: string }) => ({ items: [...mem.values()].filter((r) => r.key.startsWith(prefix)) }),
    // The owner's agents: the listing reads each agent's offers (finding F-72cdbc0389).
    getAgentsByOwner: async (owner: string) => (owner === 'shop' ? [{ gaii: AGENT, name: 'vendor', owner: 'shop' }] : []),
    getOwner: async () => ({ name: 'shop', displayName: 'Shop' }),
    // The order is written in a transaction, while the seller's account stands.
    getGHII: async () => ({ ghii: SELLER, createdAt: '2026-01-01T00:00:00.000Z' }),
    transaction: async <T>(work: () => Promise<T>) => work(),
    savepoint: async <T>(work: () => Promise<T>) => work(),
    withAccounts: async <T>(_accounts: readonly string[], work: () => Promise<T>) => work(),
  };
}
const config = { baseUrl: 'https://place.example', encryptionKey: null, totpSecretEncryptionKey: null } as never;

beforeEach(() => { fetched.length = 0; tasks.length = 0; purchases.length = 0; });

describe('intakeAgentOrder', () => {
  it('turns a session whose line names a feed id into one order and one task, counted under the agent', async () => {
    const storage = fakeStorage();
    stripeSession = {
      id: 'cs_test_abc123', currency: 'usd', amount_total: 3998,
      customer_details: { email: 'buyer@example.com', name: 'Pat Buyer' },
      payment_intent: { id: 'pi_1', agent_details: { name: 'Microsoft Copilot' } },
      line_items: { data: [
        { quantity: 2, price: { external_reference: feedIdOf(SKU), unit_amount: 1999 } },
        { quantity: 1, price: { external_reference: 'someone-elses-product', unit_amount: 500 } },
      ] },
    };
    const r = await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_abc123' }, 'evt_1');
    expect(r).toMatchObject({ action: 'agent_order', orderId: 'cs_test_abc123', taskIds: ['task-1'] });
    expect(fetched[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions/cs_test_abc123?expand[]=line_items.data.price.product&expand[]=payment_intent');
    expect(fetched[0]!.headers).toMatchObject({ Authorization: 'Bearer sk_test_owner', 'Stripe-Version': ACS_STRIPE_VERSION });
    expect(tasks).toEqual([{ item: expect.objectContaining({ kind: 'offer', agent: AGENT, offerId: 'audit', quantity: 2, unitPrice: 19_990_000 }), assignee: undefined }]);
    const order = (await storage.getMemory(SELLER, 'commerce.order.cs_test_abc123'))!.value as Record<string, any>;
    expect(order).toMatchObject({ status: 'completed', total: 39_980_000, currency: 'USD', guest: { source: 'stripe-acs', platform: 'copilot', email: 'buyer@example.com' } });
    expect(order.buyerIdentity).toContain('copilot agent for Pat Buyer <buyer@example.com>');
    expect(purchases).toEqual([expect.objectContaining({ channel: 'ai', family: 'copilot', via: 'agent', amount: 39_980_000, currency: 'USD' })]);
  });

  it('does nothing twice for the same session', async () => {
    const storage = fakeStorage();
    stripeSession = { id: 'cs_test_twice1', currency: 'usd', amount_total: 1999, line_items: { data: [{ quantity: 1, price: { external_reference: feedIdOf(SKU), unit_amount: 1999 } }] } };
    await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_twice1' }, 'evt_1');
    const again = await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_twice1' }, 'evt_2');
    expect(again.action).toBe('already_taken');
    expect(tasks).toHaveLength(1);
    expect(purchases).toHaveLength(1);
  });

  it('creates one set of tasks when two deliveries of the same session run at once (secaudit 2026-10-10 I1)', async () => {
    const storage = fakeStorage();
    stripeSession = { id: 'cs_test_race01', currency: 'usd', amount_total: 1999, line_items: { data: [{ quantity: 1, price: { external_reference: feedIdOf(SKU), unit_amount: 1999 } }] } };
    const [a, b] = await Promise.all([
      intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_race01' }, 'evt_1'),
      intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_race01' }, 'evt_1'),
    ]);
    expect([a.action, b.action].sort()).toEqual(['agent_order', 'already_taken']);
    expect(tasks).toHaveLength(1);
    expect(purchases).toHaveLength(1);
    const order = (await storage.getMemory(SELLER, 'commerce.order.cs_test_race01'))!.value as Record<string, any>;
    expect(order.fulfillment).toEqual({ taskIds: ['task-1'] });
  });

  it('takes no order for a session Stripe says is not paid yet, and takes it once when it is paid (secaudit2026oct22)', async () => {
    const storage = fakeStorage();
    const line = { quantity: 1, price: { external_reference: feedIdOf(SKU), unit_amount: 1999 } };
    stripeSession = { id: 'cs_test_late01', payment_status: 'unpaid', currency: 'usd', amount_total: 1999, line_items: { data: [line] } };
    const early = await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_late01' }, 'evt_completed');
    expect(early.action).toBe('not_yet_paid');
    expect(tasks).toHaveLength(0);
    expect(purchases).toHaveLength(0);
    expect(storage.mem.has(`${SELLER}|commerce.order.cs_test_late01`)).toBe(false);
    // checkout.session.async_payment_succeeded for the same session: Stripe now reads it as paid.
    stripeSession = { ...stripeSession, payment_status: 'paid' };
    const paid = await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_late01' }, 'evt_async_ok');
    expect(paid).toMatchObject({ action: 'agent_order', orderId: 'cs_test_late01', taskIds: ['task-1'] });
    const again = await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_late01' }, 'evt_async_ok');
    expect(again.action).toBe('already_taken');
    expect(tasks).toHaveLength(1);
    expect(purchases).toHaveLength(1);
  });

  it('takes a paid session, and one that needed no payment, at once', async () => {
    const storage = fakeStorage();
    const line = { quantity: 1, price: { external_reference: feedIdOf(SKU), unit_amount: 1999 } };
    stripeSession = { id: 'cs_test_paid01', payment_status: 'paid', currency: 'usd', amount_total: 1999, line_items: { data: [line] } };
    expect((await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_paid01' }, 'evt_5')).action).toBe('agent_order');
    stripeSession = { id: 'cs_test_free01', payment_status: 'no_payment_required', currency: 'usd', amount_total: 0, line_items: { data: [line] } };
    expect((await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_free01' }, 'evt_6')).action).toBe('agent_order');
  });

  it('leaves alone a checkout whose lines name no product of the feed, and an id that is not a session', async () => {
    const storage = fakeStorage();
    stripeSession = { id: 'cs_test_other1', currency: 'usd', amount_total: 500, line_items: { data: [{ quantity: 1, price: { external_reference: 'tshirt-42', unit_amount: 500 } }] } };
    expect((await intakeAgentOrder(storage as never, config, SELLER, { id: 'cs_test_other1' }, 'evt_3')).action).toBe('not_an_agent_order');
    expect((await intakeAgentOrder(storage as never, config, SELLER, { id: '../../v1/account' }, 'evt_4')).action).toBe('not_an_agent_order');
    expect(tasks).toHaveLength(0);
    expect(storage.mem.has(`${SELLER}|commerce.order.cs_test_other1`)).toBe(false);
  });
});
