/**
 * @file test/unit/dataproduct-figures-earlier-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data product that published rows and now publishes figures keeps its earlier versions with
 *   the rows. The run that makes that change tells the owner, in its answer and as a notice, once
 *   (services/dataproduct/internal/earlier-rows.ts). A run that changes nothing of the kind, and one whose
 *   retention removed the rows, says nothing. The earlier versions themselves stay as they were.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-figures-earlier-rows.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

type Row = Record<string, unknown>;
const NODE = 'earlier-rows-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
const CODE = 'EARLIER_ROWS_STORED';
let storage: SqliteStorage;

const visits = (...towns: string[]) => storage.setMemory({
    key: 'visits', ownerGaii: ALICE, value: { rows: towns.map((town, i) => ({ person: `p${i}`, town })) }, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const ctx = (): DataProductCtx => ({ deps: { storage, config }, caller: callerFromAuth(READER as never, NODE, storage) });
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};
const ROWS = { title: 'Visits', sources: [{ kind: 'memory', key: 'visits', rows_at: 'rows' }] };
const FIGURES = { ...ROWS, aggregate: { by: [{ column: 'town' }], measures: [{ name: 'visits', fn: 'count' }] } };
const define = async (body: Row) => must(await defineProduct(ctx(), 'visits', body));
const run = async () => must(await runStored({ ...ctx(), acceptShapeChange: true }, 'visits')).data;
const warned = (out: { warnings?: unknown[] }) => (out.warnings ?? []).filter(w => (w as { code?: string }).code === CODE) as Array<{ code: string; message: string }>;
const told = async () => (await storage.listMemory(ALICE, { prefix: 'notif.' })).map(r => r.value as Row).filter(v => v.type === 'dataproduct_earlier_rows');
let day = 0;
const nextDay = () => vi.setSystemTime(new Date(Date.UTC(2026, 11, ++day, 6)));

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    day = 0;
    nextDay();
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
    await visits('Oulu', 'Oulu', 'Turku');
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

describe('a product that goes from rows to figures', () => {
    it('tells the owner that the earlier versions with the rows are still stored, and what removes them', async () => {
        await define(ROWS);
        const before = await run();
        expect(warned(before)).toEqual([]);
        nextDay();
        await define(FIGURES);
        const [warning] = warned(await run());
        expect(warning?.message).toMatch(/still stored/);
        expect(warning?.message).toMatch(/retention/);
        const notices = await told();
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({ link: expect.stringContaining('visits') as unknown as string });
        expect(String(notices[0]!.title) + String(notices[0]!.body)).toContain('Visits');
        // The owner still reads the earlier version: the notice changes nothing about it.
        const old = await readRows({ storage, config } as never, `pkg:alice/visits@${before.content_hash}`, NODE, 'rows', {}, READER as never);
        expect(old && !('refused' in old) && old.rows).toHaveLength(3);
    });

    it('says it once: the later versions of the figures do not', async () => {
        await define(ROWS);
        await run();
        nextDay();
        await define(FIGURES);
        await run();
        nextDay();
        await visits('Oulu', 'Turku', 'Turku');
        const later = await run();
        expect(later.unchanged).toBe(false);
        expect(warned(later)).toEqual([]);
        expect(await told()).toHaveLength(1);
    });

    it('says it also when the rows came from a publish by hand', async () => {
        must(await publishPackage({ storage, config } as never, ALICE, { name: 'visits', changes: 'x', visibility: 'private', resources: [{ name: 'rows', rows: [{ person: 'bob' }], schema: 'infer' }] } as never, { gaii: ALICE, kind: 'manual' }));
        nextDay();
        await define(FIGURES);
        expect(warned(await run())).toHaveLength(1);
    });
});

describe('a run with nothing to tell', () => {
    it('figures from the first version, and rows after rows', async () => {
        await define(FIGURES);
        expect(warned(await run())).toEqual([]);
        nextDay();
        await define(ROWS);
        expect(warned(await run())).toEqual([]);
        nextDay();
        await visits('Turku');
        expect(warned(await run())).toEqual([]);
        expect(await told()).toEqual([]);
    });

    it('a product that keeps only its newest version: the rows went with the run', async () => {
        await define(ROWS);
        const before = await run();
        nextDay();
        await define({ ...FIGURES, retention: { keep: 1, unit: 'versions' } });
        expect(warned(await run())).toEqual([]);
        expect(await told()).toEqual([]);
        expect(await readRows({ storage, config } as never, `pkg:alice/visits@${before.content_hash}`, NODE, 'rows', {}, READER as never)).toBeNull();
    });
});
