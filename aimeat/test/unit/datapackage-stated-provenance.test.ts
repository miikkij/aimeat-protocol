/**
 * @file test/unit/datapackage-stated-provenance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a publisher may state of a data package's provenance, and what the service writes
 *   itself (services/datapackage/store.ts): a block with the package's id, its producer, its schema source
 *   or a collected history in it changes none of them, and the fields the block is for are all kept. A data
 *   product's history goes on from the version its own run recorded (dataproduct/internal/history.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/datapackage-stated-provenance.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, A-3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct, runStored, type DataProductCtx } from '../../src/services/dataproduct/service.js';
import { openPackage, publishPackage } from '../../src/services/datapackage/store.js';
import { readRows } from '../../src/services/datapackage/search.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';

type Row = Record<string, unknown>;
const NODE = 'stated-test';
const ALICE = `alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' };
const READER = { owner: 'alice', sub: 'alice', roles: ['owner'], scopes: [] };
let storage: SqliteStorage;

const deps = () => ({ storage, config }) as never;
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const must = <T extends { ok: boolean }>(out: T): Extract<T, { ok: true }> => {
    if (!out.ok) throw new Error(JSON.stringify(out));
    return out as Extract<T, { ok: true }>;
};
const ctx = (): DataProductCtx => ({ deps: { storage, config }, caller: callerFromAuth(READER as never, NODE, storage) });
const source = (rows: Row[]) => storage.setMemory({
    key: 'k', ownerGaii: ALICE, value: { rows }, visibility: 'private', tags: [], ttlHours: null, version: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
} as never);
const HISTORY = { kind: 'time_series', timeColumn: 'snapshot_date', history: { keepMonths: 120, since: '2020-01-01T00:00:00.000Z' } };
/** One version published by hand, as POST /v1/datapackages hands the body on. */
const byHand = async (name: string, provenance: Row, rows: Row[], over: Row = {}, kind = 'manual') => must(await publishPackage(deps(), ALICE,
    { name, changes: 'by hand', resources: [{ name: 'rows', rows, schema: 'infer' }], visibility: 'private', provenance, ...over } as never,
    { gaii: ALICE, kind } as never));
const blockOf = async (name: string) =>
    (await openPackage(deps(), `pkg:alice/${name}`, NODE, READER as never))!.descriptor.aimeat as unknown as Row;
const days = async () => {
    const out = await readRows(deps(), 'pkg:alice/pp', NODE, 'rows', {}, READER as never);
    if (!out || 'refused' in out) throw new Error(JSON.stringify(out));
    return out.rows.map(r => r.snapshot_date);
};
const twoDays = async () => {
    await source([{ id: 1 }]);
    must(await defineProduct(ctx(), 'pp', { schedule: { cron: '0 6 * * *', timezone: 'UTC' }, sources: [{ kind: 'memory', key: 'k', rows_at: 'rows' }], history: {} }));
    must(await runStored(ctx(), 'pp'));
    at('2026-12-02T06:00:00Z');
    must(await runStored(ctx(), 'pp'));
    at('2026-12-03T06:00:00Z');
};

beforeEach(async () => {
    setThisNodeId(NODE);
    vi.useFakeTimers({ toFake: ['Date'] });
    at('2026-12-01T06:00:00Z');
    storage = new SqliteStorage(':memory:');
    await recordDatapackageAudiencesOnce(storage, { nodeId: NODE } as never);
});
afterEach(() => { vi.useRealTimers(); setThisNodeId(null as never); storage.close(); });

describe('what the service writes itself', () => {
    it('a stated producer, package id, schema source or parameter changes nothing', async () => {
        await byHand('towns', {
            packageId: 'pkg:bob/other', producer: { kind: 'dataproduct', ref: 'x' }, producedBy: { gaii: `bob@${NODE}`, at: 'never' },
            changes: 'other words', schemaSource: 'declared', parameters: { a: 1 }, aiProvenanceId: 'none',
        }, [{ id: 1 }]);
        const block = await blockOf('towns');
        expect(block).toMatchObject({ packageId: 'pkg:alice/towns', producer: { kind: 'manual' }, producedBy: { gaii: ALICE }, changes: 'by hand', schemaSource: 'inferred' });
        expect(block).not.toHaveProperty('parameters');
        expect(block.aiProvenanceId).not.toBe('none');
    });

    it('a stated history is no history', async () => {
        await byHand('towns', { content: HISTORY }, [{ snapshot_date: '2020-01-01', id: 5 }]);
        expect(await blockOf('towns')).not.toHaveProperty('content');
    });
});

describe('the history of a data product', () => {
    it('keeps its days when a version by hand states a history in between', async () => {
        await twoDays();
        await byHand('pp', { content: HISTORY }, [{ snapshot_date: '2020-01-01', id: 5 }]);
        must(await runStored(ctx(), 'pp'));
        expect(await days()).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    });

    it('goes on from the version its own run recorded, not from a newer one with a history', async () => {
        await twoDays();
        // A stored version that has a history and that no run recorded.
        await byHand('pp', {}, [{ snapshot_date: '2026-11-01', id: 5 }], { content: HISTORY }, 'dataproduct');
        expect(await blockOf('pp')).toHaveProperty('content.history');
        must(await runStored(ctx(), 'pp'));
        expect(await days()).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    });
});

describe('what a publisher states', () => {
    it('is kept, every field of it', async () => {
        const stated = {
            sources: [{ kind: 'url', address: 'https://example.com/towns.csv', title: 'Towns' }],
            lineage: [{ packageId: 'pkg:bob/raw' }], transformations: ['sorted by name'], legalBasis: 'contract', consentStatus: 'not needed',
            retention: 'one year', license: 'CC-BY-4.0', supersedes: 'pkg:alice/older@sha256:ab', sourcesFetchedAt: '2026-11-30T00:00:00.000Z',
            attribution: 'Harbour Studio', i18n: { fi: { title: 'Kaupungit' } },
        };
        await byHand('towns', stated, [{ id: 1 }]);
        expect(await blockOf('towns')).toMatchObject(stated);
    });

    it('the kind of the rows is stated beside it, as before', async () => {
        await byHand('towns', {}, [{ day: '2026-12-01', id: 1 }], { content: { kind: 'time_series', time_column: 'day' } });
        expect(await blockOf('towns')).toMatchObject({ content: { kind: 'time_series', timeColumn: 'day' } });
    });
});
