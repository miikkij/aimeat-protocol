/**
 * @file test/unit/dataproduct-shape.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data contract of a data product: what a source's columns are compared with
 *   (services/dataproduct/internal/shape.ts), which readers a change reaches (./data-links.ts), and that a run
 *   after a source change tells the owner once per run of failures, also when it could not start at
 *   all (./scheduled-job.ts runDataproductOnChange). The five-minute gap between change runs keeps the
 *   second failure out of test/e2e-dataproduct-contract.ts, so it is here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/dataproduct-shape.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { SourceTable } from '../../src/services/dataproduct/internal/combine.js';
import { asDefinition, DATAPRODUCT_SPEC, dataProductKey, type SourceSpec } from '../../src/services/dataproduct-record/definition.js';
import { presenceOf, settleSource, settleTables, usesColumn } from '../../src/services/dataproduct/internal/shape.js';
import { affectedBy, type Consumer } from '../../src/services/dataproduct/data-links.js';
import { runDataproductOnChange } from '../../src/services/dataproduct/scheduled-job.js';

const SPEC: SourceSpec = { id: 'A', kind: 'memory', key: 'k' };
const src = (rows: Array<Record<string, unknown>>, over: Partial<SourceTable> = {}): SourceTable => ({
    id: 'A', rows, columns: [...new Set(rows.flatMap(r => Object.keys(r)))], types: {}, personal: new Set(), presence: presenceOf(rows, undefined), ...over,
});
const all = () => true;

describe('a source against what the last good run saw', () => {
    const first = settleSource(src([{ a: 1, b: 2, c: 3 }, { a: 1, b: 2 }]), SPEC, undefined, all, true);

    it('the first run misses nothing and remembers which columns every row had', () => {
        expect(first.missing).toEqual([]);
        expect(first.shape).toMatchObject({ always: ['a', 'b'], some: ['c'] });
    });
    it('a column every row had is missing; one only some rows had stays as empty cells', () => {
        const next = settleSource(src([{ a: 1 }]), SPEC, first.shape, all, true);
        expect(next.missing).toEqual(['b']);
        expect(next.source.columns).toEqual(expect.arrayContaining(['a', 'b', 'c']));
    });
    it('an accepted run leaves the missing column out and does not remember it', () => {
        const next = settleSource(src([{ a: 1 }]), SPEC, first.shape, all, false);
        expect(next.source.columns).not.toContain('b');
        expect(settleSource(src([{ a: 1 }]), SPEC, next.shape, all, false).missing).toEqual([]);
    });
    it('an empty source keeps every column, and the promise after it', () => {
        const empty = settleSource(src([]), SPEC, first.shape, all, true);
        expect(empty.missing).toEqual([]);
        expect(settleSource(src([{ a: 1 }]), SPEC, empty.shape, all, true).missing).toEqual(['b']);
    });
    it('a column the product does not use is not missing', () => {
        expect(settleSource(src([{ a: 1 }]), SPEC, first.shape, c => c !== 'b', true).missing).toEqual([]);
    });
    it('a source that reads something else has nothing to compare with', () => {
        expect(settleSource(src([{ z: 1 }]), { ...SPEC, key: 'other' }, first.shape, all, true).missing).toEqual([]);
    });
    it('a carried column that was personal stays personal', () => {
        const was = settleSource(src([{ a: 1, name: 'alice' }, { a: 2 }], { personal: new Set(['name']) }), SPEC, undefined, all, true);
        expect(settleSource(src([{ a: 1 }]), SPEC, was.shape, all, true).source.personal.has('name')).toBe(true);
    });
});

describe('which columns a product uses', () => {
    it('every column without a mapping, else the mapped ones and the join keys', () => {
        const combine = { mode: 'join' as const, key: { left: 'A.id', right: ['B.id'] } };
        expect(usesColumn({ combine }, 'A', 'x')).toBe(true);
        const columns = [{ source: 'A', from: 'x' }, { source: 'A', from: 'y', include: false }, { source: 'B', from: 'q' }];
        expect(usesColumn({ combine, columns }, 'A', 'x')).toBe(true);
        expect(usesColumn({ combine, columns }, 'A', 'y')).toBe(false);
        expect(usesColumn({ combine, columns }, 'A', 'id')).toBe(true);
        expect(usesColumn({ combine, columns }, 'B', 'id')).toBe(true);
    });
});

describe('the new tables against the published ones', () => {
    const published = (type: 'string' | 'integer') => ({ contentHash: 'sha256:x', tables: [{ name: 't', rowCount: 2, schema: { fields: [{ name: 'code', type }] } }] });
    const built = (rows: Array<Record<string, unknown>>) => ({ resources: [{ name: 't', rows, schema: 'infer' as const }], transformations: [], personalLeftOut: [] });

    it('a name written with digits is not turned into a number', async () => {
        const out = await settleTables(published('integer') as never, built([{ code: '007' }]) as never, async () => true);
        expect(out.changes).toEqual([{ kind: 'type_changed', table: 't', column: 'code', from: 'integer', to: 'string' }]);
        expect(out.resources[0]!.rows[0]!.code).toBe('007');
    });
    it('a text column that never held a value takes the type of its first values', async () => {
        const out = await settleTables(published('string') as never, built([{ code: 7 }]) as never, async () => false);
        expect(out.changes).toEqual([]);
        expect(out.resources[0]!.rows[0]!.code).toBe(7);
    });
    it('a text column that held text stays text when the source turns to digits', async () => {
        const out = await settleTables(published('string') as never, built([{ code: 7 }]) as never, async () => true);
        expect(out.changes).toEqual([]);
        expect(out.resources[0]!.rows[0]!.code).toBe('7');
    });
});

describe('the readers a change reaches', () => {
    const readers: Consumer[] = [
        { kind: 'app', ref: 'alice/one', fields: ['severity'] },
        { kind: 'app', ref: 'alice/two', fields: ['status'] },
        { kind: 'app', ref: 'alice/unsaid' },
        { kind: 'product', ref: 'other-table', resource: 'b' },
    ];
    it('the ones that name the column by its published name, and the ones that did not say', () => {
        const hit = affectedBy(readers, [{ kind: 'source_column_missing', source: 'A', table: 'a', column: 'sev', published_as: 'severity' }]);
        expect(hit.map(c => c.ref)).toEqual(['alice/one', 'alice/unsaid']);
    });
    it('a table that goes reaches everyone who reads that table', () => {
        expect(affectedBy(readers, [{ kind: 'table_removed', table: 'b' }]).map(c => c.ref)).toEqual(['alice/one', 'alice/two', 'alice/unsaid', 'other-table']);
    });
});

describe('a run after a source change that fails', () => {
    it('tells the owner on the first failure and not on the next, also when the maker has no rights left', async () => {
        const { config } = loadConfig();
        setThisNodeId(config.nodeId);
        const storage = new SqliteStorage(':memory:');
        const owner = `alice@${config.nodeId}`;
        const now = new Date().toISOString();
        const key = dataProductKey('table-one');
        await storage.setMemory({
            ownerGaii: owner, key, visibility: 'private', tags: [], version: 1, createdAt: now, updatedAt: now,
            value: {
                spec: DATAPRODUCT_SPEC, name: 'table-one', sources: [{ id: 'A', kind: 'memory', key: 'k' }], combine: { mode: 'tables' }, visibility: 'private',
                schedule: { on: 'change' }, runAs: { createdBy: `gone#${owner}`, createdByAgent: true }, definedBy: `gone#${owner}`, createdAt: now, updatedAt: now,
            },
        } as never);
        const told = async () => (await storage.listMemory(owner, { prefix: 'notif.' })).filter(r => (r.value as { type?: string }).type === 'dataproduct_failed');
        const fire = () => runDataproductOnChange(storage, config, owner, 'table-one');

        await expect(fire()).rejects.toThrow();
        expect(await told()).toHaveLength(1);
        const after = asDefinition((await storage.getMemory(owner, key))?.value);
        expect(after?.lastRun).toMatchObject({ ok: false });

        await expect(fire()).rejects.toThrow();
        expect(await told()).toHaveLength(1);
    });
});
