/**
 * @file test/unit/adult-record-beside-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The account is erased while a check of the person is being recorded: a credit card payment
 *   on the operator's Stripe account, a payment on another seller's, an identity check that is saved with
 *   its code, and the buyer's own confirmation of the card. In each, nothing about the person (the adult
 *   status, the proven name, the verification history) is stored under the erased name, which the next
 *   person to register it would read, and a payment that was taken stays taken. The same steps with no
 *   erasure record what they recorded before.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/adult-record-beside-erasure.test.ts
 *   PostgreSQL too: node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/adult-record-beside-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';

/** What happens at Stripe after the payment is made and before its answer arrives. */
let during: (() => Promise<unknown>) | null = null;
let intent = 0;
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string) => {
    const charge = { livemode: true, payment_method_details: { card: { funding: 'credit' } } };
    const paid = { id: `pi_${++intent}`, status: 'succeeded', livemode: true, payment_method: 'pm_1', latest_charge: charge };
    const work = during;
    during = null;
    await work?.();
    return new Response(JSON.stringify(url.includes('/checkout/sessions/')
      ? { id: 'cs_live_1', payment_status: 'paid', amount_total: 499, currency: 'eur', livemode: true, metadata: { aimeat_session: 'chk_1' }, payment_intent: paid }
      : paid), { status: 200 });
  },
}));

import { twoProviders, people, NODE, type People, type TestStorage } from './erasure-test-kit.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { stripePaymentHandler } from '../../src/commerce/stripe-handler.js';
import { stripeCheckoutHandler } from '../../src/commerce/stripe-checkout.js';
import { readAdult } from '../../src/services/account-facts/adult-assurance.js';
import { readVerifiedName } from '../../src/services/account-facts/verified-name.js';
import { readVerificationHistory } from '../../src/services/account/verification-history.js';
import { finishPendingProof, keepPendingProof, writeIdentityProof, type IdentityProof } from '../../src/services/account/identity-proof.js';
import { applyCardAdultConfirm } from '../../src/services/publish-decisions/internal/apply-card-adult.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('adult-record-beside-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: null, totpSecretEncryptionKey: null } as unknown as AimeatConfig;
const PROOF: IdentityProof = { method: 'ftn', issuer: 'https://bank.example', attributes: ['given_name', 'birthdate'], name: 'Alice Laine', adult: true };

beforeAll(() => setThisNodeId(NODE));

describe.each(names)('a check of a person beside the erasure of the account (%s)', (name) => {
  let s: TestStorage;
  let p: People;
  const erase = () => eraseOwner(s, NODE, p.alice, config);
  /** Everything a check of the person stores, read as the next person with the name would read it. */
  const left = async (): Promise<unknown[]> => [
    ...((await readAdult(s, p.aliceGhii)).verified ? ['adult'] : []),
    ...((await readVerifiedName(s, p.aliceGhii)) ? ['name'] : []),
    ...(await readVerificationHistory(s, p.aliceGhii)),
    ...(await listPublishRequests(s, p.aliceGhii)),
  ];
  const seller = () => ({ ghii: p.bobGhii, owner: p.bob, psp: { secretKey: 'sk_live_stand_in' } });
  const pay = (path: 'card' | 'page') => (path === 'card' ? stripePaymentHandler(config) : stripeCheckoutHandler(config)).collect({ config, storage: s }, {
    buyerGhii: p.aliceGhii, amount: 4_990_000, currency: 'EUR', reference: 'chk_1', fee: 0, instrument: path === 'card' ? 'pm_card_visa' : 'cs_live_1', seller: seller(),
  });

  beforeEach(async () => { s = storageOf(name); during = null; p = await people(s); });

  describe.each(['card', 'page'] as const)('a credit card payment, by %s', (path) => {
    it('on the operator\'s Stripe account is taken and records nobody when the buyer is erased meanwhile', async () => {
      await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
      during = erase;
      expect((await pay(path)).trackingCode).toMatch(/^pi_/);
      expect(await s.getOwner(p.alice)).toBeNull();
      expect(await left()).toEqual([]);
    });

    it('records nobody when the name was registered again meanwhile', async () => {
      await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
      during = async () => {
        await erase();
        const at = new Date(Date.now() + 5000).toISOString();
        await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk2', roles: ['owner'], createdAt: at });
        await s.createGHII({ ghii: p.aliceGhii, username: p.alice, nodeId: NODE, ownerName: p.alice, displayName: p.alice,
          verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
      };
      await pay(path);
      expect(await s.getGHII(p.aliceGhii)).not.toBeNull();
      expect(await left()).toEqual([]);
    });

    it('on another seller\'s account asks the next person with the name nothing', async () => {
      during = async () => {
        await erase();
        const at = new Date(Date.now() + 5000).toISOString();
        await s.createOwner({ name: p.alice, displayName: p.alice, publicKey: 'pk2', roles: ['owner'], createdAt: at });
      };
      expect((await pay(path)).trackingCode).toMatch(/^pi_/);
      expect(await left()).toEqual([]);
    });

    it('records the buyer, and asks the buyer of another seller, when nothing is erased', async () => {
      await pay(path);
      expect((await listPublishRequests(s, p.aliceGhii)).map(r => r.kind)).toEqual(['card-adult-confirm']);
      await s.updateOwner(p.bob, { roles: ['owner', 'operator'] });
      await pay(path);
      expect(await readAdult(s, p.aliceGhii)).toMatchObject({ verified: true, method: 'credit-card' });
    });
  });

  it('an identity check writes nothing for an account that is erased while it is saved', async () => {
    const ghii = (await s.getGHII(p.aliceGhii))!;
    await erase();
    await expect(writeIdentityProof(s, ghii, PROOF)).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
    expect(await left()).toEqual([]);
  });

  it('the code of a check answers that the account is gone when it is erased between the two steps', async () => {
    const code = await keepPendingProof(s, { owner: p.alice, createdAt: new Date().toISOString() }, PROOF);
    const real = s.deleteVerificationNonce.bind(s);
    s.deleteVerificationNonce = async (state: string) => { const spent = await real(state); await erase(); return spent; };
    try {
      expect(await finishPendingProof(s, p.alice, code)).toMatchObject({ ok: false, status: 404, code: 'IDENTITY_CHECK_NOT_FOUND' });
    } finally { delete (s as Partial<TestStorage>).deleteVerificationNonce; }
    expect(await left()).toEqual([]);
  });

  it('an identity check is saved whole when nothing is erased', async () => {
    const code = await keepPendingProof(s, { owner: p.alice, createdAt: new Date().toISOString() }, PROOF);
    expect(await finishPendingProof(s, p.alice, code)).toMatchObject({ ok: true, ghii: p.aliceGhii });
    expect((await s.getGHII(p.aliceGhii))!.verificationLevel).toBe(3);
    expect(await readAdult(s, p.aliceGhii)).toMatchObject({ verified: true, method: 'ftn' });
    expect((await readVerifiedName(s, p.aliceGhii))?.name).toBe('Alice Laine');
    expect(await readVerificationHistory(s, p.aliceGhii)).toHaveLength(1);
  });

  it('the buyer\'s confirmation of the card records nobody after the erasure, and the buyer before it', async () => {
    const by = { kind: 'human', by: p.aliceGhii } as never;
    const real = s.getMemory.bind(s);
    let first = true;
    s.getMemory = (async (...a: Parameters<typeof real>) => {
      const row = await real(...a);
      if (first) { first = false; await erase(); }
      return row;
    }) as typeof s.getMemory;
    try {
      await applyCardAdultConfirm({ storage: s, config } as never, p.aliceGhii, {} as never, by).catch(err => expect(err).toMatchObject({ code: 'ACCOUNT_GONE' }));
    } finally { delete (s as Partial<TestStorage>).getMemory; }
    expect(await left()).toEqual([]);
    const bobs = { kind: 'human', by: p.bobGhii } as never;
    expect(await applyCardAdultConfirm({ storage: s, config } as never, p.bobGhii, {} as never, bobs)).toEqual({ ok: true });
    expect((await readAdult(s, p.bobGhii)).verified).toBe(true);
  });
});
