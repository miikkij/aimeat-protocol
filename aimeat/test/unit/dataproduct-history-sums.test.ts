/**
 * @file test/unit/dataproduct-history-sums.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A history of figures: the sum and the average of a personal column are asked about like its
 *   lowest and highest value (services/dataproduct/internal/history.ts), because of one row they are that
 *   row's own value. A count and a count of different values are not asked. A definition stored before the
 *   rule stops at its next run, says why and what to do, and goes on from its earlier days once the owner confirmed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-history-sums.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, getProduct, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { dataProductKey } from '../../src/services/dataproduct-record/definition.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

type Row = Record<string, unknown>;
const NODE = 'sums-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;

const write = (key: string, value: unknown) => storage.setMemory({
    key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const family = (what: string, personalData: string) => ({
    what, holds: 'x', kind: 'register', usedFor: 'shown-as-a-list', where: 'owner-memory-private', owner: 'person', readers: 'owner-only',
    writers: ['the-app-for-the-person'], shape: 'one-per-thing', keptFor: 'until-deleted', lossRisk: 'only-copy', personalData, domains: [], publishable: true, why: 't',
});
const owner = (): DataProductCtx => ({ deps: { storage, config }, caller: callerFromAuth(READER as never, NODE, storage) });
const app = (): DataProductCtx => ({
    deps: { storage, config }, app: 'alice/pay.html', appGrant: 'alice/pay.html',
    caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['app'], scopes: ['memory:read', 'memory:write', 'storage:read', 'storage:write'] } as never, NODE, storage),
} as never);
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};
/** The figure `shown` over the app's `family` of records, one row a day. */
const figure = (fn: string, history: unknown, keyPrefix = 'pay.people') => ({
    history, sources: [{ kind: 'app', app: 'pay.html', key_prefix: keyPrefix }], columns: [{ source: 'A', from: 'salary', include: true }],
    aggregate: { resource: 'summary', by: [], measures: [{ name: 'shown', fn, column: 'salary' }] },
});
const define = (ctx: DataProductCtx, body: Row) => defineProduct(ctx, 'pay', body);
const run = () => runStored(owner(), 'pay');
const rows = async () => {
    const out = await readRows({ storage, config } as never, 'pkg:alice/pay', NODE, 'summary', {}, READER as never);
    if (!out || 'refused' in out) throw new Error(JSON.stringify(out));
    return out.rows;
};
const day = (n: number) => vi.setSystemTime(new Date(Date.UTC(2026, 11, n, 6)));

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    day(1);
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
    await write(appDataMapKey('pay'), {
        spec: DATA_MAP_SPEC, what: 'a', usedFor: 'b', form: 'one-person', arrangement: 'c', machinery: [], leaves: [], elsewhere: [],
        held: [family('pay.people.*', 'yes'), family('pay.posts.*', 'no')],
    });
    await write('pay.people.1', { salary: 3000 });
    await write('pay.posts.1', { salary: 3000 });
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

describe('a new history of figures of a personal column', () => {
    it.each(['sum', 'avg'])('%s is asked about, and stored once the owner confirms it', async fn => {
        expect(await define(owner(), figure(fn, {}))).toMatchObject({ ok: false, status: 409, code: 'HISTORY_PERSONAL_DATA', details: { columns: ['shown'] } });
        expect(await storage.getMemory(ALICE, dataProductKey('pay')), 'nothing was stored').toBeNull();
        expect(await define(app(), figure(fn, { confirm_personal: true })), 'an app does not confirm for the owner').toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
        must(await define(owner(), figure(fn, { confirm_personal: true })));
        must(await run());
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-01', shown: 3000 }]);
    });

    it.each(['count', 'count_distinct'])('USE: %s is not asked about', async fn => {
        must(await define(owner(), figure(fn, {})));
        must(await run());
        expect(await rows()).toEqual([{ snapshot_date: '2026-12-01', shown: 1 }]);
    });

    it('USE: a sum of a column that is not personal, and a sum with no history, are not asked about', async () => {
        must(await define(owner(), figure('sum', {}, 'pay.posts')));
        must(await define(owner(), figure('sum', null)));
        must(await run());
        expect(await rows()).toEqual([{ shown: 3000 }]);
    });
});

describe('a definition stored before the rule', () => {
    it('stops at its next run, says why and what to do, and goes on with its days when the owner confirms', async () => {
        must(await define(owner(), figure('avg', {}, 'pay.posts')));
        must(await run());
        // The same definition over the personal records, as the earlier rule let it be stored.
        const key = dataProductKey('pay');
        const stored = (await storage.getMemory(ALICE, key))!.value as { sources: Row[] };
        await write(key, { ...stored, sources: stored.sources.map(s => ({ ...s, key_prefix: 'pay.people' })) });
        day(2);
        const stopped = await run();
        expect(stopped).toMatchObject({ ok: false, status: 409, code: 'HISTORY_PERSONAL_DATA', details: { columns: ['shown'] } });
        const product = must(await getProduct(owner(), 'pay')).data.definition as unknown as { lastRun: { ok: boolean; error: string; code: string } };
        expect(product.lastRun).toMatchObject({ ok: false, code: 'HISTORY_PERSONAL_DATA' });
        for (const said of [/shown/, /a sum or an average/, /keep the last version/, /history\.confirm_personal: true/, /count/]) expect(product.lastRun.error).toMatch(said);
        expect(await rows(), 'the readers keep the last version').toHaveLength(1);
        must(await define(owner(), figure('avg', { confirm_personal: true })));
        must(await run());
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02']);
    });
});
