/**
 * @file test/unit/overage-charges.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Past a byte quota a write pays for what it adds (Jouni, 2026-12-22), on real storage: a
 *   person's memory (per MB started), a person's files and an app's own space (per GB started). Every
 *   write past the quota paid the whole excess again until then.
 * @usage cd aimeat && pnpm exec vitest run test/unit/overage-charges.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { appSpaceFixture, ALICE, ALICE_GHII, type AppSpaceFixture } from '../helpers/app-space-fixture.js';
import { startedUnits } from '../../src/services/quota/overage-units.js';
import { checkMemoryQuota, checkStorageQuota } from '../../src/services/quota.js';
import { flipWithinCeilings, memoryCeilings } from '../../src/services/memory/ceilings.js';
import { resultWriteRefusal } from '../../src/services/ai-jobs/result-precheck.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { uploadSpaceFile } from '../../src/services/app-space/files.js';
import { writeSpaceKey } from '../../src/services/app-space/memory.js';
import { appendSpaceRows } from '../../src/services/app-space/rows.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

describe('startedUnits', () => {
  it('counts the units a write starts, and none for what is there already', () => {
    expect(startedUnits(-5, 0, 10)).toBe(0);          // ends at the quota
    expect(startedUnits(-5, 3, 10)).toBe(1);          // crosses the line: only the part past it
    expect(startedUnits(3, 10, 10)).toBe(0);          // inside the unit already started
    expect(startedUnits(10, 11, 10)).toBe(1);
    expect(startedUnits(25, 45, 10)).toBe(2);         // 3 started before, 5 after
    expect(startedUnits(45, 25, 10)).toBe(0);         // shrinks
  });

  it('many small writes together pay the price of the excess, once', () => {
    let paid = 0;
    for (let at = 0; at < 100; at++) paid += startedUnits(at, at + 1, 10);
    expect(paid).toBe(10);
  });
});

/** One memory write as every memory write is made: the ceilings, which charge, and the row. */
async function remember(f: AppSpaceFixture, key: string, bytes: number): Promise<{ code: string; paid: number }> {
  const value = 'x'.repeat(bytes - 2);
  const before = await f.balance(ALICE);
  const fits = await memoryCeilings(f.deps, ALICE_GHII, [{ key, value }]);
  if (!fits.ok) return { code: fits.refusal.code, paid: before - await f.balance(ALICE) };
  const now = new Date().toISOString();
  const old = await f.storage.getMemory(ALICE_GHII, key);
  await f.storage.setMemory({ key, ownerGaii: ALICE_GHII, value, visibility: 'private', tags: [], ttlHours: null, version: (old?.version ?? 0) + 1, createdAt: now, updatedAt: now } as MemoryRecord);
  return { code: 'ok', paid: before - await f.balance(ALICE) };
}

describe('a person\'s memory', () => {
  it('pays 10 morsels for each MB it starts past the quota, never the whole excess again', async () => {
    const f = await appSpaceFixture({ config: { memoryQuotaMb: 1 } });
    await f.setBalance(ALICE, 1000);
    const perMb = f.config.memoryOverageMorselsPerMbMonth;
    expect(await remember(f, 'a', 900 * KB)).toEqual({ code: 'ok', paid: 0 });
    expect(await remember(f, 'b', 900 * KB)).toEqual({ code: 'ok', paid: perMb });      // 0.76 MB past
    expect(await remember(f, 'c', 100 * KB)).toEqual({ code: 'ok', paid: 0 });          // 0.86 MB past: the MB is paid
    expect(await remember(f, 'd', 900 * KB)).toEqual({ code: 'ok', paid: perMb });      // 1.73 MB past: the second MB
    expect(await remember(f, 'd', 900 * KB)).toEqual({ code: 'ok', paid: 0 });          // replaced, nothing added
    expect(await remember(f, 'd', 500 * KB)).toEqual({ code: 'ok', paid: 0 });          // smaller
    expect(await f.balance(ALICE)).toBe(1000 - 2 * perMb);
  });

  it('with an empty balance a value that adds nothing is stored, and one that starts a new MB is refused', async () => {
    const f = await appSpaceFixture({ config: { memoryQuotaMb: 1 } });
    await f.setBalance(ALICE, f.config.memoryOverageMorselsPerMbMonth);
    await remember(f, 'a', 900 * KB);
    await remember(f, 'b', 900 * KB);
    expect(await f.balance(ALICE)).toBe(0);
    expect(await remember(f, 'b', 900 * KB)).toEqual({ code: 'ok', paid: 0 });
    expect(await remember(f, 'c', 900 * KB)).toEqual({ code: 'QUOTA_EXCEEDED', paid: 0 });
    expect(await f.storage.getMemory(ALICE_GHII, 'c')).toBeNull();
  });

  it('a restore from the bin past the quota does not pay the excess again', async () => {
    const f = await appSpaceFixture({ config: { memoryQuotaMb: 1 } });
    await f.setBalance(ALICE, 1000);
    for (const key of ['a', 'b', 'c']) await remember(f, key, 900 * KB);
    const paidSoFar = 1000 - await f.balance(ALICE);
    await remember(f, 'small', 20 * KB);
    await f.storage.deleteMemory(ALICE_GHII, 'small', ALICE_GHII);
    const back = await flipWithinCeilings(f.deps, [ALICE_GHII], () => f.storage.restoreMemory(ALICE_GHII, 'small'), { act: 'Putting it back', stays: 'It stays in the bin.' });
    expect(back.ok).toBe(true);
    expect(1000 - await f.balance(ALICE)).toBe(paidSoFar);
  });

  it('a set measured whole costs what its writes cost one by one', async () => {
    const f = await appSpaceFixture({ config: { memoryQuotaMb: 1 } });
    const at = 3.4 * MB;
    const whole = await checkMemoryQuota(f.config, f.storage, ALICE_GHII, 3 * MB, 0, at);
    let sum = 0;
    for (let i = 0; i < 6; i++) sum += (await checkMemoryQuota(f.config, f.storage, ALICE_GHII, 0.5 * MB, 0, at + i * 0.5 * MB)).overageMorsels;
    expect(whole.overageMorsels).toBe(3 * f.config.memoryOverageMorselsPerMbMonth);
    expect(sum).toBe(whole.overageMorsels);
  });

  it('an AI job over a full quota with no balance is refused for a new key, and starts for one it replaces', async () => {
    const f = await appSpaceFixture({ config: { memoryQuotaMb: 1 } });
    await f.setBalance(ALICE, 0);
    await remember(f, 'answer', 900 * KB);
    const now = new Date().toISOString();
    // Exactly at the quota, so the first byte more starts an MB nobody can pay.
    const left = MB - await f.storage.sumMemoryBytes(ALICE_GHII);
    await f.storage.setMemory({ key: 'fill', ownerGaii: ALICE_GHII, value: 'x'.repeat(left - 2), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as MemoryRecord);
    expect(await f.storage.sumMemoryBytes(ALICE_GHII)).toBe(MB);
    expect(await resultWriteRefusal(f.deps, { ownerGhii: ALICE_GHII, key: 'new.answer', op: 'text' })).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
    expect(await resultWriteRefusal(f.deps, { ownerGhii: ALICE_GHII, key: 'answer', op: 'text' })).toBeNull();
  });
});

describe('a person\'s files', () => {
  it('pay for the GB they start past the quota, once', async () => {
    const f = await appSpaceFixture({ config: { storageQuotaMb: 1 } });
    await f.setBalance(ALICE, 1000);
    const perGb = f.config.storageOverageMorselsPerGbMonth;
    const put = async (key: string, bytes: number) => {
      const r = await writeStorageFile(f.deps, ALICE_GHII, { key, data: Buffer.alloc(bytes, 1), mimeType: 'image/png', visibility: 'private' });
      return r.ok ? r.overageMorsels : r.code;
    };
    expect(await put('a.png', 0.9 * MB)).toBe(0);
    expect(await put('b.png', 0.9 * MB)).toBe(perGb);
    expect(await put('c.png', 0.9 * MB)).toBe(0);
    expect(await put('c.png', 0.8 * MB)).toBe(0);
    expect(await f.balance(ALICE)).toBe(1000 - perGb);
  });

  it('the balance must cover the writes in flight beside one, and the charge is its own', async () => {
    const f = await appSpaceFixture({ config: { storageQuotaMb: 1 } });
    const perGb = f.config.storageOverageMorselsPerGbMonth;
    const ask = (balance: number, add: number, inFlight: number) => f.setBalance(ALICE, balance)
      .then(() => checkStorageQuota(f.config, f.storage, ALICE_GHII, add, undefined, undefined, inFlight));
    // The writes in flight start the GB, and nobody has paid for it yet.
    expect(await ask(0, MB, 2 * MB)).toMatchObject({ allowed: false });
    expect(await ask(perGb, MB, 2 * MB)).toMatchObject({ allowed: true, overageMorsels: 0 });
    expect(await ask(perGb, MB, 0.5 * MB)).toMatchObject({ allowed: true, overageMorsels: perGb });
    expect(await ask(2 * perGb, 1.5 * GB, 0)).toMatchObject({ allowed: true, overageMorsels: 2 * perGb });
  });
});

describe('an app\'s own space', () => {
  const full = async () => {
    const f = await appSpaceFixture({ rows: [{ name: 'board', audience: 'public', append: 'users', own: 'edit' }], config: { appSpaceQuotaMb: 1 } });
    await f.setBalance(ALICE, 1000);
    const up = await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'fill.png', data: Buffer.alloc(1.2 * MB, 1), mimeType: 'image/png' });
    expect(up).toMatchObject({ ok: true, overage_morsels: f.config.storageOverageMorselsPerGbMonth });
    return f;
  };

  it('the builders\' keys, files and rows inside a paid GB cost the owner nothing more', async () => {
    const f = await full();
    const paid = await f.balance(ALICE);
    expect(await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'level.one', value: 'x'.repeat(1000) })).toMatchObject({ ok: true, overage_morsels: 0 });
    expect(await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'more.png', data: Buffer.alloc(0.5 * MB, 1), mimeType: 'image/png' })).toMatchObject({ ok: true, overage_morsels: 0 });
    expect(await appendSpaceRows(f.deps, { caller: f.owner(), appId: f.appId, space: 'board', rows: [{ body: { t: 1 } }] })).toMatchObject({ ok: true, overage_morsels: 0 });
    expect(await f.balance(ALICE)).toBe(paid);
  });

  it('a person\'s row is refused inside a paid GB too, and the words say it was not stored and cost nothing', async () => {
    const f = await full();
    const paid = await f.balance(ALICE);
    const refused = await appendSpaceRows(f.deps, { caller: f.person('bob'), appId: f.appId, space: 'board', rows: [{ body: { t: 1 } }] });
    expect(refused).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    expect((refused as { message: string }).message).toMatch(/was not stored, and it cost the app's owner nothing.*ask the operator to raise the quota/s);
    expect(await f.balance(ALICE)).toBe(paid);
    expect(await f.storage.countAppRows({ appId: f.appId, side: 'live', space: 'board' })).toBe(0);
  });
});
