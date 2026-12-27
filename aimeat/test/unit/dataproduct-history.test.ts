/**
 * @file test/unit/dataproduct-history.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The history a data product collects (services/dataproduct/internal/history.ts): the days and the
 *   keeping time, how earlier rows follow a changed definition, and whole runs over several days with
 *   the clock moved, which no request can do. Runs at once, a version another process published in
 *   between, a publish that waits for the owner and the audience of an earlier source are here for the
 *   same reason. What a reader gets over HTTP and MCP is in test/e2e-dataproduct-history.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-history.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { dailyCron } from '../../src/services/dataproduct-record/history-clock.js';
import { cutoffDay, dayIn, HISTORY_VERSIONS, mergeHistory, oneAtATime, type HistoryBase } from '../../src/services/dataproduct/internal/history.js';
import { defineProduct, deleteProduct, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { normaliseDefinition } from '../../src/services/dataproduct-record/definition.js';
import { openPackage, publishPackage } from '../../src/services/datapackage/store.js';
import { setVersionAudience } from '../../src/services/datapackage/version-audience.js';
import { readRows } from '../../src/services/datapackage/search.js';

type Row = Record<string, unknown>;
/** The owner, as a read of the owner's own package names them. */
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };

describe('the days of a history', () => {
    it('the day is the one in the time zone, not in UTC', () => {
        const at = new Date('2026-12-22T22:30:00Z');
        expect(dayIn(at, 'Europe/Helsinki')).toBe('2026-12-23');
        expect(dayIn(at, 'UTC')).toBe('2026-12-22');
    });
    it('the keeping time is calendar months, and a month without the day ends on its last one', () => {
        expect(cutoffDay('2026-12-23', 12)).toBe('2025-12-23');
        expect(cutoffDay('2027-03-31', 1)).toBe('2027-02-28');
        expect(cutoffDay('2027-01-15', 2)).toBe('2026-11-15');
    });
    it('the daily run is before midnight', () => {
        for (const n of ['a', 'security-status', 'zz-9']) expect(dailyCron(n)).toMatch(/^(2\d|3\d|4\d) 23 \* \* \*$/);
    });
});

describe('the definition', () => {
    const sources = [{ kind: 'memory', key: 'k' }];
    const of = (body: Row) => normaliseDefinition('pp', { sources, ...body });
    it('keeps 12 months in snapshot_date unless it says otherwise', () => {
        const out = of({ history: {} });
        expect(out.ok && out.definition.history).toEqual({ keep_months: 12, column: 'snapshot_date' });
    });
    it('refuses a history over rows that have dates of their own, and a time series with no time column', () => {
        expect(of({ history: {}, content: { kind: 'events', time_column: 'at' } }).ok).toBe(false);
        expect(of({ content: { kind: 'time_series' } }).ok).toBe(false);
        expect(of({ history: { keep_months: 0 } }).ok).toBe(false);
    });
    it('never takes the confirmation\'s record from the caller', () => {
        const out = of({ history: { confirm_personal: true, confirmed: { by: 'x', at: 'y', columns: ['name'] } } });
        expect(out.ok && out.definition.history).toEqual({ keep_months: 12, column: 'snapshot_date', confirm_personal: true });
    });
});

describe('earlier days in the shape of today', () => {
    const base = (fields: Array<[string, string]>, rows: Row[], column = 'day'): HistoryBase => ({
        version: 'v', column, since: '2026-01-01T00:00:00.000Z', labelSources: [], state: { audience: 'public', personal: [] },
        tables: new Map([['t', { schema: { fields: fields.map(([name, type]) => ({ name, type })) } as never, rows }]]),
    });
    const today = (fields: Array<[string, string]>, rows: Row[]) => [{ name: 't', rows, schema: { fields: fields.map(([name, type]) => ({ name, type })) } as never }];
    const spec = { keep_months: 12, column: 'day' };

    it('replaces the rows of the same day and leaves out the ones past the keeping time', () => {
        const before = base([['day', 'date'], ['n', 'integer']], [{ day: '2025-12-23', n: 1 }, { day: '2025-12-24', n: 2 }, { day: '2026-12-23', n: 3 }]);
        const out = mergeHistory(before, today([['day', 'date'], ['n', 'integer']], [{ day: '2026-12-23', n: 9 }]), spec, '2026-12-23');
        expect(out[0]!.rows).toEqual([{ day: '2025-12-24', n: 2 }, { day: '2026-12-23', n: 9 }]);
    });
    it('a column taken out is gone from every day, a new one is empty, a value of another type is empty', () => {
        const before = base([['day', 'date'], ['name', 'string'], ['v', 'string']], [{ day: '2026-12-01', name: 'alice', v: 'high' }]);
        const out = mergeHistory(before, today([['day', 'date'], ['v', 'integer'], ['w', 'string']], [{ day: '2026-12-23', v: 5, w: 'x' }]), spec, '2026-12-23');
        // Nothing of the earlier row is left, so the row is gone too.
        expect(out[0]!.rows).toEqual([{ day: '2026-12-23', v: 5, w: 'x' }]);
    });
    it('a renamed day column keeps the days', () => {
        const before = base([['snapshot_date', 'date'], ['n', 'integer']], [{ snapshot_date: '2026-12-01', n: 4 }], 'snapshot_date');
        const out = mergeHistory(before, today([['day', 'date'], ['n', 'integer']], [{ day: '2026-12-23', n: 5 }]), spec, '2026-12-23');
        expect(out[0]!.rows).toEqual([{ day: '2026-12-01', n: 4 }, { day: '2026-12-23', n: 5 }]);
    });
    it('a whole number today does not empty the decimals of earlier days', () => {
        const before = base([['day', 'date'], ['n', 'number']], [{ day: '2026-12-01', n: 4.5 }]);
        const out = mergeHistory(before, today([['day', 'date'], ['n', 'integer']], [{ day: '2026-12-23', n: 5 }]), spec, '2026-12-23');
        expect(out[0]!.rows[0]).toEqual({ day: '2026-12-01', n: 4.5 });
    });
});

describe('one at a time', () => {
    it('the next call waits for the one before, also when that one fails', async () => {
        const seen: string[] = [];
        const slow = oneAtATime('k', async () => { await new Promise(r => setTimeout(r, 20)); seen.push('first'); throw new Error('no'); });
        const next = oneAtATime('k', async () => { seen.push('second'); return 2; });
        await expect(slow).rejects.toThrow('no');
        expect(await next).toBe(2);
        expect(seen).toEqual(['first', 'second']);
    });
});

describe('runs over several days', () => {
    const config = { ...loadConfig().config, nodeId: 'hist-test', baseUrl: 'http://localhost:1' };
    const alice = 'alice@hist-test';
    let storage: SqliteStorage;
    const auth = (over: Row = {}) => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [], ...over } as never, config.nodeId, storage);
    const ctx = (over: Partial<DataProductCtx> = {}): DataProductCtx => ({ deps: { storage, config }, caller: auth(), ...over });
    const at = (iso: string) => vi.setSystemTime(new Date(iso));
    const write = (key: string, rows: Row[], visibility = 'private') => storage.setMemory({
        key, ownerGaii: alice, value: { rows }, visibility, tags: [], ttlHours: null, version: 1,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
    } as never);
    const define = async (body: Row, c = ctx(), name = 'pp') => {
        const out = await defineProduct(c, name, { schedule: { cron: '0 6 * * *', timezone: 'UTC' }, sources: [{ kind: 'memory', key: 'k', rows_at: 'rows' }], history: {}, ...body });
        return out;
    };
    const run = async (c = ctx(), name = 'pp') => runStored(c, name);
    const rows = async (search: Row = {}, name = 'pp') => {
        const out = await readRows({ storage, config } as never, `pkg:alice/${name}`, config.nodeId, 'rows', { limit: 5000, ...search }, READER as never);
        if (!out || 'refused' in out) throw new Error(`no rows: ${JSON.stringify(out)}`);
        return out.rows;
    };
    const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
        if (!out.ok) throw new Error(JSON.stringify(out));
        return out as Extract<T, { ok: true }>;
    };

    beforeEach(async () => {
        setThisNodeId(config.nodeId);
        vi.useFakeTimers({ toFake: ['Date'] });
        at('2026-12-01T06:00:00Z');
        storage = new SqliteStorage(':memory:');
    });
    afterEach(async () => { vi.useRealTimers(); await (storage as { close?: () => unknown }).close?.(); });

    it('each day adds a state, a second run of the day replaces it, and the version says what it is', async () => {
        await write('k', [{ id: 1, open: 3 }]);
        must(await define({}));
        must(await run());
        at('2026-12-02T06:00:00Z');
        await write('k', [{ id: 1, open: 2 }]);
        must(await run());
        at('2026-12-02T18:00:00Z');
        await write('k', [{ id: 1, open: 1 }]);
        must(await run());
        expect(await rows()).toEqual([
            { snapshot_date: '2026-12-01', id: 1, open: 3 }, { snapshot_date: '2026-12-02', id: 1, open: 1 },
        ]);
        expect(await rows({ from: '2026-12-02' })).toHaveLength(1);
        const opened = await openPackage({ storage, config } as never, 'pkg:alice/pp', config.nodeId, READER as never);
        expect(opened!.descriptor.aimeat.content).toMatchObject({ kind: 'time_series', timeColumn: 'snapshot_date', history: { keepMonths: 12, since: '2026-12-01T06:00:00.000Z' } });
        expect(opened!.descriptor.resources[0]!.period).toEqual({ from: '2026-12-01', to: '2026-12-02', days: 2 });
    });

    it('the same state on the same day makes no new version, and on the next day it does', async () => {
        await write('k', [{ id: 1 }]);
        must(await define({}));
        must(await run());
        expect(must(await run()).data.unchanged).toBe(true);
        at('2026-12-02T06:00:00Z');
        expect(must(await run()).data.unchanged).toBe(false);
    });

    it('two runs at once lose no day and no row', async () => {
        await write('k', [{ id: 1 }]);
        must(await define({}));
        must(await run());
        at('2026-12-02T06:00:00Z');
        const both = await Promise.all([run(), run(), run()]);
        both.forEach(must);
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02']);
    });

    it('keeps the newest versions of the history, and every version from before it', async () => {
        await write('k', [{ id: 1, n: 0 }]);
        must(await define({ history: null }));
        const before = must(await run()).data.content_hash.replace('sha256:', '');
        must(await define({}));
        for (let d = 2; d < 2 + HISTORY_VERSIONS + 4; d++) {
            at(`2026-12-${String(d).padStart(2, '0')}T06:00:00Z`);
            must(await run());
        }
        const hashes = new Set((await storage.listStorageFiles(alice)).map(f => /^datapkg\/pp\/([a-f0-9]{64})\//.exec(f.key)?.[1]).filter(Boolean));
        expect(hashes.has(before)).toBe(true);
        expect(hashes.size).toBe(HISTORY_VERSIONS + 1);
        expect(new Set((await rows()).map(r => r.snapshot_date)).size).toBe(HISTORY_VERSIONS + 4);
    });

    it('a version published in between by somebody else ends no history', async () => {
        await write('k', [{ id: 1 }]);
        must(await define({}));
        must(await run());
        at('2026-12-02T06:00:00Z');
        const hand = await publishPackage({ storage, config } as never, alice, { name: 'pp', changes: 'by hand', resources: [{ name: 'rows', rows: [{ snapshot_date: '2020-01-01', id: 5 }], schema: 'infer' }], visibility: 'private' } as never, { gaii: alice, kind: 'manual' } as never);
        expect(hand.ok).toBe(true);
        must(await run());
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02']);
    });

    it('goes on from the newest history when the package stands on an earlier version, as while a publish waits for the owner', async () => {
        await write('k', [{ id: 1 }]);
        must(await define({}));
        const first = must(await run()).data.content_hash;
        at('2026-12-02T06:00:00Z');
        must(await run());
        must(await setVersionAudience({ storage, config } as never, alice, 'pp', first, 'private', { catalogue: false }));
        expect(await rows()).toHaveLength(1);
        at('2026-12-03T06:00:00Z');
        must(await run());
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    });

    it('expectCurrent refuses a publish built on an older version, and leaves nothing of it', async () => {
        const deps = { storage, config } as never;
        const pub = (n: number, expectCurrent?: string) => publishPackage(deps, alice,
            { name: 'qq', changes: 'x', resources: [{ name: 'rows', rows: [{ n }], schema: 'infer' }], visibility: 'private' } as never, { gaii: alice, kind: 'manual' } as never, expectCurrent ? { expectCurrent } : {});
        const first = must(await pub(1));
        const second = must(await pub(2));
        const files = (await storage.listStorageFiles(alice)).map(f => f.key).sort();
        const late = await pub(3, first.contentHash);
        expect(late).toMatchObject({ ok: false, code: 'VERSION_MOVED' });
        expect((await storage.listStorageFiles(alice)).map(f => f.key).sort()).toEqual(files);
        expect((await openPackage(deps, 'pkg:alice/qq', config.nodeId, READER as never))!.descriptor.aimeat.contentHash).toBe(second.contentHash);
    });

    it('an earlier day keeps the audience of the source it came from, also after the definition is made again', async () => {
        await write('k', [{ id: 1 }]);
        await write('open', [{ id: 2 }], 'public');
        must(await define({}));
        must(await run());
        const wide = { visibility: 'public', sources: [{ kind: 'memory', key: 'open', rows_at: 'rows' }] };
        expect(await define(wide)).toMatchObject({ ok: false, code: 'AUDIENCE_WIDER_THAN_SOURCE' });
        must(await deleteProduct(ctx(), 'pp'));
        expect(await define(wide)).toMatchObject({ ok: false, code: 'AUDIENCE_WIDER_THAN_SOURCE' });
    });

    it('a table with the day column\'s name is refused before anything is stored', async () => {
        await write('k', [{ snapshot_date: '2026-01-01' }]);
        expect(await define({})).toMatchObject({ ok: false, code: 'HISTORY_COLUMN_TAKEN' });
        must(await define({ history: { column: 'state_day' } }));
    });

    it('a history over the size of one file is refused, and the last version stays', async () => {
        const small = { ...config, storageMaxFileSizeMb: 0.01 };
        await write('k', [{ id: 1, text: 'x'.repeat(4000) }]);
        const c = ctx({ deps: { storage, config: small } });
        must(await define({}, c));
        must(await run(c));
        at('2026-12-02T06:00:00Z'); must(await run(c));
        at('2026-12-03T06:00:00Z');
        expect(await run(c)).toMatchObject({ ok: false, code: 'HISTORY_TOO_LARGE' });
        expect(await rows()).toHaveLength(2);
    });

    it('a year of a table of 80 rows keeps every day but the ones past the keeping time', async () => {
        await write('k', Array.from({ length: 80 }, (_, i) => ({ id: i, component: `part-${i % 7}`, severity: i % 5, open: i })));
        must(await define({}));
        const base = Date.parse('2026-01-01T06:00:00Z');
        for (const d of [0, 1, 2]) { at(new Date(base + d * 86_400_000).toISOString()); must(await run()); }
        // The year is written once as the version's own rows, as 362 more runs would have left it.
        const spec = { keep_months: 12, column: 'snapshot_date' };
        const year: HistoryBase = {
            version: 'v', column: 'snapshot_date', since: '', labelSources: [], state: { audience: 'public', personal: [] },
            tables: new Map([['rows', { schema: { fields: [{ name: 'snapshot_date', type: 'date' }, { name: 'id', type: 'integer' }] } as never,
                rows: Array.from({ length: 365 * 80 }, (_, i) => ({ snapshot_date: new Date(base + Math.floor(i / 80) * 86_400_000).toISOString().slice(0, 10), id: i % 80 })) }]]),
        };
        const out = mergeHistory(year, [{ name: 'rows', rows: [{ snapshot_date: '2027-01-01', id: 1 }], schema: { fields: [{ name: 'snapshot_date', type: 'date' }, { name: 'id', type: 'integer' }] } as never }], spec, '2027-01-01');
        // 1 January 2026 is a year before the day of the run, so it is the first one left out.
        expect(out[0]!.rows).toHaveLength(364 * 80 + 1);
    }, 30_000);
});
