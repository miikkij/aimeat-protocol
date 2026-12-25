/**
 * @file test/unit/sdk-data-model.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.data.model() (sdk-libs/data/model*.js): what is read and written for each
 *   store, that a save sends only what changed, that a renamed field keeps its stored values, and
 *   that a record the model does not allow is refused before anything is sent.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Call = { path: string; method: string; body: any };
let calls: Call[];
/** Key → value: the memory of the person, as the node would answer it. */
let memory: Record<string, any>;
let versions: Record<string, number>;
let session: any;

const loan = {
    label: { en: 'Loan', fi: 'Laina' }, store: 'mine', why: 'x', title: 'thing',
    fields: {
        thing: { type: 'text', label: 'Thing', required: true },
        due: { type: 'date', label: 'Due' },
        holder: { type: 'text', label: 'Borrower', was: 'who' },
        price: { type: 'money', label: 'Price', currency: 'EUR' },
        state: { type: 'choice', label: 'State', options: { out: 'Lent', back: 'Returned' } },
    },
};

/** The node's merge patch, so a test reads back what the calls left. */
const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};

async function model(kinds: unknown, opts?: any): Promise<any> {
    const block = { app: 'lent-items', what: 'x', usedFor: 'y', kinds };
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '?lang=en', hash: '' };
    g.window = { AIMEAT: { auth: { getSession: () => session, getLang: () => 'en' } }, __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, addEventListener() {}, dispatchEvent() {}, location: g.location };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    return g.window.AIMEAT.data.model(opts);
}

beforeEach(() => {
    vi.resetModules();
    calls = [];
    memory = {};
    versions = {};
    session = {
        owner: 'bob', ghii: 'bob@node-1', jwt: 'j',
        fetch: async (path: string, o: { method?: string; body?: string } = {}) => {
            const call = { path, method: o.method || 'GET', body: o.body ? JSON.parse(o.body) : undefined };
            calls.push(call);
            const key = decodeURIComponent(path.split('/v1/memory/')[1]?.split('?')[0] ?? '');
            if (call.method === 'PATCH') {
                const at = versions[key] ?? (key in memory ? 1 : 0);
                if (call.body.if_version !== undefined && call.body.if_version !== at) return { ok: false, status: 409, error: { code: 'VERSION_CONFLICT', message: 'changed' } };
                memory[key] = merge(memory[key], call.body.patch); versions[key] = at + 1; return { ok: true, data: { key, version: at + 1 } };
            }
            return key in memory ? { ok: true, status: 200, data: { key, value: structuredClone(memory[key]), version: versions[key] ?? 1 } } : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
        },
    };
    (globalThis as any).fetch = vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ ok: false, error: { code: 'NOT_FOUND' } }) }));
});
const writes = () => calls.filter((c) => c.method !== 'GET');

describe('money that another program keeps in cents', () => {
    const minor = { ...loan, fields: { ...loan.fields, price: { type: 'money', label: 'Price', currency: 'EUR', minor: true } } };
    it('is read, summed and saved as a number, and stored as cents and a currency', async () => {
        memory['lent-items.loan'] = { items: { a: { thing: 'Saw', price: { minor: 2450, currency: 'EUR' } }, b: { thing: 'Axe', price: { minor: 1000, currency: 'USD' } } } };
        const m = await model({ loan: minor });
        await m.loan.load();
        expect(m.loan.get('a').price).toBe(24.5);
        expect(m.loan.text(m.loan.get('a'), 'price')).toMatch(/24[.,]50/);
        expect(m.loan.text(m.loan.get('b'), 'price')).toMatch(/\$|US/);
        expect(m.loan.amount({ sum: 'price' })).toBe(24.5);
        expect((await m.loan.save({ id: 'a', price: 19.99 })).price).toBe(19.99);
        expect(memory['lent-items.loan'].items.a.price).toEqual({ minor: 1999, currency: 'EUR' });
        await m.loan.save({ id: 'b', due: '2026-12-30' });
        expect(memory['lent-items.loan'].items.b.price).toEqual({ minor: 1000, currency: 'USD' });
        const sent = writes().length;
        await m.loan.save({ id: 'a', price: 19.99 });
        expect(writes().length).toBe(sent);
    });
});

describe('a record that others point at', () => {
    const item = { label: 'Item', store: 'mine', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name', required: true } } };
    const lent = { label: 'Loan', store: 'mine', why: 'x', title: 'item', fields: { item: { type: 'ref', to: 'item', label: 'Item' }, spare: { type: 'ref', to: 'item', label: 'Spare' } } };
    it('is found by any of their fields and is not deleted, also when they had not been read', async () => {
        memory['lent-items.item'] = { items: { a: { name: 'Drill' }, b: { name: 'Tent' }, c: { name: 'Lamp' } } };
        memory['lent-items.loan'] = { items: { 1: { item: 'a' }, 2: { item: 'x', spare: 'b' } } };
        const m = await model({ item, loan: lent });
        await m.item.load();
        await expect(m.item.removeUnused('a')).rejects.toMatchObject({ code: 'INVALID_RECORD', message: 'Other records still use this, so it cannot be deleted.' });
        await expect(m.item.removeUnused(m.item.get('b'))).rejects.toMatchObject({ code: 'INVALID_RECORD' });
        expect([m.item.usedBy('a').length, m.item.usedBy('b').length, m.item.usedBy('c').length]).toEqual([1, 1, 0]);
        expect(writes()).toEqual([]);
        await m.item.removeUnused('c');
        expect(Object.keys(memory['lent-items.item'].items)).toEqual(['a', 'b']);
    });
    it('stays when what points at it cannot be read', async () => {
        memory['lent-items.item'] = { items: { a: { name: 'Drill' } } };
        const m = await model({ item, loan: lent });
        await m.item.load();
        const real = session.fetch;
        session.fetch = async (p: string, o: any) => (p.includes('loan') ? { ok: false, status: 500, error: { code: 'INTERNAL', message: 'down' } } : real(p, o));
        await expect(m.item.removeUnused('a')).rejects.toThrow();
        expect(writes()).toEqual([]);
    });
});

describe('records the person keeps', () => {
    it('are one memory record, private when it is made, and a change sends one field', async () => {
        const m = await model({ loan });
        await m.loan.load();
        expect([m.loan.state, m.loan.items()]).toEqual(['ready', []]);
        const made = await m.loan.save({ thing: 'Drill', state: 'out' });
        expect(writes()[0]).toMatchObject({ method: 'PATCH', path: '/v1/memory/lent-items.loan', body: { visibility: 'owner', patch: { items: { [made.id]: { thing: 'Drill', state: 'out' } } } } });
        await m.loan.save({ id: made.id, due: '2026-12-31' });
        expect(writes()[1]!.body).toEqual({ patch: { items: { [made.id]: { due: '2026-12-31' } } } });
        expect(m.loan.get(made.id)).toEqual({ id: made.id, thing: 'Drill', state: 'out', due: '2026-12-31' });
        await m.loan.save({ id: made.id, due: '2026-12-31' });
        expect(writes()).toHaveLength(2);
        await m.loan.save({ id: made.id, due: null });
        await m.loan.remove(made.id);
        expect(memory['lent-items.loan']).toEqual({ items: {} });
        expect(m.loan.items()).toEqual([]);
    });

    it('take "today" and "now" as values, and are told when a new day begins', async () => {
        vi.useFakeTimers({ now: new Date(2026, 11, 24, 23, 59, 0) });
        try {
            const m = await model({ loan: { ...loan, fields: { ...loan.fields, at: { type: 'datetime', label: 'Made' } } } });
            const made = await m.loan.save({ thing: 'today', due: 'today', at: 'now' });
            expect(made).toMatchObject({ thing: 'today', due: '2026-12-24', at: new Date().toISOString() });
            const heard = vi.fn();
            m.loan.on(heard);
            heard.mockClear();
            expect(m.loan.items({ where: (l: any) => l.due < m.today() })).toEqual([]);
            await vi.advanceTimersByTimeAsync(2 * 60_000);
            expect(heard).toHaveBeenCalled();
            expect(m.loan.items({ where: (l: any) => l.due < m.today() })).toHaveLength(1);
        } finally { vi.useRealTimers(); }
    });

    it('are refused with the field and a sentence when the model does not allow them', async () => {
        const m = await model({ loan });
        await expect(m.loan.save({ due: '2026-12-31' })).rejects.toMatchObject({ field: 'thing', code: 'INVALID_RECORD', message: 'Fill in this field.' });
        await expect(m.loan.save({ thing: 'x', state: 'lost' })).rejects.toMatchObject({ field: 'state' });
        await expect(m.loan.save({ thing: 'x', price: '12' })).rejects.toMatchObject({ field: 'price' });
        await expect(m.loan.save({ thing: 'x', due: 'soon' })).rejects.toMatchObject({ field: 'due' });
        expect(writes()).toEqual([]);
    });

    it('keep the values of a renamed field, which the next save writes under the new name', async () => {
        memory['lent-items.loan'] = { items: { a: { thing: 'Tent', who: 'Carol' }, b: { thing: 'Axe', who: 'Alice' } } };
        const m = await model({ loan });
        await m.loan.load();
        expect(m.loan.items({ sort: 'thing' }).map((r: any) => [r.thing, r.holder, 'who' in r])).toEqual([['Axe', 'Alice', false], ['Tent', 'Carol', false]]);
        await m.loan.save({ id: 'a', due: '2027-01-01' });
        expect(memory['lent-items.loan'].items).toEqual({ a: { thing: 'Tent', holder: 'Carol', due: '2027-01-01' }, b: { thing: 'Axe', who: 'Alice' } });
    });

    it('say who must act when nobody is signed in, and keep the old records when a later read fails', async () => {
        const mine = session;
        session = null;
        const m = await model({ loan });
        await m.loan.load();
        expect(m.loan.state).toBe('signedOut');
        session = mine;
        memory['lent-items.loan'] = { items: { a: { thing: 'Tent' } } };
        await m.loan.load();
        expect(m.loan.items()).toHaveLength(1);
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        session = { ...mine, fetch: async () => ({ ok: false, status: 503, error: { code: 'DOWN', message: 'down' } }) };
        await m.loan.load();
        quiet.mockRestore();
        expect([m.loan.state, m.loan.items().length, !!m.loan.error]).toEqual(['ready', 1, true]);
    });
});

describe('a rule between records', () => {
    const booking = { label: 'Booking', store: 'mine', why: 'x', fields: { room: { type: 'text', label: 'Room' }, from: { type: 'date', label: 'From' }, to: { type: 'date', label: 'To' }, state: { type: 'choice', label: 'State', options: ['on', 'off'] } } };
    const ruled = async () => {
        const m = await model({ booking });
        m.booking.rule((b: any, by: any) => {
            const o = by.overlap({ same: 'room', from: 'from', to: 'to', where: (x: any) => x.state !== 'off' });
            return o && { field: 'from', message: 'Taken until ' + (o.to || 'further notice') };
        });
        return m;
    };
    it('refuses what does not fit, and lets through what does', async () => {
        const m = await ruled();
        const a = await m.booking.save({ room: 'A', from: '2027-01-05', to: '2027-01-08' });
        await expect(m.booking.save({ room: 'A', from: '2027-01-08', to: '2027-01-09' })).rejects.toMatchObject({ field: 'from', message: 'Taken until 2027-01-08' });
        await m.booking.save({ room: 'A', from: '2027-01-09' });
        await expect(m.booking.save({ room: 'A', from: '2028-01-01' })).rejects.toMatchObject({ message: 'Taken until further notice' });
        await m.booking.save({ room: 'B', from: '2027-01-06', to: '2027-01-07' });
        await m.booking.save({ id: a.id, to: '2027-01-07' });
        await m.booking.save({ id: a.id, state: 'off' });
        await m.booking.save({ room: 'A', from: '2027-01-05', to: '2027-01-06' });
        await expect(m.booking.save({ id: a.id, state: 'on' })).rejects.toMatchObject({ code: 'INVALID_RECORD' });
        expect(Object.keys(memory['lent-items.booking'].items)).toHaveLength(4);
    });
    it('is asked about what another device stored meanwhile, and again when it stored during the save', async () => {
        const m = await ruled();
        await m.booking.load();
        memory['lent-items.booking'] = { items: { x: { id: 'x', room: 'A', from: '2027-01-05', to: '2027-01-08' } } };
        await expect(m.booking.save({ room: 'A', from: '2027-01-06', to: '2027-01-06' })).rejects.toMatchObject({ field: 'from' });
        const inner = session.fetch;
        let once = true;
        session.fetch = async (path: string, o: any) => {
            if (o?.method === 'PATCH' && once) { once = false; memory['lent-items.booking'].items.y = { id: 'y', room: 'B', from: '2027-02-01', to: '2027-02-03' }; versions['lent-items.booking'] = 2; }
            return inner(path, o);
        };
        await expect(m.booking.save({ room: 'B', from: '2027-02-02', to: '2027-02-02' })).rejects.toMatchObject({ message: 'Taken until 2027-02-03' });
        expect(Object.keys(memory['lent-items.booking'].items)).toEqual(['x', 'y']);
        await m.booking.save({ room: 'B', from: '2027-02-04', to: '2027-02-04' });
        expect(m.booking.items()).toHaveLength(3);
        delete memory['lent-items.booking'].items.x;
        await expect(m.booking.save({ id: 'x', to: '2027-01-09' })).rejects.toMatchObject({ code: 'RECORD_GONE' });
    });
});

describe('a text that became a record of its own', () => {
    it('shows the old name, and link() makes one record per name in one write each', async () => {
        const item = { label: 'Item', store: 'mine', why: 'x', fields: { name: { type: 'text', label: 'Name' }, category: { type: 'choice', label: 'Category', options: ['tools', 'other'] } } };
        const now = { ...loan, title: 'item', fields: { item: { type: 'ref', to: 'item', label: 'Thing', was: 'thing' }, due: { type: 'date', label: 'Due' } } };
        memory['lent-items.loan'] = { items: { a: { thing: 'Tent' }, b: { thing: ' tent ' }, c: { thing: 'Axe' } } };
        memory['lent-items.item'] = { items: { i: { name: 'axe' } } };
        const m = await model({ loan: now, item });
        await Promise.all([m.loan.load(), m.item.load()]);
        expect(m.loan.text(m.loan.get('a'), 'item')).toBe('Tent');
        expect(await m.loan.link('item', { category: 'other' })).toBe(3);
        expect(memory['lent-items.item'].items).toEqual({ i: { name: 'axe' }, 'item-a': { id: 'item-a', name: 'Tent', category: 'other' } });
        expect(memory['lent-items.loan'].items).toEqual({ a: { item: 'item-a' }, b: { item: 'item-a' }, c: { item: 'i' } });
        expect(m.loan.text(m.loan.get('b'), 'item')).toBe('Tent');
        expect(m.loan.items({ sort: 'item' }).map((r: any) => r.id)).toEqual(['c', 'a', 'b']);
        expect(writes()).toHaveLength(2);
        expect(await m.loan.link('item')).toBe(0);
        expect(writes()).toHaveLength(2);
    });
});

describe('what a person reads', () => {
    it('sorts with the empty last, names a choice and a record another kind points at', async () => {
        const visit = { label: 'Visit', store: 'mine', why: 'x', fields: { about: { type: 'text', label: 'About' }, loan: { type: 'ref', label: 'Loan', to: 'loan' } } };
        memory['lent-items.loan'] = { items: { a: { thing: 'Tent', due: '2027-02-01' }, b: { thing: 'Axe' }, c: { thing: 'Drill', due: '2027-01-01', state: 'out' } } };
        memory['lent-items.visit'] = { items: { v: { about: 'Fetch', loan: 'c' } } };
        const m = await model({ loan, visit });
        const heard = vi.fn();
        m.visit.on(heard);
        await m.visit.load();
        await m.loan.load();
        expect(m.loan.items({ sort: 'due' }).map((r: any) => r.id)).toEqual(['c', 'a', 'b']);
        expect(m.loan.items({ sort: '-due', where: (r: any) => r.thing !== 'Tent' }).map((r: any) => r.id)).toEqual(['c', 'b']);
        expect(m.loan.text(m.loan.get('c'), 'state')).toBe('Lent');
        expect(m.visit.text(m.visit.get('v'), 'loan')).toBe('Drill');
        const before = heard.mock.calls.length;
        await m.loan.save({ id: 'c', thing: 'Big drill' });
        expect(heard.mock.calls.length).toBeGreaterThan(before);
        expect(() => m.loan.items({ sort: 'when' })).toThrow(/no such field/);
    });
});

describe('records the app\'s own server code keeps', () => {
    it('come from one load for every kind, and a save goes to the app', async () => {
        const kinds = { loan: { ...loan, store: 'app' }, thing: { label: 'Thing', store: 'app', why: 'x', fields: { name: { type: 'text', label: 'Name' } } } };
        const load = vi.fn(async () => ({ loan: [{ id: 'l1', thing: 'Tent' }], thing: [{ id: 't1', name: 'Tent' }] }));
        const save = vi.fn(async (_k: string, rec: any) => ({ ...rec, thing: 'TENT' }));
        const m = await model(kinds, { load, save });
        await Promise.all([m.loan.load(), m.thing.load()]);
        expect(load).toHaveBeenCalledTimes(1);
        expect(m.thing.get('t1').name).toBe('Tent');
        expect((await m.loan.save({ id: 'l1', state: 'out' })).thing).toBe('TENT');
        expect(save).toHaveBeenCalledWith('loan', { id: 'l1', thing: 'Tent', state: 'out' }, false, { patch: { state: 'out' }, before: { id: 'l1', thing: 'Tent' }, move: null });
        await expect(m.loan.remove('l1')).rejects.toThrow(/gave no `remove`/);
        expect(calls).toEqual([]);
    });
    describe('when the server refuses', () => {
        const refused = () => { throw Object.assign(new Error('Action "act" refused: DAYS_TAKEN: 2026-12-27 is promised'), { code: 'EXTENSION_REFUSED' }); };
        const kinds = { loan: { ...loan, store: 'app' } };
        const load = async () => ({ loan: [{ id: 'l1', thing: 'Tent' }] });

        it('says it in the app\'s words at the app\'s field, for a save, a deletion and a step of its own', async () => {
            const m = await model(kinds, { load, save: async () => refused(), remove: async () => refused(), refusals: { DAYS_TAKEN: { field: 'due', message: { en: 'These days are taken.', fi: 'Varattu.' } } } });
            await m.loan.load();
            const said = { code: 'INVALID_RECORD', field: 'due', message: 'These days are taken.' };
            await expect(m.loan.save({ id: 'l1', state: 'out' })).rejects.toMatchObject(said);
            await expect(m.loan.remove('l1')).rejects.toMatchObject(said);
            await expect(m.loan.run(refused)).rejects.toMatchObject(said);
        });
        it('keeps the server\'s own error when the app has no words for its code', async () => {
            const m = await model(kinds, { load, save: async () => refused(), refusals: { OTHER_CODE: 'x' } });
            await m.loan.load();
            await expect(m.loan.save({ id: 'l1', state: 'out' })).rejects.toMatchObject({ code: 'EXTENSION_REFUSED' });
        });
        it('takes a function of the error and a bare sentence', async () => {
            const m = await model(kinds, { load, save: async () => refused(), refusals: { DAYS_TAKEN: (e: Error) => 'Taken on ' + /\d{4}-\d\d-\d\d/.exec(e.message)![0] } });
            await m.loan.load();
            await expect(m.loan.save({ id: 'l1', state: 'out' })).rejects.toThrow('Taken on 2026-12-27');
        });
    });

    it('keep what the server says beside the fields, for the app to read', async () => {
        const m = await model({ loan: { ...loan, store: 'app' } }, { load: async () => ({ loan: [{ id: 'l1', thing: 'Tent', can: { answer: true } }] }), save: async () => undefined });
        await m.loan.load();
        expect(m.loan.get('l1').can).toEqual({ answer: true });
        expect(m.loan.items({ where: (l: any) => l.can.answer })).toHaveLength(1);
    });

    it('are read again after a save that answers nothing and after a step, and the rest of the answer is at hand', async () => {
        let rows = [{ id: 'l1', thing: 'Tent' }];
        const m = await model({ loan: { ...loan, store: 'app' } }, { load: async () => ({ loan: rows, me: { helper: true } }), save: async (_k: string, rec: any) => { rows = [{ ...rec, holder: 'set by the server' }]; } });
        expect(m.loaded).toBeNull();
        let seen: unknown;
        m.loan.on(() => { if (m.loan.state === 'ready') seen ??= m.loaded.me; });
        await m.loan.load();
        expect(seen).toEqual({ helper: true });
        expect((await m.loan.save({ id: 'l1', state: 'out' })).holder).toBe('set by the server');
        await m.loan.run(() => { rows = []; });
        expect(m.loan.items()).toEqual([]);
    });
});
