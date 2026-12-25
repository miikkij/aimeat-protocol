/**
 * @file test/unit/sdk-data-model-origin-devices.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who wrote a record and who checked it, when two devices or a device and an agent write the
 *   same records of AIMEAT.data.model(): a check stands only for the values the person saw, an acceptance
 *   makes nothing out of a proposal that is gone, and its Undo gives back only what it changed.
 * @structure device(store): the library as one device loads it, over a shared fake memory or workspace
 * @usage pnpm exec vitest run --project unit test/unit/sdk-data-model-origin-devices.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. Ten of these failed on the library before the fix.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

let items: Record<string, any>;
let team: Record<string, any>;
let versions: Record<string, number>;
const NODE = 'https://node.test';
(globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};
const fields = { what: { type: 'text', label: 'What' }, price: { type: 'number', label: 'Price' }, note: { type: 'text', label: 'Note' } };

async function device(store: string): Promise<any> {
    vi.resetModules();
    const g = globalThis as any;
    const kinds = { cost: { label: 'Cost', store, why: 'x', title: 'what', writers: ['person', 'ai', 'agent'], fields } };
    const session = {
        owner: 'alice', ghii: 'alice@node-1', jwt: 'j',
        fetch: async (_path: string, o: { method?: string; body?: string } = {}) => {
            if (o.method === 'PATCH') { items = merge(items, JSON.parse(o.body!).patch.items); return { ok: true, data: { key: 'house.cost', version: 2 } }; }
            return { ok: true, data: { key: 'house.cost', value: { items: structuredClone(items) }, version: 1 } };
        },
    };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'house', what: 'x', usedFor: 'y', kinds }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: NODE, href: NODE + '/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en' },
            organism: {
                recall: async () => ({ orgId: 'o', wsId: 'w' }),
                read: async () => ({ spaces: [{ namespace: 'cost', items: Object.entries(team).map(([id, v]) => ({ id, latest: { ...structuredClone(v), _version: versions[id] ?? 1 } })) }] }),
                deleteRecords: async (_o: string, _w: string, _n: string, ids: string[]) => { for (const id of ids) delete team[id]; return { deleted: ids.map((id) => ({ id })) }; },
                publishRecords: async (_o: string, _w: string, _n: string, recs: any[], expected?: Record<string, number>) => ({ results: recs.map((r) => {
                    const at = r.id in team ? versions[r.id] ?? 1 : 0;
                    if (typeof expected?.[r.id] === 'number' && expected[r.id] !== at) return { instance: r.id, ok: false, code: 'VERSION_CONFLICT', violations: [{ message: 'expected another version' }] };
                    team[r.id] = structuredClone(r.value); versions[r.id] = at + 1;
                    return { instance: r.id, ok: true };
                }) }),
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: NODE }, addEventListener() {}, dispatchEvent() {}, location: g.location,
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    const m = g.window.AIMEAT.data.model();
    await m.cost.load();
    return m.cost;
}

const mine = { by: 'person', who: 'alice@node-1', at: '2026-12-20T10:00:00.000Z' };
beforeEach(() => { items = {}; team = {}; versions = {}; });

describe('an acceptance of what another tab took away', () => {
    it('mine: a proposal rejected in another tab is not made into an empty record', async () => {
        const one = await device('mine');
        const [p] = await one.propose({ what: 'Fuel', price: 40 });
        const two = await device('mine');
        await two.remove(p.id);
        expect(items).toEqual({});
        await one.accept(p).catch(() => {});
        expect(items).toEqual({});
    });
    it('mine: a change of a record deleted in another tab does not make half a record', async () => {
        items = { c1: { what: 'Bread', price: 3, origin: mine } };
        const one = await device('mine');
        const [p] = await one.propose({ id: 'c1', price: 4 });
        const two = await device('mine');
        await two.remove('c1');
        await one.accept(p).catch(() => {});
        expect(items.c1).toBeUndefined();
    });
    it('team: the same is refused', async () => {
        const one = await device('team');
        const [p] = await one.propose({ what: 'Fuel', price: 40 });
        const two = await device('team');
        await two.remove(p.id);
        await expect(one.accept(p)).rejects.toMatchObject({ code: 'RECORD_GONE' });
        expect(team).toEqual({});
    });
});

describe('a check stands for what was checked', () => {
    it('ends when the same AI changes a checked record', async () => {
        const c = await device('mine');
        const ai = await c.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
        await c.checked(ai);
        const after = await c.save({ id: ai.id, price: 400 }, { by: 'ai' });
        expect(after.price).toBe(400);
        expect(after.origin.checked).toBeUndefined();
    });
    it('ends when an agent changes a checked record', async () => {
        const c = await device('mine');
        const ai = await c.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
        await c.checked(ai);
        const after = await c.save({ id: ai.id, price: 400 }, { by: 'agent', who: 'claude#alice@node-1' });
        expect(after.origin.checked).toBeUndefined();
    });
});

describe('checked() on a record an agent changed meanwhile', () => {
    for (const store of ['team', 'mine']) {
        it(store + ': is refused, and the agent stays the one who changed it', async () => {
            const one = await device(store);
            const ai = await one.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
            const two = await device(store);
            await two.save({ id: ai.id, price: 400 }, { by: 'agent', who: 'claude#alice@node-1' });
            await expect(one.checked(ai)).rejects.toMatchObject({ code: 'RECORD_CHANGED' });
            expect(one.get(ai.id).price).toBe(400);
            const now = (store === 'team' ? team : items)[ai.id];
            expect(now.price).toBe(400);
            expect(now.origin.changed).toMatchObject({ by: 'agent' });
        });
    }
});

describe('Undo of an acceptance', () => {
    for (const store of ['team', 'mine']) {
        it(store + ': keeps a field another tab stored in between', async () => {
            const start = { c1: { what: 'Bread', price: 3, origin: mine } };
            if (store === 'team') team = structuredClone(start); else items = structuredClone(start);
            const one = await device(store);
            const [p] = await one.propose({ id: 'c1', price: 4 });
            await one.accept(p);
            const two = await device(store);
            await two.save({ id: 'c1', note: 'From the other tab' });
            await one.load(); // what a live event does
            await one.unaccept(p);
            const now = (store === 'team' ? team : items).c1;
            expect(now.price).toBe(3);
            expect(now.note).toBe('From the other tab');
        });
    }
    it('gives a record without an origin back as it was', async () => {
        items = { c2: { what: 'Tent', price: 90 } };
        const one = await device('mine');
        const before = one.get('c2');
        const [p] = await one.propose({ id: 'c2', price: 80 });
        await one.accept(p);
        await one.unaccept(p);
        expect(one.get('c2')).toEqual(before);
    });
});

describe('a person writes', () => {
    it('a held copy saved twice still says a person changed it', async () => {
        const c = await device('mine');
        const ai = await c.save({ what: 'Fuel', price: 40 }, { by: 'ai' });
        await c.save({ ...ai, price: 41 });
        const after = await c.save({ ...ai, price: 42 });
        expect(after.price).toBe(42);
        expect(after.origin.changed).toMatchObject({ by: 'person' });
    });
    it('a proposed change that the person corrected is not the AI\'s value', async () => {
        items = { c1: { what: 'Bread', price: 3, origin: mine } };
        const c = await device('mine');
        const [p] = await c.propose({ id: 'c1', price: 4 }, { source: 'receipt.jpg' });
        const after = await c.accept(p, { price: 5 });
        expect(after.price).toBe(5);
        expect(after.origin.changed).toMatchObject({ by: 'person' });
    });
});
