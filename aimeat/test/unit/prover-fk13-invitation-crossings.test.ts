/**
 * @file test/unit/prover-fk13-invitation-crossings.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An open invitation that a payment, a refund, the hourly mail, the owner or an erasure reaches while it is
 *   applied or removed: each payment counts once, a refunded one gives nothing, and an erased person leaves no row.
 *   On SQLite and PostgreSQL.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fk13-invitation-crossings.test.ts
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
const { putCarryPlan, getMemberRow, putMember } = await import('../../src/services/app-members/members.js');
const { putInvite, listInvites, applyAppInvitesForVerifiedEmail } = await import('../../src/services/app/member-invites.js');
const { inviteEmailHash } = await import('../../src/services/invitations.js');
const { membershipExt } = await import('../../src/commerce/membership-sale.js');
const { deliverPaidMembership, mailDueInvitations } = await import('../../src/commerce/membership-deliver.js');
const { readSubscription } = await import('../../src/commerce/subscriptions.js');
const { endMembershipsByCharge } = await import('../../src/commerce/membership-end.js');
const { removeRosterMember } = await import('../../src/services/app/roster-write.js');
const { eraseAppMembership } = await import('../../src/services/app/member-erasure.js');

requirePostgresWhenAsked('prover-fk13-invitation-crossings');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const DAY = 86_400_000;
const NODE = 'unit-crossings';
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const inDays = (n: number): string => new Date(Date.now() + n * DAY).toISOString();

describe.each(names)('an open invitation and what reaches it at the same moment [%s]', (provider) => {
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
  /** Run `act` whole, once, right before the invitation is deleted by its key. */
  const beforeRemoval = (act: () => Promise<unknown>) => {
    const [del, delAt] = [storage.deleteMemory.bind(storage), storage.deleteMemoryIfVersion.bind(storage)];
    const seen = { done: false };
    const once = async (key: string) => { if (!seen.done && isInvite(key)) { seen.done = true; await act(); } };
    vi.spyOn(storage, 'deleteMemory').mockImplementation(async (ns, key, ...rest) => { await once(key); return del(ns, key, ...rest); });
    vi.spyOn(storage, 'deleteMemoryIfVersion').mockImplementation(async (ns, key, ...rest) => { await once(key); return delAt(ns, key, ...rest); });
    return seen;
  };

  it.each([['the payment first (control)', false], ['the invitation is applied after the payment read it', true]])('a second payment for a paid invitation, %s: two payments give two periods', async (_what, crossing) => {
    await paidInvite('pi_1');
    if (!crossing) { await pay('pi_2'); await apply(); }
    else {
      const get = storage.getMemory.bind(storage);
      let done = false;
      vi.spyOn(storage, 'getMemory').mockImplementation(async (ns, key, ...rest) => {
        const out = await get(ns, key, ...rest);
        if (!done && isInvite(key)) { done = true; await apply(); }   // Bob opens the link: from its start to its end.
        return out;
      });
      // The first invitation is a membership now, so the second payment makes an invitation of its own.
      await pay('pi_2', 'invited');
      expect(done).toBe(true);
    }
    vi.restoreAllMocks();
    await apply();   // The address is verified later.
    expect(await held()).toEqual({ days: 60, subDays: 60, payments: ['pi_1', 'pi_2'] });
  });

  it.each([
    ['applied, then the hourly mail (control)', 'applied', false], ['applied after the hourly mail listed it', 'applied', true],
    ['refunded, then the hourly mail (control)', 'refunded', false], ['refunded after the hourly mail listed it', 'refunded', true],
  ] as const)('a paid invitation whose mail is still owed, %s: the payment counts once, or not at all after its refund', async (_what, how, crossing) => {
    // Seven days were bought two days ago, and the owner's mails of these days were used up.
    await paidInvite('pi_1', 5, { mailDue: true });
    const { items } = await storage.listAllMemory({ ownerPrefix: 'app-member-invite', prefix: 'appmeminv.', limit: 1000 } as never);
    const row = items.find(r => isInvite(r.key))!;
    await storage.setMemory({ ...row, value: { ...(row.value as object), expiresAt: inDays(5) }, version: row.version + 1 });
    mail.enabled = true;
    const act = () => (how === 'applied' ? apply() : refund('pi_1'));
    if (!crossing) { await act(); await mailDueInvitations(storage, config); }
    else {
      const list = storage.listAllMemory.bind(storage);
      let done = false;
      vi.spyOn(storage, 'listAllMemory').mockImplementation(async (o) => {
        const out = await list(o);
        if (!done && out.items.some(r => isInvite(r.key))) { done = true; await act(); }
        return out;
      });
      await mailDueInvitations(storage, config);
      expect(done).toBe(true);
    }
    vi.restoreAllMocks();
    await apply();   // Bob verifies the address, or opens the mail that left.
    expect(await held()).toEqual(how === 'applied' ? { days: 5, subDays: 5, payments: ['pi_1'] } : { days: NaN, subDays: NaN, payments: [] });
  });

  it.each([['before the refund (control)', false], ['while the refund removes the invitation', true]])('a payment is refunded, and another one arrives %s: the other one keeps its period', async (_what, crossing) => {
    await paidInvite('pi_1');
    if (!crossing) await pay('pi_2');
    const seen = crossing ? beforeRemoval(() => pay('pi_2')) : { done: true };
    await refund('pi_1');
    expect(seen.done).toBe(true);
    vi.restoreAllMocks();
    expect(await counted()).toEqual(['pi_2']);
  });

  it.each([['before it (control)', false], ['while the open invitation is removed', true]])('the owner removes a member, and somebody pays for the address %s: the purchase stays', async (_what, crossing) => {
    await putMember(storage, { appId: app, account: bob, role: 'member', approvedBy: alice, expiresAt: inDays(3) } as never);
    await own();
    if (!crossing) await pay('pi_gift');
    const seen = crossing ? beforeRemoval(() => pay('pi_gift')) : { done: true };
    const out = await removeRosterMember(storage, config, { sub: seller, owner: alice, roles: ['owner'], scopes: ['*'] } as never, { owner: alice, filename: 'club.html' }, bob);
    expect(out.ok).toBe(true);
    expect(seen.done).toBe(true);
    vi.restoreAllMocks();
    expect(await counted()).toEqual(['pi_gift']);
  });

  it.each([['before it (control)', false], ['while the erasure runs', true]])('Bob erases his account, and his invitation is applied %s: no row names him afterwards', async (_what, crossing) => {
    await own();
    if (!crossing) await apply();
    let begin = (): void => {};
    const started = new Promise<void>(r => { begin = r; });
    // Outside the erasure's transaction, as another request is.
    const other = started.then(() => apply());
    const list = storage.listAllMemory.bind(storage);
    let done = false;
    vi.spyOn(storage, 'listAllMemory').mockImplementation(async (o) => {
      if (crossing && !done && o?.ownerPrefix === 'app-member-request') {   // The member rows are deleted, the invitations are not.
        done = true;
        begin();
        await Promise.race([other, new Promise(r => setTimeout(r, 2000))]);   // SQLite makes the other request wait for the erasure.
      }
      return list(o);
    });
    await storage.transaction(() => eraseAppMembership(storage, bob));
    expect(done).toBe(crossing);
    begin();
    await other;
    vi.restoreAllMocks();
    expect(await getMemberRow(storage, app, bob)).toBeNull();
  });
}, 60_000);
