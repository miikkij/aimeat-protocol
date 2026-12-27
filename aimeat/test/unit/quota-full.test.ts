/**
 * @file test/unit/quota-full.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write past a storage quota is refused and nobody pays (Jouni, 2026-12-22), on real
 *   storage: a person's memory, a person's files and an app's own space. A write that adds nothing, a
 *   smaller replacement and a delete pass over the quota too, what is stored stays, and a balance of
 *   morsels changes nothing and is never touched. The operator's count of the accounts over a quota.
 * @usage cd aimeat && pnpm exec vitest run test/unit/quota-full.test.ts
 * @version-history
 *   v2.0.1 — 2026-12-25 — The removed ceiling on payMorsels, beside the two settings of the overage.
 *   v2.0.0 — 2026-12-22 — The refusal, in place of the charge in morsels (Jouni, 2026-12-22); it was
 *     overage-charges.test.ts.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { appSpaceFixture, AGENT, ALICE, ALICE_GHII, NODE, type AppSpaceFixture } from '../helpers/app-space-fixture.js';
import { checkMemoryQuota, checkStorageQuota } from '../../src/services/quota/quota.js';
import { accountsOverQuota } from '../../src/services/quota/over-quota.js';
import { flipWithinCeilings, memoryCeilings } from '../../src/services/memory/ceilings.js';
import { resultWriteRefusal } from '../../src/services/ai-jobs/internal/result-precheck.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { uploadSpaceFile } from '../../src/services/app-space/files.js';
import { deleteSpaceKey, writeSpaceKey } from '../../src/services/app-space/memory.js';
import { appendSpaceRows } from '../../src/services/app-space/rows.js';
import { appSpaceUsage } from '../../src/services/quota/app-space.js';
import { applyConfigOverrides } from '../../src/config/overrides.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import { envWarnings } from '../../src/config/unknown-env.js';
import { CONFIG_FIELDS } from '../../src/services/config/schema.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const KB = 1024;
const MB = 1024 * KB;
const FULL = { status: 413, code: 'QUOTA_EXCEEDED' };

/** One memory write as every memory write is made: the ceilings and the row. Answers 'ok' or the refusal's code and words. */
async function remember(f: AppSpaceFixture, key: string, bytes: number, owner = ALICE_GHII): Promise<string> {
  const value = 'x'.repeat(bytes - 2);
  const fits = await memoryCeilings(f.deps, owner, [{ key, value }]);
  if (!fits.ok) return `${fits.refusal.status} ${fits.refusal.code}: ${fits.refusal.message}`;
  const now = new Date().toISOString();
  const old = await f.storage.getMemory(owner, key);
  await f.storage.setMemory({ key, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours: null, version: (old?.version ?? 0) + 1, createdAt: now, updatedAt: now } as MemoryRecord);
  return 'ok';
}

/** The fixture with a balance that would have paid any overage, and a check that nothing took from it. */
async function rich(opts: Parameters<typeof appSpaceFixture>[0]) {
  const f = await appSpaceFixture(opts);
  await f.setBalance(ALICE, 1000);
  return { f, unpaid: async () => { expect(await f.balance(ALICE)).toBe(1000); expect(await f.storage.getTransactions(ALICE_GHII, 100)).toEqual([]); } };
}

describe('a person\'s memory', () => {
  it('is refused past the quota, whatever the balance, and the words say how full it is and what to do', async () => {
    const { f, unpaid } = await rich({ config: { memoryQuotaMb: 1 } });
    expect(await remember(f, 'a', 900 * KB)).toBe('ok');
    const refused = await remember(f, 'b', 200 * KB);
    expect(refused).toMatch(/^413 QUOTA_EXCEEDED: Memory quota exceeded: 900 kB of 1 MB is used, and this write would add 200 kB\. Nothing was stored/);
    expect(refused).toMatch(/Remove something.*ask the operator.*quota\.memory_mb/);
    expect(refused).not.toMatch(/morsel/i);
    expect(await f.storage.getMemory(ALICE_GHII, 'b')).toBeNull();
    expect(await remember(f, 'c', 124 * KB), 'exactly up to the quota').toBe('ok');
    await unpaid();
  });

  it('USE: an account that is over the quota already reads, replaces, shrinks and deletes, and then has room again', async () => {
    const { f, unpaid } = await rich({ config: { memoryQuotaMb: 3 } });
    for (const key of ['a', 'b', 'c']) expect(await remember(f, key, 900 * KB)).toBe('ok');
    f.config.memoryQuotaMb = 1;
    expect(await remember(f, 'a', 900 * KB), 'the same size again').toBe('ok');
    expect(await remember(f, 'a', 100 * KB), 'smaller, and still over').toBe('ok');
    expect(await remember(f, 'a', 101 * KB), 'larger again').toMatch(/QUOTA_EXCEEDED/);
    expect(await remember(f, 'new', KB)).toMatch(/QUOTA_EXCEEDED/);
    expect((await f.storage.getMemory(ALICE_GHII, 'c'))!.value).toHaveLength(900 * KB - 2);
    await f.storage.deleteMemory(ALICE_GHII, 'b', ALICE_GHII);
    expect(await remember(f, 'new', KB), 'after a delete made room').toBe('ok');
    await unpaid();
  });

  it('an app or a caller that sets a whole set is refused when the set as a whole adds past the quota, and passes when it adds nothing', async () => {
    const { f } = await rich({ config: { memoryQuotaMb: 1 } });
    await remember(f, 'a', 500 * KB);
    await remember(f, 'b', 500 * KB);
    const set = (kb: number) => memoryCeilings(f.deps, ALICE_GHII, ['a', 'b'].map(key => ({ key, value: 'x'.repeat(kb * KB) })));
    expect(await set(600)).toMatchObject({ ok: false, refusal: FULL });
    expect(await set(499)).toMatchObject({ ok: true });
  });

  it('a restore from the bin that adds past the quota is refused and rolled back', async () => {
    const { f, unpaid } = await rich({ config: { memoryQuotaMb: 1 } });
    await remember(f, 'small', 200 * KB);
    await f.storage.deleteMemory(ALICE_GHII, 'small', ALICE_GHII);
    await remember(f, 'a', 900 * KB);
    const restore = () => flipWithinCeilings(f.deps, [ALICE_GHII], () => f.storage.restoreMemory(ALICE_GHII, 'small'), { act: 'Putting it back', stays: 'It stays in the bin.' });
    const refused = await restore();
    expect(refused).toMatchObject({ ok: false, refusal: FULL });
    expect((refused as { refusal: { message: string } }).refusal.message).toMatch(/It stays in the bin\..*900 kB of 1 MB is used, and this write would add 200 kB/s);
    expect(await f.storage.getMemory(ALICE_GHII, 'small')).toBeNull();
    f.config.memoryQuotaMb = 2;
    expect((await restore()).ok).toBe(true);
    await unpaid();
  });

  it('a bulk write over the quota keeps the entries that add nothing and fails the ones that add', async () => {
    const { f } = await rich({ config: { memoryQuotaMb: 1 } });
    await remember(f, 'a', 900 * KB);
    const bulk = await createMemoryDbService(f.storage, { nodeId: NODE }).writeMany(ALICE_GHII, [
      { key: 'a', value: 'y'.repeat(800 * KB) }, { key: 'big', value: 'y'.repeat(500 * KB) },
    ], { quota: { maxKeysPerOwner: 1000, maxValueSizeBytes: MB, totalQuotaBytes: 500 * KB } });
    expect(bulk.items).toEqual([{ key: 'a', status: 'updated' }, { key: 'big', status: 'failed', reason: 'memory quota exceeded' }]);
  });

  it('an AI job at a full quota is refused for a new key before the model is paid, and starts for one it replaces', async () => {
    const { f, unpaid } = await rich({ config: { memoryQuotaMb: 1 } });
    await remember(f, 'answer', 900 * KB);
    await remember(f, 'fill', MB - await f.storage.sumMemoryBytes(ALICE_GHII));
    expect(await f.storage.sumMemoryBytes(ALICE_GHII)).toBe(MB);
    expect(await resultWriteRefusal(f.deps, { ownerGhii: ALICE_GHII, key: 'new.answer', op: 'text' })).toMatchObject(FULL);
    expect(await resultWriteRefusal(f.deps, { ownerGhii: ALICE_GHII, key: 'answer', op: 'text' })).toBeNull();
    await unpaid();
  });
});

describe('a person\'s files', () => {
  const put = async (f: AppSpaceFixture, key: string, bytes: number) => {
    const r = await writeStorageFile(f.deps, ALICE_GHII, { key, data: Buffer.alloc(bytes, 1), mimeType: 'image/png', visibility: 'private' });
    return r.ok ? 'ok' : `${r.status} ${r.code}: ${r.message}`;
  };

  it('are refused past the quota with nothing stored, and a smaller version and a delete pass over it', async () => {
    const { f, unpaid } = await rich({ config: { storageQuotaMb: 2 } });
    expect([await put(f, 'a.png', 0.9 * MB), await put(f, 'b.png', 0.9 * MB)]).toEqual(['ok', 'ok']);
    f.config.storageQuotaMb = 1;
    const refused = await put(f, 'c.png', 0.1 * MB);
    expect(refused).toMatch(/^413 QUOTA_EXCEEDED: Storage quota exceeded: 1\.80 MB of 1 MB is used, and this write would add 103 kB/);
    expect(refused).toMatch(/quota\.storage_mb/);
    expect(await f.storage.getStorageFileMeta(ALICE_GHII, 'c.png')).toBeNull();
    expect(await put(f, 'b.png', 0.95 * MB)).toMatch(/QUOTA_EXCEEDED/);
    expect(await put(f, 'b.png', 0.8 * MB)).toBe('ok');
    await f.storage.deleteStorageFile(ALICE_GHII, 'a.png');
    expect(await put(f, 'c.png', 0.1 * MB)).toBe('ok');
    await unpaid();
  });

  it('count the writes in flight beside one, and a smaller replacement passes beside them', async () => {
    const { f } = await rich({ config: { storageQuotaMb: 1 } });
    await put(f, 'a.png', 0.5 * MB);
    const ask = (add: number, inFlight: number, key?: string) => checkStorageQuota(f.config, f.storage, ALICE_GHII, add, undefined, undefined, inFlight, key);
    expect(await ask(0.25 * MB, 0)).toMatchObject({ allowed: true });
    expect(await ask(0.25 * MB, 0.3 * MB)).toMatchObject({ allowed: false });
    expect(await ask(0.4 * MB, 2 * MB, 'a.png')).toMatchObject({ allowed: true });
  });
});

describe('an app\'s own space', () => {
  /** A space over its limit: 1.2 MB held, 1 MB allowed. */
  const over = async (row: Record<string, unknown> = {}) => {
    const out = await rich({ rows: [{ name: 'board', audience: 'public', append: 'users', own: 'edit', ...row }], config: { appSpaceQuotaMb: 2 } });
    const { f } = out;
    expect(await upload(f, 'fill.png', 1.2 * MB)).toMatchObject({ ok: true });
    expect(await key(f, 'level.one', 1000)).toMatchObject({ ok: true });
    expect(await rows(f, 'bob', 'one', 'a longer first row')).toMatchObject({ ok: true });
    f.config.appSpaceQuotaMb = 1;
    return out;
  };
  const upload = (f: AppSpaceFixture, path: string, bytes: number) =>
    uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path, data: Buffer.alloc(bytes, 1), mimeType: 'image/png' });
  const key = (f: AppSpaceFixture, name: string, length: number) => writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: name, value: 'x'.repeat(length) });
  const rows = (f: AppSpaceFixture, who: 'owner' | 'bob', rowId: string, t: string) =>
    appendSpaceRows(f.deps, { caller: who === 'owner' ? f.owner() : f.person(who), appId: f.appId, space: 'board', rows: [{ rowId, body: { t } }] });

  it('refuses a key, a file and a row that add, from the owner and from a person using the app, and nobody pays', async () => {
    const { f, unpaid } = await over();
    const refused = [await key(f, 'level.two', 10), await key(f, 'level.one', 1001), await upload(f, 'more.png', KB), await rows(f, 'owner', 'two', 'x')];
    for (const r of refused) {
      expect(r).toMatchObject({ ok: false, ...FULL });
      expect((r as { message: string }).message).toMatch(/1\.20 MB of 1 MB is used.*Nothing was stored.*quota\.app_space_mb/s);
    }
    const person = await rows(f, 'bob', 'three', 'x');
    expect(person).toMatchObject({ ok: false, ...FULL });
    expect((person as { message: string }).message).toMatch(/was not stored.*make room.*ask the operator for more room/s);
    expect(await f.storage.countAppRows({ appId: f.appId, side: 'live', space: 'board' })).toBe(1);
    await unpaid();
  });

  it('USE: over the limit a smaller key, file and row and a delete pass, and then the space takes new content', async () => {
    const { f, unpaid } = await over();
    expect(await key(f, 'level.one', 900)).toMatchObject({ ok: true });
    expect(await rows(f, 'bob', 'one', 'short')).toMatchObject({ ok: true, written: 1 });
    const { bytes } = await appSpaceUsage(f.storage, f.appId);
    expect(await deleteSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: 'level.one' })).toMatchObject({ ok: true });
    expect((await appSpaceUsage(f.storage, f.appId)).bytes, 'a deleted key makes room at once').toBe(bytes - 902);
    expect(await key(f, 'level.two', 10)).toMatchObject({ ok: false, ...FULL });
    expect(await upload(f, 'fill.png', 0.5 * MB)).toMatchObject({ ok: true });
    expect(await key(f, 'level.two', 10)).toMatchObject({ ok: true });
    await unpaid();
  });

  it('a row space that drops its oldest rows goes on over the limit when it gives up as much as it takes, and is refused when it grows', async () => {
    const { f } = await over({ whenFull: 'drop-oldest', maxRows: 1 });
    expect(await rows(f, 'bob', 'two', 'a shorter row')).toMatchObject({ ok: true, written: 1, dropped: 1 });
    expect(await rows(f, 'bob', 'three', 'a row that is longer than the one it replaces')).toMatchObject({ ok: false, ...FULL });
    const left = await f.storage.listAppRows({ appId: f.appId, side: 'live', space: 'board' });
    expect(left.rows.map(r => r.rowId)).toEqual(['two']);
  });

  it('the limit all the owner\'s app spaces share refuses in its own words', async () => {
    const { f } = await over();
    f.config.appSpaceQuotaMb = 10;
    f.config.appSpaceOwnerQuotaMb = 1;
    const r = await key(f, 'level.two', 10);
    expect(r).toMatchObject({ ok: false, ...FULL });
    expect((r as { message: string }).message).toMatch(/the owner's app spaces together.*quota\.app_space_owner_mb/s);
  });
});

describe('the accounts over a quota, for the operator', () => {
  it('counts the accounts and names the person or agent over it, with the size; a service, an extension and an app space are not counted', async () => {
    const { f } = await rich({ config: { memoryQuotaMb: 5, storageQuotaMb: 5, appSpaceQuotaMb: 5 } });
    expect(await accountsOverQuota(f.storage, f.config)).toMatchObject({ accounts: 0, principals: 0, over: [] });
    await remember(f, 'a', 900 * KB);
    await remember(f, 'b', 900 * KB);
    for (const key of ['a', 'b']) await remember(f, key, 700 * KB, AGENT);
    for (const holder of ['ext:forecast', `svc:bob@${NODE}`, 'carol@other-node']) for (const key of ['a', 'b']) await remember(f, key, 900 * KB, holder);
    await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'x.png', data: Buffer.alloc(1.5 * MB, 1), mimeType: 'image/png' });
    await writeStorageFile(f.deps, `bob@${NODE}`, { key: 'b.png', data: Buffer.alloc(1.5 * MB, 1), mimeType: 'image/png', visibility: 'private' });
    f.config.memoryQuotaMb = 1;
    f.config.storageQuotaMb = 1;
    const out = await accountsOverQuota(f.storage, f.config);
    expect(out).toEqual({
      accounts: 2, principals: 3, limits: { memory_bytes: MB, storage_bytes: MB },
      over: [
        { principal: ALICE_GHII, account: ALICE, memory_bytes: 1800 * KB },
        { principal: `bob@${NODE}`, account: 'bob', storage_bytes: 1.5 * MB },
        { principal: AGENT, account: ALICE, memory_bytes: 1400 * KB },
      ],
    });
    expect(await checkMemoryQuota(f.config, f.storage, ALICE_GHII, 1)).toMatchObject({ allowed: false });
  });
});

describe('the removed morsel settings: the two of the overage and the ceiling on payMorsels', () => {
  // Built from their parts, so the list of the names the node knows does not learn them from this file.
  const names = [...['MEMORY', 'STORAGE'].map(kind => ['AIMEAT', kind, 'OVERAGE', 'MORSELS'].join('_')), ['AIMEAT', 'EXT', 'MAX', 'PAY', 'MORSELS'].join('_')];

  it('an environment that still names one gets the ordinary warning and no more', () => {
    for (const name of names) {
      const said = envWarnings({ [name]: '10' }, { storageProvider: 'sqlite', sqlitePath: ':memory:' });
      expect(said).toEqual([expect.stringMatching(new RegExp(`${name} .*nothing in this node reads`))]);
    }
  });

  it('a value saved in the database is ignored, and a setting saved beside it counts', async () => {
    const { storage, config } = await appSpaceFixture();
    storage.supportsConfigPersistence = () => true;   // an in-memory database says no, a node's own says yes
    const paths = [...['memory', 'storage'].map(kind => `morsel_policy.${kind}_overage_morsels`), 'extensions.max_pay_morsels'];
    for (const path of paths) {
      expect(CONFIG_FIELDS.some(f => f.dotPath === path)).toBe(false);
      await storage.setConfigValue(path, '5');
    }
    await storage.setConfigValue('quota.memory_mb', '7');
    const { applied, sealed } = await applyConfigOverrides(config, storage, new ConfigProvenance());
    expect({ applied, sealed }).toEqual({ applied: ['quota.memory_mb'], sealed: [] });
    expect(config.memoryQuotaMb).toBe(7);
  });
});
