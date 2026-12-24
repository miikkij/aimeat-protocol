/**
 * @file test/unit/beneficiary-payout-safety.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Paying a beneficiary share on chain: two signed payouts at once settle one, a payout whose
 *   answer never came keeps its shares, the beneficiary must be verified when the money goes, coins of a
 *   test network pay no real debt, the operator sees the beneficiary's own address, a paid share is
 *   settled in the beneficiary's payable book, and a release is written whole or not at all (security
 *   review portion 43: F-985c8a8305, F-3193f2048f, F-83a4822b54, F-08663ae7a7, F-1370bb7148, F-6456ea9e73).
 *   The node's own HTTP facilitator runs; its service is a stand-in in this process and nothing leaves it.
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/beneficiary-payout-safety.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

/** The payment service: what it was asked, and how it answers the next settlement. */
const service = { settles: [] as string[], answer: 'ok' as 'ok' | 'refuse' | 'lost', wait: 0 };
vi.mock('../../src/utils/url-validator.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  safeFetch: async (url: string, init: RequestInit) => {
    const nonce = JSON.parse(String(init.body)).paymentPayload.payload.authorization.nonce as string;
    if (url.endsWith('/verify')) return new Response(JSON.stringify({ isValid: true }));
    service.settles.push(nonce);
    if (service.wait) await new Promise(r => setTimeout(r, service.wait));
    if (service.answer === 'lost') throw new Error('timed out');
    return new Response(JSON.stringify(service.answer === 'ok' ? { success: true, transaction: `0xtx${nonce.slice(2, 8)}` } : { success: false, errorReason: 'insufficient_funds' }));
  },
}));

const { requirePostgresWhenAsked } = await import('./postgres-arm.js');
const { createStorage } = await import('../../src/storage/storage-factory.js');
const { quoteBeneficiaryPayout, settleBeneficiaryPayout } = await import('../../src/commerce/beneficiary-payout.js');
const { listOpenPayoutHoldsOnNode, possiblePayoutViews, markPayoutHoldArrived } = await import('../../src/commerce/beneficiary-payout-hold.js');
const { bookBeneficiaryShares, listBeneficiaryEntries } = await import('../../src/commerce/beneficiary-book.js');
const { putApproval, releaseBeneficiaryShare } = await import('../../src/commerce/beneficiary-release.js');
const { listPayables } = await import('../../src/commerce/payable-book.js');
const { isServiceOwnedKey, isOwnerRemovableServiceKey } = await import('../../src/utils/reserved-keys.js');
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('beneficiary-payout-safety');
type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const NODE = `pay-${randomUUID().slice(0, 6)}`;
const live = { nodeId: NODE, baseUrl: 'https://node.test', x402Enabled: true, x402TestFacilitator: false, x402Network: 'base', x402FacilitatorUrl: 'https://pay.test' } as unknown as AimeatConfig;
const testnet = { ...live, x402Network: 'base-sepolia' } as AimeatConfig;
const ADDRESS = '0x1111111111111111111111111111111111111111';
const OPERATOR = `carol@${NODE}`;

describe.each(names)('%s: a beneficiary share is paid once, to a person who was checked', provider => {
  let s: TestStorage;
  let alice: string, dave: string;
  /** Dave is owed `amount` by alice under `code`, and alice has released it. */
  async function owed(code: string, amount: number, more: { test?: boolean; release?: boolean } = {}): Promise<void> {
    await bookBeneficiaryShares(s, { lines: [{ ghii: dave, amount, weight: 1, kind: 'static', note: '' }], trackingCode: code, fromGhii: alice, currency: 'USD', test: more.test });
    if (more.release !== false) expect(await releaseBeneficiaryShare(s, live, { providerGhii: alice, beneficiaryGhii: dave, trackingCode: code })).toMatchObject({ ok: true });
  }
  const setAddress = async (who: string, address: string) => {
    const at = new Date().toISOString();
    const had = await s.getMemory(who, 'commerce.psp');
    await s.setMemory({ key: 'commerce.psp', ownerGaii: who, value: { x402: { address } }, visibility: 'private', tags: [], ttlHours: null, version: (had?.version ?? 0) + 1, createdAt: at, updatedAt: at });
  };
  const quote = (config = live) => quoteBeneficiaryPayout(s, config, { providerGhii: alice, beneficiaryGhii: dave, currency: 'USD' });
  const signed = (nonce: string, value: number) => ({
    x402Version: 1, scheme: 'exact', network: 'base',
    payload: { signature: '0xsig', authorization: { from: '0x2222222222222222222222222222222222222222', to: ADDRESS, value: String(value), validAfter: '0', validBefore: '9999999999', nonce } },
  }) as never;
  const pay = (nonce: string, value: number, config = live) => settleBeneficiaryPayout(s, config, { providerGhii: alice, beneficiaryGhii: dave, currency: 'USD', payload: signed(nonce, value) });
  const notArrived = (nonce: string) => settleBeneficiaryPayout(s, live, { providerGhii: alice, beneficiaryGhii: dave, currency: 'USD', notArrivedNonce: nonce });
  const states = async () => Object.fromEntries((await listBeneficiaryEntries(s, dave)).map(e => [e.trackingCode, e.status]));
  const nonceOf = () => `0x${randomUUID().replace(/-/g, '')}`;
  const holdsOf = async () => (await listOpenPayoutHoldsOnNode(s)).filter(h => h.provider === alice);

  beforeEach(async () => {
    s = providers.get(provider)!;
    Object.assign(service, { settles: [], answer: 'ok', wait: 0 });
    const tag = randomUUID().slice(0, 6);
    [alice, dave] = [`alice${tag}@${NODE}`, `dave${tag}@${NODE}`];
    for (const who of [alice, dave]) {
      await s.createOwner({ name: who.split('@')[0]!, displayName: who, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' } as never);
    }
    await putApproval(s, { ghii: dave, state: 'verified', method: 'contract-on-file', verifiedBy: OPERATOR });
    await setAddress(dave, ADDRESS);
    await owed('one', 2_000_000);
    await owed('two', 1_000_000);
  });

  it('ATTACK: two payouts signed on the same quote settle once', async () => {
    service.wait = 50;
    const [a, b] = [nonceOf(), nonceOf()];
    const out = await Promise.all([pay(a, 3_000_000), pay(b, 3_000_000)]);
    expect(service.settles).toHaveLength(1);
    expect(out.filter(r => r.ok)).toHaveLength(1);
    expect(out.find(r => !r.ok)).toMatchObject({ reason: expect.stringMatching(/^(PAYOUT_IN_PROGRESS|POSSIBLE_PAYMENT_OPEN|NOTHING_OWED)$/) });
    expect(await states()).toEqual({ one: 'paid', two: 'paid' });
    expect(await holdsOf()).toEqual([]);
  });

  it('USE KEPT: a payout settles, the shares read paid in both books, and the next quote owes nothing', async () => {
    const q = await quote();
    expect(q).toMatchObject({ ok: true, amount: 3_000_000, payTo: ADDRESS });
    const nonce = nonceOf();
    expect(await pay(nonce, 3_000_000)).toMatchObject({ ok: true, amount: 3_000_000, entries: 2, payTo: ADDRESS });
    expect(await states()).toEqual({ one: 'paid', two: 'paid' });
    // F-1370bb7148: the payable entry a release wrote as pending follows the share.
    expect((await listPayables(s, dave)).map(p => p.status)).toEqual(['settled', 'settled']);
    expect((await quote()).reason).toBe('NOTHING_OWED');
    expect(await s.getMemory(alice, `commerce.possible.payout.${nonce}`)).toBeNull();
  });

  it('a payout the service refused frees the shares for the next one', async () => {
    service.answer = 'refuse';
    expect(await pay(nonceOf(), 3_000_000)).toMatchObject({ ok: false, reason: 'X402_SETTLE_FAILED' });
    expect((await quote()).amount).toBe(3_000_000);
    service.answer = 'ok';
    expect(await pay(nonceOf(), 3_000_000)).toMatchObject({ ok: true, entries: 2 });
  });

  it('ATTACK: a payout without an answer keeps its shares, also when its record is deleted, until the provider says it did not arrive', async () => {
    service.answer = 'lost';
    const nonce = nonceOf();
    expect(await pay(nonce, 3_000_000)).toMatchObject({ ok: false, reason: 'X402_SETTLE_UNKNOWN' });
    await s.deleteMemory(alice, `commerce.possible.payout.${nonce}`);
    expect(await quote()).toMatchObject({ ok: false, reason: 'POSSIBLE_PAYMENT_OPEN', possiblePayments: [{ nonce, amount: 3_000_000 }] });
    expect(await notArrived(nonce)).toMatchObject({ ok: true, closed: true, amount: 3_000_000 });
    service.answer = 'ok';
    expect(await quote()).toMatchObject({ ok: true, amount: 3_000_000 });
    // The same signature may be sent again: on chain it moves money once.
    expect(await pay(nonce, 3_000_000)).toMatchObject({ ok: true, entries: 2 });
  });

  it('ATTACK: nobody closes a payout while the service is being asked about it', async () => {
    service.wait = 300;
    const nonce = nonceOf();
    const running = pay(nonce, 3_000_000);
    await vi.waitFor(() => expect(service.settles).toHaveLength(1), { timeout: 5000 });
    expect(await notArrived(nonce)).toMatchObject({ ok: false, reason: 'PAYOUT_IN_PROGRESS' });
    expect(await holdsOf()).toEqual([]);
    expect(await markPayoutHoldArrived(s, { providerGhii: alice, nonce, reference: 'case-1', by: OPERATOR })).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await running).toMatchObject({ ok: true, entries: 2 });
    expect(await states()).toEqual({ one: 'paid', two: 'paid' });
  });

  it('ATTACK: money that moved and could not be written down is not quoted again, and the operator closes it', async () => {
    const write = s.setMemoryIfVersion.bind(s);
    s.setMemoryIfVersion = async (rec, version) => {
      if ((rec.value as { items?: Array<{ status: string }> }).items?.some(i => i.status === 'paid')) throw new Error('disk full');
      return write(rec, version);
    };
    const nonce = nonceOf();
    try {
      expect(await pay(nonce, 3_000_000)).toMatchObject({ ok: false, reason: 'PAYOUT_NOT_RECORDED' });
    } finally { s.setMemoryIfVersion = write; }
    expect(await states()).toEqual({ one: 'released', two: 'released' });
    expect((await quote()).reason).toBe('POSSIBLE_PAYMENT_OPEN');
    expect((await holdsOf()).map(h => h.nonce)).toEqual([nonce]);
    expect(await markPayoutHoldArrived(s, { providerGhii: alice, nonce, reference: '0xtx', by: OPERATOR })).toMatchObject({ ok: true, entries: 2 });
    expect(await states()).toEqual({ one: 'paid', two: 'paid' });
  });

  it('ATTACK: a beneficiary whose approval was withdrawn after the release is not paid, and the provider hears why', async () => {
    await putApproval(s, { ghii: dave, state: 'rejected', method: 'contract-on-file', verifiedBy: OPERATOR });
    expect(await quote()).toMatchObject({ ok: false, reason: 'BENEFICIARY_UNVERIFIED', message: expect.stringContaining('rejected') });
    expect(await pay(nonceOf(), 3_000_000)).toMatchObject({ ok: false, reason: 'BENEFICIARY_UNVERIFIED' });
    expect(service.settles).toEqual([]);
    expect(await states()).toEqual({ one: 'released', two: 'released' });
  });

  it('ATTACK: coins of a test network pay no real debt, and real coins pay no test share', async () => {
    expect(await quote(testnet)).toMatchObject({ ok: false, reason: 'X402_TEST_NETWORK', message: expect.stringContaining('no value') });
    expect(await pay(nonceOf(), 3_000_000, testnet)).toMatchObject({ ok: false, reason: 'X402_TEST_NETWORK' });
    expect(service.settles).toEqual([]);
    await owed('tested', 500_000, { test: true });
    expect((await quote(testnet)).entries.map(e => e.trackingCode)).toEqual(['tested']);
    expect((await quote()).entries.map(e => e.trackingCode).sort()).toEqual(['one', 'two']);
    expect(await pay(nonceOf(), 500_000, testnet)).toMatchObject({ ok: true, entries: 1 });
    expect(await states()).toEqual({ one: 'released', two: 'released', tested: 'paid' });
  });

  it('ATTACK: with stablecoin payments off the node settles nothing', async () => {
    const off = { ...live, x402Enabled: false } as AimeatConfig;
    expect(await pay(nonceOf(), 3_000_000, off)).toMatchObject({ ok: false, reason: 'X402_OFF' });
    expect(service.settles).toEqual([]);
    expect(await states()).toEqual({ one: 'released', two: 'released' });
  });

  it('ATTACK: the operator reads the beneficiary\'s own address beside the recorded one, and no memory route writes the record', async () => {
    service.answer = 'lost';
    const nonce = nonceOf();
    await pay(nonce, 3_000_000);
    const [same] = await possiblePayoutViews(s, await holdsOf());
    expect(same).toMatchObject({ pay_to: ADDRESS, beneficiary_address: ADDRESS, address_matches: true });
    const key = `commerce.possible.payout.${nonce}`;
    expect(isServiceOwnedKey(key)).toBe(true);
    expect(isOwnerRemovableServiceKey(key)).toBe(true);
    // A record from before 2026-12-23, when the provider could write it.
    const rec = (await s.getMemory(alice, key))!;
    await s.setMemory({ ...rec, value: { ...(rec.value as object), payTo: '0x9999999999999999999999999999999999999999' }, version: rec.version + 1 });
    const [changed] = await possiblePayoutViews(s, await holdsOf());
    expect(changed).toMatchObject({ beneficiary_address: ADDRESS, address_matches: false });
  });

  it('ATTACK: a release whose payable entry fails releases nothing, and the next one releases it', async () => {
    await owed('three', 700_000, { release: false });
    const create = s.createMemoryIfAbsent.bind(s);
    s.createMemoryIfAbsent = async rec => { if (rec.key === 'commerce.payable.benef_three') throw new Error('disk full'); return create(rec); };
    const release = () => releaseBeneficiaryShare(s, live, { providerGhii: alice, beneficiaryGhii: dave, trackingCode: 'three' });
    try { await expect(release()).rejects.toThrow('disk full'); } finally { s.createMemoryIfAbsent = create; }
    expect((await states()).three).toBe('accrued');
    expect(await release()).toMatchObject({ ok: true });
    expect((await listPayables(s, dave)).filter(p => p.trackingCode === 'benef_three')).toMatchObject([{ amount: 700_000, status: 'pending' }]);
  });
});
