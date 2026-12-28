/**
 * @file test/unit/sdk-data-model-stores.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records of an app's data model as two devices and a deletion meet them: a save of one
 *   field of a team record keeps a field another device stored, a record made private stays private, and
 *   a picture that no record shows any more is deleted.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Call = { path: string; method: string; body: any };
let asked: string[][] = [];
let calls: Call[];
/** The team's records, as the node keeps them: each with its version, and a publish that names another is refused. */
let team: Record<string, any>;
let teamVersions: Record<string, number>;
let visibility: string;
/** Whether the person's own record is there yet. */
let made: boolean;
let items: Record<string, any>;
let removedFiles: string[];
/** What the node answers a deletion of a record that is not the person's, when a test sets it. */
let nothing: ((ids: string[]) => any) | null = null;

const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};

async function device(kinds: unknown): Promise<any> {
    vi.resetModules();
    const g = globalThis as any;
    const session = {
        owner: 'bob', ghii: 'bob@node-1', jwt: 'j',
        fetch: async (path: string, o: { method?: string; body?: string } = {}) => {
            const call = { path, method: o.method || 'GET', body: o.body ? JSON.parse(o.body) : undefined };
            calls.push(call);
            if (path.startsWith('/v1/memory/discover')) return { ok: true, data: { items: [] } };
            if (path.startsWith('/v1/memory?')) {
                const wanted = new URLSearchParams(path.split('?')[1]).get('visibility');
                return { ok: true, data: { items: made && (!wanted || wanted === visibility) ? [{ key: 'lent.loan', owner_gaii: 'bob@node-1', value: { items: structuredClone(items) }, visibility }] : [] } };
            }
            if (call.method === 'PATCH') {
                if (call.body.if_version === 0 && made) return { ok: false, status: 409, error: { code: 'VERSION_CONFLICT', message: 'changed' } };
                if (call.body.visibility) visibility = call.body.visibility;
                items = merge(items, call.body.patch.items);
                made = true;
                return { ok: true, data: { key: 'lent.loan', version: 2 } };
            }
            if (!made) return { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
            return { ok: true, data: { key: 'lent.loan', value: { items: structuredClone(items) }, version: 1 } };
        },
    };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'lent', what: 'x', usedFor: 'y', kinds }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en' },
            organism: {
                recall: async () => ({ orgId: 'o', wsId: 'w' }),
                read: async (_o: string, _w: string, o: { spaces: string[] }) => { asked.push(o.spaces); return ({ spaces: [{ namespace: 'loan', items: Object.entries(team).map(([id, v]) => ({ id, latest: { ...structuredClone(v), _version: teamVersions[id] ?? 1, _updatedAt: 'x' } })) }] }); },
                deleteRecords: async (_o: string, _w: string, _n: string, ids: string[]) => { if (nothing) return nothing(ids); for (const id of ids) delete team[id]; return { deleted: ids.map((id) => ({ id })) }; },
                publishRecords: async (_o: string, _w: string, _n: string, recs: any[], expected?: Record<string, number>) => { calls.push({ path: 'publishRecords', method: 'POST', body: { recs, expected } }); return { results: recs.map((r) => {
                    const at = r.id in team ? teamVersions[r.id] ?? 1 : 0;
                    if (typeof expected?.[r.id] === 'number' && expected[r.id] !== at) return { instance: r.id, ok: false, code: 'VERSION_CONFLICT', violations: [{ schema_rule: 'expected_version', message: 'expected another version' }] };
                    team[r.id] = structuredClone(r.value); teamVersions[r.id] = at + 1;
                    return { instance: r.id, ok: true, version: 7 };
                }) }; },
            },
            storage: {
                upload: async (_f: any, o: any) => ({ key: o.key, owner_gaii: 'bob@node-1' }),
                delete: async (key: string) => { removedFiles.push(key); return { deleted: true }; },
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, addEventListener() {}, dispatchEvent() {}, location: g.location,
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    return g.window.AIMEAT.data.model();
}
const fields = { thing: { type: 'text', label: 'Thing' }, state: { type: 'text', label: 'State' }, note: { type: 'text', label: 'Note' }, photo: { type: 'picture', label: 'Photo' } };
const kind = (store: string) => ({ loan: { label: 'Loan', store, why: 'x', title: 'thing', fields } });

beforeEach(() => { nothing = null; calls = []; team = {}; teamVersions = {}; items = {}; visibility = 'public'; made = false; removedFiles = []; });
afterEach(() => { vi.useRealTimers(); });

describe('records of the data model', () => {
    it('team: kinds that load together ask one read, of their own spaces alone', async () => {
        const all = Object.fromEntries(['loan', 'visit', 'note'].map((n) => [n, { ...kind('team').loan, ...(n === 'visit' ? { space: 'lent.visits' } : {}) }]));
        const m = await device(all);
        asked = [];
        await Promise.all([m.loan.load(), m.visit.load()]);
        await m.note.load();
        expect(asked).toEqual([['loan', 'lent.visits'], ['note']]);
    });

    it('team: only the one who added a record deletes it, and one that is gone already is no failure', async () => {
        team = { a: { thing: 'Drill' } };
        const m = await device({ loan: { label: 'Loan', store: 'team', why: 'x', fields: { thing: { type: 'text', label: 'Thing' } } } });
        await m.loan.load();
        nothing = (ids) => ({ deleted: [], failed: ids.map((id) => ({ id, reason: 'nothing to delete (or not owned by you)' })) });
        await expect(m.loan.remove('a')).rejects.toMatchObject({ code: 'NOT_YOURS', message: expect.not.stringContaining('nothing to delete') });
        expect(m.loan.items()).toHaveLength(1);
        team = {};
        await m.loan.remove('a');
        expect(m.loan.items()).toHaveLength(0);
    });
    it('team: a save of one field keeps the field another device stored', async () => {
        team = { a: { thing: 'Drill', state: 'out', note: '' } };
        const one = await device(kind('team'));
        await one.loan.load();
        const two = await device(kind('team'));
        await two.loan.load();
        await one.loan.save({ id: 'a', state: 'back' });
        await two.loan.save({ id: 'a', note: 'Bit is missing' });
        expect(team.a).toEqual({ id: 'a', thing: 'Drill', state: 'back', note: 'Bit is missing' });
        expect(two.loan.get('a')).toMatchObject({ state: 'back', note: 'Bit is missing' });
        // The next save of the same device needs no new read.
        const reads = calls.length;
        await two.loan.save({ id: 'a', note: '' });
        await one.loan.save({ id: 'a', thing: 'Big drill' });
        expect(team.a).toEqual({ id: 'a', thing: 'Big drill', state: 'back', note: '' });
        expect(calls.slice(reads).map((c) => Object.values(c.body.expected)[0])).toEqual([3, 2, 4]);
    });

    it('team: a form that gives back every field changes only the one the person touched', async () => {
        team = { a: { thing: 'Drill', state: 'out', note: '' } };
        const one = await device(kind('team'));
        await one.loan.load();
        const form = one.loan.get('a');
        team.a.state = 'back'; teamVersions.a = 5;
        await one.loan.save({ ...form, note: 'Bit is missing' });
        expect(team.a).toMatchObject({ state: 'back', note: 'Bit is missing' });
    });

    it('team: a rule sees the newest, and a record deleted elsewhere is not made again', async () => {
        team = { a: { thing: 'Drill' } };
        const one = await device(kind('team'));
        one.loan.rule((l: any, by: any) => (by.others.some((o: any) => o.thing === l.thing) ? { field: 'thing', message: 'Taken' } : null));
        await one.loan.load();
        team.b = { thing: 'Tent' };
        await expect(one.loan.save({ thing: 'Tent' })).rejects.toMatchObject({ field: 'thing', message: 'Taken' });
        delete team.a;
        await expect(one.loan.save({ id: 'a', note: 'x' })).rejects.toMatchObject({ code: 'RECORD_GONE' });
        expect(Object.keys(team)).toEqual(['b']);
    });

    it('public: a record the person made private stays private at the next save', async () => {
        items = { a: { thing: 'Drill' } };
        made = true;
        visibility = 'private';
        const m = await device(kind('public'));
        await m.loan.load();
        await m.loan.save({ thing: 'Tent' });
        expect(visibility).toBe('private');
        // They still see and change what is theirs.
        await m.loan.load();
        expect(m.loan.items().map((l: any) => l.thing).sort()).toEqual(['Drill', 'Tent']);
        expect(m.loan.owns(m.loan.get('a'))).toBe(true);
    });

    it('public: the first record is made public', async () => {
        visibility = 'none';
        const m = await device(kind('public'));
        await m.loan.save({ thing: 'Tent' });
        expect(visibility).toBe('public');
    });

    describe('pictures', () => {
        const MIN = 60_000;
        const start = async (store = 'mine') => {
            vi.useFakeTimers();
            const m = await device(kind(store));
            await m.loan.load();
            const photo = await m.loan.upload({ name: 'a.png' } as any);
            return { m, photo, rec: await m.loan.save({ thing: 'Drill', photo }) };
        };
        it('go with the deleted record, after its Undo has passed', async () => {
            const { m, photo, rec } = await start();
            await m.loan.removeUnused(rec);
            await vi.advanceTimersByTimeAsync(MIN);
            expect(removedFiles).toEqual([]);
            await vi.advanceTimersByTimeAsync(5 * MIN);
            expect(removedFiles).toEqual([photo.split('/')[1]]);
        });
        it('stay when the deletion was undone', async () => {
            const { m, rec } = await start();
            await m.loan.remove(rec);
            await m.loan.save(rec);
            await vi.advanceTimersByTimeAsync(25 * 60 * MIN);
            expect(removedFiles).toEqual([]);
        });
        it('go when another took their place, and when the form was never sent', async () => {
            const { m, photo, rec } = await start();
            const next = await m.loan.upload({ name: 'b.png' } as any);
            await m.loan.save({ id: rec.id, photo: next });
            await vi.advanceTimersByTimeAsync(6 * MIN);
            expect(removedFiles).toEqual([photo.split('/')[1]]);
            const unsent = await m.loan.upload({ name: 'c.png' } as any);
            await vi.advanceTimersByTimeAsync(25 * 60 * MIN);
            expect(removedFiles).toEqual([photo, unsent].map((v) => v.split('/')[1]));
        });
        it('of another member and from elsewhere are never touched', async () => {
            const { m } = await start('team');
            for (const photo of ['alice@node-1/lent-loan-x.png', 'holiday.png', 'https://node.test/lent-loan-y.png']) await m.loan.remove(await m.loan.save({ thing: 'Tent', photo }));
            await vi.advanceTimersByTimeAsync(25 * 60 * MIN);
            expect(removedFiles).toEqual([]);
        });
    });
});

const PARTS = { name: { type: 'text', label: 'Name', languages: ['en', 'fi'] }, cash: { type: 'object', label: 'Cash', fields: { amount: { type: 'number', label: 'Amount' }, note: { type: 'text', label: 'Note' } } } };
const whole = () => ({ name: { en: 'House', fi: 'Talo' }, cash: { amount: 1, note: 'a' }, moves: { mon: { at: 10 }, tue: { at: 11 } } });

for (const store of ['mine', 'team']) describe('two devices change different parts of one field (' + store + ')', () => {
    const now = () => (store === 'team' ? team.a : items.a);
    const elsewhere = (change: any) => { if (store === 'team') { team.a = merge(team.a, change); teamVersions.a = 5; } else items.a = merge(items.a, change); };
    const open = async () => {
        team = { a: whole() }; items = { a: whole() }; made = true;
        const m = await device({ loan: { label: 'Loan', store, why: 'x', title: 'name', fields: PARTS } });
        await m.loan.load();
        return m.loan;
    };

    it('a save of the record as it was read keeps the other language, value and key', async () => {
        const loan = await open();
        const rec = loan.get('a');
        elsewhere({ name: { fi: 'Koti' }, cash: { note: 'b' }, moves: { tue: { at: 15 }, wed: { at: 9 } } });
        await loan.save({ ...rec, name: { ...rec.name, en: 'Home' }, cash: { ...rec.cash, amount: 2 }, moves: { ...rec.moves, mon: { at: 12 } } });
        expect(now()).toMatchObject({ name: { en: 'Home', fi: 'Koti' }, cash: { amount: 2, note: 'b' }, moves: { mon: { at: 12 }, tue: { at: 15 }, wed: { at: 9 } } });
    });

    it('a part that was taken away goes, and the others stay', async () => {
        const loan = await open();
        const rec = loan.get('a');
        elsewhere({ moves: { wed: { at: 9 } } });
        await loan.save({ id: 'a', name: { ...rec.name, fi: null }, cash: { ...rec.cash, note: null }, moves: { tue: rec.moves.tue } });
        expect(now().name).toEqual({ en: 'House' });
        expect(now().cash).toEqual({ amount: 1 });
        expect(now().moves).not.toHaveProperty('mon');
        if (store === 'team') expect(now().moves).toHaveProperty('wed');
    });

    it('the editable grid saves the cell and leaves the rest', async () => {
        const loan = await open();
        // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
        const { recordRows, keeper } = await import('../../src/static/sdk-libs/atelier/model-sheet-store.js');
        const quiet = () => {};
        const keep = keeper(recordRows({ from: loan }), { show: quiet, refused: (_r: any, e: any) => { throw e; }, stays: quiet, state: quiet, stored: quiet });
        const row = keep.start()[0];
        elsewhere({ name: { fi: 'Koti' }, cash: { note: 'b' } });
        keep.change([{ ...row, name: { ...row.name, en: 'Home' }, cash: { ...row.cash, amount: 2 } }]);
        await keep.done();
        expect(now()).toMatchObject({ name: { en: 'Home', fi: 'Koti' }, cash: { amount: 2, note: 'b' } });
    });
});
