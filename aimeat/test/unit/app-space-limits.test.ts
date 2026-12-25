/**
 * @file test/unit/app-space-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own space counts, on real storage (security review portion 30):
 *   - writes at one moment share the key limit, a row space's maxRows and the byte quota, and one row
 *     id never holds one person's words under another's name (F-4dedf8a1b9, F-448cf789ee);
 *   - a person's rows never spend the app owner's morsels; the owner's own rows still do (F-7b2703bbcd);
 *   - the per-minute limit counts a replaced and a removed row (F-8735af51f2);
 *   - a new version of a file counts the difference, in a space and in a person's storage (C1);
 *   - a key makes a provenance record only where the node makes them and only when it is stored (C4);
 *   - a list's cursor names no key or path its reader may not read (F-cfdd119996).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-space-limits.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — Rows written in one millisecond: the newest ones stay in a drop-oldest space.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';
import { appSpaceFixture, ALICE, ALICE_GHII, type AppSpaceFixture } from '../helpers/app-space-fixture.js';
import { appendSpaceRows, deleteSpaceRow, listSpaceRows } from '../../src/services/app-space/rows.js';
import { listSpaceKeys, writeSpaceKey } from '../../src/services/app-space/memory.js';
import { listSpaceFiles, uploadSpaceFile } from '../../src/services/app-space/files.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import type { Storage } from '../../src/storage/interface.js';

const MB = 1024 * 1024;
const BOARD = { name: 'board', audience: 'public', append: 'users', own: 'edit' };

const append = (f: AppSpaceFixture, caller: CallerContext, space: string, rows: Array<{ rowId?: string; body: Record<string, unknown> }>) =>
  appendSpaceRows(f.deps, { caller, appId: f.appId, space, rows });
const codeOf = (r: { ok: boolean }) => (r.ok ? 'ok' : (r as unknown as { code: string }).code);
const ownRows = async (f: AppSpaceFixture, space: string) => {
  const r = await listSpaceRows(f.deps, { caller: f.owner(), appId: f.appId, space, limit: 500 });
  return r.ok ? r.rows : [];
};

describe('writes at one moment', () => {
  it('one row id chosen by two people holds the words of the person it names', async () => {
    const f = await appSpaceFixture({ rows: [BOARD] });
    const [bob, carol] = await Promise.all([
      append(f, f.person('bob'), 'board', [{ rowId: 'match-7', body: { by: 'bob' } }]),
      append(f, f.person('carol'), 'board', [{ rowId: 'match-7', body: { by: 'carol' } }]),
    ]);
    const [row] = await ownRows(f, 'board');
    expect(row!.author!.split('@')[0]).toBe(row!.body.by);
    expect([codeOf(bob), codeOf(carol)].sort()).toEqual(['ROW_NOT_YOURS', 'ok']);
    // Kept: the author still changes the row under its id.
    const author = String(row!.body.by);
    expect(codeOf(await append(f, f.person(author), 'board', [{ rowId: 'match-7', body: { by: author, n: 2 } }]))).toBe('ok');
    expect((await ownRows(f, 'board'))[0]!.body).toEqual({ by: author, n: 2 });
  });

  it('the better score stays when two of one person\'s arrive together', async () => {
    const f = await appSpaceFixture({ rows: [{ name: 'scores', audience: 'public', append: 'users', onePerUser: true, rankBy: 'n', keep: 'higher' }] });
    await append(f, f.person('bob'), 'scores', [{ body: { n: 1 } }]);
    await Promise.all([9, 5, 7].map(n => append(f, f.person('bob'), 'scores', [{ body: { n } }])));
    expect((await ownRows(f, 'scores')).map(r => r.body.n)).toEqual([9]);
  });

  it('maxRows, the key limit and the per-minute limit hold for parallel writes', async () => {
    const f = await appSpaceFixture({
      rows: [{ ...BOARD, name: 'small', maxRows: 3 }, { ...BOARD, name: 'slow', perMinute: 4 }], config: { appSpaceMaxKeys: 3 },
    });
    await Promise.all(Array.from({ length: 8 }, (_, i) => append(f, f.owner(), 'small', [{ body: { i } }])));
    expect(await ownRows(f, 'small')).toHaveLength(3);
    const slow = await Promise.all(Array.from({ length: 8 }, (_, i) => append(f, f.person('bob'), 'slow', [{ body: { i } }])));
    expect(slow.filter(r => r.ok)).toHaveLength(4);
    expect(await ownRows(f, 'slow')).toHaveLength(4);
    const keys = await Promise.all(Array.from({ length: 8 }, (_, i) => writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: `k${i}`, value: i })));
    expect(keys.filter(r => r.ok)).toHaveLength(3);
  });

  // FAILED FIRST, on 2026-12-25: a random id decided which of two rows of one millisecond was the older,
  // so the row just written was dropped and the answer said it was stored.
  it('a space that drops its oldest rows keeps the newest ones when all are written in one millisecond', async () => {
    const f = await appSpaceFixture({ rows: [{ ...BOARD, name: 'feed', whenFull: 'drop-oldest', maxRows: 2 }] });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      for (let i = 1; i <= 12; i++) {
        expect(codeOf(await append(f, f.owner(), 'feed', [{ rowId: `r${i}`, body: { i } }]))).toBe('ok');
        expect((await ownRows(f, 'feed')).map(r => r.body.i), `after row ${i}`).toEqual(i === 1 ? [1] : [i, i - 1]);
      }
      // One call that brings more rows than the space keeps leaves the last of them.
      expect(await append(f, f.owner(), 'feed', [20, 21, 22, 23, 24].map(i => ({ body: { i } })))).toMatchObject({ ok: true, dropped: 5 });
      expect((await ownRows(f, 'feed')).map(r => r.body.i)).toEqual([24, 23]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('parallel uploads share the byte quota, and one that fits is stored', async () => {
    const f = await appSpaceFixture({ config: { appSpaceQuotaMb: 1 } });
    const up = (path: string) => uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path, data: Buffer.alloc(0.6 * MB, 1), mimeType: 'image/png' });
    const out = await Promise.all([up('a.png'), up('b.png'), up('c.png')]);
    expect(out.map(codeOf).sort()).toEqual(['QUOTA_EXCEEDED', 'QUOTA_EXCEEDED', 'ok']);
  });
});

// Until 2026-12-22 the owner paid in morsels for what the builders wrote past the quota; since then a write
// that adds is refused, whoever writes, and nobody pays (Jouni, 2026-12-22).
describe('a full space', () => {
  const full = async () => {
    const f = await appSpaceFixture({ rows: [BOARD], config: { appSpaceQuotaMb: 1 } });
    await f.setBalance(ALICE, 1000);
    const filled = await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'fill.png', data: Buffer.alloc(MB - 40, 1), mimeType: 'image/png' });
    expect(filled.ok).toBe(true);
    return f;
  };

  it('a person\'s row past the quota is refused and costs the owner nothing', async () => {
    const f = await full();
    const refused = await append(f, f.person('bob'), 'board', [{ body: { text: 'x'.repeat(80) } }]);
    expect(refused).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    expect((refused as { message: string }).message).not.toMatch(/morsel|balance/);
    expect(await f.balance(ALICE)).toBe(1000);
    expect(await ownRows(f, 'board')).toEqual([]);
  });

  it('a person\'s row within the quota is stored, and the owner\'s own row past it is refused and costs nothing', async () => {
    const f = await full();
    expect(codeOf(await append(f, f.person('bob'), 'board', [{ body: { t: 1 } }]))).toBe('ok');
    const own = await append(f, f.owner(), 'board', [{ body: { text: 'x'.repeat(80) } }]);
    expect(own).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    expect(await f.balance(ALICE)).toBe(1000);
    expect(await ownRows(f, 'board')).toHaveLength(1);
  });
});

describe('the per-minute limit', () => {
  it('counts a replaced row', async () => {
    const f = await appSpaceFixture({ rows: [{ name: 'mine', audience: 'public', append: 'users', onePerUser: true, perMinute: 3 }] });
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) codes.push(codeOf(await append(f, f.person('bob'), 'mine', [{ body: { i } }])));
    expect(codes).toEqual(['ok', 'ok', 'ok', 'RATE_LIMITED', 'RATE_LIMITED']);
    // Per person: carol's minute is her own, and a builder meets no limit.
    expect(codeOf(await append(f, f.person('carol'), 'mine', [{ body: { i: 0 } }]))).toBe('ok');
    for (let i = 0; i < 5; i++) expect(codeOf(await append(f, f.owner(), 'mine', [{ body: { i } }]))).toBe('ok');
  });

  it('counts a row that was removed again, and removing stays open', async () => {
    const f = await appSpaceFixture({ rows: [{ ...BOARD, name: 'book', own: 'delete', perMinute: 2 }] });
    const codes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const out = await append(f, f.person('bob'), 'book', [{ rowId: `r${i}`, body: { i } }]);
      codes.push(codeOf(out));
      if (out.ok) expect((await deleteSpaceRow(f.deps, { caller: f.person('bob'), appId: f.appId, space: 'book', rowId: `r${i}` })).ok).toBe(true);
    }
    expect(codes).toEqual(['ok', 'ok', 'RATE_LIMITED']);
  });

  it('gives back what was not written: a refused row and a score that did not beat the stored one', async () => {
    const f = await appSpaceFixture({ rows: [
      { name: 'top', audience: 'public', append: 'users', onePerUser: true, rankBy: 'n', keep: 'higher', perMinute: 3 },
      { ...BOARD, name: 'once', own: 'none', perMinute: 2 },
    ] });
    expect(codeOf(await append(f, f.person('bob'), 'top', [{ body: { n: 10 } }]))).toBe('ok');
    for (let i = 0; i < 6; i++) expect(await append(f, f.person('bob'), 'top', [{ body: { n: i } }])).toMatchObject({ ok: true, written: 0, kept: 1 });
    expect(codeOf(await append(f, f.person('bob'), 'top', [{ body: { n: 11 } }]))).toBe('ok');
    expect(codeOf(await append(f, f.person('bob'), 'once', [{ rowId: 'a', body: {} }]))).toBe('ok');
    for (let i = 0; i < 3; i++) expect(codeOf(await append(f, f.person('bob'), 'once', [{ rowId: 'a', body: {} }]))).toBe('ROW_EXISTS');
    expect(codeOf(await append(f, f.person('bob'), 'once', [{ rowId: 'b', body: {} }]))).toBe('ok');
  });
});

describe('a new version of a file (C1)', () => {
  it('in an app space is stored when it takes no more room, and is refused when it grows past the quota (Jouni, 2026-12-22)', async () => {
    const f = await appSpaceFixture({ config: { appSpaceQuotaMb: 1 } });
    await f.setBalance(ALICE, 500);
    const up = (bytes: number) => uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: 'art/ship.png', data: Buffer.alloc(bytes, 1), mimeType: 'image/png' });
    expect(await up(0.9 * MB)).toMatchObject({ ok: true });
    expect(await up(0.9 * MB)).toMatchObject({ ok: true });
    expect(await up(1.2 * MB)).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    // Over the quota already: the same size again adds nothing.
    f.config.appSpaceQuotaMb = 2;
    expect(await up(1.2 * MB)).toMatchObject({ ok: true });
    f.config.appSpaceQuotaMb = 1;
    expect(await up(1.2 * MB)).toMatchObject({ ok: true });
    expect(await f.balance(ALICE)).toBe(500);
  });

  it('in a person\'s storage is not refused at the limit, and a second file still is', async () => {
    const f = await appSpaceFixture({ config: { storageQuotaMb: 1 } });
    const put = (key: string, bytes: number) => writeStorageFile(f.deps, ALICE_GHII, { key, data: Buffer.alloc(bytes, 1), mimeType: 'image/png', visibility: 'private' });
    expect(await put('photo.png', 0.9 * MB)).toMatchObject({ ok: true });
    expect(await put('photo.png', 1_000_000)).toMatchObject({ ok: true });
    expect(await put('other.png', 0.5 * MB)).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    expect((await f.storage.getStorageFileMeta(ALICE_GHII, 'photo.png'))?.size).toBe(1_000_000);
  });
});

describe('the provenance record of a key (C4)', () => {
  const records = async (s: Storage) => (await s.listAiProvenance({})).total;

  it('is made for an agent\'s write, and not where the node has provenance off', async () => {
    const f = await appSpaceFixture();
    const write = (config: AppSpaceFixture['config'], key: string) =>
      writeSpaceKey({ storage: f.storage, config }, { caller: f.agent(['app:write']), appId: f.appId, key, value: 1 });
    expect((await write({ ...f.config, aiProvenance: false }, 'off')).ok).toBe(true);
    expect(await records(f.storage)).toBe(0);
    expect((await write({ ...f.config, aiProvenance: true }, 'on')).ok).toBe(true);
    expect(await records(f.storage)).toBe(1);
  });

  it('is not left behind by a write that lost to another one', async () => {
    const f = await appSpaceFixture();
    const losing = new Proxy(f.storage, {
      get: (t, p) => (p === 'createMemoryIfAbsent' ? async () => false : typeof Reflect.get(t, p) === 'function' ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)),
    });
    const out = await writeSpaceKey({ storage: losing, config: { ...f.config, aiProvenance: true } }, { caller: f.agent(['app:write']), appId: f.appId, key: 'k', value: 1 });
    expect(out).toMatchObject({ ok: false, status: 409, code: 'VERSION_CONFLICT' });
    expect(await records(f.storage)).toBe(0);
  });
});

describe('a list\'s cursor', () => {
  it('names no key or path the reader may not read, and still walks to the end', async () => {
    const f = await appSpaceFixture({ parts: [
      { kind: 'keys', prefix: 'levels.', audience: 'public' }, { kind: 'keys', prefix: 'levels.secret', audience: 'builders' },
      { kind: 'files', prefix: 'art/', audience: 'public' }, { kind: 'files', prefix: 'art/secret', audience: 'builders' },
    ] });
    for (const k of ['levels.a', 'levels.secret-boss', 'levels.secret-end', 'levels.z']) expect((await writeSpaceKey(f.deps, { caller: f.owner(), appId: f.appId, key: k, value: 1 })).ok).toBe(true);
    for (const p of ['art/a.png', 'art/secret-boss.png', 'art/z.png']) expect((await uploadSpaceFile(f.deps, { caller: f.owner(), appId: f.appId, path: p, data: Buffer.from('x'), mimeType: 'image/png' })).ok).toBe(true);
    const walk = async (page: (cursor?: string) => Promise<{ names: string[]; next: string | null }>) => {
      const names: string[] = []; const cursors: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 10; i++) {
        const r = await page(cursor);
        names.push(...r.names);
        if (!r.next) return { names, cursors };
        cursors.push(cursor = r.next);
      }
      throw new Error('the list never ended');
    };
    const keys = (caller: CallerContext) => walk(async cursor => {
      const r = await listSpaceKeys(f.deps, { caller, appId: f.appId, prefix: 'levels.', limit: 1, ...(cursor ? { cursor } : {}) });
      if (!r.ok) throw new Error(r.code);
      return { names: r.items.map(i => i.key), next: r.next_cursor };
    });
    const files = (caller: CallerContext) => walk(async cursor => {
      const r = await listSpaceFiles(f.deps, { caller, appId: f.appId, folder: 'art/', limit: 1, ...(cursor ? { cursor } : {}) });
      if (!r.ok) throw new Error(r.code);
      return { names: r.items.map(i => i.path), next: r.next_cursor };
    });
    const k = await keys(f.anonymous());
    expect(k.names).toEqual(['levels.a', 'levels.z']);
    expect(k.cursors.join(' ')).not.toMatch(/secret/);
    // Every sealed cursor is one length, so it tells nothing of the name's.
    expect(new Set(k.cursors.filter(c => c.startsWith('~')).map(c => c.length)).size).toBe(1);
    const p = await files(f.anonymous());
    expect(p.names).toEqual(['art/a.png', 'art/z.png']);
    expect(p.cursors.join(' ')).not.toMatch(/secret/);
    // The owner reads every entry, and the cursors are the names, as before.
    const own = await keys(f.owner());
    expect(own.names).toEqual(['levels.a', 'levels.secret-boss', 'levels.secret-end', 'levels.z']);
    expect(own.cursors).toEqual(['levels.a', 'levels.secret-boss', 'levels.secret-end']);
  });
});
