/**
 * @file test/unit/dataproduct-aggregate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The figures of a data product (services/dataproduct/internal/aggregate.ts and
 *   normaliseAggregate): groups, the six figures, conditions, dates by day, week and month in a zone,
 *   empty cells, one order for the same rows, and the refusals.
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { combineSources } from '../../src/services/dataproduct/internal/combine.js';
import { normaliseDefinition, type DataProductDefinition } from '../../src/services/dataproduct-record/definition.js';
import { tableOf } from '../../src/services/dataproduct/internal/source-common.js';
import { usesColumn } from '../../src/services/dataproduct/internal/shape.js';

const SOURCE = { kind: 'memory', key: 'k' };
function def(aggregate: unknown, more: Record<string, unknown> = {}): DataProductDefinition {
    const n = normaliseDefinition('figures', { sources: [SOURCE], aggregate, ...more });
    if (!n.ok) throw new Error(n.message);
    return { ...n.definition, definedBy: 'a@n', createdAt: 'x', updatedAt: 'x' };
}
const wrong = (aggregate: unknown): string => { const n = normaliseDefinition('figures', { sources: [SOURCE], aggregate }); return n.ok ? '' : n.message; };
type Rows = Array<Record<string, unknown>>;
const build = (d: DataProductDefinition, rows: Rows) => combineSources(d, [tableOf('A', rows)]);
const code = (c: string) => expect.objectContaining({ code: c }) as unknown as Error;

const FINDINGS: Rows = [
    { id: 'f1', component: 'sdk', severity: 5, status: 'open', found: '2026-12-21T22:30:00Z', hours: 0.1 },
    { id: 'f2', component: 'node', severity: 3, status: 'open', found: '2026-12-22T08:00:00Z', hours: 0.2 },
    { id: 'f3', component: 'node', severity: 4, status: 'fixed', found: '2026-11-30', hours: null },
    { id: 'f4', component: 'node', severity: 3, status: 'open', found: '2026-12-20T10:00:00Z', hours: 2 },
];

describe('the figures of a data product', () => {
    it('groups, counts and measures, and publishes the summary in place of the rows', () => {
        const out = build(def({ by: ['component'], measures: [
            { name: 'open', fn: 'count', where: { column: 'status', op: 'eq', value: 'open' } }, { name: 'all', fn: 'count' },
            { name: 'worst', fn: 'max', column: 'severity' }, { name: 'mean', fn: 'avg', column: 'severity' },
            { name: 'kinds', fn: 'count_distinct', column: 'severity' }, { name: 'hours', fn: 'sum', column: 'hours' },
        ] }), FINDINGS);
        expect(out.resources).toHaveLength(1);
        expect(out.resources[0]!.name).toBe('rows');
        expect(out.resources[0]!.rows).toEqual([
            { component: 'node', open: 2, all: 3, worst: 4, mean: 3.3333333333333, kinds: 2, hours: 2.2 },
            { component: 'sdk', open: 1, all: 1, worst: 5, mean: 5, kinds: 1, hours: 0.1 },
        ]);
        const schema = out.resources[0]!.schema as { fields: Array<{ name: string; type: string }> };
        expect(Object.fromEntries(schema.fields.map(f => [f.name, f.type]))).toEqual({ component: 'string', open: 'integer', all: 'integer', worst: 'integer', mean: 'number', kinds: 'integer', hours: 'number' });
    });

    it('holds every test of a figure, and the product filter comes first', () => {
        const out = build(def({ measures: [{ name: 'n', fn: 'count', where: [{ column: 'status', op: 'eq', value: 'open' }, { column: 'severity', op: 'gte', value: 4 }] }, { name: 'all', fn: 'count' }] },
            { filter: { column: 'component', op: 'eq', value: 'sdk' } }), FINDINGS);
        expect(out.resources[0]!.rows).toEqual([{ n: 1, all: 1 }]);
    });

    it('gives the same table whatever the order of the rows', () => {
        const d = def({ by: ['status', 'component'], measures: [{ name: 'hours', fn: 'sum', column: 'hours' }] });
        expect(build(d, [...FINDINGS].reverse()).resources[0]!.rows).toEqual(build(d, FINDINGS).resources[0]!.rows);
    });

    it('takes a day in the zone of the summary, a week by its Monday and a month', () => {
        const by = (part: string, timezone?: string) => build(def({ by: [{ column: 'found', part }], measures: [{ name: 'n', fn: 'count' }], ...(timezone ? { timezone } : {}) }), FINDINGS)
            .resources[0]!.rows.map(r => [r[`found_${part}`], r.n]);
        expect(by('day')).toEqual([['2026-11-30', 1], ['2026-12-20', 1], ['2026-12-21', 1], ['2026-12-22', 1]]);
        expect(by('day', 'Europe/Helsinki')).toEqual([['2026-11-30', 1], ['2026-12-20', 1], ['2026-12-22', 2]]);
        expect(by('week')).toEqual([['2026-11-30', 1], ['2026-12-14', 1], ['2026-12-21', 2]]);
        expect(by('month')).toEqual([['2026-11', 1], ['2026-12', 3]]);
    });

    it('keeps an empty cell as a group of its own, last, and out of the figures', () => {
        const out = build(def({ by: ['team'], measures: [{ name: 'n', fn: 'count' }, { name: 'least', fn: 'min', column: 'cost' }, { name: 'filled', fn: 'count', column: 'cost' }] }),
            [{ team: null, cost: 9 }, { team: 'b', cost: null }, { team: 'a', cost: 4 }]);
        expect(out.resources[0]!.rows).toEqual([{ team: 'a', n: 1, least: 4, filled: 1 }, { team: 'b', n: 1, least: null, filled: 0 }, { team: null, n: 1, least: 9, filled: 1 }]);
    });

    it('answers zero over no rows, and no group', () => {
        const none = { filter: { column: 'status', op: 'eq', value: 'gone' } };
        const measures = [{ name: 'n', fn: 'count' }, { name: 'sum', fn: 'sum', column: 'severity' }, { name: 'worst', fn: 'max', column: 'severity' }];
        expect(build(def({ measures }, none), FINDINGS).resources[0]!.rows).toEqual([{ n: 0, sum: 0, worst: null }]);
        const grouped = build(def({ by: ['component'], measures }, none), FINDINGS).resources[0]!;
        expect(grouped.rows).toEqual([]);
        expect((grouped.schema as { fields: Array<{ name: string }> }).fields.map(f => f.name)).toEqual(['component', 'n', 'sum', 'worst']);
    });

    it('makes several tables, each its own, and says in the provenance what was counted', () => {
        const out = build(def([
            { resource: 'by-component', by: ['component'], measures: [{ name: 'n', fn: 'count' }] },
            { resource: 'totals', measures: [{ name: 'open', fn: 'count', where: { column: 'status', op: 'eq', value: 'open' } }] },
        ]), FINDINGS);
        expect(out.resources.map(r => r.name)).toEqual(['by-component', 'totals']);
        expect(out.transformations.map(t => t.what)).toEqual([
            'grouped rows by component into by-component', 'n is the count of rows', 'summarised rows into totals', 'open is the count of rows where status eq "open"',
        ]);
    });

    it('refuses an unknown column, a sum of words, a part of no date, and a table it cannot choose', () => {
        const m = [{ name: 'n', fn: 'count' }];
        expect(() => build(def({ by: ['nothere'], measures: m }), FINDINGS)).toThrowError(code('UNKNOWN_COLUMN'));
        expect(() => build(def({ measures: [{ name: 's', fn: 'sum', column: 'status' }] }), FINDINGS)).toThrowError(code('NOT_A_NUMBER'));
        expect(() => build(def({ by: [{ column: 'status', part: 'day' }], measures: m }), FINDINGS)).toThrowError(code('NOT_A_DATE'));
        expect(() => build(def({ by: [{ column: 'd', part: 'day' }], measures: m }), [{ d: '2026-02-31' }])).toThrowError(code('NOT_A_DATE'));
        const two = def({ measures: m }, { sources: [SOURCE, { kind: 'memory', key: 'l' }], combine: { mode: 'tables' } });
        expect(() => combineSources(two, [tableOf('A', FINDINGS), tableOf('B', FINDINGS)])).toThrowError(code('UNKNOWN_TABLE'));
    });

    it('counts nothing from a column left out as personal', () => {
        const table = { ...tableOf('A', [{ email: 'alice@example.test', n: 1 }]), personal: new Set(['email']) };
        expect(() => combineSources(def({ by: ['email'], measures: [{ name: 'n2', fn: 'count' }] }), [table])).toThrowError(code('UNKNOWN_COLUMN'));
    });

    it('refuses a definition it cannot read, naming the place', () => {
        expect(wrong([])).toContain('1 to 10');
        expect(wrong({ by: ['a'] })).toContain('at least one figure');
        expect(wrong({ measures: [{ name: 'x', fn: 'median', column: 'a' }] })).toContain('fn one of');
        expect(wrong({ measures: [{ name: 'x', fn: 'sum' }] })).toContain('needs the column');
        expect(wrong({ by: ['x'], measures: [{ name: 'x', fn: 'count' }] })).toContain('two columns called "x"');
        expect(wrong({ timezone: 'Helsinki', measures: [{ name: 'x', fn: 'count' }] })).toContain('time zone');
        expect(wrong([{ measures: [{ name: 'x', fn: 'count' }] }, { resource: 'b1', measures: [{ name: 'x', fn: 'count' }] }])).toContain('resource is required');
    });

    it('uses only the source columns its figures read', () => {
        const d = def({ by: ['component'], measures: [{ name: 'worst', fn: 'max', column: 'severity' }] });
        expect(['component', 'severity', 'status'].map(c => usesColumn(d, 'A', c))).toEqual([true, true, false]);
    });
});
