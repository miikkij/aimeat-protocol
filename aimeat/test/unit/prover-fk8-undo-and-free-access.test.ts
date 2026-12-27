/**
 * @file test/unit/prover-fk8-undo-and-free-access.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A role carries the owner's listed offerings free of charge. A purchase that fails after the member row was written is
 *   undone, and the free access is what it was before the purchase.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk8-undo-and-free-access.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import { watchPurchase } from '../helpers/unfinished-purchase.js';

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

/** Buy a role; the purchase fails when everything of it is written. `meanwhile` is the free access it had written. */
async function failedPurchase(role: string): Promise<{ meanwhile: string[] }> {
  let meanwhile: string[] = [];
  const watch = watchPurchase(shop.storage, { fails: true, look: async () => { meanwhile = await free(); } });
  await expect(shop.buy('bob', { kind: 'membership', app: CLUB, tool: role, input: { auto_renew: true } })).rejects.toThrow();
  watch.restore();
  expect([watch.reached(), stripe.held()]).toEqual([true, 0]);
  return { meanwhile };
}

describe('the free access after a purchase that was undone', () => {
  const owned = (more: Record<string, unknown>) => approveMember(shop.storage, shop.config.nodeId, {
    appId: CLUB, owner: 'alice', filename: 'club.html', account: 'bob', role: 'member', approvedBy: 'alice', by: `alice@${shop.config.nodeId}`, ownerGhii: `alice@${shop.config.nodeId}`, ...more,
  } as never);

  it('another role was bought (control): the old role\'s access is back', async () => {
    await listThree();
    await owned({ expiresAt: inDays(20) });
    expect(await free()).toEqual(['plain']);
    expect((await failedPurchase('gold')).meanwhile).toEqual(['golden']);
    expect([(await shop.row('bob'))?.offerings, await free()]).toEqual([['off-plain'], ['plain']]);
  });

  it('the same role was bought, and the owner had given Bob one offering more than the role carries', async () => {
    await listThree();
    await owned({ expiresAt: inDays(20), offerings: ['off-plain', 'off-extra'] });
    expect(await free()).toEqual(['plain', 'extra']);
    await failedPurchase('member');
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(20);
    expect([(await shop.row('bob'))?.offerings, await free()]).toEqual([['off-plain', 'off-extra'], ['plain', 'extra']]);
  });

  it('the same role was bought after the term had ended', async () => {
    await listThree();
    await owned({ expiresAt: inDays(-1), offerings: [] });
    expect(await free()).toEqual([]);
    expect((await failedPurchase('member')).meanwhile).toEqual(['plain']);
    expect(daysTo((await shop.row('bob'))?.expiresAt)).toBe(-1);
    expect(await free()).toEqual([]);
  });
});
