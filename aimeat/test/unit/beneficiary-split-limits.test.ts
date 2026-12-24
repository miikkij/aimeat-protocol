/**
 * @file test/unit/beneficiary-split-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A revenue split keeps dividing the whole pool whatever its weights are, a seller sees their
 *   own splits however many the node holds, and a declaration has limits. A split stored before a limit
 *   existed keeps working and can be changed. Runs on SQLite, and on PostgreSQL where DATABASE_URL is set.
 * @structure weights · the list · the declaration · what is stored already
 * @usage cd aimeat && pnpm exec vitest run test/unit/beneficiary-split-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-dc545d91dd, F-fc3216e7c9).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import {
  computeSplit, listSplitsByProvider, putSplit, readSplit, type BeneficiaryShare, type BeneficiarySplit,
} from '../../src/commerce/beneficiary-split.js';
import { declareSplit } from '../../src/commerce/beneficiary-split-declare.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('beneficiary-split-limits');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';

const pool = (weights: number[], over: Partial<BeneficiarySplit> = {}): BeneficiarySplit => ({
  splitId: 's', providerGhii: `alice@${NODE}`, ext: 'x', action: 'a', capabilityLabel: 'x/a', mode: 'pool', poolPercent: 50, roles: [],
  beneficiaries: weights.map((weight, i): BeneficiaryShare => ({ ghii: `b${i}@${NODE}`, weight, note: '' })),
  dynamic: false, state: 'active', createdAt: '', createdBy: '', updatedAt: '', ...over,
});
const amounts = (gross: number, weights: number[]) => {
  const r = computeSplit(gross, pool(weights));
  expect(r.lines.reduce((sum, l) => sum + l.amount, 0)).toBe(r.pool);
  expect(r.pool + r.providerNet).toBe(gross);
  return r.lines.map(l => l.amount);
};

describe('the weights of a pool', () => {
  it('very large weights divide the pool in their ratio, and every unit of it is given', () => {
    // 8 EUR of a 16 EUR sale, in micros.
    expect(amounts(16_000_000, [1e308, 1e308])).toEqual([4_000_000, 4_000_000]);
    expect(amounts(16_000_000, [3e305, 1e305])).toEqual([6_000_000, 2_000_000]);
  });

  it('use kept: ordinary weights divide as they did, and play counts above the maximum of a declaration too', () => {
    expect(amounts(16_000_000, [3, 1])).toEqual([6_000_000, 2_000_000]);
    expect(amounts(20, [1, 1, 1])).toEqual([4, 3, 3]);
    expect(amounts(16_000_000, [6_000_000_000, 2_000_000_000])).toEqual([6_000_000, 2_000_000]);
  });
});

describe.each(names)('declaring and listing splits [%s]', (provider) => {
  let storage: Storage;
  beforeAll(async () => { storage = await storageOf(provider); });
  const seller = () => { const ghii = `alice${randomUUID().slice(0, 8)}@${NODE}`; return { providerGhii: ghii, createdBy: ghii }; };
  const body = (over: Record<string, unknown> = {}) => ({
    ext: 'x', action: 'a', pool_percent: 20, beneficiaries: [{ ghii: `bob@${NODE}`, weight: 1 }], ...over,
  });

  it('a seller sees their own split when the node holds more than one read of splits', async () => {
    const who = seller();
    const now = new Date().toISOString();
    // 5001 splits of other sellers, whose keys come before this seller's in the order the database reads.
    await storage.transaction(async () => {
      for (let i = 0; i < 5001; i++) {
        await storage.setMemory({
          key: `bensplit.!${String(i).padStart(5, '0')}`, ownerGaii: 'beneficiary-split', visibility: 'private', tags: [], ttlHours: null, version: 1,
          value: { ...pool([1]), providerGhii: `other${i}@${NODE}` }, createdAt: now, updatedAt: now,
        });
      }
    });
    await putSplit(storage, { ...who, ext: 'x', action: 'a', poolPercent: 20, beneficiaries: [{ ghii: `bob@${NODE}`, weight: 1, note: '' }] });
    expect((await listSplitsByProvider(storage, who.providerGhii)).map(s => s.ext)).toEqual(['x']);
  }, 120_000);

  it('a declaration above a limit is refused with the limit, and nothing is stored', async () => {
    const who = seller();
    const refused = async (over: Record<string, unknown>, says: RegExp) => {
      const out = await declareSplit(storage, who, body(over));
      expect(out.ok).toBe(false);
      if (!out.ok) { expect(out.code).toBe('INVALID_INPUT'); expect(out.message).toMatch(says); }
    };
    await refused({ beneficiaries: [{ ghii: `bob@${NODE}`, weight: 1e300 }] }, /at most 1000000000/);
    await refused({ ext: 'x'.repeat(201) }, /at most 200/);
    await refused({ action: 'a'.repeat(201) }, /at most 200/);
    await refused({ capability: 'c'.repeat(2001) }, /at most 2000/);
    await refused({ mode: 'roles', roles: [{ role: 'r'.repeat(81), percent: 5 }] }, /at most 80/);
    expect(await listSplitsByProvider(storage, who.providerGhii)).toEqual([]);
  });

  it('two spellings of one role name are one role, declared twice', async () => {
    const out = await declareSplit(storage, seller(), body({ mode: 'roles', roles: [{ role: 'label', percent: 5 }, { role: 'label ', percent: 5 }] }));
    expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
  });

  it('an account at the number of splits changes one it has, and declares no further one', async () => {
    const who = seller();
    await storage.transaction(async () => {
      for (let i = 0; i < 1000; i++) await putSplit(storage, { ...who, ext: `x${i}`, action: 'a', poolPercent: 10, dynamic: true });
    });
    expect(await declareSplit(storage, who, body({ ext: 'one-more' }))).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await readSplit(storage, who.providerGhii, 'one-more', 'a')).toBeNull();
    expect((await declareSplit(storage, who, body({ ext: 'x7', pool_percent: 33 }))).ok).toBe(true);
    expect((await readSplit(storage, who.providerGhii, 'x7', 'a'))!.poolPercent).toBe(33);
  }, 120_000);

  it('use kept: a split stored above a limit still divides and is listed', async () => {
    const who = seller();
    const label = 'c'.repeat(3000);
    await putSplit(storage, { ...who, ext: 'old', action: 'a', capabilityLabel: label, poolPercent: 50, beneficiaries: [{ ghii: `bob@${NODE}`, weight: 4e9, note: '' }] });
    const [stored] = await listSplitsByProvider(storage, who.providerGhii);
    expect(stored!.capabilityLabel).toBe(label);
    expect(computeSplit(1000, stored!).lines.map(l => l.amount)).toEqual([500]);
  });
});
