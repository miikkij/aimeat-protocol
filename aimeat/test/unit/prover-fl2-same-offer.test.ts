/**
 * @file test/unit/prover-fl2-same-offer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The same sum offered again is one offer (security review portion 43, change-prover run 2 on FL):
 *   an acceptance without a number holds when the provider's same offer arrives a second time at that moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fl2-same-offer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover run 2, security review portion 43).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, WorkRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { acceptPartial, offerPartial, type MoveContext } from '../../src/services/disputes/moves.js';

const NODE = 'aimeat-unit-same-offer';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let n = 0;
const as = (me: string, s: Storage = storage): MoveContext => ({ storage: s, config, me, isParty: i => i === me });

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, totpEnabled: false, morselBalance: 100, loginCount: 0, createdAt: at, updatedAt: at } as never);
  }
});
afterAll(() => { void (storage as unknown as { close?: () => void }).close?.(); });

/** A dispute with one offer of 3 on it. */
async function offered(): Promise<{ tc: string }> {
  n++;
  const tc = `tc-same-offer-${n}`;
  const at = new Date().toISOString();
  await storage.createWork({
    trackingCode: tc, status: 'disputed', actionId: 'a', providerGaii: BOB, requesterGaii: ALICE, input: {},
    cost: { toll: 10, networkFee: 1, total: 11, inEscrow: 0 }, ttlExpiresAt: at, createdAt: at, updatedAt: at,
  } as WorkRecord);
  await storage.createDispute({ id: `dispute-same-offer-${n}`, trackingCode: tc, status: 'open', openedBy: ALICE, reason: 'wrong', createdAt: at, updatedAt: at });
  expect((await offerPartial(as(BOB), tc, 3)).ok).toBe(true);
  return { tc };
}

describe('the same sum offered again after the requester read the offer', () => {
  it('an acceptance without a number is taken when the same offer arrives before its transaction', async () => {
    const { tc } = await offered();
    let raced = false;
    const racing = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop !== 'transaction') return value.bind(target);
        return async (...args: unknown[]) => {
          if (!raced) { raced = true; expect((await offerPartial(as(BOB), tc, 3)).ok).toBe(true); }
          return (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
    const out = await acceptPartial(as(ALICE, racing), tc);
    expect(raced).toBe(true);
    expect(out).toMatchObject({ ok: true, data: { refund_morsels: 3 } });
  });
});
