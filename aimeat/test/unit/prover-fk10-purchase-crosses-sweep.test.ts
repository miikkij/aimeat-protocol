/**
 * @file test/unit/prover-fk10-purchase-crosses-sweep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bob's membership has ended and he buys it again while the hourly clean-up removes the ended one. He has the row he paid
 *   for, and the free access that comes with it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk10-purchase-crosses-sweep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const { membershipShop, CLUB, DAY } = await import('../helpers/membership-shop.js');
const { resetVatSeedCache } = await import('../../src/services/finance/vat-codes.js');
type Shop = Awaited<ReturnType<typeof membershipShop>>;

let shop: Shop;
beforeEach(async () => { resetVatSeedCache(); stripe.reset(); shop = await membershipShop(stripe); });
afterEach(() => { vi.restoreAllMocks(); });
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const { approveMember } = await import('../../src/services/app/member-approve.js');
const { putCarryPlan } = await import('../../src/services/app-members/members.js');
const { putOffering } = await import('../../src/services/exchange/market.js');
const { readGrantForCall } = await import('../../src/services/metered/entitlements.js');

const at = new Date().toISOString();
/** An extension of alice's with three priced actions, each one listed for sale. */
async function listThree(): Promise<void> {
  const actions = ['plain', 'extra', 'golden'].map(id => ({ id, name: id, description: id, commercial: { tollMorsels: 5 }, tollMorsels: 5 }));
  await shop.storage.createExtension({
    name: 'paidext', version: '1.0.0', description: 'fixture', author: 'alice', status: 'active', requiredApis: [], actions,
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: at,
  } as never);
  for (const { id } of actions) {
    await putOffering(shop.storage, {
      offeringId: `off-${id}`, providerGhii: `alice@${shop.config.nodeId}`, providerOwner: 'alice', kind: 'ext-action', ext: 'paidext', action: id,
      title: id, description: id, tags: [], state: 'listed', createdAt: at, updatedAt: at,
    } as never);
  }
  await putCarryPlan(shop.storage, {
    appId: CLUB, setBy: 'alice', roles: { member: ['off-plain'], gold: ['off-golden'] }, terms: { member: { days: 30 }, gold: { days: 30 } },
    sale: { member: { amount: 5_000_000, currency: 'EUR', renews: true }, gold: { amount: 20_000_000, currency: 'EUR', renews: true } },
  } as never);
}
const free = async (): Promise<string[]> => {
  const out: string[] = [];
  for (const id of ['plain', 'extra', 'golden']) if ((await readGrantForCall(shop.storage, `bob@${shop.config.nodeId}`, 'paidext', id))?.state === 'active') out.push(id);
  return out;
};
const inDays = (n: number): string => new Date(Date.now() + n * DAY).toISOString();
const { sweepLapsedMemberships } = await import('../../src/services/app/member-sweep.js');

describe('a purchase and the clean-up of the ended membership', () => {
  it.each([['the clean-up first, then the purchase (control)', false], ['the purchase while the clean-up runs', true]])('%s: the bought access is there', async (_what, crossing) => {
    await listThree();
    await approveMember(shop.storage, shop.config.nodeId, {
      appId: CLUB, owner: 'alice', filename: 'club.html', account: 'bob', role: 'member', approvedBy: 'alice', by: `alice@${shop.config.nodeId}`, ownerGhii: `alice@${shop.config.nodeId}`, expiresAt: inDays(-1),
    });
    expect(await free()).toEqual(['plain']);
    const buy = () => shop.buy('bob', { kind: 'membership', app: CLUB, tool: 'member', input: { auto_renew: true } });
    let bought = false;
    let rowGone = (): void => undefined;
    // Another request: it is started from outside the clean-up, when the row is gone and its free access not yet.
    const purchase = crossing ? new Promise<void>(r => { rowGone = r; }).then(() => { bought = true; return buy(); }) : null;
    const del = shop.storage.deleteMemoryIfVersion.bind(shop.storage);
    const spy = vi.spyOn(shop.storage, 'deleteMemoryIfVersion').mockImplementation(async (owner, key, v) => {
      const out = await del(owner, key, v);
      if (key.startsWith('appmember.')) { rowGone(); await new Promise(r => setTimeout(r, 100)); }
      return out;
    });
    expect((await sweepLapsedMemberships(shop.storage, shop.config, CLUB)).swept).toBe(1);
    await purchase;
    spy.mockRestore();
    if (!crossing) await buy();
    expect(bought).toBe(crossing);
    const row = await shop.row('bob');
    expect({ role: row?.role, days: daysTo(row?.expiresAt), offerings: row?.offerings, free: await free() }).toEqual({ role: 'member', days: 30, offerings: ['off-plain'], free: ['plain'] });
  });
});
