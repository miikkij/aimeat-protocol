/**
 * @file test/unit/prover-fk12-unpaid-invitation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invitation the owner sent, which nobody paid for yet: it gives its days once, also when it is applied twice,
 *   and a payment that reaches it while it is applied is not lost. On SQLite and PostgreSQL.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fk12-unpaid-invitation.test.ts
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

requirePostgresWhenAsked('prover-fk12-unpaid-invitation');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const DAY = 86_400_000;
const NODE = 'unit-crossings';
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const inDays = (n: number): string => new Date(Date.now() + n * DAY).toISOString();

describe.each(names)('the owner invited an address to a role [%s]', (provider) => {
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
      await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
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
  afterEach(() => { vi.restoreAllMocks(); });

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

  it.each([['one after the other (control)', false], ['the second one had read it before the first one removed it', true]])('applied twice, %s: its 30 days count once', async (_what, crossing) => {
    await own();
    if (!crossing) { await apply(); await apply(); }
    else {
      const get = storage.listAllMemory.bind(storage);
      let done = false;
      vi.spyOn(storage, 'listAllMemory').mockImplementation(async (o) => {
        const out = await get(o);
        if (!done && out.items.some(r => r.key.endsWith(`.${hash()}`))) { done = true; await apply(); }   // The first one, from its start to its end.
        return out;
      });
      await apply();
      expect(done).toBe(true);
    }
    expect((await held()).days).toBe(30);
  });

  it.each([['the payment first (control)', false], ['the payment while the invitation is applied', true]])('somebody pays for the invited address, %s: the payment gives its period', async (_what, crossing) => {
    await own();
    // The address is not verified on Bob's account yet: he opened the link of the invitation.
    const pay = async () => expect((await deliverPaidMembership(storage, config, { appId: app, role: 'member', email, paid: gift('pi_gift') } as never)).outcome).toBe('updated');
    if (!crossing) await pay();
    else {
      // After the invitation was read and before the approval is written.
      const getApp = storage.getApp.bind(storage);
      let done = false;
      vi.spyOn(storage, 'getApp').mockImplementation(async (...a) => {
        if (!done) { done = true; await pay(); }
        return getApp(...a);
      });
      await apply();
      expect(done).toBe(true);
    }
    if (!crossing) await apply();
    vi.restoreAllMocks();
    expect(await counted()).toEqual(['pi_gift']);
    await apply();   // The address is verified later.
    expect((await held()).days).toBe(60);
  });
}, 60_000);
