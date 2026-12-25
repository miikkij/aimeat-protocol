/**
 * @file test/unit/sdk-data-model-origin.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who wrote a record of AIMEAT.data.model(), what an AI proposes before a person accepts it,
 *   the chosen record that several components share, and what a lost connection or a lost right does to
 *   the records shown (sdk-libs/data/model-origin.js, model-trouble.js, model-view.js).
 * @version-history
 *   v1.0.1 — 2026-12-25 — The Finnish date is the person's region's, not the test machine's.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const ME = 'alice@node-1';
const cost = {
    label: 'Cost', store: 'app', why: 'x', title: 'what', writers: ['person', 'ai'],
    fields: {
        what: { type: 'text', label: { en: 'What', fi: 'Mikä' }, required: true },
        price: { type: 'money', label: 'Price', currency: 'EUR', required: true },
        day: { type: 'date', label: 'Day' },
        kind: { type: 'choice', label: 'Kind', options: { food: { label: 'Food' }, trip: 'Travel' } },
        shop: { type: 'ref', to: 'shop', label: 'Shop' },
        paid: { type: 'yesno', label: 'Paid' },
    },
};
const shop = { label: 'Shop', store: 'app', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } };
let kept: Record<string, any[]>;
let m: any;
let fail: any;
let on: Record<string, Array<() => void>>;
let lang: string;

beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 12), toFake: ['Date'] });
    vi.resetModules();
    fail = null; on = {}; lang = 'en';
    kept = { cost: [{ id: 'c1', what: 'Bread', price: 3, origin: { by: 'person', who: ME, at: '2026-12-20T10:00:00.000Z' } }, { id: 'c2', what: 'Tent', price: 90 }], shop: [{ id: 's1', name: 'Corner shop' }] };
    const block = { app: 'house', what: 'x', usedFor: 'y', kinds: { cost, shop } };
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(block) } : null), addEventListener() {}, documentElement: { get lang() { return lang; }, getAttribute: () => lang } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', get search() { return '?lang=' + lang; }, hash: '' };
    g.window = {
        AIMEAT: { auth: { getSession: () => ({ ghii: ME }), getLang: () => lang } }, __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, location: g.location, dispatchEvent() {},
        addEventListener: (n: string, fn: () => void) => { (on[n] ||= []).push(fn); },
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    m = g.window.AIMEAT.data.model({
        load: async () => { if (fail) throw fail; return structuredClone(kept); },
        save: async (k: string, r: any) => { if (fail) throw fail; kept[k] = kept[k].filter((x) => x.id !== r.id).concat(structuredClone(r)); return r; },
        remove: async (k: string, r: any) => { kept[k] = kept[k].filter((x) => x.id !== r.id); },
    });
    await Promise.all([m.cost.load(), m.shop.load()]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const ids = (list: any[]) => list.map((r) => r.id);

describe('who wrote a record', () => {
    it('is the signed-in person unless the save says another, and the first author stays', async () => {
        const own = await m.cost.save({ what: 'Milk', price: 2 });
        expect(own.origin).toMatchObject({ by: 'person', who: ME });
        expect((await m.cost.save({ id: own.id, price: 3 })).origin.changed).toBeUndefined();
        const ai = await m.cost.save({ what: 'Fuel', price: 40 }, { by: 'ai', source: 'receipt.jpg' });
        const after = await m.cost.save({ id: ai.id, price: 41 });
        expect(after.origin).toMatchObject({ by: 'ai', source: 'receipt.jpg', changed: { by: 'person', who: ME } });
        expect(m.cost.origin(after).text).toMatch(/^Written by: AI · Source: receipt.jpg · Changed by: you \S*2026$/);
    });
    it('is not made up for a record from before, and a held copy does not bring an earlier origin back', async () => {
        const after = await m.cost.save({ id: 'c2', price: 80 }, { by: 'ai' });
        expect(after.origin).toEqual({ by: 'ai', at: expect.any(String) });
        const ai = await m.cost.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
        await m.cost.save({ ...ai, price: 41 });
        expect((await m.cost.save({ ...ai, price: 42 })).origin.changed).toMatchObject({ by: 'person', who: ME });
        await m.cost.remove(ai.id);
        expect((await m.cost.save(ai)).origin).toEqual(ai.origin);
    });
    it('is stored only for a kind that declares its writers', async () => {
        expect(await m.shop.save({ name: 'Market' })).not.toHaveProperty('origin');
    });
    it('says who checked what an AI wrote', async () => {
        const ai = await m.cost.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
        lang = 'fi';
        // A date follows the person's region, never the language, so the person has one here; without it
        // the date would follow the machine that runs the test.
        (globalThis as any).window.AIMEAT.auth.displayPrefs = () => ({ region: 'fi-FI', timezone: 'Europe/Helsinki' });
        expect(m.cost.origin(await m.cost.checked(ai)).text).toBe('Tekijä: tekoäly · Tarkistanut: sinä 25.12.2026');
        expect((await m.cost.checked(ai, false)).origin.checked).toBeUndefined();
    });
});

describe('what an AI proposes', () => {
    it('is in no list and no sum until a person accepts it', async () => {
        const [p] = await m.cost.propose({ what: 'Fuel', price: 40 }, { source: 'receipt.jpg' });
        expect([m.cost.items().length, m.cost.amount({ sum: 'price' }), m.cost.proposals.items().length, m.cost.proposals.amount({ sum: 'price' })]).toEqual([2, 93, 1, 40]);
        const rec = await m.cost.accept(p);
        expect([m.cost.items().length, m.cost.amount({ sum: 'price' }), m.cost.proposals.items().length]).toEqual([3, 133, 0]);
        expect(rec.origin).toMatchObject({ by: 'ai', source: 'receipt.jpg', checked: { who: ME } });
        expect(rec.origin.proposed).toBeUndefined();
        await m.cost.unaccept(p);
        expect([m.cost.items().length, m.cost.proposals.items().length]).toEqual([2, 1]);
    });
    it('takes names, labels and written numbers, and leaves out what the field cannot hold', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const [p] = await m.cost.propose([{ id: '1', what: 'Bus', price: '12,50 €', kind: 'Travel', shop: 'corner SHOP', day: 'soon', paid: 'yes', colour: 'red' }]);
        expect(p).toMatchObject({ what: 'Bus', price: 12.5, kind: 'trip', shop: 's1', paid: true });
        expect(p.id).not.toBe('1');
        expect(p).not.toHaveProperty('day');
        expect(warn).toHaveBeenCalledTimes(2);
    });
    it('may be incomplete, and is checked with what the person fills in when it is accepted', async () => {
        const [p] = await m.cost.propose({ what: 'Fuel' });
        await expect(m.cost.accept(p)).rejects.toMatchObject({ code: 'INVALID_RECORD', field: 'price' });
        expect((await m.cost.accept(p, { price: 40 })).origin.changed).toMatchObject({ by: 'person', who: ME });
        await m.cost.unaccept(p);
        expect(m.cost.proposals.items()[0]).not.toHaveProperty('price');
    });
    it('of a record that is there is a change of it, and Undo gives both back', async () => {
        const before = m.cost.get('c1');
        const [p] = await m.cost.propose({ id: 'c1', what: 'Bread', price: 4, kind: 'food' });
        expect(m.cost.get('c1').price).toBe(3);
        expect(p).toMatchObject({ what: 'Bread', price: 4 });
        expect(m.cost.changesOf(p)).toMatchObject([{ field: 'price', label: 'Price', before: expect.stringMatching(/3[.,]00/), after: expect.stringMatching(/4[.,]00/) }, { field: 'kind', before: '', after: 'Food' }]);
        expect((await m.cost.accept(p)).origin).toMatchObject({ by: 'person', changed: { by: 'ai' }, checked: { who: ME } });
        expect([m.cost.get('c1').price, m.cost.proposals.items().length]).toEqual([4, 0]);
        await m.cost.unaccept(p);
        expect(m.cost.get('c1')).toEqual(before);
        expect(m.cost.changesOf(m.cost.proposals.items()[0])).toHaveLength(2);
    });
    it('accepted from a form with nothing changed is not a change by the person', async () => {
        const [p] = await m.cost.propose({ what: 'Fuel', price: 40, kind: 'trip' });
        const rec = await m.cost.accept(p, { what: 'Fuel', price: 40, kind: 'trip' });
        expect([rec.origin.changed, rec.origin.checked.who]).toEqual([undefined, ME]);
    });
    it('is not seen by the rule of the app before it is accepted', async () => {
        m.cost.rule((c: any, by: any) => (by.others.some((o: any) => o.what === c.what) ? { field: 'what', message: 'Twice' } : null));
        const [p] = await m.cost.propose({ what: 'Tent', price: 1 });
        await m.cost.save({ id: 'c2', price: 95 });
        await expect(m.cost.accept(p)).rejects.toThrow('Twice');
    });
    it('is refused for a kind no AI writes, and when the server code drops the origin', async () => {
        await expect(m.shop.propose({ name: 'Market' })).rejects.toThrow(/"writers"/);
        await expect(m.cost.propose({ what: 'x' }, { by: 'agent' })).rejects.toThrow(/an agent/);
        m = (globalThis as any).window.AIMEAT.data.model({ save: async (k: string, r: any) => { const c = { ...r }; delete c.origin; kept[k].push(c); } });
        await expect(m.cost.propose({ what: 'Fuel', price: 1 })).rejects.toThrow(/did not keep "origin"/);
    });
});

describe('the chosen record', () => {
    it('is shared by all that share the view, and a filter does not take it away', () => {
        const seen = m.cost.view();
        const heard = vi.fn();
        seen.on(heard);
        const inner = seen.view();
        inner.select(m.cost.get('c1'));
        expect(heard).toHaveBeenCalledTimes(1);
        expect([seen.selected.id, inner.selected.id]).toEqual(['c1', 'c1']);
        inner.narrow('p', { price: { min: 10 } });
        expect([ids(inner.items()), inner.selected.id]).toEqual([['c2'], 'c1']);
        seen.select(null);
        expect(inner.selected).toBeNull();
        expect(m.cost.select).toBeUndefined();
    });
    it('is none when the record is deleted', async () => {
        const seen = m.cost.view().select('c2');
        await m.cost.remove('c2');
        expect(seen.selected).toBeNull();
    });
});

describe('a read that fails after the records were shown', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    it('keeps them and says that the connection is gone, and all is told when it is back', async () => {
        const heard = vi.fn();
        m.cost.on(heard);
        fail = new TypeError('Failed to fetch');
        await m.cost.load();
        expect(m.cost.trouble).toMatchObject({ kind: 'offline', since: Date.now() });
        expect([m.cost.state, m.cost.items().length, heard.mock.calls.length]).toEqual(['ready', 2, 1]);
        await m.cost.load();
        expect(heard).toHaveBeenCalledTimes(1);
        await expect(m.cost.save({ id: 'c1', price: 9 })).rejects.toMatchObject({ code: 'OFFLINE', message: 'No connection. The change was not saved. Try again.' });
        fail = null;
        on.online.forEach((fn) => fn());
        await m.cost.reading;
        expect([m.cost.trouble, heard.mock.calls.length]).toEqual([null, 2]);
    });
    it('hears from the browser that the connection went', () => {
        on.offline.forEach((fn) => fn());
        expect(m.cost.trouble.kind).toBe('offline');
    });
    it('does not keep records the person may no longer read', async () => {
        fail = Object.assign(new Error('no'), { code: 'NOT_A_MEMBER' });
        await m.cost.load();
        expect([m.cost.state, m.cost.trouble.kind, m.cost.items()]).toEqual(['failed', 'denied', []]);
    });
});
