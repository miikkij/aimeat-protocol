/**
 * @file test/unit/commerce-passes-foreign-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The passes that read one kind of record of every account end on a record of wrong types with
 *   that record only: the upkeep of the checkouts and the order webhooks of shopping platforms
 *   (commerce/ucp-guest-checkout.ts), the removal of an erased buyer's payment notes
 *   (commerce/charge-index.ts) and the weekly run of the fixing agent (services/app/behaviour-fixer.ts).
 *   The records of the other accounts are read as before.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/commerce-passes-foreign-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { runUcpUpkeep, sweepStuckCheckouts } from '../../src/commerce/ucp-guest-checkout.js';
import { forgetChargesOf, noteSubscriptionCharge, notedCharges } from '../../src/commerce/charge-index.js';
import { runWeeklyBehaviourFixer } from '../../src/services/app/behaviour-fixer.js';
import { readBehaviour } from '../../src/services/visibility/behaviour-report.js';
import { nodeWatchesBehaviour, setBehaviourSettings } from '../../src/services/visibility/behaviour-settings.js';

const NODE = 'passes-test';
const ghii = (name: string) => `${name}@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
/** Past the upkeep's wait, and inside the time a checkout is kept. */
const OLD = new Date(Date.now() - 20 * 60_000).toISOString();
let storage: SqliteStorage;

const put = (owner: string, key: string, value: unknown) => storage.setMemory({
  key, ownerGaii: ghii(owner), value, visibility: 'owner', tags: [], ttlHours: null, version: 1,
  createdAt: OLD, updatedAt: OLD, lastAccessedAt: OLD,
} as never);
const get = async (owner: string, key: string) => (await storage.getMemory(ghii(owner), key))?.value as Record<string, unknown> | undefined;

beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:');
  for (const name of ['mallory', 'bob', 'carol']) {
    await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: OLD, updatedAt: OLD, totpEnabled: false } as never);
  }
});
// The store stays open: a booked sale writes its notices after the pass has answered.
afterEach(() => { setThisNodeId(null as never); });

/** The pending records sort by key, so the first one is read first. */
const BAD_PENDING: unknown[] = [
  { orderId: 'uco_a', attempts: 'x', nextAt: OLD, lastStatus: null },
  { orderId: 'uco_a', attempts: -5, nextAt: OLD, lastStatus: null },
  { orderId: { a: 1 }, attempts: [], nextAt: 7, sendingUntil: { a: 1 } },
  ['uco_a'], 'text', 5, true,
];

describe('the order webhooks of shopping platforms', () => {
  it.each(BAD_PENDING.map(v => [JSON.stringify(v), v]))('a waiting webhook that reads %s does not hold back another seller\'s', async (_name, value) => {
    await put('mallory', 'commerce.ucp.pending.uco_a', value);
    await put('bob', 'commerce.ucp.pending.uco_z', { orderId: 'uco_z', attempts: 0, nextAt: OLD, lastStatus: null });
    await runUcpUpkeep(storage, config as never);
    // Bob's order names no platform here, so the send fails and the record waits for its second try.
    expect(await get('bob', 'commerce.ucp.pending.uco_z')).toMatchObject({ orderId: 'uco_z', attempts: 1 });
  });

  it('a webhook whose time has not come is left as it is', async () => {
    const later = { orderId: 'uco_z', attempts: 3, nextAt: new Date(Date.now() + 3_600_000).toISOString(), lastStatus: 500 };
    await put('bob', 'commerce.ucp.pending.uco_z', later);
    expect(await runUcpUpkeep(storage, config as never)).toEqual({ tried: 0, delivered: 0 });
    expect(await get('bob', 'commerce.ucp.pending.uco_z')).toEqual(later);
  });
});

describe('the upkeep of checkouts with no buyer account', () => {
  const session = (owner: string, id: string, over: Record<string, unknown> = {}) => ({
    id, status: 'completed', toBook: 'yes', orderId: `uco_${id}`, platformProfile: 'https://platform.example/ucp.json', platformFamily: 'other',
    sellerGhii: ghii(owner), sellerOwner: owner, currency: 'EUR', lines: [], buyer: null, lastError: null, createdAt: OLD, updatedAt: OLD, expiresAt: OLD, ...over,
  });
  const order = (owner: string, id: string, over: Record<string, unknown> = {}) => ({
    id: `uco_${id}`, status: 'completed', sellerGhii: ghii(owner), sellerOwner: owner, buyerIdentity: 'guest', buyerGhii: '', items: [], total: 5_000_000,
    currency: 'EUR', createdAt: OLD, updatedAt: OLD, receipt: { trackingCode: `pi_${id}`, handler: 'stripe', at: OLD }, ...over,
  });

  it('an order without a receipt does not stop the booking of another seller\'s sale', async () => {
    await put('mallory', 'commerce.ucp.session.a_first', session('mallory', 'a_first'));
    await put('mallory', 'commerce.order.uco_a_first', { ...order('mallory', 'a_first'), receipt: undefined, items: 'none' });
    await put('bob', 'commerce.ucp.session.z_last', session('bob', 'z_last'));
    await put('bob', 'commerce.order.uco_z_last', order('bob', 'z_last'));
    const out = await sweepStuckCheckouts(storage, config as never);
    expect(out.finished).toBe(1);
    expect(await get('bob', 'commerce.ucp.session.z_last')).not.toHaveProperty('toBook');
  });

  it('a checkout names the account that holds it: one stored under another account changes nothing of the named seller', async () => {
    await put('bob', 'commerce.ucp.session.z_last', session('bob', 'z_last', { toBook: undefined }));
    await put('bob', 'commerce.order.uco_z_last', order('bob', 'z_last'));
    await put('mallory', 'commerce.ucp.session.z_last', session('bob', 'z_last'));
    const before = JSON.stringify(await get('bob', 'commerce.ucp.session.z_last'));
    expect((await sweepStuckCheckouts(storage, config as never)).finished).toBe(0);
    expect(JSON.stringify(await get('bob', 'commerce.ucp.session.z_last'))).toBe(before);
  });

  it.each([null, { a: 1 }, 5, 'later'])('a checkout whose time reads %j is left out and the others are ended', async (updatedAt) => {
    await put('mallory', 'commerce.ucp.session.a_first', session('mallory', 'a_first', { updatedAt, orderId: { a: 1 } }));
    await put('bob', 'commerce.ucp.session.z_last', session('bob', 'z_last'));
    await put('bob', 'commerce.order.uco_z_last', order('bob', 'z_last'));
    expect((await sweepStuckCheckouts(storage, config as never)).finished).toBe(1);
  });
});

describe('the payment notes of a buyer whose account is erased', () => {
  const sub = { buyer: ghii('bob'), ext: 'news', plan: 'monthly' };

  it.each([{ x: null }, { x: 5 }, { x: 'text' }, { x: [] }])('go also when another seller\'s notes read %j', async (charges) => {
    await put('mallory', 'commerce.charge-index.0', { charges });
    await noteSubscriptionCharge(storage, ghii('carol'), 'pi_1', sub);
    expect(await forgetChargesOf(storage, ghii('bob'))).toBe(1);
    expect(await notedCharges(storage, ghii('carol'), ['pi_1'])).toEqual([]);
    expect(await get('mallory', 'commerce.charge-index.0')).toEqual({ charges });
  });

  it('a note is found by its payment, with every field, and another buyer\'s note stays', async () => {
    await noteSubscriptionCharge(storage, ghii('carol'), 'pi_1', sub);
    await noteSubscriptionCharge(storage, ghii('carol'), 'pi_2', { ...sub, buyer: ghii('mallory') });
    expect(await notedCharges(storage, ghii('carol'), ['pi_1', 'pi_2', 'pi_3'])).toEqual([
      { ...sub, reference: 'pi_1' }, { ...sub, buyer: ghii('mallory'), reference: 'pi_2' },
    ]);
    await forgetChargesOf(storage, ghii('bob'));
    expect(await notedCharges(storage, ghii('carol'), ['pi_1', 'pi_2'])).toEqual([{ ...sub, buyer: ghii('mallory'), reference: 'pi_2' }]);
  });
});

describe('the weekly run of the fixing agent', () => {
  it('goes on to the next owner when the counts of one cannot be read', async () => {
    for (const name of ['mallory', 'bob', 'carol']) await setBehaviourSettings(storage, ghii(name), { fixer: true });
    expect(nodeWatchesBehaviour(config as never)).toBe(true);
    await put('mallory', 'signals.behaviour.app.map.html', { app: 'map.html', days: { [new Date().toISOString().slice(0, 10)]: { heat: null } } });
    await expect(readBehaviour(storage, config as never, ghii('mallory'))).rejects.toThrow();
    await expect(runWeeklyBehaviourFixer(storage, config as never)).resolves.toMatchObject({ owners: 3, runs: 0 });
  });
});
