/**
 * @file test/unit/hold-permission-and-claim.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A hold asks what a purchase asks (the app's spend permission, a lead's approval, an open
 *   seller), and it is settled once: a capture and a release at the same moment leave one state, the one
 *   the rail has; a capture nobody heard about is asked about before anything else; the same hold asked
 *   again is one hold, and a new one after it ended has a provider key of its own.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hold-permission-and-claim.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34, F-1d38fe6068).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { checkoutShop, ALICE, BOB } from '../helpers/checkout-fixture.js';
import { PaymentError, registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { captureHold, createHold, getHold, listHolds, releaseHold } from '../../src/commerce/hold-book.js';
import { setPurchaseLimit, spentToday } from '../../src/commerce/agent-purchase-limit.js';
import type { PaymentHandler } from '../../src/commerce/types.js';

const team = vi.hoisted(() => ({ asked: [] as unknown[][], refuse: false }));
vi.mock('../../src/services/team-record/action-gate.js', async (load) => ({
  ...await load<object>(),
  teamAgentGate: async (...args: unknown[]) => {
    team.asked.push(args.slice(1));
    return team.refuse ? { status: 403, code: 'TEAM_APPROVAL_REQUIRED', message: 'A lead approves this first.', details: {} } : null;
  },
}));

/** A provider's books: what it was asked, and what it does next. */
const rail = { calls: [] as string[], references: [] as string[], state: new Map<string, 'held' | 'captured' | 'released'>(), silent: '' as '' | 'authorize' | 'capture', slow: false };
const wait = () => (rail.slow ? new Promise((ok) => { setTimeout(ok, 30); }) : Promise.resolve());
const noAnswer = () => new PaymentError('PSP_ERROR', 502, 'no answer');
const spy = {
  id: 'unit.rail', title: 'Unit rail', currencies: ['EUR'],
  async collect() { return { trackingCode: 'x' }; }, async payout() { /* not used */ }, async refund() { return { outcome: 'refunded' }; },
  async holds(_c: unknown, { trackingCode }: { trackingCode: string }) { return { held: rail.state.get(trackingCode) === 'captured' }; },
  async authorize(_c: unknown, { reference }: { reference: string }) {
    rail.calls.push('authorize'); rail.references.push(reference);
    // The same key gets the same reservation, as a provider's idempotency key does.
    const trackingCode = `hold:${reference}`;
    if (!rail.state.has(trackingCode)) rail.state.set(trackingCode, 'held');
    if (rail.silent === 'authorize') { rail.silent = ''; throw noAnswer(); }
    return { trackingCode };
  },
  async capture(_c: unknown, { trackingCode }: { trackingCode: string }) {
    rail.calls.push('capture'); await wait();
    if (rail.state.get(trackingCode) !== 'held') throw new PaymentError('REFUSED', 422, 'not held');
    rail.state.set(trackingCode, 'captured');
    if (rail.silent === 'capture') { rail.silent = ''; throw noAnswer(); }
  },
  async release(_c: unknown, { trackingCode }: { trackingCode: string }) {
    rail.calls.push('release'); await wait();
    if (rail.state.get(trackingCode) !== 'held') throw new PaymentError('REFUSED', 422, 'not held');
    rail.state.set(trackingCode, 'released');
  },
} as unknown as PaymentHandler;

let shop: Awaited<ReturnType<typeof checkoutShop>>;
beforeEach(async () => {
  shop = await checkoutShop();
  registerPaymentHandler(spy);
  Object.assign(rail, { calls: [], references: [], state: new Map(), silent: '', slow: false });
  team.asked = []; team.refuse = false;
});

const place = (more: object = {}) => createHold(shop.storage, shop.config, {
  buyerOwner: 'bob', buyerIdentity: BOB, sellerOwner: 'alice', amount: 80_000_000, currency: 'EUR', purpose: 'bid', reference: 'map-1',
  handlerId: 'unit.rail', instrument: 'pm_1', ...more,
});
const capture = (id: string, amount?: number) => captureHold(shop.storage, shop.config, 'alice', id, amount);
const release = (id: string, who = 'bob') => releaseHold(shop.storage, shop.config, who, id);
const codeOf = async (p: Promise<unknown>): Promise<string> => p.then(() => 'ok', (e: { code?: string }) => e.code ?? String(e));
const AGENT = `claude#${BOB}`;
const byAgent = { buyerIdentity: AGENT, caller: { sub: AGENT, roles: ['agent'], scopes: ['commerce:buy'] } };

describe('a hold asks what a purchase asks', () => {
  it('a deactivated seller takes no hold, and the provider is asked for nothing', async () => {
    await shop.closeSeller(true);
    expect(await codeOf(place())).toBe('ACCOUNT_DISABLED');
    expect(rail.calls).toEqual([]);
    await shop.closeSeller(false);
    const hold = await place();
    expect(hold.status).toBe('held');
    await shop.closeSeller(true);
    expect(await codeOf(capture(hold.id))).toBe('ACCOUNT_DISABLED');
    // The buyer still gets the reservation back.
    expect((await release(hold.id)).status).toBe('released');
  });

  it('an app without the spend permission places none, and one with it does', async () => {
    const app = (scopes: string[]) => ({ caller: { sub: BOB, roles: ['app'], scopes, appGrantId: null } });
    expect(await codeOf(place(app(['commerce:sell'])))).toBe('SCOPE_REQUIRED');
    expect(rail.calls).toEqual([]);
    expect((await place(app(['contract:spend']))).status).toBe('held');
  });

  it('an agent that works for a team waits for a lead, and the approval names this hold', async () => {
    await setPurchaseLimit(shop.storage, BOB, AGENT, 'EUR', 100_000_000);
    team.refuse = true;
    expect(await codeOf(place(byAgent))).toBe('TEAM_APPROVAL_REQUIRED');
    expect(rail.calls).toEqual([]);
    expect(team.asked[0]).toEqual([AGENT, 'pay', { hold: [ALICE, 80_000_000, 'EUR', 'bid', 'map-1'] }, 'place a hold of 80.00 EUR toward alice (bid: map-1)']);
    team.refuse = false;
    expect((await place(byAgent)).status).toBe('held');
  });

  it('a hold that took nothing gives the agent its daily limit back', async () => {
    await setPurchaseLimit(shop.storage, BOB, AGENT, 'EUR', 100_000_000);
    const spent = async () => (await spentToday(shop.storage, BOB))[AGENT]?.EUR ?? 0;
    const first = await place(byAgent);
    expect(await spent()).toBe(80_000_000);
    await release(first.id);
    expect(await spent()).toBe(0);
    const second = await place(byAgent);
    await capture(second.id, 30_000_000);
    expect(await spent()).toBe(30_000_000);
  });
});

describe('a hold is settled once', () => {
  it('a capture and a release at the same moment leave the state the rail has', async () => {
    for (const first of ['capture', 'release'] as const) {
      const hold = await place({ reference: `both-${first}` });
      rail.slow = true;
      const both = first === 'capture' ? [codeOf(capture(hold.id)), codeOf(release(hold.id))] : [codeOf(release(hold.id)), codeOf(capture(hold.id))];
      expect((await Promise.all(both)).sort()).toEqual(['HOLD_BUSY', 'ok']);
      const read = await getHold(shop.storage, shop.config, 'bob', hold.id);
      expect(read.status).toBe(rail.state.get(hold.trackingCode));
      expect((await getHold(shop.storage, shop.config, 'alice', hold.id)).status).toBe(read.status);
    }
  });

  it('a capture nobody heard about is asked about: it is not released, and it reads captured', async () => {
    const hold = await place();
    rail.silent = 'capture';
    expect(await codeOf(capture(hold.id, 60_000_000))).toBe('PSP_ERROR');
    expect((await getHold(shop.storage, shop.config, 'bob', hold.id)).status).toBe('held');
    expect(await codeOf(release(hold.id))).toBe('HOLD_NOT_RELEASABLE');
    expect(await getHold(shop.storage, shop.config, 'bob', hold.id)).toMatchObject({ status: 'captured', capturedAmount: 60_000_000 });
    expect(rail.calls).toEqual(['authorize', 'capture']);
  });

  it('a refused capture leaves the hold open for the next one', async () => {
    const hold = await place();
    rail.state.set(hold.trackingCode, 'released');
    expect(await codeOf(capture(hold.id))).toBe('REFUSED');
    rail.state.set(hold.trackingCode, 'held');
    expect((await capture(hold.id)).status).toBe('captured');
  });
});

describe('the same hold asked again', () => {
  it('is the open one, and after it ended a new one with a key of its own', async () => {
    const [first, again] = [await place(), await place()];
    expect(again).toEqual(first);
    expect(rail.calls).toEqual(['authorize']);
    await release(first.id);
    const next = await place();
    expect(next.id).not.toBe(first.id);
    expect(rail.state.get(next.trackingCode)).toBe('held');
    expect(await listHolds(shop.storage, shop.config, 'bob', 'buyer', 10)).toHaveLength(2);
    expect(await listHolds(shop.storage, shop.config, 'alice', 'seller', 1)).toMatchObject([{ id: next.id }]);
  });

  it('asks about the same reservation when the provider did not answer the first time', async () => {
    rail.silent = 'authorize';
    expect(await codeOf(place())).toBe('HOLD_OUTCOME_UNKNOWN');
    expect(await listHolds(shop.storage, shop.config, 'bob', 'buyer', 10)).toEqual([]);
    const hold = await place();
    expect(hold.status).toBe('held');
    expect(rail.references[0]).toBe(rail.references[1]);
    expect(rail.state.size).toBe(1);
  });
});
