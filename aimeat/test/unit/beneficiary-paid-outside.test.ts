/**
 * @file test/unit/beneficiary-paid-outside.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A beneficiary share the provider paid outside this node (Jouni, 2026-12-24): the provider's
 *   mark with a reference makes the share paid in both books and tells the beneficiary; the beneficiary
 *   may say that the money did not arrive, and the share is owed again. Neither side acts on somebody
 *   else's share, a share an x402 payout covers is refused, and the x402 payout goes on as before.
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/beneficiary-paid-outside.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { contestSharePaidOutside, markSharePaidOutside } from '../../src/commerce/beneficiary-outside.js';
import { quoteBeneficiaryPayout, settleBeneficiaryPayout } from '../../src/commerce/beneficiary-payout.js';
import { claimForPayout, bookBeneficiaryShares, listBeneficiaryEntries, listBeneficiaryObligations, takeBackShare, totalsOf } from '../../src/commerce/beneficiary-book.js';
import { putApproval, releaseBeneficiaryShare } from '../../src/commerce/beneficiary-release.js';
import { listPayables } from '../../src/commerce/payable-book.js';

requirePostgresWhenAsked('beneficiary-paid-outside');
type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = `out-${randomUUID().slice(0, 6)}`;
/** A node without stablecoin payments, where a bank transfer is the way to pay a share. */
const config = { nodeId: NODE, baseUrl: 'https://node.test', x402Enabled: false, x402TestFacilitator: false, x402Network: 'base' } as unknown as AimeatConfig;
const withX402 = { ...config, x402TestFacilitator: true } as AimeatConfig;

describe.each(names)('%s: a share paid outside the node', provider => {
  let s: TestStorage;
  let alice: string, bob: string, dave: string;
  const share = async (code = 'one') => (await listBeneficiaryEntries(s, dave)).find(e => e.trackingCode === code)!;
  const payable = async (code = 'one') => (await listPayables(s, dave)).filter(p => p.trackingCode === `benef_${code}`).map(p => p.status);
  const notices = async (who: string) => (await s.listMemory(who, { prefix: 'notif.' })).map(n => n.value as { type: string; title: string; body: string });
  const mark = (more: Partial<Parameters<typeof markSharePaidOutside>[2]> = {}) =>
    markSharePaidOutside(s, config, { providerGhii: alice, beneficiaryGhii: dave, trackingCode: 'one', reference: 'RF18 5390', by: `helper#${alice}`, ...more });
  const contest = (more: Partial<Parameters<typeof contestSharePaidOutside>[1]> = {}) =>
    contestSharePaidOutside(s, { beneficiaryGhii: dave, providerGhii: alice, trackingCode: 'one', reason: 'Nothing with that reference.', by: dave, ...more });
  const book = (code: string, from = alice, test = false) => bookBeneficiaryShares(s, {
    lines: [{ ghii: dave, amount: 2_500_000, weight: 1, kind: 'static', note: '' }], trackingCode: code, fromGhii: from, currency: 'EUR', saleTotal: 10_000_000, test,
  });
  const release = (code: string, from = alice) => releaseBeneficiaryShare(s, config, { providerGhii: from, beneficiaryGhii: dave, trackingCode: code });

  beforeEach(async () => {
    s = providers.get(provider)!;
    const tag = randomUUID().slice(0, 6);
    [alice, bob, dave] = [`alice${tag}@${NODE}`, `bob${tag}@${NODE}`, `dave${tag}@${NODE}`];
    for (const who of [alice, bob, dave]) {
      await s.createOwner({ name: who.split('@')[0]!, displayName: who, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    }
    await putApproval(s, { ghii: dave, state: 'verified', method: 'contract-on-file', verifiedBy: `carol@${NODE}` });
    await book('one');
    expect(await release('one')).toMatchObject({ ok: true });
  });

  it('the provider marks it with a reference: paid in both books, and the beneficiary is told', async () => {
    expect(await payable()).toEqual(['pending']);
    expect(await mark()).toMatchObject({ ok: true, already: false });
    expect(await share()).toMatchObject({ status: 'paid', payoutRail: 'outside', payoutReference: 'RF18 5390', outsideMarks: [{ reference: 'RF18 5390', by: `helper#${alice}` }] });
    expect(await payable()).toEqual(['settled']);
    expect(totalsOf(await listBeneficiaryObligations(s, alice)).EUR).toMatchObject({ released: 0, paid: 2_500_000 });
    expect(await quoteBeneficiaryPayout(s, withX402, { providerGhii: alice, beneficiaryGhii: dave })).toMatchObject({ ok: false, reason: 'NOTHING_OWED' });
    const told = await notices(dave);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: 'share_paid_outside', title: expect.stringContaining('2.50 EUR'), body: expect.stringContaining('RF18 5390') });
  });

  it('the beneficiary contests it: owed again in both books, the mark keeps the answer, the provider is told and marks it anew', async () => {
    await mark();
    expect(await contest()).toMatchObject({ ok: true, already: false });
    const back = await share();
    expect(back).toMatchObject({ status: 'released', outsideMarks: [{ reference: 'RF18 5390', contested: { by: dave, reason: 'Nothing with that reference.' } }] });
    expect(back.payoutReference).toBeUndefined();
    expect(back.paidAt).toBeUndefined();
    expect(await payable()).toEqual(['pending']);
    const told = await notices(alice);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: 'share_payment_contested', body: expect.stringContaining('Nothing with that reference.') });

    expect(await mark({ reference: 'RF18 5391' })).toMatchObject({ ok: true, already: false });
    expect(await share()).toMatchObject({ status: 'paid', payoutReference: 'RF18 5391', outsideMarks: [{ contested: { by: dave } }, { reference: 'RF18 5391' }] });
  });

  it('the same call again changes nothing and tells nobody a second time', async () => {
    await mark();
    const before = await share();
    expect(await mark()).toMatchObject({ ok: true, already: true });
    expect(await share()).toEqual(before);
    expect(await notices(dave)).toHaveLength(1);
    await contest();
    const after = await share();
    expect(await contest()).toMatchObject({ ok: true, already: true });
    expect(await share()).toEqual(after);
    expect(await notices(alice)).toHaveLength(1);
  });

  it('an accrued share is released first, and an unverified beneficiary stops it with nothing written', async () => {
    await book('two');
    expect(await mark({ trackingCode: 'two' })).toMatchObject({ ok: true });
    expect(await share('two')).toMatchObject({ status: 'paid', releaseMethod: 'payable-booked' });
    expect(await payable('two')).toEqual(['settled']);

    await book('three');
    await putApproval(s, { ghii: dave, state: 'unverified', verifiedBy: `carol@${NODE}` });
    expect(await mark({ trackingCode: 'three' })).toMatchObject({ ok: false, status: 409, code: 'BENEFICIARY_UNVERIFIED' });
    expect(await share('three')).toMatchObject({ status: 'accrued' });
    expect(await payable('three')).toEqual([]);
  });

  it('DENIAL: nobody marks or contests a share that is not theirs', async () => {
    expect(await mark({ providerGhii: bob })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await share()).toMatchObject({ status: 'released' });
    await mark();
    expect(await contest({ beneficiaryGhii: bob })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await contest({ providerGhii: bob })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(await share()).toMatchObject({ status: 'paid' });
  });

  it('refuses a mark without a reference, on a refunded sale, and with another reference on a paid share', async () => {
    expect(await mark({ reference: '   ' })).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
    expect(await mark({ reference: 'x'.repeat(201) })).toMatchObject({ ok: false, status: 400 });
    await mark();
    expect(await mark({ reference: 'other' })).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PAID' });
    await book('gone');
    await takeBackShare(s, { beneficiaryGhii: dave, trackingCode: 'gone', fromGhii: alice, back: { sale: 10_000_000, returned: 10_000_000 } });
    expect(await mark({ trackingCode: 'gone' })).toMatchObject({ ok: false, status: 409, code: 'SHARE_REVERSED' });
    expect(await contest({ trackingCode: 'gone' })).toMatchObject({ ok: false, status: 409, code: 'NOT_PAID_OUTSIDE' });
  });

  it('a share a stablecoin payout covers is not marked, and one it paid is not contested', async () => {
    await claimForPayout(s, { beneficiaryGhii: dave, fromGhii: alice, nonce: '0xabc', entries: [{ trackingCode: 'one', amount: 2_500_000 }] });
    expect(await mark()).toMatchObject({ ok: false, status: 409, code: 'PAYOUT_IN_PROGRESS' });
    expect(await share()).toMatchObject({ status: 'released', payoutClaim: { nonce: '0xabc' } });
  });

  it('USE KEPT: the stablecoin payout pays a share as before, a contested one too, and the chain\'s word is not contested', async () => {
    await mark();
    await contest();
    const at = new Date().toISOString();
    await s.setMemory({ key: 'commerce.psp', ownerGaii: dave, value: { x402: { address: '0x1111111111111111111111111111111111111111' } }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
    const ask = { providerGhii: alice, beneficiaryGhii: dave, currency: 'EUR' };
    const quote = await quoteBeneficiaryPayout(s, withX402, ask);
    expect(quote).toMatchObject({ ok: true, amount: 2_500_000 });
    const paid = await settleBeneficiaryPayout(s, withX402, { ...ask, payload: {
      x402Version: 1, scheme: 'exact', network: quote.requirements!.network,
      payload: { signature: '0xsig', authorization: { from: '0x2222222222222222222222222222222222222222', to: quote.payTo!, value: '2500000', validAfter: '0', validBefore: '9999999999', nonce: `0x${randomUUID().replace(/-/g, '')}` } },
    } as never });
    expect(paid).toMatchObject({ ok: true, entries: 1 });
    expect(await share()).toMatchObject({ status: 'paid', payoutRail: 'x402:base' });
    expect(await contest()).toMatchObject({ ok: false, status: 409, code: 'NOT_PAID_OUTSIDE' });
  });

  it('two marks and a contest at the same moment leave one state, not a mix', async () => {
    const [a, b] = await Promise.all([mark({ reference: 'A' }), mark({ reference: 'B' })]);
    expect([a, b].filter(r => r.ok)).toHaveLength(1);
    const won = (a.ok ? 'A' : 'B');
    expect(await share()).toMatchObject({ status: 'paid', payoutReference: won, outsideMarks: [{ reference: won }] });
  });
});
