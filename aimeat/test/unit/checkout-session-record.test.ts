/**
 * @file test/unit/checkout-session-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored checkout session (commerce.session.{id}) carries a lifetime while it is
 *   unfinished and keeps none once completed, on every writer of the record; a line's input and the
 *   whole record answer to the memory value limit (413); opening one is counted
 *   against the account (429); and the buyer removes an unfinished session, through the checkout
 *   service and through the memory delete code path, while a completed or completing one is kept
 *   with the reason. Usage cases: open, change, cancel, expire, a refused completion and a completed
 *   one, all as before. A spy rail stands in for the payment rail; nothing leaves the process.
 * @usage cd aimeat && pnpm exec vitest run test/unit/checkout-session-record.test.ts
 * @version-history
 *   2026-12-22 -- A session past the key limit opens (security review portion 34).
 *   2026-11-28 -- Initial (secaudit2026nov26).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { registerSellableResolver } from '../../src/commerce/sellable-resolvers.js';
import {
  cancelSession, completeSession, createSession, getSession, updateSessionItems, removeSession,
} from '../../src/commerce/session-service.js';
import { rememberCardPage } from '../../src/commerce/session-claim.js';
import { deleteMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { isOwnerRemovableServiceKey } from '../../src/utils/reserved-keys.js';
import type { CheckoutSessionRecord, PaymentHandler } from '../../src/commerce/types.js';

const NODE = 'unit-session-record';
let storage: Storage;
let config: AimeatConfig;
let seenDuringFulfil: Array<number | null | undefined> = [];

registerPaymentHandler({
  id: 'spy.record', title: 'spy rail', currencies: ['EUR'],
  async collect(_ctx: unknown, args: { instrument?: unknown }) {
    if (args.instrument === 'decline') throw Object.assign(new Error('declined'), { code: 'PAYMENT_DECLINED', statusCode: 402 });
    return { trackingCode: `spy_${Date.now()}_${Math.random()}` };
  },
  async payout() { /* the seller's leg is not under test */ },
  async refund() { return { outcome: 'refunded' }; },
} as unknown as PaymentHandler);

registerSellableResolver({
  kind: 'unit-record-good',
  async resolve(_s: unknown, _c: unknown, ref: { offer_id?: string }) {
    return {
      kind: 'unit-record-good', agentGaii: `seller@${NODE}`, agentName: 'seller', offerId: ref.offer_id ?? 'good', title: 'A good thing',
      sellerOwner: 'seller', sellerGhii: `seller@${NODE}`, unitPrice: 1_000_000, tollMorsels: 0,
      async fulfill(ctx: { storage: Storage }, { session }: { session: CheckoutSessionRecord }) {
        seenDuringFulfil.push((await ctx.storage.getMemory(session.buyerGhii, `commerce.session.${session.id}`))?.ttlHours);
        return { result: { delivered: true } };
      },
    };
  },
} as never);

const LINE = { kind: 'unit-record-good', agent: `seller@${NODE}`, offer_id: 'good', quantity: 1 } as never;

async function open(buyer = 'buyer', items: unknown[] = [LINE]): Promise<CheckoutSessionRecord> {
  return createSession(storage, config, { buyerOwner: buyer, buyerIdentity: `${buyer}@${NODE}`, items: items as never, currency: 'EUR' });
}
const ttlOf = async (s: CheckoutSessionRecord) => (await storage.getMemory(s.buyerGhii, `commerce.session.${s.id}`))?.ttlHours;
const codeOf = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');
const statusOf = (p: Promise<unknown>) => p.then(() => 0, (e: { statusCode?: number }) => e.statusCode ?? -1);

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', commerceSessionTtlMinutes: 90 };
  seenDuringFulfil = [];
});

describe('the lifetime of a stored checkout session', () => {
  it('an unfinished session is kept ceil(ttl/60)+24 hours on every writer; a completed one is kept', async () => {
    const s = await open();
    expect(await ttlOf(s)).toBe(26);                       // ceil(90 / 60) + 24
    const changed = await updateSessionItems(storage, config, s, [{ ...(LINE as object), quantity: 2 } as never]);
    expect(await ttlOf(changed)).toBe(26);
    await rememberCardPage(storage, changed, 'cs_test_card');
    expect(await ttlOf(changed)).toBe(26);
    // A refused completion puts the claimed session back to open: the lifetime comes back with it.
    expect(await codeOf(completeSession(storage, config, (await getSession(storage, s.buyerGhii, s.id))!, 'spy.record', 'decline'))).toBe('PAYMENT_DECLINED');
    expect((await getSession(storage, s.buyerGhii, s.id))?.status).toBe('open');
    expect(await ttlOf(s)).toBe(26);
    const done = await completeSession(storage, config, (await getSession(storage, s.buyerGhii, s.id))!, 'spy.record', 'card');
    expect(done.status).toBe('completed');
    expect(seenDuringFulfil).toEqual([null]);              // completing: kept while the payment is in flight
    expect(await ttlOf(s)).toBeNull();
    const order = await storage.getMemory(`seller@${NODE}`, `commerce.order.${s.id}`);
    expect(order?.ttlHours).toBeNull();
  });

  it('a cancelled and an expired session keep the lifetime', async () => {
    const c = await open();
    await cancelSession(storage, c, config);
    expect(await ttlOf(c)).toBe(26);
    const e = await open();
    const rec = (await storage.getMemory(e.buyerGhii, `commerce.session.${e.id}`))!;
    const overdue = { ...(rec.value as unknown as CheckoutSessionRecord), expiresAt: new Date(Date.now() - 1000).toISOString() };
    await storage.setMemory({ ...rec, value: overdue as never, version: rec.version + 1 });
    expect((await getSession(storage, e.buyerGhii, e.id))?.status).toBe('expired');
    expect(await ttlOf(e)).not.toBeNull();
  });
});

describe('the size of a stored checkout session', () => {
  it('a line input over the memory value limit is refused 413 and nothing is stored', async () => {
    config = { ...config, memoryMaxValueSizeKb: 64 };
    const big = { ...(LINE as object), input: { blob: 'x'.repeat(70 * 1024) } };
    expect(await statusOf(open('big', [big]))).toBe(413);
    expect((await storage.listAllMemory({ prefix: 'commerce.session.', ownerPrefix: `big@${NODE}` })).items).toHaveLength(0);
  });

  it('a record whose lines together pass the limit is refused 413, and a change that would pass it too', async () => {
    config = { ...config, memoryMaxValueSizeKb: 64 };
    const part = { ...(LINE as object), input: { blob: 'x'.repeat(40 * 1024) } };
    expect(await statusOf(open('sum', [part, part]))).toBe(413);
    const s = await open('sum', [part]);
    expect(await statusOf(updateSessionItems(storage, config, s, [part, part] as never))).toBe(413);
    expect((await getSession(storage, s.buyerGhii, s.id))?.items).toHaveLength(1);
  });

  // Was "refused 413" until 2026-12-22: a purchase does not wait for room in the buyer's memory
  // (services/quota/purchase-records.ts; checkout-full-memory.test.ts has the bound).
  it('a new session past the account key limit opens', async () => {
    config = { ...config, memoryMaxKeysPerAgent: 2 };
    await open('keys'); await open('keys');
    expect((await open('keys')).status).toBe('open');
  });
});

describe('opening checkouts is paced per account', () => {
  it('past the memory write tier the account is refused 429; another account is not', async () => {
    config = { ...config, rateLimits: { ...config.rateLimits, memory: { windowMs: 60_000, max: 3 } } };
    for (let i = 0; i < 3; i++) await open('paced');
    expect(await codeOf(open('paced'))).toBe('RATE_LIMITED');
    expect(await statusOf(open('paced'))).toBe(429);
    expect((await open('other-account')).status).toBe('open');
  });
});

describe('removing a checkout session', () => {
  it('the buyer removes an open, a cancelled and an expired session', async () => {
    const o = await open();
    expect(await removeSession(storage, o.buyerGhii, o.id)).toBe(true);
    expect(await storage.getMemory(o.buyerGhii, `commerce.session.${o.id}`)).toBeNull();
    const c = await open();
    await cancelSession(storage, c, config);
    expect(await removeSession(storage, c.buyerGhii, c.id)).toBe(true);
    expect(await removeSession(storage, c.buyerGhii, 'cs_missing')).toBe(false);
  });

  it('a completed session is refused SESSION_COMPLETED and kept; a completing one SESSION_COMPLETING', async () => {
    const s = await open();
    await completeSession(storage, config, s, 'spy.record', 'card');
    expect(await codeOf(removeSession(storage, s.buyerGhii, s.id))).toBe('SESSION_COMPLETED');
    expect((await getSession(storage, s.buyerGhii, s.id))?.status).toBe('completed');
    const w = await open();
    const rec = (await storage.getMemory(w.buyerGhii, `commerce.session.${w.id}`))!;
    await storage.setMemory({ ...rec, value: { ...(rec.value as object), status: 'completing' } as never, version: rec.version + 1 });
    expect(await codeOf(removeSession(storage, w.buyerGhii, w.id))).toBe('SESSION_COMPLETING');
  });

  it('the memory delete code path: the owner in person removes an unfinished one and is refused a completed one', async () => {
    expect(isOwnerRemovableServiceKey('commerce.session.cs_x')).toBe(true);
    const o = await open();
    const req = (key: string) => ({ caller: o.buyerGhii, ownerName: 'buyer', key, roles: ['owner'] });
    const gone = await deleteMemoryRecord({ storage, config }, req(`commerce.session.${o.id}`));
    expect(gone.ok).toBe(true);
    const s = await open();
    await completeSession(storage, config, s, 'spy.record', 'card');
    const kept = await deleteMemoryRecord({ storage, config }, req(`commerce.session.${s.id}`));
    expect(kept.ok).toBe(false);
    expect((kept as { code: string }).code).toBe('SESSION_COMPLETED');
    expect((await getSession(storage, s.buyerGhii, s.id))?.status).toBe('completed');
    // An agent, an app and an operator naming the namespace are refused as before.
    const agent = await deleteMemoryRecord({ storage, config }, { ...req(`commerce.session.${s.id}`), caller: `bot#buyer@${NODE}`, roles: ['agent'] });
    expect((agent as { code: string }).code).toBe('RESERVED_KEY');
  });
});
