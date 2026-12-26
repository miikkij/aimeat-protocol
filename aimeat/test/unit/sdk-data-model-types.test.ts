/**
 * @file test/unit/sdk-data-model-types.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The fields of the data model that hold more than one plain value (sdk-libs/data/model-types.js,
 *   model-inner.js): a text in several languages, the lines and the objects inside a record, several choices, a
 *   time, a month, a day of the month, a zone and a local time. What a save sends, what a person reads, what is
 *   refused and at which field, and what a search finds.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

let lang: string;
let rows: any[];
let saved: any[];

const FIELDS = {
    name: { type: 'text', label: 'Name', required: true, languages: ['fi', 'en'] },
    events: { type: 'lines', label: 'Events', title: 'title', fields: {
        date: { type: 'date', label: 'Date', required: true }, title: { type: 'text', label: 'What', languages: ['fi', 'en'] }, done: { type: 'yesno', label: 'Done' },
    } },
    cash: { type: 'object', label: 'Cash', fields: { date: { type: 'date', label: 'Day' }, amount: { type: 'number', label: 'Amount' } } },
    days: { type: 'choice', many: true, numbers: true, label: 'Days', options: [{ value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 0, label: 'Sun' }] },
    opens: { type: 'time', label: 'Opens' }, start: { type: 'month', label: 'First month' }, day: { type: 'monthday', label: 'Pay day' }, zone: { type: 'zone', label: 'Zone' },
    allDay: { type: 'yesno', label: 'All day' },
    from: { type: 'localtime', label: 'Starts', zone: 'zone', allDay: 'allDay' }, to: { type: 'localtime', label: 'Ends', zone: 'zone', allDay: 'allDay', dayAfter: true },
};

async function model(fields: any = FIELDS): Promise<any> {
    vi.resetModules();
    const g = globalThis as any;
    const block = { app: 'plans', what: 'x', usedFor: 'y', kinds: { plan: { label: 'Plan', store: 'app', why: 'x', title: 'name', fields } } };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { lang, getAttribute: () => lang } };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = { AIMEAT: { auth: { getSession: () => ({ owner: 'bob', ghii: 'bob@node-1', jwt: 'j' }), getLang: () => lang, displayPrefs: () => ({ region: 'en-GB' }) } }, __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: lang }, addEventListener() {}, dispatchEvent() {}, location: g.location };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
    const m = appModel({}, { load: async () => ({ plan: structuredClone(rows) }), save: async (_k: string, rec: any) => { saved.push(structuredClone(rec)); return rec; } });
    await m.plan.load();
    return m;
}
const wrong = async (m: any, rec: any) => m.plan.save(rec).then(() => null, (e: any) => e);
const ids = (list: any[]) => list.map((r) => r.id);

beforeEach(() => { lang = 'en'; saved = []; rows = [{ id: 'a', name: { fi: 'Koti', en: 'Home' } }, { id: 'b', name: 'Mökki' }, { id: 'c', name: { fi: 'Auto' } }]; });

describe('a text in several languages', () => {
    it('is read in the page\'s language, with another that has words in its place', async () => {
        const m = await model();
        expect(rows.map((r) => m.plan.text(m.plan.get(r.id), 'name'))).toEqual(['Home', 'Mökki', 'Auto']);
        lang = 'fi';
        expect((await model()).plan.text({ name: { fi: 'Koti', en: 'Home' } }, 'name')).toBe('Koti');
    });

    it('is searched and sorted by what is shown', async () => {
        const m = await model();
        expect(ids(m.plan.items({ sort: 'name' }))).toEqual(['c', 'a', 'b']);
    });

    it('a save changes the languages it names, and a text alone is the page\'s language', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', name: { en: 'House' } });
        expect(m.plan.get('a').name).toEqual({ fi: 'Koti', en: 'House' });
        await m.plan.save({ id: 'b', name: 'Cabin' });
        expect(m.plan.get('b').name).toEqual({ fi: 'Mökki', en: 'Cabin' });
        await m.plan.save({ id: 'a', name: { en: null } });
        expect(m.plan.get('a').name).toEqual({ fi: 'Koti' });
    });

    it('is missing only when no language has words', async () => {
        const m = await model();
        expect(await wrong(m, { id: 'c', name: { fi: '' } })).toMatchObject({ field: 'name' });
        expect(m.plan.get('c').name).toEqual({ fi: 'Auto' });
    });
});

describe('the lines and the objects inside a record', () => {
    it('gives each new line an id and keeps the ones that are there', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', events: [{ id: 'e1', date: '2027-01-02', title: { en: 'Move' } }, { date: '2027-02-03' }] });
        const events = m.plan.get('a').events;
        expect(events[0]).toEqual({ id: 'e1', date: '2027-01-02', title: { en: 'Move' } });
        expect(events[1].id).toBeTruthy();
        await m.plan.save({ id: 'a', events: events.slice().reverse() });
        expect(ids(m.plan.get('a').events)).toEqual([events[1].id, 'e1']);
    });

    it('refuses a wrong line at its own field and says which line it is', async () => {
        const m = await model();
        const e = await wrong(m, { id: 'a', events: [{ date: '2027-01-02' }, { title: { en: 'No day' } }] });
        expect(e).toMatchObject({ code: 'INVALID_RECORD', field: 'events.1.date' });
        expect(e.label).toContain('2');
        expect(saved).toEqual([]);
    });

    it('changes one value of an object and keeps the others', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', cash: { date: '2027-01-01', amount: 100 } });
        await m.plan.save({ id: 'a', cash: { amount: 5 } });
        expect(m.plan.get('a').cash).toEqual({ date: '2027-01-01', amount: 5 });
        expect(m.plan.text(m.plan.get('a'), 'cash.amount')).toBe('5');
        expect(await wrong(m, { id: 'a', cash: { amount: 'much' } })).toMatchObject({ field: 'cash.amount' });
    });

    it('reads as the names of its lines, which the lines\' own collection gives too', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', events: [{ date: '2027-01-02', title: { fi: 'Muutto' } }, { date: '2027-01-03', title: { en: 'Party' } }] });
        expect(m.plan.text(m.plan.get('a'), 'events')).toBe('Muutto, Party');
        const inner = m.plan.inner('events');
        expect(inner.text(m.plan.get('a').events[1], 'title')).toBe('Party');
    });
});

describe('several choices', () => {
    it('are kept as numbers in the order of the options, and a filter finds a record that holds one', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', days: ['0', 1] });
        expect(m.plan.get('a').days).toEqual([1, 0]);
        expect(m.plan.text(m.plan.get('a'), 'days')).toBe('Mon, Sun');
        expect(ids(m.plan.items({ where: { days: 0 } }))).toEqual(['a']);
        expect(ids(m.plan.items({ where: { days: 2 } }))).toEqual([]);
        expect(await wrong(m, { id: 'a', days: [1, 9] })).toMatchObject({ field: 'days' });
    });
});

describe('times', () => {
    it('refuses what is not one', async () => {
        const m = await model();
        for (const [name, value] of [['opens', '25:00'], ['opens', '9.30'], ['start', '2027-13'], ['day', 32], ['day', 1.5], ['zone', 'Europe/Nowhere'], ['from', '2027-02-30T10:00'], ['from', '2027-02-03']] as const) {
            expect(await wrong(m, { id: 'a', [name]: value }), name + ' ' + value).toMatchObject({ field: name });
        }
        await m.plan.save({ id: 'a', opens: '09:30', start: '2027-01', day: 31, zone: 'Europe/Helsinki', from: '2027-02-03T10:00' });
        expect(m.plan.text(m.plan.get('a'), 'start')).toBe('January 2027');
    });

    it('a local time is an instant in its zone, on both sides of the change to summer time', async () => {
        const m = await model();
        const at = (from: string, zone?: string) => m.plan.moment({ from, zone }, 'from');
        expect(at('2027-01-03T10:00', 'Europe/Helsinki')).toBe('2027-01-03T08:00:00.000Z');
        expect(at('2027-07-03T10:00', 'Europe/Helsinki')).toBe('2027-07-03T07:00:00.000Z');
        // No zone is UTC, as calendars written before zones keep it.
        expect(at('2027-01-03T10:00')).toBe('2027-01-03T10:00:00.000Z');
        // 03:30 does not exist on the night the clocks go forward.
        expect(at('2027-03-28T03:30', 'Europe/Helsinki')).toBe('2027-03-28T01:30:00.000Z');
    });

    it('a whole-day end is stored as the day after and read as the last day', async () => {
        const m = await model();
        await m.plan.save({ id: 'a', allDay: true, from: '2027-01-03', to: '2027-01-05' });
        const rec = m.plan.get('a');
        expect(rec.to).toBe('2027-01-05');
        expect(m.plan.text(rec, 'to')).toBe('04/01/2027');
        // A moment that becomes a whole day is stored as its day, and its end as the day after.
        await m.plan.save({ id: 'b', from: '2027-01-03T10:00', to: '2027-01-03T12:00' });
        await m.plan.save({ id: 'b', allDay: true });
        expect(m.plan.get('b')).toMatchObject({ from: '2027-01-03', to: '2027-01-04' });
    });
});

describe('a model without these fields', () => {
    it('keeps an object in a text field, a list and an unknown field as before', async () => {
        const plain = { name: { type: 'text', label: 'Name' }, tags: { type: 'list', label: 'Tags' }, state: { type: 'choice', label: 'State', options: { a: 'A', b: 'B' } } };
        rows = [{ id: 'a', name: 'Home', tags: ['x'], state: 'a', other: { deep: [1] } }];
        const m = await model(plain);
        await m.plan.save({ id: 'a', state: 'b' });
        expect(m.plan.get('a')).toEqual({ id: 'a', name: 'Home', tags: ['x'], state: 'b', other: { deep: [1] } });
        expect(m.plan.text(m.plan.get('a'), 'state')).toBe('B');
    });
});
