/**
 * @file test/unit/prover-fo2-verdicts-and-purge.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Second look at the decisions on a customer card and at its deletion (security review portion
 *   44): an earlier decision does not cover a name added to the card later, a confirmed hit does not vanish
 *   behind many open ones, a purge that stopped between two delete chunks goes on, and two purges at the same moment leave the receipt.
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fo2-verdicts-and-purge.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { decideHit, openCustomer, screenCustomer, updateCustomer } from '../../src/services/kyc/cards.js';
import { runKycDaily } from '../../src/services/kyc/jobs.js';
import { appendVersion, keys, purgeCustomer } from '../../src/services/kyc/store.js';
import { kycFixture, NODE, storeList, type KycFixture } from '../helpers/kyc-fixture.js';

let f: KycFixture;
beforeEach(async () => {
  f = await kycFixture();
  await storeList(f, 'un', [{ id: 'other', names: ['Zeno Quastel'] }]);
});

const base = { country: 'FI', pep: 'no', purpose: 'x', sourceOfFunds: 'salary' };
const open = (input: Record<string, unknown>) => openCustomer(f.deps, f.alice, f.org, { kind: 'person', ...base, ...input });
const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe('a verdict does not cover a name the decider never saw', () => {
  const decided = async () => {
    await storeList(f, 'eu-fsf', [{ id: 'ahmad', names: ['Ahmed Rahman', 'Bashir Tikriti'] }]);
    const v = await open({ name: 'Ahmad Rahman' });
    return decideHit(f.deps, f.alice, f.org, v.id, v.screening.hits[0], 'false-positive', 'A common name, no other link.');
  };

  it('for a decision stored now', async () => {
    const d = await decided();
    const w = await updateCustomer(f.deps, f.bob, f.org, d.id, { aliases: ['Bashir Tikriti'] });
    expect(w.screening.status).toBe('possible');
  });

  it('for a decision from before the hits carried a person', async () => {
    const d = await decided();
    await appendVersion(f.storage, NODE, f.org, d.id, (p, n) => ({ ...p!, n, screening: { ...p!.screening, hits: p!.screening.hits.map(h => ({ ...h, person: undefined })) } }));
    const w = await updateCustomer(f.deps, f.bob, f.org, d.id, { aliases: ['Bashir Tikriti'] });
    expect(w.screening.hits[0]).toMatchObject({ id: 'ahmad', matchedName: 'Bashir Tikriti', listedName: 'Bashir Tikriti' });
    expect(w.screening.status).toBe('possible');
  });
});

describe('a confirmed hit', () => {
  it('stays on a card that is renamed to a name with more open hits than a version stores', async () => {
    await storeList(f, 'eu-fsf', [{ id: 'olga', names: ['Olga Belenko'] }, ...Array.from({ length: 230 }, (_, i) => ({ id: `n${i}`, names: ['Erin Common'] }))]);
    const v = await open({ name: 'Olga Belenko' });
    await decideHit(f.deps, f.alice, f.org, v.id, v.screening.hits[0], 'confirmed', 'The passport shows the listed person.');
    await updateCustomer(f.deps, f.bob, f.org, v.id, { name: 'Erin Common' });
    const w = await screenCustomer(f.deps, f.bob, f.org, v.id);
    expect(w.screening.hits.map(h => h.id)).toContain('olga');
  });
});

describe('two purges of one card at the same moment', () => {
  it('delete the card and leave its receipt', async () => {
    const v = await open({ name: 'Carol Customer' });
    await appendVersion(f.storage, NODE, f.org, v.id, (p, n) => ({ ...p!, n, change: 'ended', status: 'ended', endedAt: day(-2200), retainUntil: day(-370) }));
    const create = f.storage.createMemoryIfAbsent.bind(f.storage);
    let second: unknown = null;
    f.storage.createMemoryIfAbsent = (async (rec: Parameters<typeof create>[0]) => {
      const out = await create(rec);
      if (!second && rec.key === keys.receipt(f.org, v.id)) { second = true; second = await purgeCustomer(f.storage, NODE, f.org, v.id, 'test'); }
      return out;
    }) as typeof f.storage.createMemoryIfAbsent;
    await purgeCustomer(f.storage, NODE, f.org, v.id, 'test');
    expect(second).toMatchObject({ id: v.id });
    const owner = `system@${NODE}`;
    expect(await f.storage.listMemory(owner, { prefix: `kyc.org.${f.org}.c.` })).toEqual([]);
    expect(await f.storage.getMemory(owner, keys.receipt(f.org, v.id))).not.toBeNull();
  });
});

describe('a purge that stopped half way', () => {
  it('goes on at the next daily run when only the first 500 rows were deleted, as PostgreSQL deletes them', async () => {
    const v = await open({ name: 'Carol Customer' });
    await appendVersion(f.storage, NODE, f.org, v.id, (p, n) => ({ ...p!, n, change: 'ended', status: 'ended', endedAt: day(-2200), retainUntil: day(-370) }));
    const owner = `system@${NODE}`;
    const last = (await f.storage.getMemory(owner, keys.version(f.org, v.id, 2)))!;
    for (let n = 3; n <= 520; n++) await f.storage.setMemory({ ...last, key: keys.version(f.org, v.id, n), value: { ...(last.value as object), n } });
    const remove = f.storage.bulkDeleteMemory.bind(f.storage);
    let stopped = false;
    f.storage.bulkDeleteMemory = (async (refs: Parameters<typeof remove>[0]) => {
      if (stopped || refs.length <= 500) return remove(refs);
      stopped = true;
      await remove(refs.slice(0, 500));
      throw new Error('the connection to the database was lost');
    }) as typeof f.storage.bulkDeleteMemory;
    await runKycDaily(f.storage, f.config);
    expect(stopped).toBe(true);
    await runKycDaily(f.storage, f.config);
    expect((await f.storage.listMemoryMeta(owner, { prefix: `kyc.org.${f.org}.c.` })).map(r => r.key)).toEqual([]);
  }, 60_000);
});
