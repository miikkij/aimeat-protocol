/**
 * @file test/unit/refund-ends-party-and-claim.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A full refund ends what the payment bought, and nothing else: the reads or the months a
 *   buyer without an account bought of a data package, and a package sold with a claim code, whether the
 *   code waits, is being redeemed, or was used (security review portion 34, coherence C3). Real storage;
 *   the selling node and the repository are one storage here, joined by the client's own function.
 * @usage cd aimeat && pnpm exec vitest run test/unit/refund-ends-party-and-claim.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

let repositoryAnswers: 'takes' | 'old' = 'takes';
vi.mock('../../src/services/packages/sale/package-sale-client.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // The repository's route, without the signed request between two nodes.
  saleEndOrder: async (deps: { storage: Storage }, _repository: unknown, groupId: string, order: string) => {
    if (repositoryAnswers === 'old') return { ok: true, status: 404, body: { error: { code: 'NOT_FOUND' } }, repository: REPO };
    const out = await endOrder(deps.storage, { author: 'vendor', seller: SHOP, groupId, order });
    return { ok: true, status: out.ok ? 200 : out.status, body: { data: out }, repository: REPO };
  },
  saleClaim: async (deps: { storage: Storage }, _repository: unknown, groupId: string, f: Record<string, unknown>) => {
    const out = await createClaim(deps.storage, { groupId, seller: SHOP, updatesUntil: f.updates_until, note: f.note });
    return { ok: true, status: 200, body: { data: out }, repository: REPO };
  },
}));
vi.mock('../../src/services/consent/write.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // The package does not exist in this store, so the share is written in the shape the party share check gives it.
  grantConsent: async (deps: { storage: Storage }, caller: { ownerGaii: string }, asked: { recipient: string; dataPattern: string; purpose: string }) => {
    const { parsePartyRef } = await import('../../src/services/parties/contract.js');
    const party = await findParty(deps.storage, caller.ownerGaii, parsePartyRef(asked.recipient)!.name);
    return { ok: true, value: await deps.storage.createConsent({
      id: randomUUID(), ownerGaii: caller.ownerGaii, dataPattern: asked.dataPattern, recipient: asked.recipient, purpose: asked.purpose,
      scope: 'local', expires: null, status: 'active', grantedAt: new Date().toISOString(), revokedAt: null,
      metadata: { partyUid: party!.uid, allowUrlKey: false, termsRequired: false },
    } as never) };
  },
}));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { PER_MONTH_SECONDS } from '../../src/services/exchange/datapackage.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';
import { findParty } from '../../src/services/parties/store.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { openPartyPurchase, completePartyPurchase, readPartyPurchase } from '../../src/services/exchange/party-buy.js';
import { createClaim, redeemClaim, endOrder } from '../../src/services/packages/sale/package-claims.js';
import { readEntitlements } from '../../src/services/packages/sale/package-entitlements.js';
import { endPlaceSaleByCharge, retryPendingRevokes, NS_PLACE_PAYMENTS } from '../../src/services/packages/sale/package-place-refund.js';
import { carryOutSale } from '../../src/services/packages/sale/package-sale-checkout.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';
import * as cat from '../../src/services/packages/sale/package-sale-catalogue.js';

const SHOP = 'aimeat-test-001-shop';
const REPO = 'aimeat-test-001-repo';
const ALICE = `alice@${SHOP}`;
const EXT = 'datapkg:alice/feed';
let storage: Storage;
let config: AimeatConfig;
let collects = 0;
registerPaymentHandler({
  id: 'test.money', title: 'counting rail', currencies: ['EUR'],
  async collect() { collects++; return { trackingCode: `pay_${collects}` }; },
  async payout() { /* not reached */ },
  async refund() { return { outcome: 'refunded' }; },
} as unknown as PaymentHandler);

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: SHOP, baseUrl: 'https://node.test' };
  collects = 0;
  repositoryAnswers = 'takes';
});

describe('a data package bought without an account', () => {
  const list = (model: 'per_read' | 'per_month') => putOffering(storage, {
    offeringId: 'off-feed', providerGhii: ALICE, providerOwner: 'alice', kind: 'datapackage', ext: EXT, action: 'read',
    surface: { kind: 'datapackage', ownerName: 'alice', packageName: 'feed', ifaceVersion: 1, model },
    title: 'Feed', description: 'A feed', unit: 'money', basePrice: 100_000, currency: 'EUR', state: 'listed',
    plans: model === 'per_month' ? [{ id: 'per_month', model: 'subscription', periodSeconds: PER_MONTH_SECONDS, periodPrice: 100_000, callsPerWindow: 60, windowSeconds: 60 }] : [],
  } as unknown as Offering);
  /** Buys and pays; answers the purchase id. `again`: the same party buys more. */
  async function buy(body: Record<string, unknown>, again = false): Promise<string> {
    const party = again ? (await findParty(storage, ALICE, 'bob'))! : null;
    const r = await openPartyPurchase({ storage, config }, 'off-feed', { handler: 'test.money', ...(again ? {} : { party: { display_name: 'Bob', kind: 'program', name: 'bob' } }), ...body },
      party ? { owner: 'alice', ownerGhii: ALICE, party, partyRef: partyRefOf('alice', 'bob', SHOP), keyId: 'k', form: 'basic' } as never : null);
    if (!r.ok) throw new Error(`${r.code} ${r.message}`);
    const id = String(r.purchase.id);
    const done = await completePartyPurchase({ storage, config }, id, { handler: 'test.money', instrument: 'card' });
    if (!done.ok) throw new Error(`${done.code} ${done.message}`);
    return id;
  }
  const contract = () => readContractForCall(storage, partyRefOf('alice', 'bob', SHOP), EXT, 'read');
  const shares = async () => (await storage.listConsents(ALICE, {})).filter(c => c.status === 'active');
  let hook: Awaited<ReturnType<typeof stripeWebhook>>;
  beforeEach(async () => { hook = await stripeWebhook(storage, config, 'alice'); });
  afterEach(() => hook.close());
  /** The seller refunds the whole payment in their Stripe. Answers how many purchases the webhook says it ended. */
  async function refund(ref: string, to = hook): Promise<number> {
    const r = await to.deliver('charge.refunded', { id: `ch_${ref}`, payment_intent: ref, amount_refunded: 100, refunded: true, currency: 'eur' });
    if (r.status !== 200) throw new Error(`webhook ${r.status}`);
    return Number(/data package purchases ended: (\d+)/.exec(String(r.data.detail ?? ''))?.[1] ?? 0);
  }

  it('ATTACK: a refund of the only purchase ends the contract and the share', async () => {
    await list('per_read');
    const id = await buy({ reads: 5 });
    expect(await refund('pay_1')).toBe(1);
    expect((await contract())?.state).toBe('revoked');
    expect(await shares()).toHaveLength(0);
    expect(await readPartyPurchase(storage, SHOP, id)).toMatchObject({ status: 'completed', refundedAt: expect.any(String) });
    expect(await refund('pay_1')).toBe(0);
  });

  it('ATTACK: a refund of one of two purchases takes its own reads and leaves the other', async () => {
    await list('per_read');
    await buy({ reads: 5 });
    await buy({ reads: 7 }, true);
    expect((await contract())?.pricing).toMatchObject({ callsRemaining: 12 });
    expect(await refund('pay_1')).toBe(1);
    expect(await contract()).toMatchObject({ pricing: { callsRemaining: 7 } });
    expect((await contract())?.state).not.toBe('revoked');
    expect(await shares()).toHaveLength(1);
    // Reported again, it takes nothing more.
    expect(await refund('pay_1')).toBe(0);
    expect((await contract())?.pricing).toMatchObject({ callsRemaining: 7 });
  });

  it('ATTACK: a refunded month leaves the months another purchase paid for', async () => {
    await list('per_month');
    await buy({ months: 2 });
    await buy({ months: 1 }, true);
    expect(await refund('pay_1')).toBe(1);
    const p = (await contract())!.pricing as { validUntil: string };
    expect(Math.round((Date.parse(p.validUntil) - Date.now()) / 1000 / PER_MONTH_SECONDS)).toBe(1);
    expect(await shares()).toHaveLength(1);
  });

  it('a refund that stopped halfway takes the reads once', async () => {
    await list('per_read');
    await buy({ reads: 5 });
    await buy({ reads: 7 }, true);
    const real = storage.setMemoryIfVersion.bind(storage);
    let marks = 0;
    // The process stops after the contract was changed: the last mark is never written.
    storage.setMemoryIfVersion = (async (r: { key: string }, ...rest: unknown[]) => {
      if (r.key.startsWith('party-purchases.') && ++marks === 2) throw new Error('storage fault');
      return (real as (...a: unknown[]) => Promise<unknown>)(r, ...rest);
    }) as never;
    await expect(refund('pay_1')).rejects.toThrow('webhook 500');
    expect(await refund('pay_1')).toBe(1);
    expect((await contract())?.pricing).toMatchObject({ callsRemaining: 7 });
  });

  it('USE KEPT: another seller, another payment and an unpaid purchase end nothing', async () => {
    await list('per_read');
    await buy({ reads: 5 });
    const carol = await stripeWebhook(storage, config, 'carol');
    expect(await refund('pay_1', carol)).toBe(0);
    await carol.close();
    expect(await refund('pay_9')).toBe(0);
    expect((await contract())?.pricing).toMatchObject({ callsRemaining: 5 });
  });
});

describe('a package sold with a claim code', () => {
  const GROUP = 'kit::vendor';
  const NODE = 'aimeat-bob-001-home';
  const OFFER = {
    group_id: GROUP, author: 'vendor', state: 'on_sale', all_terms: [], latest: { version: '1.0.0', items: [], hash: 'h1' },
    terms: { id: 't1', grant: 'payment', price: { amount: 1_000_000, currency: 'EUR' }, updates: { included_days: 30, renewal: null }, channel: 'stable' },
  };
  const deps = () => ({ storage, config, peers: new Map() });
  const peers = new Map([[NODE, { nodeId: NODE, status: 'active', publicKey: 'KEY', url: 'https://bob.example' }]]) as never;
  beforeEach(async () => {
    vi.spyOn(storage, 'listVersions').mockResolvedValue({ versions: [{ author: 'vendor', groupId: GROUP }], total: 1 } as never);
    for (const group_id of [GROUP, 'other::vendor']) {
      expect('entry' in await cat.setCatalogueEntry(storage, { owner: 'alice' }, {
        repository: REPO, group_id, price: { amount: 1_000_000, currency: 'EUR' }, seller_of_record: 'alice', state: 'on_sale',
      })).toBe(true);
    }
  });
  async function sell(order: string, payment: string, group = GROUP): Promise<string> {
    const entry = (await cat.catalogueEntry(storage, REPO, group))!;
    const r = await carryOutSale(deps(), {
      entry, offer: OFFER as never, line: { act: 'buy' }, buyer: 'bob', order, input: {}, paid: { amount: 1_000_000, currency: 'EUR' },
      payment: { handler: 'com.stripe.checkout', trackingCode: payment },
    });
    return String(r.claim_code);
  }
  const redeem = (code: string, group = GROUP) => redeemClaim({ storage, peers, timeoutMs: 100, repository: true }, { groupId: group, author: 'vendor', code, nodeId: NODE, node: undefined as never });
  const granted = async (group = GROUP) => (await readEntitlements(storage, group)).map(e => e.nodeId);
  const refund = (payment: string) => endPlaceSaleByCharge(deps(), ALICE, payment);

  it('ATTACK: a refunded sale leaves no code that works', async () => {
    const code = await sell('cs_1', 'pi_1');
    expect(await refund('pi_1')).toBe(GROUP);
    expect(await redeem(code)).toMatchObject({ ok: false, code: 'CLAIM_NOT_FOUND' });
    expect(await granted()).toEqual([]);
  });

  it('ATTACK: a refund after the code was used revokes the grant it made', async () => {
    const code = await sell('cs_2', 'pi_2');
    expect(await redeem(code)).toMatchObject({ ok: true });
    expect(await granted()).toEqual([NODE]);
    expect(await refund('pi_2')).toBe(GROUP);
    expect(await granted()).toEqual([]);
  });

  it('ATTACK: a refund while the code is being redeemed leaves no grant', async () => {
    const code = await sell('cs_3', 'pi_3');
    const real = storage.putDistributionPackage.bind(storage);
    storage.putDistributionPackage = (async (...a: Parameters<typeof real>) => { await refund('pi_3'); return real(...a); }) as never;
    expect(await redeem(code)).toMatchObject({ ok: false, code: 'CLAIM_NOT_FOUND' });
    expect(await granted()).toEqual([]);
  });

  it('ATTACK: one payment for two packages: both end', async () => {
    const one = await sell('cs_4', 'pi_4');
    const two = await sell('cs_4', 'pi_4', 'other::vendor');
    expect((await refund('pi_4'))?.split(', ').sort()).toEqual([GROUP, 'other::vendor']);
    expect(await redeem(one)).toMatchObject({ ok: false });
    expect(await redeem(two, 'other::vendor')).toMatchObject({ ok: false });
  });

  it('a repository that does not know the request is asked again daily until it takes the end', async () => {
    const code = await sell('cs_5', 'pi_5');
    repositoryAnswers = 'old';
    await refund('pi_5');
    expect(await retryPendingRevokes(deps())).toBe(0);
    repositoryAnswers = 'takes';
    expect(await retryPendingRevokes(deps())).toBe(1);
    expect(await redeem(code)).toMatchObject({ ok: false, code: 'CLAIM_NOT_FOUND' });
    expect((await storage.getMemory(NS_PLACE_PAYMENTS, 'revoke.pending'))?.value).toEqual({ revokes: {} });
  });

  it('USE KEPT: another order\'s code still works, once, and a later sale to the same node keeps its grant', async () => {
    const first = await sell('cs_6', 'pi_6');
    const second = await sell('cs_7', 'pi_7');
    expect(await redeem(first)).toMatchObject({ ok: true });
    expect(await redeem(first)).toMatchObject({ ok: false, code: 'CLAIM_NOT_FOUND' });
    expect(await redeem(second)).toMatchObject({ ok: true });
    await refund('pi_6');
    expect(await granted()).toEqual([NODE]);
    await refund('pi_7');
    expect(await granted()).toEqual([]);
  });
});
