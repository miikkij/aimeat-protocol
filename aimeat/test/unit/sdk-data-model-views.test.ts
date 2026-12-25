/**
 * @file test/unit/sdk-data-model-views.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the components read from AIMEAT.data.model() beside the records: named conditions,
 *   the steps of a choice, the word on a badge, the figures and groups of a chart, a narrowed view that
 *   several components share, and the places of the diagram (sdk-libs/data/model-asks.js, model-tally.js,
 *   model-view.js, _core/condition.js, atelier/model-graph.js).
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const task = {
    label: 'Task', store: 'app', why: 'x', title: 'name',
    conditions: {
        late: { label: { en: 'Late', fi: 'Myöhässä' }, tone: 'err', when: { state: ['todo', 'doing'], due: { before: 'today' } } },
        low: { label: 'Low', when: { stock: { under: { field: 'limit' } } } },
    },
    fields: {
        name: { type: 'text', label: 'Name', required: true },
        due: { type: 'date', label: 'Due' },
        day: { type: 'date', label: 'Day' },
        price: { type: 'money', label: 'Price', currency: 'EUR' },
        stock: { type: 'number', label: 'Stock' }, limit: { type: 'number', label: 'Limit' },
        paid: { type: 'yesno', label: 'Paid' },
        place: { type: 'ref', to: 'place', label: 'Place' },
        state: {
            type: 'choice', label: 'State', options: { todo: 'To do', doing: { label: 'Doing', tone: 'accent' }, done: { label: 'Done', tone: 'ok' } },
            moves: [{ id: 'start', label: 'Start', from: 'todo', to: 'doing' }, { id: 'ready', label: 'Ready', from: ['todo', 'doing'], to: 'done', set: { day: 'today' } }],
        },
    },
};
const place = { label: 'Place', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } };
const rows = [
    { id: 'a', name: 'Signs', state: 'todo', due: '2026-12-20', day: '2026-10-03', price: 0.1, place: 'p1', stock: 1, limit: 3 },
    { id: 'b', name: 'Sound', state: 'doing', due: '2026-12-30', day: '2026-12-01', price: 0.2, place: 'p1', stock: 5, limit: 3, paid: true },
    { id: 'c', name: 'Tickets', state: 'done', due: '2026-12-10', day: '2026-12-09', price: 10 },
];
let m: any;

beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 12), toFake: ['Date'] });
    vi.resetModules();
    const block = { app: 'fair', what: 'x', usedFor: 'y', kinds: { task, place } };
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '?lang=en', hash: '' };
    g.window = { AIMEAT: { auth: { getSession: () => null, getLang: () => 'en' } }, __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, addEventListener() {}, dispatchEvent() {}, location: g.location };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    m = g.window.AIMEAT.data.model({ load: async () => ({ task: structuredClone(rows), place: [{ id: 'p1', name: 'Shore' }] }), save: async (_k: string, r: any) => r, remove: async () => undefined });
    await Promise.all([m.task.load(), m.place.load()]);
});
afterEach(() => { vi.useRealTimers(); });
const ids = (list: any[]) => list.map((r) => r.id);

describe('a condition the model names', () => {
    it('keeps the records it holds for, its opposite the others, and an unknown name says what there is', () => {
        expect(ids(m.task.items({ where: 'late' }))).toEqual(['a']);
        expect(ids(m.task.items({ where: '!late' }))).toEqual(['b', 'c']);
        expect(ids(m.task.items({ where: 'low' }))).toEqual(['a']);
        expect(ids(m.task.items({ where: ['!late', { state: 'done' }] }))).toEqual(['c']);
        expect(() => m.task.items({ where: 'overdue' })).toThrow(/late, low/);
    });
    it('compares days and numbers, and an empty field meets none of them', () => {
        const kept = (where: unknown) => ids(m.task.items({ where }));
        expect(kept({ due: { after: 'today' } })).toEqual(['b']);
        expect(kept({ due: { before: 'today+7' } })).toEqual(['a', 'b', 'c']);
        expect(kept({ stock: { min: 1, max: 4 } })).toEqual(['a']);
        expect(kept({ state: { not: ['todo', 'done'] } })).toEqual(['b']);
        expect(kept({ paid: false })).toEqual(['a', 'c']);
    });
    it('may be one the app gives in code, for what another kind says', () => {
        m.task.condition('shore', { label: 'On the shore', when: (t: any) => t.place === 'p1' });
        expect(ids(m.task.items({ where: 'shore' }))).toEqual(['a', 'b']);
    });
});

describe('the word on a badge', () => {
    it('is the first that applies, a yes or no with the name of its field', () => {
        const [a, b, c] = m.task.items();
        expect(m.task.sign(a, ['late', 'state'])).toEqual({ id: 'late', text: 'Late', tone: 'err' });
        expect(m.task.sign(b, ['late', 'state'])).toEqual({ id: 'state', text: 'Doing', tone: 'accent' });
        expect(m.task.sign(a, 'state')).toMatchObject({ text: 'To do', tone: 'quiet' });
        expect([m.task.sign(b, 'paid').text, m.task.sign({ ...c, paid: false }, 'paid').text]).toEqual(['Paid', 'Paid: No']);
    });
});

describe('the steps of a choice', () => {
    it('are the ones the record can take now', () => {
        const [a, b, c] = m.task.items();
        expect([a, b, c].map((r) => m.task.moves(r).map((x: any) => x.id))).toEqual([['start', 'ready'], ['ready'], []]);
        expect(m.task.moves()).toHaveLength(2);
    });
});

describe('figures', () => {
    it('count, add up without the tail of a fraction, and group in the order of the model', () => {
        expect(m.task.amount({ where: 'late' })).toBe(1);
        expect(m.task.amount({ sum: 'price', where: { place: 'p1' } })).toBe(0.3);
        const by = m.task.tally({ by: 'state' }).groups;
        expect(by.map((g: any) => [g.key, g.label, g.value])).toEqual([['todo', 'To do', 1], ['doing', 'Doing', 1], ['done', 'Done', 1]]);
        expect(m.task.tally({ by: 'place' }).groups.find((g: any) => g.key === 'p1')).toMatchObject({ label: 'Shore', value: 2 });
    });
    it('look ahead with next, and both ways with last', () => {
        const months = (o: any) => m.task.tally({ by: 'due', step: 'month', ...o }).groups.map((g: any) => [g.key, g.value]);
        expect(months({ next: 2 })).toEqual([['2026-12-01', 3], ['2027-01-01', 0]]);
        expect(months({ last: 2, next: 2 })).toEqual([['2026-11-01', 0], ['2026-12-01', 3], ['2027-01-01', 0]]);
    });

    it('leave no month out', () => {
        const by = m.task.tally({ by: 'day', step: 'month', sum: 'price' }).groups;
        expect(by.map((g: any) => [g.key, g.value])).toEqual([['2026-10-01', 0.1], ['2026-11-01', 0], ['2026-12-01', 10.2]]);
    });
});

describe('a view', () => {
    it('narrows what is listed for all that share it, and nothing else', () => {
        const seen = m.task.view();
        const heard = vi.fn();
        seen.on(heard);
        heard.mockClear();
        seen.narrow('state', { state: 'doing' });
        expect(heard).toHaveBeenCalled();
        expect([ids(seen.items()), seen.amount({}), seen.filtered]).toEqual([['b'], 1, true]);
        expect(seen.get('a').name).toBe('Signs');
        expect(m.task.items()).toHaveLength(3);
        seen.clear();
        expect([seen.items().length, seen.filtered]).toEqual([3, false]);
    });
});

describe('the places of a diagram', () => {
    it('are the same every time, and no name lies on another', async () => {
        // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
        const { layout } = await import('../../src/static/sdk-libs/atelier/model-graph.js');
        const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, label: `A record ${i}` }));
        const edges = nodes.slice(1).map((n, i) => ({ from: `n${Math.floor(i / 3)}`, to: n.id }));
        const one = layout(nodes, edges);
        expect(layout(nodes, edges)).toEqual(one);
        const px = one.nodes.map((n: any) => ({ x: n.x / 100 * one.frame.width, y: n.y / 100 * one.frame.height }));
        const hits = px.flatMap((a: any, i: number) => px.slice(i + 1).filter((b: any) => Math.abs(a.x - b.x) < 60 && Math.abs(a.y - b.y) < 30));
        expect(hits).toEqual([]);
        expect(layout([{ id: 'x', label: 'Alone' }], []).nodes).toHaveLength(1);
    });
});
