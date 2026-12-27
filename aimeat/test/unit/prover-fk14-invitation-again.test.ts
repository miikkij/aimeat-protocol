/**
 * @file test/unit/prover-fk14-invitation-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An open invitation that is refunded, cancelled or sent again while it becomes a membership and somebody
 *   pays for the address again: the refunded payment gives nothing, and the new purchase stays. On SQLite and PostgreSQL.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fk14-invitation-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeStripe } from '../helpers/fake-stripe.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const stripe = fakeStripe();
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: (url: string, init: RequestInit) => stripe.fetch(url, init),
}));

const mail = { enabled: false, sent: 0 };
vi.mock('../../src/services/node/context.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/node/context.js')>();
  const email = { get enabled() { return mail.enabled; }, sendRaw: async () => { mail.sent++; return true; } };
  return { ...real, nodeContext: () => ({ ...real.nodeContext(), email }) };
});

const { loadConfig } = await import('../../src/config.js');
const { registerCommerceRails } = await import('../../src/server-bootstrap/commerce-rails.js');
const { registerPaymentHandler } = await import('../../src/commerce/payment-handlers.js');
const { stripePaymentHandler } = await import('../../src/commerce/stripe-handler.js');
const { putCarryPlan, getMemberRow } = await import('../../src/services/app-members/members.js');
const { putInvite, listInvites, applyAppInvitesForVerifiedEmail } = await import('../../src/services/app/member-invites.js');
const { inviteEmailHash } = await import('../../src/services/invitations.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
const { deliverPaidMembership } = await import('../../src/commerce/membership-deliver.js');
const { readSubscription } = await import('../../src/commerce/subscriptions.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
const { cancelInvite } = await import('../../src/services/app/roster-ops.js');

requirePostgresWhenAsked('prover-fk14-invitation-again');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const DAY = 86_400_000;
const NODE = 'unit-crossings';
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const inDays = (n: number): string => new Date(Date.now() + n * DAY).toISOString();

describe.each(names)('an open invitation that is removed or written while another one takes its place [%s]', (provider) => {
  let storage: Storage;
  let config: AimeatConfig;
  let alice = '', bob = '', app = '', seller = '', buyer = '', email = '';
  const card = { handler: 'com.stripe.spt', customer: 'cus_1', payment_method: 'pm_card' };

  beforeEach(async () => {
    storage = storageOf(provider);
    const tag = randomUUID().slice(0, 8);
    [alice, bob] = [`alice${tag}`, `bob${tag}`];
    [app, seller, buyer, email] = [`${alice}/club.html`, `${alice}@${NODE}`, `${bob}@${NODE}`, `${bob}@example.com`];
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, commerceFeePercent: 10, burnRate: 0, registrationMode: 'open' } as AimeatConfig;
    const at = new Date().toISOString();
    for (const name of [alice, bob]) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
      await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at, ...(name === bob ? { emailHash: inviteEmailHash(email) } : {}) } as never);
    }
    await storage.setMemory({ key: 'commerce.psp', ownerGaii: seller, value: { provider: 'stripe', secretKey: 'sk_live_stand_in' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    for (const filename of ['club.html', 'shop.html']) {
      await storage.createApp({
        ownerGaii: seller, ownerName: alice, filename, versionNumber: 1, manifest: { name: filename, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: alice, usesCortex: [] },
        mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at,
      } as never);
    }
    await registerCommerceRails(config, new Map());
    registerPaymentHandler(stripePaymentHandler(config));
    await sells({});
  });
  afterEach(() => { vi.restoreAllMocks(); mail.enabled = false; mail.sent = 0; });

  const sells = (more: Record<string, unknown>, appId = app) => putCarryPlan(storage, {
    appId, setBy: alice, roles: { member: [] }, terms: { member: { days: 30 } }, sale: { member: { amount: 5_000_000, currency: 'EUR', renews: true } }, ...more,
  } as never);
  const gift = (charge: string) => ({ via: 'checkout' as const, until: inDays(30), renews: true, amount: 5_000_000, currency: 'EUR', periodDays: 30, charges: [charge], purchase: `guest-${charge}`, keptPayment: card });
  const apply = () => applyAppInvitesForVerifiedEmail(storage, NODE, inviteEmailHash(email), buyer);
  const held = async () => {
    const [row, sub] = [await getMemberRow(storage, app, bob), await readSubscription(storage, buyer, membershipExt(app), 'member')];
    return { days: daysTo(row?.expiresAt), subDays: daysTo(sub?.active_until), payments: [...(row?.paid?.charges ?? [])].sort() };
  };

  const { hash, own } = { hash: () => inviteEmailHash(email), own: () => putInvite(storage, { appId: app, emailHash: inviteEmailHash(email), emailShown: email, role: 'member', invitedBy: seller, term: { days: 30 } }) };
  /** The payments the member's row or an open invitation names. */
  const counted = async () => [...(await held()).payments, ...(await listInvites(storage, app)).flatMap(i => i.paid?.charges ?? [])];

  /** An invitation somebody paid for, with `days` left of what was bought. */
  const paidInvite = (charge: string, days = 30, more: Record<string, unknown> = {}) => putInvite(storage, {
    appId: app, emailHash: hash(), emailShown: email, role: 'member', invitedBy: seller, paid: { ...gift(charge), until: inDays(days) }, ...more,
  } as never);
  /** Another payment for the address, which is not verified on Bob's account yet: he opened the link of the invitation. */
  const pay = async (charge: string, outcome = 'updated') => expect((await deliverPaidMembership(storage, config, { appId: app, role: 'member', email, paid: gift(charge) } as never)).outcome).toBe(outcome);
  const refund = (charge: string) => endMembershipsByCharge(storage, config, seller, [charge]);
  const isInvite = (key: string) => key.startsWith('appmeminv.') && key.endsWith(`.${hash()}`);
  /** Run `act` whole, once, right before the `nth` call of one of `calls` that is for the invitation. */
  const before = (calls: Array<'getMemory' | 'deleteMemoryIfVersion' | 'setMemoryIfVersion'>, nth: number, act: () => Promise<unknown>) => {
    const seen = { done: false, n: 0 };
    for (const name of calls) {
      const real = (storage[name] as (...a: unknown[]) => Promise<unknown>).bind(storage);
      vi.spyOn(storage, name as 'getMemory').mockImplementation((async (...a: unknown[]) => {
        const key = typeof a[0] === 'string' ? a[1] as string : (a[0] as { key: string }).key;
        if (!seen.done && isInvite(key) && ++seen.n === nth) { seen.done = true; await act(); }
        return real(...a);
      }) as never);
    }
    return seen;
  };

  it.each([0, 1, 2, 3, 4])('a payment is refunded, and its invitation becomes a membership right before call %i for it (0: after the refund, the control): it gives nothing', async (nth) => {
    await paidInvite('pi_1');
    const seen = before(['getMemory', 'deleteMemoryIfVersion'], nth, () => apply());
    await refund('pi_1');
    expect(seen.done).toBe(nth > 0);
    vi.restoreAllMocks();
    await apply();
    expect(await held()).toMatchObject({ days: NaN, payments: [] });
  });

  const again = async () => { await apply(); await pay('pi_2', 'invited'); };
  const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
    ['refunds the first payment', () => paidInvite('pi_1'), () => refund('pi_1')],
    ['cancels the invitation they sent', () => own(), async () => {
      const [inv] = await listInvites(storage, app);
      return cancelInvite(storage, config, { sub: seller, owner: alice, roles: ['owner'], scopes: ['*'] } as never, { owner: alice, filename: 'club.html' }, inv!.id);
    }],
    ['sends the invitation again', () => own(), () => own()],
  ];
  it.each(cases.flatMap(([what, make, act]) => [[what, 'before (control)', make, act], [what, 'at the same moment', make, act]] as const))('the owner %s, and Bob joins and somebody pays for his address %s: the new purchase stays', async (_what, when, make, act) => {
    await make();
    if (when === 'at the same moment') {
      const seen = before(['deleteMemoryIfVersion', 'setMemoryIfVersion'], 1, again);
      await act();
      expect(seen.done).toBe(true);
    } else { await act(); if (!(await listInvites(storage, app)).length) await pay('pi_2', 'invited'); else await again(); }
    vi.restoreAllMocks();
    expect(await counted()).toContain('pi_2');
  });
}, 60_000);
