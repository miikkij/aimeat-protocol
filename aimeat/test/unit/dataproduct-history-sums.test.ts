/**
 * @file test/unit/dataproduct-history-sums.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A history of figures: the sum and the average of a personal column are asked about like its
 *   lowest and highest value (services/dataproduct/internal/history.ts), because of one row they are that
 *   row's own value. A count and a count of different values are not asked. A definition stored before the
 *   rule goes on publishing and collecting: its runs warn until the owner confirms, and one notice tells them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-history-sums.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-29 — A run without the confirmation warns in place of stopping (Jouni, 2026-12-29).
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, getProduct, previewProductAnswer, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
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

/** The definition as a rule before this one let it be stored: over the personal records, with no confirmation. */
async function storedBeforeTheRule(): Promise<void> {
    must(await define(owner(), figure('avg', {}, 'pay.posts')));
    must(await run());
    const key = dataProductKey('pay');
    const stored = (await storage.getMemory(ALICE, key))!.value as { sources: Row[] };
    await write(key, { ...stored, sources: stored.sources.map(s => ({ ...s, key_prefix: 'pay.people' })) });
}
const lastRun = async () => (must(await getProduct(owner(), 'pay')).data.definition as unknown as { lastRun: Row }).lastRun;
const told = async () => (await storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => r.value as Row).filter(v => v.type === 'dataproduct_personal_unconfirmed');
const UNCONFIRMED = { code: 'HISTORY_PERSONAL_UNCONFIRMED', columns: ['shown'] };

describe('a definition stored before the rule', () => {
    // Until 2026-12-29 its run was refused. A run warns and never stops for the confirmation (Jouni, 2026-12-29).
    it('publishes and keeps its days without the confirmation, warns on every run and tells the owner once', async () => {
        await storedBeforeTheRule();
        for (const n of [2, 3]) {
            day(n);
            const out = must(await run()).data;
            expect(out.warnings).toEqual([expect.objectContaining(UNCONFIRMED)]);
            const said = String((out.warnings as Row[])[0]!.message);
            for (const words of [/shown/, /a sum or an average/, /goes on/, /history\.confirm_personal: true/, /count/]) expect(said).toMatch(words);
            expect(await lastRun()).toMatchObject({ ok: true, personal_unconfirmed: ['shown'] });
        }
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
        const notices = await told();
        expect(notices, 'told once, not by every run').toHaveLength(1);
        expect(notices[0]!.body).toMatch(/shown/);
    });

    it('a run that fails in between does not make the next one tell the owner again', async () => {
        await storedBeforeTheRule();
        day(2);
        must(await run());
        const map = (await storage.getMemory(ALICE, 'pay.people.1'))!.value;
        await storage.deleteMemory(ALICE, 'pay.people.1', ALICE);
        day(3);
        const failed = await run();
        await write('pay.people.1', map);
        day(4);
        must(await run());
        expect(failed.ok, 'the run in between failed').toBe(false);
        expect(await told()).toHaveLength(1);
    });

    it('its preview warns and says a run would publish', async () => {
        await storedBeforeTheRule();
        const seen = must(await previewProductAnswer(owner(), 'pay')).data;
        expect(seen).toMatchObject({ publish_check: { ok: true }, warnings: [UNCONFIRMED] });
    });

    it('says nothing more once the owner confirms, and a draft with no confirmation is still asked', async () => {
        await storedBeforeTheRule();
        day(2);
        must(await run());
        expect(must(await previewProductAnswer(owner(), 'pay', figure('avg', {}))).data).toMatchObject({ publish_check: { ok: false, code: 'HISTORY_PERSONAL_DATA' } });
        must(await define(owner(), figure('avg', { confirm_personal: true })));
        day(3);
        expect(must(await run()).data.warnings).toBeUndefined();
        expect(await lastRun()).not.toHaveProperty('personal_unconfirmed');
        expect((await rows()).map(r => r.snapshot_date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    });
});
