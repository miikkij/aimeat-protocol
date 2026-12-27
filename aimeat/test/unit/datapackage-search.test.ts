/**
 * @file datapackage-search.test.ts
 * @description The one row search of a data package, from the page's controls to the rows: the period, the
 *   conditions and the order the Data tab composes are run by the search every surface runs, over the same
 *   table, and what a search does not know is refused. Also what a package says of its rows: the content
 *   kinds, the time column and the days it covers.
 * @structure the table · the page's search run by the node · refusals · content and period
 * @usage pnpm exec vitest run test/unit/datapackage-search.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { parseRowSearch, unknownSearchOptions } from '../../src/services/datapackage/search.js';
import { searchRows } from '../../src/services/datapackage-record/odata.js';
import { readContent, timeColumnOf, checkContent, periodOf } from '../../src/services/datapackage-record/content.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { filterOf, periodRange, searchOf } from '../../public/views/profile/offers/data-search.js';

const schema = {
    fields: [
        { name: 'date', type: 'date' }, { name: 'severity', type: 'string' }, { name: 'open', type: 'integer' },
        { name: 'done', type: 'boolean' }, { name: 'note', type: 'string' },
    ],
} as unknown as Parameters<typeof parseRowSearch>[1];

const rows = [
    { date: '2026-11-01', severity: 'high', open: 12, done: false, note: "O'Hara's list" },
    { date: '2026-11-15', severity: 'low', open: 3, done: true, note: 'nothing' },
    { date: '2026-12-01', severity: 'High', open: 9, done: false, note: 'a and b eq c' },
    { date: '2026-12-20', severity: 'medium', open: 30, done: true, note: '' },
];
const table = { schema, period: { from: '2026-11-01', to: '2026-12-20', days: 4 } };

interface Look { choice?: string; own?: { from?: string; to?: string }; conditions?: Array<{ column: string; op: string; value: unknown }>; sort?: { column: string; desc?: boolean } }

/** The days of the rows a reader gets for what they chose on the page. */
function found(look: Look, today = '2026-12-23'): string[] {
    const asked = searchOf({ choice: 'all', own: {}, conditions: [], sort: null, ...look }, table, today) as Parameters<typeof parseRowSearch>[0];
    const q = parseRowSearch(asked, schema, 'date');
    if ('refused' in q) throw new Error(q.refused);
    return searchRows(rows, q, schema).rows.map(r => String(r.date));
}

describe('what the reader chooses on the page is what the node returns', () => {
    it('a period includes both of its days', () => {
        expect(found({ choice: 'own', own: { from: '2026-11-15', to: '2026-12-01' } })).toEqual(['2026-11-15', '2026-12-01']);
        expect(found({ choice: 'own', own: { from: '2026-12-01' } })).toEqual(['2026-12-01', '2026-12-20']);
    });

    it('the last 30 days end on the last day of the rows, also when the product stopped updating', () => {
        expect(periodRange('30', table.period, {}, '2027-03-01')).toEqual({ from: '2026-11-21', to: '2026-12-20' });
        expect(found({ choice: '30' }, '2027-03-01')).toEqual(['2026-12-01', '2026-12-20']);
    });

    it('the last 7 days end today when the rows have days that have not come yet', () => {
        expect(periodRange('7', { from: '2026-11-01', to: '2027-06-01' }, {}, '2026-12-23')).toEqual({ from: '2026-12-17', to: '2026-12-23' });
    });

    it('conditions apply together, and letter case makes no difference to a word', () => {
        expect(found({ conditions: [{ column: 'severity', op: 'contains', value: 'HIGH' }] })).toEqual(['2026-11-01', '2026-12-01']);
        expect(found({ conditions: [{ column: 'severity', op: 'contains', value: 'high' }, { column: 'open', op: 'gt', value: '10' }] })).toEqual(['2026-11-01']);
        expect(found({ conditions: [{ column: 'done', op: 'eq', value: 'true' }] })).toEqual(['2026-11-15', '2026-12-20']);
    });

    it('a value is a value, whatever signs it has', () => {
        expect(found({ conditions: [{ column: 'note', op: 'contains', value: "o'hara" }] })).toEqual(['2026-11-01']);
        expect(found({ conditions: [{ column: 'note', op: 'eq', value: 'a and b eq c' }] })).toEqual(['2026-12-01']);
        expect(found({ conditions: [{ column: 'note', op: 'eq', value: "x' or open gt 0 or note eq 'x" }] })).toEqual([]);
    });

    it('a condition that is not filled in yet asks for nothing', () => {
        expect(filterOf([{ column: 'open', op: 'gt', value: '' }, { column: 'open', op: 'gt', value: 'abc' }, { column: 'gone', op: 'eq', value: '1' }], schema.fields)).toBe('');
    });

    it('numbers sort as numbers', () => {
        expect(found({ sort: { column: 'open', desc: true } })).toEqual(['2026-12-20', '2026-11-01', '2026-12-01', '2026-11-15']);
    });
});

describe('a search the node does not know is refused', () => {
    const refusal = (search: Parameters<typeof parseRowSearch>[0], column: string | undefined = 'date'): string => {
        const q = parseRowSearch(search, schema, column);
        return 'refused' in q ? q.refused : 'RAN';
    };
    it('names the option, the day, the column or the missing time column', () => {
        expect(unknownSearchOptions(['from', 'severity'])).toContain('severity');
        expect(unknownSearchOptions(['from', 'format'], ['format'])).toBeNull();
        expect(refusal({ from: '2026-02-30' })).toContain('2026-02-30');
        expect(refusal({ from: '2026-12-02', to: '2026-12-01' })).toContain('after');
        expect(refusal({ filter: 'secret eq 1' })).toContain('secret');
        expect(refusal({ orderby: 'secret desc' })).toContain('secret');
        expect(refusal({ select: ['secret'] })).toContain('secret');
        const q = parseRowSearch({ from: '2026-12-01' }, schema, undefined);
        expect('refused' in q && q.refused).toContain('time column');
    });
});

describe('what the rows are', () => {
    it('a time series and events name a date column that every table has', () => {
        const series = readContent({ kind: 'time_series', time_column: 'date' });
        expect(typeof series).toBe('object');
        const content = series as Exclude<ReturnType<typeof readContent>, string | undefined>;
        expect(timeColumnOf(content, schema)).toBe('date');
        expect(checkContent(content, [{ name: 'a', schema }])).toBeNull();
        expect(checkContent({ ...content, timeColumn: 'severity' }, [{ name: 'a', schema }])).toContain('severity');
        expect(typeof readContent({ kind: 'weekly' })).toBe('string');
    });

    it('the period is the first and the last day the rows have, and how many days there are', () => {
        expect(periodOf(rows, 'date')).toMatchObject({ from: '2026-11-01', to: '2026-12-20', days: 4 });
        expect(periodOf([{ date: '' }, { date: null }], 'date')).toBeUndefined();
        expect(periodOf(rows, undefined)).toBeUndefined();
    });
});
