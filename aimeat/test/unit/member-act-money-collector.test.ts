/**
 * @file test/unit/member-act-money-collector.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The money a member account's forwarded call is charged (Core FED-53,
 *   member-act/money.ts withMemberMoney and metered/settlement.ts settleMoney):
 *     1. a charge the call's own failure refunded is not signed in the receipt as charged;
 *     2. a charge of the same account made outside the forwarded call (the person signed in on the
 *        server themselves) does not land in the forwarded call's collector, nor is it billed to home.
 *   The money rail, the meter and the payable book are stubbed: what is checked is the collector.
 * @usage cd aimeat && pnpm exec vitest run test/unit/member-act-money-collector.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run of federation phase A.3).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const billedVia: Array<{ trackingCode: string; node: string }> = [];
let seq = 0;

vi.mock('../../src/services/metered/entitlement-money.js', () => ({
  settleEntitlementMoney: async (_s: unknown, _c: unknown, a: { priceMicros: number }) => ({ ok: true, handler: 'test.money', trackingCode: `tc-${++seq}`, fee: 0, net: a.priceMicros }),
  refundEntitlementMoney: async () => {},
  resolveAccrualHandler: () => null,
}));
vi.mock('../../src/services/metered/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  commitSpend: async () => {},
  refundSpend: async () => {},
}));
vi.mock('../../src/commerce/beneficiary-book.js', async (orig) => ({
  ...(await orig<object>()),
  reverseAccrual: async () => 0,
}));
vi.mock('../../src/commerce/payable-book.js', async (orig) => ({
  ...(await orig<object>()),
  notePayableBilledVia: async (_s: unknown, _seller: string, trackingCode: string, node: string) => { billedVia.push({ trackingCode, node }); },
}));

const { withMemberMoney } = await import('../../src/services/federation/member-act/money.js');
const { settleMeteredCharge } = await import('../../src/services/metered/settlement.js');

const NODE = 'aimeat-unit-visit-001';
const HOME = 'aimeat-unit-home-001';
const ACCOUNT = `fx-carol@${NODE}`;
const SELLER = `alice@${NODE}`;
/** The relay agent a forwarded call runs as: the collector is its, never the account's. */
const RELAY = `relay-claude#${ACCOUNT}`;
const PRICE = 250_000;
const config = { nodeId: NODE, marketplaceFeePercent: 0 } as never;
const storage = {} as never;
const ent = {
  entitlementId: 'e1', consumerGaii: ACCOUNT, appId: null, providerGhii: SELLER, ext: 'apptool:alice/a.html', action: 'sold',
  capabilityLabel: 'a.html/sold', unit: 'money', pricePerCall: PRICE, currency: 'EUR', pricing: { model: 'per_call' },
  budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: 0,
} as never;
const charge = (caller: string) => settleMeteredCharge({
  config, storage, ent, caller, product: { ext: 'apptool:alice/a.html', action: 'sold', label: 'a.html/sold' },
  charge: PRICE, newPricing: { model: 'per_call' } as never,
});

beforeEach(() => { billedVia.length = 0; });

describe('the money of a forwarded call', () => {
  it('a charge the failed call refunded is not in the charges the receipt signs', async () => {
    const out = await withMemberMoney({ relayGaii: RELAY, home: HOME, requestId: 'fa-1', room: null }, async () => {
      const s = await charge(RELAY);
      expect(s.kind).toBe('settled');
      // The tool's run failed after payment, so the calling code path refunds the charge (mcp/exchange-run.ts).
      if (s.kind === 'settled') await s.refund();
      return 'failed';
    });
    expect(out.charges).toEqual([]);
  });

  it('a charge of the same account outside the forwarded call is neither in its receipt nor billed to home', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const forwarded = withMemberMoney({ relayGaii: RELAY, home: HOME, requestId: 'fa-2', room: null }, async () => { await gate; return 'ok'; });
    // The person, signed in on this server themselves, calls the paid tool directly meanwhile.
    const direct = await charge(ACCOUNT);
    release();
    const out = await forwarded;
    expect(direct.kind).toBe('settled');
    expect(out.charges).toEqual([]);
    expect(billedVia).toEqual([]);
  });
});
