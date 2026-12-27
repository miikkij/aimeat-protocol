/**
 * @file test/unit/prover-fk11-crossings-postgres.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a membership gets when two writers of it run at the same moment, on SQLite and PostgreSQL: a paid
 *   invitation applied twice, an invitation beside a purchase, a gift beside a renewal, and two apps that carry one offering.
 * @usage cd aimeat && node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/prover-fk11-crossings-postgres.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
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
const { approveMember } = await import('../../src/services/app/member-approve.js');
const { endMembership } = await import('../../src/services/app/member-end.js');
const { putInvite, applyAppInvitesForVerifiedEmail } = await import('../../src/services/app/member-invites.js');
const { inviteEmailHash } = await import('../../src/services/invitations.js');
const { grantPaidMembership, readSoldRole, membershipExt } = await import('../../src/commerce/membership-sale.js');
const { deliverPaidMembership } = await import('../../src/commerce/membership-deliver.js');
const { readSubscription, updateSubscription, runSubscriptionRenewals } = await import('../../src/commerce/subscriptions.js');
const { putOffering } = await import('../../src/services/exchange/market.js');
const { readGrantForCall } = await import('../../src/services/metered/entitlements.js');

requirePostgresWhenAsked('prover-fk11-crossings-postgres');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const DAY = 86_400_000;
const NODE = 'unit-crossings';
const daysTo = (iso: string | null | undefined): number => Math.round((Date.parse(iso ?? '') - Date.now()) / DAY);
const inDays = (n: number): string => new Date(Date.now() + n * DAY).toISOString();
const sleep = (ms: number) => new Promise<void>(r => { setTimeout(r, ms); });
/** Which of the two writers a storage call belongs to. */
const who = new AsyncLocalStorage<string>();

describe.each(names)('two writers of one membership [%s]', (provider) => {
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
  const invite = (charge: string) => putInvite(storage, { appId: app, emailHash: inviteEmailHash(email), emailShown: email, role: 'member', invitedBy: seller, paid: gift(charge) } as never);
  const apply = () => applyAppInvitesForVerifiedEmail(storage, NODE, inviteEmailHash(email), buyer);
  const buy = async (charge: string) => grantPaidMembership(storage, config, { sold: await readSoldRole(storage, config, app, 'member'), buyerGhii: buyer, buyerIdentity: buyer, autoRenew: true, keptPayment: card, charge, order: `checkout:${charge}` } as never);
  const held = async () => {
    const [row, sub] = [await getMemberRow(storage, app, bob), await readSubscription(storage, buyer, membershipExt(app), 'member')];
    return { days: daysTo(row?.expiresAt), subDays: daysTo(sub?.active_until), payments: [...(row?.paid?.charges ?? [])].sort() };
  };

  it.each([['one after the other (control)', false], ['at the same moment', true]])('a paid invitation is applied twice, %s: its period counts once', async (_what, together) => {
    await invite('pi_gift');
    if (together) await Promise.all([apply(), apply()]); else { await apply(); await apply(); }
    expect(await held()).toEqual({ days: 30, subDays: 30, payments: ['pi_gift'] });
  });

  it.each([['the purchase first (control)', false], ['the purchase while the invitation is applied', true]])('a paid invitation and a purchase of somebody who is no member yet, %s: both periods count', async (_what, crossing) => {
    await invite('pi_gift');
    if (!crossing) { await buy('pi_own'); await apply(); }
    else {
      // The invitation has read, inside its transaction, that Bob holds nothing. The purchase starts from outside it.
      let read = (): void => undefined;
      const wasRead = new Promise<void>(r => { read = r; });
      const bought = wasRead.then(() => buy('pi_own'));
      const settled = Promise.race([bought, sleep(1500)]);
      const hold = storage.transaction.bind(storage) as <T>(fn: () => Promise<T>) => Promise<T>;
      const get = storage.getMemory.bind(storage);
      let inside = false;
      let done = false;
      vi.spyOn(storage, 'transaction').mockImplementation((async (fn: () => Promise<unknown>) => hold(async () => {
        const outer = who.getStore() === 'invite' && !inside;
        if (outer) inside = true;
        return fn();
      })) as typeof storage.transaction);
      let reads = 0;
      vi.spyOn(storage, 'getMemory').mockImplementation(async (owner, key) => {
        const rec = await get(owner, key);
        // Inside the transaction the row is asked for by holdMemberRow and then by getMember: the last one decides.
        if (who.getStore() === 'invite' && inside && !done && key.startsWith('commerce.subscription.') && ++reads === 2) { done = true; read(); await settled; }
        return rec;
      });
      await Promise.all([who.run('invite', apply), bought]);
      expect(done).toBe(true);
    }
    expect(await held()).toEqual({ days: 60, subDays: 60, payments: ['pi_gift', 'pi_own'] });
  });

  it.each([['the renewal first (control)', false], ['the gift while the renewal is written', true]])('a gift and a renewal whose payments are noted in one bucket, %s: both periods count', async (_what, crossing) => {
    await buy('pi_first');
    const ext = membershipExt(app);
    const end = inDays(1);
    await updateSubscription(storage, buyer, ext, 'member', cur => ({ ...cur!, active_until: end }));
    const { updateMemberRow } = await import('../../src/services/app-members/members.js');
    await updateMemberRow(storage, app, bob, cur => ({ ...cur!, expiresAt: end, paid: { ...cur!.paid!, until: end } }));
    stripe.reset();
    const bucket = (ref: string) => createHash('sha256').update(ref).digest('hex')[0];
    const giftFor = (ref: string): string => { for (let i = 0; ; i++) if (bucket(`pi_gift_${i}`) === bucket(ref)) return `pi_gift_${i}`; };
    const renew = async () => (await runSubscriptionRenewals(storage, config, Date.now())).filter(r => r.buyer === buyer).map(r => r.result);
    const give = (ref: string) => deliverPaidMembership(storage, config, { appId: app, role: 'member', email, account: bob, paid: gift(ref) } as never);

    let ref: string;
    if (!crossing) {
      expect(await renew()).toEqual(['renewed']);
      ref = giftFor([...stripe.intents.keys()].at(-1)!);
      await give(ref);
    } else {
      let noted = (): void => undefined;
      const wasNoted = new Promise<void>(r => { noted = r; });
      const given = wasNoted.then(() => give(giftFor([...stripe.intents.keys()].at(-1)!)));
      const settled = Promise.race([given, sleep(400)]);   // The gift now holds the subscription, and waits for the bucket.
      let done = false;
      const pause = async (key: string) => { if (who.getStore() === 'renewal' && !done && key.startsWith('commerce.charge-index.') && stripe.intents.size) { done = true; noted(); await settled; } };
      const [ver, create] = [storage.setMemoryIfVersion.bind(storage), storage.createMemoryIfAbsent.bind(storage)];
      vi.spyOn(storage, 'setMemoryIfVersion').mockImplementation(async (r, v) => { const out = await ver(r, v); await pause(r.key); return out; });
      vi.spyOn(storage, 'createMemoryIfAbsent').mockImplementation(async (r) => { const out = await create(r); await pause(r.key); return out; });
      const [renewed] = await Promise.all([who.run('renewal', renew), given]);
      vi.restoreAllMocks();
      expect(done).toBe(true);
      ref = giftFor([...stripe.intents.keys()].at(-1)!);
      expect({ renewed, kept: stripe.held() }).toEqual({ renewed: ['renewed'], kept: 500 });
    }
    const charge = [...stripe.intents.keys()].at(-1)!;
    expect(await held()).toEqual({ days: 61, subDays: 61, payments: ['pi_first', charge, ref].sort() });
  });

  it.each([['one after the other (control)', false], ['at the same moment', true]])('two apps carry the same two offerings, in another order, %s: each gives both', async (_what, together) => {
    const at = new Date().toISOString();
    const ext = `ext${alice}`;
    const actions = ['plain', 'extra'].map(id => ({ id, name: id, description: id, commercial: { tollMorsels: 5 }, tollMorsels: 5 }));
    await storage.createExtension({ name: ext, version: '1.0.0', description: 'fixture', author: alice, status: 'active', requiredApis: [], actions, config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 1 }, federation: { advertise: false, capabilities: [] }, installedBy: alice, installedAt: at } as never);
    for (const { id } of actions) await putOffering(storage, { offeringId: `off-${id}-${alice}`, providerGhii: seller, providerOwner: alice, kind: 'ext-action', ext, action: id, title: id, description: id, tags: [], state: 'listed', createdAt: at, updatedAt: at } as never);
    const offer = (id: string) => `off-${id}-${alice}`;
    const shopApp = `${alice}/shop.html`;
    await sells({ roles: { member: [offer('plain'), offer('extra')] } });
    await sells({ roles: { member: [offer('extra'), offer('plain')] } }, shopApp);
    const approve = (filename: string) => who.run(filename, () => approveMember(storage, NODE, { appId: `${alice}/${filename}`, owner: alice, filename, account: bob, role: 'member', approvedBy: alice, by: seller, ownerGhii: seller }));

    // Each approval has written its first grant before either writes its second one.
    const first = new Set<string>();
    if (together) {
      const create = storage.createMemoryIfAbsent.bind(storage);
      vi.spyOn(storage, 'createMemoryIfAbsent').mockImplementation(async (r) => {
        const out = await create(r);
        const me = who.getStore();
        if (me && (r.value as { grant?: unknown } | null)?.grant && !first.has(me)) { first.add(me); for (let i = 0; i < 40 && first.size < 2; i++) await sleep(20); }
        return out;
      });
    }
    const said = together ? await Promise.all([approve('club.html'), approve('shop.html')]) : [await approve('club.html'), await approve('shop.html')];
    vi.restoreAllMocks();
    // One of the two apps ends its membership: what the other one carries stays (the one that lost a grant, if any did).
    const failed = said.map(r => (r.ok ? (r.access?.failed ?? []).length : -1));
    const stays = failed[1]! > 0 ? 'shop.html' : 'club.html';
    await endMembership(storage, NODE, stays === 'shop.html' ? app : shopApp, bob);
    const row = await getMemberRow(storage, `${alice}/${stays}`, bob);
    const free = await Promise.all(['plain', 'extra'].map(async id => (await readGrantForCall(storage, buyer, ext, id))?.state));
    expect({ failed, carried: row?.offerings.length, free }).toEqual({ failed: [0, 0], carried: 2, free: ['active', 'active'] });
  });
}, 60_000);
