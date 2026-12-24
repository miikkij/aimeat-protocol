/**
 * @file test/unit/full-refund-ends-orders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment that went back to the buyer in full ends the undelivered tasks of the order it paid
 *   for: a checkout's offer task, and an order an AI shopping agent placed. Work that was delivered stays
 *   delivered, a part of the payment ends nothing, and no other order's task is touched
 *   (Jouni, 2026-12-24).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/full-refund-ends-orders.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CheckoutSessionRecord } from '../../src/commerce/types.js';
import { createFulfillmentTask } from '../../src/commerce/fulfillment.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';

const NODE = 'aimeat-test-001-shop';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const AGENT = `painter#alice@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let hook: Awaited<ReturnType<typeof stripeWebhook>>;

const line = (offerId: string) => ({ kind: 'offer' as const, agent: AGENT, offerId, quantity: 1, title: `Work ${offerId}`, unitPrice: 5_000_000 });
const put = (ownerGaii: string, key: string, value: unknown) => {
  const at = new Date().toISOString();
  return storage.setMemory({ key, ownerGaii, value: value as Record<string, unknown>, visibility: 'owner', tags: ['commerce'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

/** An order of alice's with one task for each offer, as a checkout leaves it. `buyer` '' is a buyer without an account. */
async function order(id: string, payment: string, offers: string[], buyer = BOB): Promise<string[]> {
  const at = new Date().toISOString();
  const rec = {
    id, status: 'completed', buyerOwner: buyer ? 'bob' : '', buyerGhii: buyer, buyerIdentity: buyer || 'A chatgpt agent for a buyer',
    sellerOwner: 'alice', sellerGhii: ALICE, items: offers.map(line), currency: 'EUR', total: 5_000_000 * offers.length,
    receipt: { handler: buyer ? 'com.stripe.card' : 'com.stripe.acs', charged: 5_000_000 * offers.length, earned: 5_000_000 * offers.length, fee: 0, trackingCode: payment },
    createdAt: at, updatedAt: at, expiresAt: at,
  } as unknown as CheckoutSessionRecord;
  const taskIds: string[] = [];
  for (const item of rec.items) taskIds.push(await createFulfillmentTask(storage, rec, item));
  rec.fulfillment = { taskIds };
  await put(ALICE, `commerce.order.${id}`, rec);
  if (buyer) await put(buyer, `commerce.session.${id}`, rec);
  return taskIds;
}
const statusOf = async (id: string) => (await storage.getAgentTask(id))?.status;
const setStatus = async (id: string, status: 'active' | 'done') => storage.updateAgentTask(id, { status, updatedAt: new Date().toISOString() });
const refund = (payment: string, whole = true) => hook.deliver('charge.refunded', {
  id: `ch_${payment}`, payment_intent: payment, amount: 1000, amount_captured: 1000, amount_refunded: whole ? 1000 : 400, refunded: whole, currency: 'eur',
});
const read = async (ghii: string, key: string) => (await storage.getMemory(ghii, key))?.value as unknown as CheckoutSessionRecord;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  hook = await stripeWebhook(storage, config, 'alice');
});
afterEach(() => hook.close());

describe('a full refund of a paid order', () => {
  it('ends the task that is not delivered, and leaves the delivered one', async () => {
    const [waiting, working, delivered] = await order('chk-1', 'pi_1', ['a', 'b', 'c']) as [string, string, string];
    await setStatus(working, 'active');
    await setStatus(delivered, 'done');
    const answer = await refund('pi_1');
    expect(answer.status).toBe(200);
    expect(await Promise.all([waiting, working, delivered].map(statusOf))).toEqual(['declined', 'declined', 'done']);
    expect(String(answer.data.detail)).toContain('undelivered order tasks ended: 2');
    // The agent reads why, and the seller and the buyer read it on the order.
    const { events } = await storage.listTaskEvents(waiting);
    expect(events.map(e => e.type)).toContain('declined');
    for (const [who, key] of [[ALICE, 'commerce.order.chk-1'], [BOB, 'commerce.session.chk-1']] as const) {
      expect((await read(who, key)).fulfillment?.ended).toMatchObject({ taskIds: [waiting, working], why: 'refund' });
    }
  });

  it('ends the task of an order an AI shopping agent placed', async () => {
    const [task] = await order('cs_test_agent01', 'pi_2', ['a'], '') as [string];
    expect((await refund('pi_2')).status).toBe(200);
    expect(await statusOf(task)).toBe('declined');
  });

  it('a lost chargeback ends it as well', async () => {
    const [task] = await order('chk-3', 'pi_3', ['a']) as [string];
    const r = await hook.deliver('charge.dispute.closed', { id: 'dp_1', payment_intent: 'pi_3', charge: 'ch_pi_3', amount: 500, status: 'lost', currency: 'eur' });
    expect(r.status).toBe(200);
    expect(await statusOf(task)).toBe('declined');
    expect((await read(ALICE, 'commerce.order.chk-3')).fulfillment?.ended?.why).toBe('chargeback');
  });

  it('reported again it changes nothing', async () => {
    const [task] = await order('chk-4', 'pi_4', ['a']) as [string];
    await refund('pi_4');
    const first = await read(ALICE, 'commerce.order.chk-4');
    await refund('pi_4');
    expect((await storage.listTaskEvents(task)).events.filter(e => e.type === 'declined')).toHaveLength(1);
    expect((await read(ALICE, 'commerce.order.chk-4')).fulfillment).toEqual(first.fulfillment);
  });
});

describe('what a refund leaves', () => {
  it('a part of the payment ends no task', async () => {
    const [task] = await order('chk-5', 'pi_5', ['a']) as [string];
    await refund('pi_5', false);
    expect(await statusOf(task)).toBe('queued');
  });

  it('another order of the same seller keeps its task', async () => {
    const [mine] = await order('chk-6', 'pi_6', ['a']) as [string];
    const [other] = await order('chk-7', 'pi_7', ['a']) as [string];
    await refund('pi_6');
    expect([await statusOf(mine), await statusOf(other)]).toEqual(['declined', 'queued']);
  });

  it('an order that names a task of another account does not end that task', async () => {
    const [task] = await order('chk-8', 'pi_8', ['a']) as [string];
    // The order is the seller's own record: a task id written into it by hand opens nothing.
    const at = new Date().toISOString();
    const base = (await storage.getAgentTask(task))!;
    const foreign = await storage.createAgentTask({ ...base, id: 'carols-task', ownerGaii: `carol@${NODE}`, agentGaii: `writer#carol@${NODE}`, createdAt: at, updatedAt: at });
    const rec = await read(ALICE, 'commerce.order.chk-8');
    await put(ALICE, 'commerce.order.chk-8', { ...rec, fulfillment: { taskIds: [task, foreign.id] } });
    await refund('pi_8');
    expect([await statusOf(task), await statusOf(foreign.id)]).toEqual(['declined', 'queued']);
  });
});
