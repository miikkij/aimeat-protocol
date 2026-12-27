/**
 * @file test/unit/prover-fk9-undo-of-grant-and-request.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner decided about Bob, and what Bob asked for, before a purchase that fails after the member row was
 *   written: the ceiling of a free grant, a free grant of the owner's own, and an open request to join. All of it is there after the undo.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fk9-undo-of-grant-and-request.test.ts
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

const { approveMember } = await import('../../src/services/app/member-approve.js');
const { putCarryPlan, putRequest, listRequests } = await import('../../src/services/app-members/members.js');
const { putOffering } = await import('../../src/services/exchange/market.js');
const { issueGrant, readGrantForCall } = await import('../../src/services/metered/entitlements.js');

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

/** Buy a role; the purchase fails when everything of it is written. */
async function failedPurchase(role: string): Promise<void> {
  const watch = watchPurchase(shop.storage, { fails: true });
  await expect(shop.buy('bob', { kind: 'membership', app: CLUB, tool: role, input: { auto_renew: true } })).rejects.toThrow();
  watch.restore();
  expect([watch.reached(), stripe.held()]).toEqual([true, 0]);
}

describe('what was decided before a purchase that was undone', () => {
  const owned = () => approveMember(shop.storage, shop.config.nodeId, {
    appId: CLUB, owner: 'alice', filename: 'club.html', account: 'bob', role: 'member', approvedBy: 'alice', by: `alice@${shop.config.nodeId}`, ownerGhii: `alice@${shop.config.nodeId}`, expiresAt: inDays(20),
  });
  /** What POST /v1/exchange/grants does for the provider: `appId` names the app the grant belongs to. */
  const give = (action: string, cap: number | null, appId: string | null) => issueGrant(shop.storage, {
    consumerGaii: `bob@${shop.config.nodeId}`, appId, providerGhii: `alice@${shop.config.nodeId}`, ext: 'paidext', action, unit: 'morsels', listPricePerCall: 5,
    capCarriedUnits: cap, note: 'by hand', reason: appId ? { appId, role: 'member' } : null, grantedBy: 'alice',
  });
  const cap = async () => (await readGrantForCall(shop.storage, `bob@${shop.config.nodeId}`, 'paidext', 'plain'))?.grant?.capCarriedUnits;

  it.each([['the role Bob has (control)', 'member'], ['a higher role', 'gold']])('the ceiling on Bob\'s free use holds: he bought %s', async (_what, role) => {
    await listThree();
    await owned();
    await give('plain', 100, null);   // The owner raises or sets the ceiling of the grant the role gave.
    expect([await free(), await cap()]).toEqual([['plain'], 100]);
    await failedPurchase(role);
    expect([await free(), await cap()]).toEqual([['plain'], 100]);
  });

  it('a grant the owner gave Bob under the app, beside what his role carries, is still active', async () => {
    await listThree();
    await owned();
    await give('extra', null, CLUB);
    expect(await free()).toEqual(['plain', 'extra']);
    await failedPurchase('member');
    expect(await free()).toEqual(['plain', 'extra']);
  });

  it('Bob\'s open request to join is still there', async () => {
    await putRequest(shop.storage, { appId: CLUB, account: 'bob', note: 'I would like to join' });
    expect((await listRequests(shop.storage, CLUB)).map(r => r.owner)).toEqual(['bob']);
    await failedPurchase('member');
    expect(await shop.row('bob')).toBeNull();
    expect((await listRequests(shop.storage, CLUB)).map(r => r.owner)).toEqual(['bob']);
  });
});
