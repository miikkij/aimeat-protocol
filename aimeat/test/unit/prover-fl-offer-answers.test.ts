/**
 * @file test/unit/prover-fl-offer-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The requester's answer to a partial offer beside a new offer of the provider (security review
 *   portion 43, change-prover run on FL): a rejection that names an offer rejects that offer only, also when
 *   the provider's next offer is written at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fl-offer-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run, security review portion 43).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { acceptPartial, offerPartial, readDispute, rejectPartial, type MoveContext } from '../../src/services/disputes/moves.js';

const NODE = 'aimeat-unit-offer-answers';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
const as = (me: string, s: Storage = storage): MoveContext => ({ storage: s, config, me, isParty: i => i === me });

beforeAll(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
afterAll(() => { void (storage as unknown as { close?: () => void }).close?.(); });

describe('a rejection that names its offer', () => {
  it('leaves the offer the provider wrote at that moment open', async () => {
    const tc = 'tc-offer-answers-1';
    const at = new Date().toISOString();
    await storage.createWork({
      trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: BOB, requesterGaii: ALICE, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    } as WorkRecord);
    await storage.createDispute({ id: 'dispute-offer-answers-1', trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: at, updatedAt: at });
    const first = await offerPartial(as(BOB), tc, 2);
    expect(first.ok).toBe(true);
    const number = (first as unknown as { data: { offer: { number: number } } }).data.offer.number;

    // The provider's better offer is written right before the transaction that writes the rejection.
    let raced = false;
    const racing = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop !== 'transaction') return value.bind(target);
        return async (...args: unknown[]) => {
          if (!raced) { raced = true; expect((await offerPartial(as(BOB), tc, 8)).ok).toBe(true); }
          return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
    const answer = await rejectPartial(as(ALICE, racing), tc, number);
    expect(raced).toBe(true);
    const read = await readDispute(as(ALICE), tc, async () => false);
    // Either the rejection was refused, or it rejected offer 1 alone: the requester never read the second offer.
    expect({ answer: answer.ok, open: (read as { data: { open_offer?: { refund_morsels: number } } }).data.open_offer?.refund_morsels })
      .toEqual({ answer: false, open: 8 });
  });
});

describe('an acceptance that names no offer', () => {
  it.each([['the same sum twice is one offer', 3, true], ['another sum is a changed offer', 2, false]])('%s', async (_what, second, taken) => {
    const tc = `tc-offer-answers-2-${second}`;
    const at = new Date().toISOString();
    for (const [name, morselBalance] of [['alice', 0], ['bob', 50]] as const) {
      if (await storage.getGHII(`${name}@${NODE}`)) continue;
      await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance, loginCount: 0, createdAt: at, updatedAt: at } as never);
    }
    await storage.createWork({
      trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: BOB, requesterGaii: ALICE, input: {},
      cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
    } as WorkRecord);
    await storage.createDispute({ id: `dispute-offer-answers-2-${second}`, trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: at, updatedAt: at });
    expect((await offerPartial(as(BOB), tc, 3)).ok).toBe(true);
    expect((await offerPartial(as(BOB), tc, second)).ok).toBe(true);
    const out = await acceptPartial(as(ALICE), tc);
    expect(out).toMatchObject(taken ? { ok: true, data: { refund_morsels: 3 } } : { ok: false, code: 'OFFER_CHANGED' });
  });
});
