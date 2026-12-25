/**
 * @file test/unit/prover-partial-delivery-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A checkout of two lines: the first is delivered, and the second fails while the account of
 *   the buyer or the seller is erased. What payment-beside-erasure.test.ts holds for a checkout of one
 *   line holds here: the payment goes back, or the operator is told about all of it, and nothing is left
 *   under the erased name.
 * @structure the stand-in rail and lines · the case per backend
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-partial-delivery-beside-erasure.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run <this file>
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 58, change-prover).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import type { PaymentHandler } from '../../src/commerce/types.js';

const told: string[] = [];
vi.mock('../../src/services/message/send.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/message/send.js')>();
  return { ...real, sendDirectMessage: async (...a: Parameters<typeof real.sendDirectMessage>) => {
    if (a[1].kind === 'system-fault') told.push(`${a[1].subject}\n${a[1].body}`);
    return real.sendDirectMessage(...a);
  } };
});

const { twoProviders, people, NODE } = await import('./erasure-test-kit.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { eraseOwner } = await import('../../src/services/owner/erasure.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { registerSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');

type AimeatConfig = import('../../src/config.js').AimeatConfig;
type People = import('./erasure-test-kit.js').People;
type TestStorage = import('./erasure-test-kit.js').TestStorage;

requirePostgresWhenAsked('prover-partial-delivery-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const FIRST = 5_000_000;
const SECOND = 3_000_000;
const at = (): string => new Date().toISOString();
const config = {
  ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 10, burnRate: 0,
  registrationMode: 'open', testMoneyHandler: true,
} as AimeatConfig;

/** The pacing of each line. */
let toll = 2;
/** `refuses`: the refund of this amount is refused; 'all' refuses each. */
const rail = { refuses: null as number | 'all' | null, refunded: [] as number[] };
/** What happens while the second line is delivered, before it fails. */
let during: () => Promise<void> = async () => {};

for (const [kind, unitPrice] of [['prover-first', FIRST], ['prover-second', SECOND]] as const) {
  registerSellableResolver({
    kind,
    async resolve(_s, _c, ref) {
      const owner = String(ref.offer_id);
      return {
        kind, agentGaii: `${owner}@${NODE}`, agentName: owner, offerId: owner, title: kind, sellerOwner: owner, sellerGhii: `${owner}@${NODE}`,
        unitPrice, tollMorsels: toll, psp: { secretKey: 'sk_live_stand_in' },
        async fulfill() {
          if (kind === 'prover-first') return { result: { got: 'thing' } };
          await during();
          throw new Error('The second service did not answer.');
        },
      };
    },
  });
}

describe.each(names)('the second line fails while an account is erased, %s', (which) => {
  let s: TestStorage;
  let p: People;
  let operator = '';
  let cfg: AimeatConfig;
  const erase = (name: string) => eraseOwner(s, NODE, name, cfg, { legalConsent: { confirmed: true } } as never);

  beforeEach(async () => {
    setThisNodeId(NODE);
    told.length = 0;
    toll = 2;
    rail.refuses = null; rail.refunded = [];
    during = async () => {};
    s = storageOf(which);
    p = await people(s);
    operator = `aaop${randomUUID().slice(0, 8)}`;
    await s.createOwner({ name: operator, displayName: operator, publicKey: 'pk', roles: ['owner', 'operator'], createdAt: at() });
    await s.createGHII({ ghii: `${operator}@${NODE}`, username: operator, nodeId: NODE, ownerName: operator, displayName: operator, verificationLevel: 0, totpEnabled: false, createdAt: at(), updatedAt: at() });
    cfg = { ...config, operatorFeeAccount: operator } as AimeatConfig;
    for (const ghii of [p.aliceGhii, p.bobGhii]) await s.creditBalance(ghii, 100);
    registerPaymentHandler({
      id: 'test.money', title: 'stand-in', currencies: ['EUR'],
      async collect(_ctx: unknown, a: { reference: string }) { return { trackingCode: `pay_${a.reference}` }; },
      async findSaved() { return null; },
      async payout() { /* the seller has it already */ },
      async refund(_ctx: unknown, a: { amount: number }) {
        if (rail.refuses === 'all' || rail.refuses === a.amount) return { outcome: 'failed', detail: 'The rail did not answer.' };
        rail.refunded.push(a.amount);
        return { outcome: 'refunded' };
      },
    } as unknown as PaymentHandler);
  });
  afterEach(async () => {
    await new Promise(r => setTimeout(r, 80));
    await s.updateOwner(operator, { roles: ['owner'] } as never);
    for (const name of [p.alice, p.bob, operator]) if (await s.getOwner(name)) await erase(name);
    setThisNodeId(null);
  });

  const pay = async (): Promise<string> => {
    const session = await createSession(s, cfg, {
      buyerOwner: p.bob, buyerIdentity: p.bobGhii, currency: 'EUR',
      items: [{ kind: 'prover-first', offer_id: p.alice }, { kind: 'prover-second', offer_id: p.alice }],
    });
    const answer = await completeSession(s, cfg, session, 'test.money', 'card')
      .then(a => JSON.stringify(a), (e: { code?: string; message?: string }) => `${e.code} ${e.message}`);
    await new Promise(r => setTimeout(r, 80));
    return answer;
  };

  it('with no erasure the buyer keeps the first line and gets the price of the second back', async () => {
    expect(await pay()).toContain('"status":"completed"');
    expect(rail.refunded).toEqual([SECOND]);
  }, 60_000);

  /** The amounts the operator was told about, in micros. */
  const toldAmounts = (): number[] => told.flatMap(t => [...t.matchAll(/collected \*\*([\d.]+) EUR\*\*/g)].map(m => Number(m[1]) * 1_000_000));

  it.each([0, 2])('buyer erased, pacing %i: the payment goes back and the answer says so', async (pacing) => {
    toll = pacing;
    during = () => erase(p.bob) as Promise<unknown> as Promise<void>;
    const answer = await pay();
    expect(rail.refunded).toEqual([SECOND, FIRST]);
    expect(answer).toMatch(/^FULFILLMENT_FAILED .*The payment was refunded\.$/);
  }, 60_000);

  it.each([0, 2])('buyer erased, pacing %i: the refund of the first line is refused, and the operator is told', async (pacing) => {
    toll = pacing;
    rail.refuses = FIRST;
    during = () => erase(p.bob) as Promise<unknown> as Promise<void>;
    const answer = await pay();
    expect(rail.refunded).toEqual([SECOND]);
    expect(toldAmounts(), answer).toEqual([FIRST]);
  }, 60_000);

  it.each(['buyer', 'seller'] as const)('%s erased, no refund goes through: the operator is told the whole amount', async (who) => {
    toll = 0;
    rail.refuses = 'all';
    during = () => erase(who === 'buyer' ? p.bob : p.alice) as Promise<unknown> as Promise<void>;
    const answer = await pay();
    const amounts = toldAmounts();
    // One message with the whole amount, or one for each part.
    expect(amounts.at(-1) === FIRST + SECOND ? FIRST + SECOND : amounts.reduce((n, a) => n + a, 0), answer).toBe(FIRST + SECOND);
  }, 60_000);

  it('buyer erased, no refund goes through: the seller\'s record holds the whole amount', async () => {
    toll = 0;
    rail.refuses = 'all';
    during = () => erase(p.bob) as Promise<unknown> as Promise<void>;
    await pay();
    const kept = (await s.listMemory(p.aliceGhii, { prefix: 'commerce.undelivered.' })).map(r => (r.value as { amount: number }).amount);
    expect(kept.reduce((n, a) => n + a, 0)).toBe(FIRST + SECOND);
  }, 60_000);

  it.each([0, 2])('seller erased, pacing %i: no ledger row is left under the seller\'s name', async (pacing) => {
    toll = pacing;
    during = () => erase(p.alice) as Promise<unknown> as Promise<void>;
    const answer = await pay();
    expect((await s.getTransactions(p.aliceGhii)).map(t => `${t.type} ${t.amount}`), answer).toEqual([]);
  }, 60_000);
});
