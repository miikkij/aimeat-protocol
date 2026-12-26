/**
 * @file test/unit/sdk-data-model-places.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A kind of the data model that lives in another workspace than the app's main one
 *   (sdk-libs/data/model-places.js), a kind kept as one memory record per thing (model-keys.js), and who wrote a
 *   team record and may remove or add one: a place is found by the kind its manifest names, a place that is
 *   missing or closed never sends a record to another workspace, and a save over a record that changed is refused.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Space = { name: string; kind?: string; access?: string; fails?: string; records: Record<string, any> };
type Entry = { value: any; version: number; owner: string; tags?: string[]; visibility?: string };
let spaces: Record<string, Space>;
let published: { ws: string; id: string; value: any }[];
let removed: string[];
let main: { orgId: string; wsId: string } | null;
let picked: Record<string, any>;
let refusesWrite: string[];
/** The person's memory, by key. */
let memory: Record<string, Entry>;
let listFails: boolean;
let sent: { key: string; body: any }[];
let person: string;
let heard: (() => void)[];
/** A list of the memory answers what it held when it was asked, once this is over. */
let slow: Promise<void> | null;
/** Another person signs in on the open page. */
const signIn = (name: string) => { person = name; for (const fn of heard) fn(); };

const denied = () => Object.assign(new Error('no'), { code: 'ACCESS_DENIED', status: 403 });
const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};
const organism = {
    recall: async (app: string) => (app === 'home' ? main : picked[app] ?? null),
    workspaces: async () => Object.entries(spaces).map(([id, s]) => ({ id, name: s.name, access: s.access ?? 'write' })),
    read: async (_o: string, ws: string, o: { spaces: string[] }) => {
        const s = spaces[ws]!;
        if (s.fails) throw s.fails === 'denied' ? denied() : new Error('offline');
        return { manifest: { name: s.name, kind: s.kind }, spaces: o.spaces.map((namespace) => ({ namespace, items: Object.entries(s.records).filter(([, r]) => r.of === namespace).map(([id, r]) => ({ id, latest: { ...structuredClone(r.value), _version: r.version ?? 1, _updatedAt: 'x', _writtenBy: r.by ?? 'bob@node-1' } })) })) };
    },
    publishRecords: async (_o: string, ws: string, namespace: string, recs: any[]) => ({ results: recs.map((r) => {
        published.push({ ws, id: r.id, value: structuredClone(r.value) });
        spaces[ws]!.records[r.id] = { of: namespace, value: structuredClone(r.value), version: 2 };
        return { instance: r.id, ok: true, version: 2 };
    }) }),
    deleteRecords: async (_o: string, ws: string, _n: string, ids: string[]) => { for (const id of ids) { removed.push(ws + '/' + id); delete spaces[ws]!.records[id]; } return { deleted: ids.map((id) => ({ id })) }; },
    mayWrite: async (_o: string, ws: string) => refusesWrite.indexOf(ws) < 0,
};

async function model(kinds: unknown, places?: unknown): Promise<any> {
    vi.resetModules();
    const g = globalThis as any;
    const session = {
        get owner() { return person; }, get ghii() { return person + '@node-1'; }, jwt: 'j',
        fetch: async (path: string, o: { method?: string; body?: string } = {}) => {
            const url = new URL(path, 'https://node.test');
            if (url.pathname === '/v1/memory') {
                if (listFails) return { ok: false, status: 500, error: { code: 'INTERNAL', message: 'down' } };
                const prefix = url.searchParams.get('prefix') ?? '';
                const answer = { ok: true, data: { items: Object.entries(memory).filter(([k]) => k.startsWith(prefix)).map(([key, e]) => ({ key: key.split('|')[0], owner_gaii: e.owner, value: structuredClone(e.value), version: e.version, updated_at: '2027-01-01' })) } };
                if (slow) await slow;
                return answer;
            }
            const key = decodeURIComponent(url.pathname.slice('/v1/memory/'.length));
            const old = memory[key];
            if (o.method === 'DELETE') {
                // One call deletes one copy: the person's own first, then an agent's.
                const copy = Object.keys(memory).sort().find((k) => k.split('|')[0] === key);
                if (!copy) return { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
                delete memory[copy];
                return { ok: true, data: { deleted: true } };
            }
            if (o.method === 'PATCH') {
                const body = JSON.parse(o.body!);
                sent.push({ key, body });
                if (body.if_version !== undefined && body.if_version !== (old?.version ?? 0)) return { ok: false, status: 409, error: { code: 'VERSION_CONFLICT', message: 'changed' } };
                memory[key] = { value: merge(old?.value, body.patch), version: (old?.version ?? 0) + 1, owner: person + '@node-1', tags: body.tags, visibility: body.visibility };
                return { ok: true, data: { key, version: memory[key]!.version } };
            }
            return old ? { ok: true, data: { key, value: structuredClone(old.value), version: old.version } } : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
        },
    };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'home', what: 'x', usedFor: 'y', ...(places ? { places } : {}), kinds }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = { AIMEAT: { auth: { getSession: () => session, getLang: () => 'en', on: (e: string, fn: () => void) => { if (e === 'login') heard.push(fn); }, off() {} }, organism, storage: {} }, __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: 'en' }, addEventListener() {}, dispatchEvent() {}, location: g.location };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    return g.window.AIMEAT.data.model();
}
const kind = (more: any) => ({ label: 'Thing', store: 'team', why: 'x', title: 'thing', fields: { thing: { type: 'text', label: 'Thing' }, sum: { type: 'number', label: 'Sum' } }, ...more });
const PLACES = { adults: { label: 'The adults', kind: 'family-adults' }, circle: { label: 'A circle', kind: 'family-circle', many: true }, money: { label: 'Books', choose: true } };
const KINDS = { chore: kind({}), payslip: kind({ place: 'adults' }), ride: kind({ place: 'circle' }), bill: kind({ place: 'money' }) };
const refused = (p: Promise<any>) => p.then(() => null, (e: any) => e);

beforeEach(() => {
    published = []; removed = []; sent = []; picked = {}; memory = {}; refusesWrite = []; listFails = false; person = 'bob'; heard = []; slow = null;
    main = { orgId: 'o', wsId: 'home' };
    spaces = {
        home: { name: 'Home', kind: 'family-home', records: { c1: { of: 'chore', value: { thing: 'Dishes' } } } },
        adults: { name: 'Grown-ups', kind: 'family-adults', records: { p1: { of: 'payslip', value: { thing: 'May' } } } },
        ann: { name: 'Ann', kind: 'family-circle', records: { r1: { of: 'ride', value: { thing: 'Swim' } } } },
        ben: { name: 'Ben', kind: 'family-circle', records: { r1: { of: 'ride', value: { thing: 'Judo' } }, r2: { of: 'ride', value: { thing: 'Piano' } } } },
    };
});

describe('a kind that lives in another workspace', () => {
    it('is read from and written to the workspace whose manifest names the kind', async () => {
        const m = await model(KINDS, PLACES);
        await Promise.all([m.chore.load(), m.payslip.load()]);
        expect([m.chore.items()[0].thing, m.payslip.items()[0].thing]).toEqual(['Dishes', 'May']);
        expect(m.places.adults).toMatchObject({ state: 'ready', label: 'The adults', list: [{ orgId: 'o', wsId: 'adults', name: 'Grown-ups' }] });
        await m.payslip.save({ thing: 'June' });
        await m.chore.save({ thing: 'Bins' });
        expect(published.map((p) => p.ws)).toEqual(['adults', 'home']);
    });

    it('a missing place is said and a save goes nowhere, not to the main workspace', async () => {
        delete spaces.adults;
        const m = await model(KINDS, PLACES);
        await m.payslip.load().catch(() => null);
        expect(m.places.adults.state).toBe('missing');
        expect(m.payslip.state).toBe('unset');
        expect(m.payslip.items()).toEqual([]);
        expect(await refused(m.payslip.save({ thing: 'June' }))).toMatchObject({ code: 'PLACE_NOT_READY' });
        expect(published).toEqual([]);
    });

    it('a workspace of another kind with the place\'s name is not taken for it', async () => {
        delete spaces.adults;
        spaces.other = { name: 'The adults', kind: 'book-club', records: {} };
        const m = await model(KINDS, { ...PLACES, adults: { ...PLACES.adults, name: 'The adults' } });
        await m.payslip.load().catch(() => null);
        expect(m.places.adults.state).toBe('missing');
        // A workspace made before its manifest named a kind is found by the name.
        spaces.old = { name: 'The adults', records: {} };
        const again = await model(KINDS, { ...PLACES, adults: { ...PLACES.adults, name: 'The adults' } });
        await again.payslip.load();
        expect(again.places.adults.list[0].wsId).toBe('old');
    });

    it('a workspace this person may not open is said to be closed, and a lost connection is an error', async () => {
        spaces.adults!.access = 'none';
        const m = await model(KINDS, PLACES);
        await m.payslip.load().catch(() => null);
        expect(m.places.adults.state).toBe('closed');
        spaces.adults = { ...spaces.adults!, access: 'write', fails: 'offline' };
        const next = await model(KINDS, PLACES);
        await next.payslip.load().catch(() => null);
        expect(next.places.adults.state).toBe('failed');
    });

    it('one the person chooses waits for the choice', async () => {
        const m = await model(KINDS, PLACES);
        await m.bill.load().catch(() => null);
        expect(m.places.money.state).toBe('unset');
        expect(m.workspace('money')).toMatchObject({ app: 'home.money', name: 'Books', objectTypes: [{ name: 'bill' }] });
        expect(m.workspace().objectTypes.map((t: any) => t.name)).toEqual(['chore']);
        picked['home.money'] = { orgId: 'o', wsId: 'adults', name: 'Grown-ups' };
        const next = await model(KINDS, PLACES);
        await next.bill.load();
        expect(next.places.money.state).toBe('ready');
    });
});

describe('a kind that lives in several workspaces', () => {
    it('is read together, each record with its own, also when two use one id', async () => {
        const m = await model(KINDS, PLACES);
        await m.ride.load();
        expect(m.ride.items().map((r: any) => r.workspace + ':' + r.thing).sort()).toEqual(['ann:Swim', 'ben:Judo', 'ben:Piano']);
        expect(new Set(m.ride.items().map((r: any) => r.id)).size).toBe(3);
        expect(m.ride.items({ where: { workspace: 'ben' } })).toHaveLength(2);
    });

    it('a change and a removal go to the record\'s own, and a new one must say which', async () => {
        const m = await model(KINDS, PLACES);
        await m.ride.load();
        const judo = m.ride.items().find((r: any) => r.thing === 'Judo');
        await m.ride.save({ id: judo.id, sum: 5 });
        expect(published[0]).toMatchObject({ ws: 'ben', id: 'r1', value: { thing: 'Judo', sum: 5 } });
        expect(published[0]!.value).not.toHaveProperty('workspace');
        expect(await refused(m.ride.save({ thing: 'Chess' }))).toMatchObject({ code: 'INVALID_RECORD', field: 'workspace' });
        const made = await m.ride.save({ thing: 'Chess', workspace: 'ann' });
        expect(published[1]).toMatchObject({ ws: 'ann', value: { thing: 'Chess' } });
        expect(m.ride.get(made.id).workspace).toBe('ann');
        expect(await refused(m.ride.save({ id: made.id, workspace: 'ben' }))).toMatchObject({ field: 'workspace' });
        await m.ride.remove(judo.id);
        expect(removed).toEqual(['ben/r1']);
    });
});

describe('another person on the same page', () => {
    it('saves on what they read themselves, in every workspace of the place', async () => {
        const m = await model(KINDS, PLACES);
        await m.ride.load();
        const judo = m.ride.items().find((r: any) => r.thing === 'Judo').id;
        // Alice is in Ann's circle alone.
        delete spaces.ben;
        signIn('alice');
        expect(m.ride.items()).toEqual([]);
        await m.ride.save({ thing: 'Chess' });
        expect(published).toEqual([expect.objectContaining({ ws: 'ann' })]);
        expect(m.ride.items().map((r: any) => r.thing).sort()).toEqual(['Chess', 'Swim']);
        expect(judo === 'r1' || m.ride.get(judo) === null).toBe(true);
    });

    it('gets no record that the first one was saving under a key', async () => {
        memory['budget.plans.a'] = { value: { thing: 'Cafe', sum: 1 }, version: 3, owner: 'bob@node-1' };
        const m = await model({ plan: { ...kind({}), store: 'mine', key: 'budget.plans.<id>' } });
        // The read that the save needs is under way when Alice signs in, whose own memory is empty.
        let release = () => {};
        slow = new Promise<void>((r) => { release = r; });
        const saving = refused(m.plan.save({ id: 'a', sum: 2 }));
        for (let i = 0; i < 20; i++) await Promise.resolve();
        memory = {};
        person = 'alice';
        release();
        expect(await saving).toMatchObject({ code: 'RECORD_CHANGED' });
        expect(sent).toEqual([]);
        expect(memory).toEqual({});
    });
});

describe('who wrote a team record, and who may save one', () => {
    it('says the account, and that a member removes only their own', async () => {
        spaces.home!.records.c2 = { of: 'chore', value: { thing: 'Lawn' }, by: 'alice@node-1' };
        const m = await model(KINDS, PLACES);
        await m.chore.load();
        const [mine, hers] = ['c1', 'c2'].map((id) => m.chore.get(id));
        expect([m.chore.writer(mine), m.chore.writer(hers)]).toEqual(['bob@node-1', 'alice@node-1']);
        expect([m.chore.mayRemove(mine), m.chore.mayRemove(hers)]).toEqual([true, false]);
        expect(hers).not.toHaveProperty('_writtenBy');
    });

    it('is known before a save, for each workspace', async () => {
        refusesWrite = ['adults', 'ann'];
        const m = await model(KINDS, PLACES);
        expect(m.payslip.canWrite).toBeNull();
        expect(await m.payslip.mayWrite()).toBe(false);
        expect(m.payslip.canWrite).toBe(false);
        expect(await m.chore.mayWrite()).toBe(true);
        expect([await m.ride.mayWrite('ann'), await m.ride.mayWrite('ben')]).toEqual([false, true]);
        expect(published).toEqual([]);
    });
});

describe('a kind kept as one memory record per thing', () => {
    const plan = { plan: { ...kind({}), store: 'mine', key: 'budget.plans.<id>', tags: ['budget'] } };
    const put = (key: string, value: any, more: Partial<Entry> = {}) => { memory[key] = { value, version: 3, owner: 'bob@node-1', ...more }; };

    it('reads every record under the key and nothing beside it', async () => {
        put('budget.plans.a', { thing: 'Cafe' });
        put('budget.plans.a.history', { thing: 'Old' });
        put('budget.summary.a', { thing: 'Sum' });
        const m = await model(plan);
        await m.plan.load();
        expect(m.plan.items()).toEqual([{ id: 'a', thing: 'Cafe' }]);
    });

    it('a save names the version that was read, and a record that changed meanwhile is not overwritten', async () => {
        put('budget.plans.a', { thing: 'Cafe', sum: 1, mine: { x: 1 } });
        const m = await model(plan);
        await m.plan.load();
        await m.plan.save({ id: 'a', sum: 2 });
        expect(sent[0]).toEqual({ key: 'budget.plans.a', body: expect.objectContaining({ patch: { sum: 2 }, if_version: 3 }) });
        memory['budget.plans.a']!.value.thing = 'Bar';
        memory['budget.plans.a']!.version = 9;
        expect(await refused(m.plan.save({ id: 'a', sum: 3 }))).toMatchObject({ code: 'VERSION_CONFLICT' });
        expect(memory['budget.plans.a']!.value).toEqual({ thing: 'Bar', sum: 2, mine: { x: 1 } });
        // The newest is what the page shows after the refusal, so the next save is made on it.
        expect(m.plan.get('a').thing).toBe('Bar');
        await m.plan.save({ id: 'a', sum: 3 });
        expect(memory['budget.plans.a']!.value.sum).toBe(3);
    });

    it('a new record is private, has the tags, and never takes a key that is there', async () => {
        const m = await model(plan);
        await m.plan.load();
        const made = await m.plan.save({ thing: 'Shop' });
        expect(memory['budget.plans.' + made.id]).toMatchObject({ value: { thing: 'Shop' }, tags: ['budget'], visibility: 'owner' });
        put('budget.plans.z', { thing: 'Another device\'s' });
        expect(await refused(m.plan.save({ id: 'z', thing: 'Mine' }))).toMatchObject({ code: 'VERSION_CONFLICT' });
        expect(memory['budget.plans.z']!.value.thing).toBe('Another device\'s');
    });

    it('a failed read is never saved over', async () => {
        put('budget.plans.a', { thing: 'Cafe' });
        listFails = true;
        const m = await model(plan);
        await m.plan.load().catch(() => null);
        expect(await refused(m.plan.save({ id: 'a', thing: 'Empty' }))).toMatchObject({ code: 'READ_FAILED' });
        expect(sent).toEqual([]);
        expect(memory['budget.plans.a']!.value.thing).toBe('Cafe');
    });

    it('a key without <id> is one record', async () => {
        put('budget.books', { thing: 'Books' });
        const m = await model({ books: { ...kind({}), store: 'mine', key: 'budget.books' } });
        await m.books.load();
        expect(m.books.items()).toEqual([{ id: 'only', thing: 'Books' }]);
        await m.books.save({ id: 'only', sum: 1 });
        expect(memory['budget.books']!.value).toEqual({ thing: 'Books', sum: 1 });
    });
});

describe('one id in two workspaces, and one of the two is deleted elsewhere', () => {
    const open = async (rule: boolean) => {
        const m = await model(KINDS, PLACES);
        await m.ride.load();
        if (rule) m.ride.rule(() => null);
        const swim = m.ride.items().find((r: any) => r.thing === 'Swim').id;
        delete spaces.ann!.records.r1;
        return { ride: m.ride, swim };
    };

    for (const rule of [false, true]) it('a change of it is refused and never reaches the other' + (rule ? ' (a kind with a rule)' : ''), async () => {
        const { ride, swim } = await open(rule);
        if (rule) expect(await refused(ride.save({ id: swim, thing: 'Swim at 5' }))).toMatchObject({ code: 'RECORD_GONE' });
        await ride.load();
        expect(await refused(ride.save({ id: swim, thing: 'Swim at 5' }))).toMatchObject({ code: 'RECORD_GONE' });
        expect(published).toEqual([]);
    });

    it('a deletion never takes the other', async () => {
        const { ride, swim } = await open(false);
        await ride.load();
        await refused(ride.remove(swim));
        expect(removed).toEqual([]);
    });

    it('a plain id that was one workspace\'s record never comes to mean another\'s', async () => {
        delete spaces.ben!.records.r1;
        const { ride, swim } = await open(false);
        expect(swim).toBe('r1');
        spaces.ben!.records.r1 = { of: 'ride', value: { thing: 'Judo' } };
        await ride.load();
        expect(ride.get('r1')).toBeNull();
        expect(await refused(ride.save({ id: 'r1', thing: 'Swim at 5', workspace: 'ben' }))).toMatchObject({ code: 'VERSION_CONFLICT' });
        expect(published).toEqual([]);
    });
});

describe('a key of the person\'s own', () => {
    for (const rule of [false, true]) it('with one record that two devices make: the second is refused' + (rule ? ' (a kind with a rule)' : ''), async () => {
        const m = await model({ books: { ...kind({}), store: 'mine', key: 'budget.books' } });
        if (rule) m.books.rule(() => null);
        await m.books.load();
        memory['budget.books'] = { value: { thing: 'From the phone', sum: 7 }, version: 1, owner: 'bob@node-1' };
        expect(await refused(m.books.save({ thing: 'From the laptop', sum: 1 }))).toMatchObject({ code: 'VERSION_CONFLICT' });
        expect(memory['budget.books']!.value).toEqual({ thing: 'From the phone', sum: 7 });
    });

    it('a deletion takes the copies the agents keep too, so the record does not come back', async () => {
        const at = (owner: string) => ({ value: { thing: 'Cafe', sum: 1 }, version: 1, owner });
        memory = { 'budget.plans.a': at('bob@node-1'), 'budget.plans.a|2': at('helper#bob@node-1'), 'budget.plans.a|3': at('writer#bob@node-1'), 'budget.plans.b': at('bob@node-1') };
        const m = await model({ plan: { ...kind({}), store: 'mine', key: 'budget.plans.<id>' } });
        await m.plan.load();
        await m.plan.remove('a');
        await m.plan.load();
        expect(m.plan.items().map((r: any) => r.id)).toEqual(['b']);
        expect(Object.keys(memory)).toEqual(['budget.plans.b']);
    });
});
