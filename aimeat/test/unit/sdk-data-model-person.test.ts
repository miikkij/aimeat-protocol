/**
 * @file test/unit/sdk-data-model-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose records the data model shows (sdk-libs/data/): a stranger's record never takes the
 *   place of another person's, what one person's session read never reaches the next person on the same
 *   page, and a stored picture is deleted only by a look at the workspace it was stored in.
 *
 *   FIRST FAIL: with the library before security review portion 56, bob sees mallory's text under alice's
 *   id, bob's list holds alice's late answer, and the picture of a record in workspace A is deleted
 *   while workspace B is open.
 * @version-history
 *   v1.1.0 — 2026-12-26 — A save or a deletion that is answered after the next person signed in.
 *   v1.0.1 — 2026-12-26 — The page's language is given: a machine in another language answered its own words.
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 56).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Entry = { value: any; visibility: string; version: number };
/** The node's memory: person → key → entry. */
let node: Record<string, Record<string, Entry>>;
let session: any;
let heard: Record<string, (() => void)[]>;
let windowHeard: Record<string, ((ev: any) => void)[]>;
/** A read whose path a hold matches waits until it is released. */
let holds: { match: (who: string, path: string) => boolean; wait: Promise<void> }[];
let patches: { who: string; body: any }[];
let organism: any;
let removedFiles: string[];

const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};

const person = (name: string) => {
    const who = name + '@node-1';
    return {
        owner: name, ghii: who, jwt: 'j',
        fetch: async (path: string, o: { method?: string; body?: string } = {}) => {
            const url = new URL(path, 'https://node.test');
            const mine = (node[who] ??= {});
            let answer: any;
            if (url.pathname === '/v1/memory/discover') {
                answer = { ok: true, data: { items: Object.entries(node).filter(([w]) => w !== who).flatMap(([w, keys]) => Object.entries(keys).filter(([, e]) => e.visibility === 'public').map(([key, e]) => ({ key, owner_gaii: w, visibility: 'public', version: e.version }))) } };
            } else if (url.pathname === '/v1/memory') {
                const wanted = url.searchParams.get('visibility');
                answer = { ok: true, data: { items: Object.entries(mine).filter(([, e]) => !wanted || e.visibility === wanted).map(([key, e]) => ({ key, owner_gaii: who, visibility: e.visibility, value: structuredClone(e.value), version: e.version })) } };
            } else {
                const key = decodeURIComponent(url.pathname.slice('/v1/memory/'.length));
                const entry = mine[key];
                if (o.method === 'PATCH') {
                    const body = JSON.parse(o.body!);
                    patches.push({ who, body });
                    if (body.if_version !== undefined && body.if_version !== (entry?.version ?? 0)) answer = { ok: false, status: 409, error: { code: 'VERSION_CONFLICT', message: 'changed' } };
                    else {
                        // A record made with no visibility is private, as on the node.
                        mine[key] = { value: merge(entry?.value, body.patch), visibility: body.visibility ?? entry?.visibility ?? 'private', version: (entry?.version ?? 0) + 1 };
                        answer = { ok: true, data: { key, version: mine[key]!.version } };
                    }
                } else answer = entry ? { ok: true, data: { key, value: structuredClone(entry.value), version: entry.version } } : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
            }
            // The answer is the one of the moment the question was asked, and it comes when it comes.
            for (const h of holds) if (h.match(who, path)) await h.wait;
            return answer;
        },
    };
};
/** Another person signs in on the open page, or nobody. */
const signIn = (name: string | null) => {
    session = name ? person(name) : null;
    for (const fn of heard[name ? 'login' : 'logout'] ?? []) fn();
};
/** Hold the matching answers; the returned function lets them come. */
const hold = (match: (who: string, path: string) => boolean) => {
    let release = () => {};
    const h = { match, wait: new Promise<void>((r) => { release = r; }) };
    holds.push(h);
    return () => { holds = holds.filter((x) => x !== h); release(); };
};
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };

async function model(kinds: unknown, opts?: any): Promise<any> {
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'market', what: 'x', usedFor: 'y', kinds }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: {
            auth: { getSession: () => session, getLang: () => 'en', on: (e: string, fn: () => void) => (heard[e] ??= []).push(fn), off() {} },
            organism,
            storage: {
                upload: async (_f: any, o: any) => ({ key: o.key, owner_gaii: session.ghii }),
                delete: async (key: string) => { removedFiles.push(key); return { deleted: true }; },
            },
        },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: 'en' }, dispatchEvent() {}, location: g.location,
        addEventListener: (e: string, fn: (ev: any) => void) => { (windowHeard[e] ??= []).push(fn); },
    };
    // discover() reads each value over the public route.
    g.fetch = vi.fn(async (url: string) => {
        const [who, key] = new URL(url).pathname.slice('/v1/memory/'.length).split('/').map(decodeURIComponent);
        const e = node[who!]?.[key!];
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { key, value: e ? structuredClone(e.value) : null } }) };
    });
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    return g.window.AIMEAT.data.model(opts);
}
const fields = { thing: { type: 'text', label: 'Thing' }, price: { type: 'number', label: 'Price' }, photo: { type: 'picture', label: 'Photo' } };
const offer = (store: string) => ({ offer: { label: 'Offer', store, why: 'x', title: 'thing', fields } });
const pub = (items: Record<string, any>): Record<string, Entry> => ({ 'market.offer': { value: { items }, visibility: 'public', version: 1 } });
const byThing = (m: any) => Object.fromEntries(m.offer.items().map((r: any) => [r.thing, r.id]));

beforeEach(() => {
    vi.resetModules();
    node = {}; heard = {}; windowHeard = {}; holds = []; patches = []; removedFiles = []; organism = {};
    session = person('bob');
});
afterEach(() => { vi.useRealTimers(); });

describe('a public kind: a record stays its maker\'s', () => {
    const alices = { a1: { thing: 'Bike', price: 100 } };

    it('a reader sees both when a stranger uses the id of another person\'s record', async () => {
        for (const order of [['alice', 'mallory'], ['mallory', 'alice']]) {
            vi.resetModules();
            const both: Record<string, any> = { alice: pub(alices), mallory: pub({ a1: { thing: 'Bike', price: 1 } }) };
            node = Object.fromEntries(order.map((n) => [n + '@node-1', both[n]]));
            const m = await model(offer('public'));
            await m.offer.load();
            expect(m.offer.items().map((r: any) => r.price).sort()).toEqual([1, 100]);
            // Nobody can say who used the id first, so it answers neither: no link opens the stranger's text.
            expect(m.offer.get('a1')).toBeNull();
            expect(m.offer.get('alice@node-1@@a1').price).toBe(100);
        }
    });

    it('the maker sees and edits their own, and the stranger\'s beside it with no edit', async () => {
        node = { 'mallory@node-1': pub({ a1: { thing: 'Fake', price: 1 } }), 'alice@node-1': pub(alices) };
        session = person('alice');
        const m = await model(offer('public'));
        await m.offer.load();
        expect(m.offer.get('a1')).toMatchObject({ thing: 'Bike', price: 100 });
        expect(m.offer.owns(m.offer.get('a1'))).toBe(true);
        const fake = m.offer.get(byThing(m).Fake);
        expect(m.offer.owns(fake)).toBe(false);
        await m.offer.save({ id: 'a1', price: 90 });
        await m.offer.load();
        expect(m.offer.get('a1').price).toBe(90);
        await expect(m.offer.save({ id: fake.id, price: 5 })).rejects.toMatchObject({ code: 'NOT_YOURS', message: 'Only the person who added this can change it.' });
        expect(patches).toHaveLength(1);
    });

    it('many people\'s records keep their own ids, and the same record from two people is one', async () => {
        node = { 'alice@node-1': pub(alices), 'carol@node-1': pub({ c1: { thing: 'Tent' }, 'item-9': { thing: 'Lamp' } }), 'dave@node-1': pub({ 'item-9': { thing: 'Lamp' } }) };
        const m = await model(offer('public'));
        await m.offer.load();
        expect(byThing(m)).toEqual({ Bike: 'a1', Tent: 'c1', Lamp: 'item-9' });
        const mine = await m.offer.save({ thing: 'Drill', price: 3 });
        await m.offer.load();
        expect(m.offer.owns(m.offer.get(mine.id))).toBe(true);
        expect(m.offer.items()).toHaveLength(4);
    });

    it('a rule sees the others\' records, and a save under it keeps a stranger\'s out of the maker\'s place', async () => {
        node = { 'alice@node-1': pub(alices), 'mallory@node-1': pub({ a1: { thing: 'Fake' } }) };
        session = person('alice');
        const m = await model(offer('public'));
        m.offer.rule((r: any, by: any) => (by.others.some((o: any) => o.thing === r.thing) ? { field: 'thing', message: 'Taken' } : null));
        await m.offer.load();
        await expect(m.offer.save({ thing: 'Fake' })).rejects.toMatchObject({ message: 'Taken' });
        await m.offer.save({ id: 'a1', price: 80 });
        expect(m.offer.get('a1')).toMatchObject({ thing: 'Bike', price: 80 });
        expect(m.offer.items()).toHaveLength(2);
        await expect(m.offer.save({ id: byThing(m).Fake, price: 5 })).rejects.toMatchObject({ code: 'NOT_YOURS' });
    });

    it('link() names records of other people on the screen and writes only the person\'s own', async () => {
        node = {
            'alice@node-1': { 'market.offer': { value: { items: { a1: { name: 'Bike' } } }, visibility: 'public', version: 1 } },
            'bob@node-1': { 'market.offer': { value: { items: { b1: { name: 'Tent' } } }, visibility: 'public', version: 1 } },
        };
        const m = await model({
            thing: { label: 'Thing', store: 'mine', why: 'x', title: 'name', fields: { name: { type: 'text', label: 'Name' } } },
            offer: { label: 'Offer', store: 'public', why: 'x', title: 'item', fields: { item: { type: 'ref', to: 'thing', was: 'name', label: 'Item' } } },
        });
        await m.offer.link('item');
        expect(Object.keys(node['bob@node-1']!['market.offer']!.value.items)).toEqual(['b1']);
        expect(node['alice@node-1']!['market.offer']!.value.items).toEqual({ a1: { name: 'Bike' } });
    });
});

describe('another person signs in on the open page', () => {
    const mine = (items: Record<string, any>): Record<string, Entry> => ({ 'market.offer': { value: { items }, visibility: 'owner', version: 1 } });

    it('the previous person\'s late answer is not shown, also when the next person\'s own read fails', async () => {
        node = { 'alice@node-1': mine({ a1: { thing: 'Private' } }), 'bob@node-1': mine({ b1: { thing: 'Tent' } }) };
        session = person('alice');
        const m = await model(offer('mine'));
        const release = hold((who) => who === 'alice@node-1');
        const seen: string[][] = [];
        m.offer.on(() => { if (session?.owner === 'bob') seen.push(m.offer.items().map((r: any) => r.thing)); });
        await settle();
        signIn('bob');
        release();
        await m.offer.load();
        expect(m.offer.items().map((r: any) => r.thing)).toEqual(['Tent']);
        expect(seen.flat()).not.toContain('Private');

        const again = hold((who) => who === 'alice@node-1');
        signIn('alice');
        await settle();
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        session = { ...person('bob'), fetch: async () => ({ ok: false, status: 503, error: { code: 'DOWN', message: 'down' } }) };
        for (const fn of heard.login!) fn();
        again();
        await m.offer.load();
        quiet.mockRestore();
        expect([m.offer.state, m.offer.items()]).toEqual(['failed', []]);
    });

    it('the next person\'s kinds do not join a load() the previous person started', async () => {
        const kinds = { offer: { ...offer('app').offer }, note: { label: 'Note', store: 'app', why: 'x', fields: { text: { type: 'text', label: 'Text' } } } };
        let release: (() => void) | null = null;
        let held = false;
        const load = vi.fn(async () => {
            const who = session.owner;
            const answer = { me: who, offer: [{ id: 'o', thing: who }], note: [{ id: 'n', text: who }] };
            if (held) await new Promise<void>((r) => { release = r; });
            return answer;
        });
        session = person('alice');
        const m = await model(kinds, { load });
        await m.offer.load();
        expect(m.loaded.me).toBe('alice');
        held = true;
        const late = m.note.load();
        await settle();
        held = false;
        signIn('bob');
        // Bob's own answer is on its way, and what alice's session learned is gone at once.
        expect(m.loaded).toBeNull();
        await m.offer.load();
        release!();
        await late;
        await settle();
        expect([m.offer.get('o').thing, m.note.get('n').text, m.loaded.me]).toEqual(['bob', 'bob', 'bob']);
    });

    it('two kinds that load together still share one load()', async () => {
        const kinds = { offer: offer('app').offer, note: { label: 'Note', store: 'app', why: 'x', fields: { text: { type: 'text', label: 'Text' } } } };
        const load = vi.fn(async () => ({ offer: [], note: [] }));
        const m = await model(kinds, { load });
        await Promise.all([m.offer.load(), m.note.load()]);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('the next person\'s first public record is public, whatever the previous one had', async () => {
        node = {};
        session = person('alice');
        const m = await model(offer('public'));
        await m.offer.save({ thing: 'Bike' });
        signIn('bob');
        await settle();
        await m.offer.save({ thing: 'Tent' });
        expect(node['bob@node-1']!['market.offer']!.visibility).toBe('public');
        // What a person changed the visibility to stays at the next save.
        node['bob@node-1']!['market.offer']!.visibility = 'private';
        await m.offer.save({ thing: 'Axe' });
        expect(node['bob@node-1']!['market.offer']!.visibility).toBe('private');
    });

    it('the workspace the previous person used is not the next person\'s, also when it was still being looked up', async () => {
        const team: Record<string, any[]> = { 'o/alices': [{ id: 't1', latest: { thing: 'Alice team', _version: 1 } }], 'o/bobs': [{ id: 't2', latest: { thing: 'Bob team', _version: 1 } }] };
        let release = () => {};
        const wait = new Promise<void>((r) => { release = r; });
        organism = {
            recall: async () => { const ws = session.owner + 's'; if (ws === 'alices') await wait; return { orgId: 'o', wsId: ws }; },
            read: async (o: string, w: string) => ({ spaces: [{ namespace: 'offer', items: team[o + '/' + w] }] }),
        };
        session = person('alice');
        const m = await model(offer('team'));
        const first = m.offer.load();
        await settle();
        signIn('bob');
        release();
        await first;
        await m.offer.load();
        expect(m.offer.items().map((r: any) => r.thing)).toEqual(['Bob team']);
        expect(m.offer.store.files()).toEqual({ visibility: 'workspace', workspaceRef: 'o/bobs' });
    });

    it('what the previous person chose and accepted is not the next one\'s, and the same person keeps it', async () => {
        node = { 'alice@node-1': pub({ a1: { thing: 'Bike' } }) };
        session = person('alice');
        const kinds = { offer: { ...offer('public').offer, writers: ['person', 'ai'] } };
        const m = await model(kinds);
        await m.offer.load();
        const view = m.offer.view();
        view.select('a1');
        const [waiting] = await m.offer.propose([{ thing: 'Tent' }]);
        await m.offer.accept(waiting);
        signIn('alice');
        await settle();
        await m.offer.load();
        expect(view.selected.id).toBe('a1');
        signIn('bob');
        await settle();
        await m.offer.load();
        // The record is public, so bob reads it; that alice had it open is not his to see.
        expect(m.offer.get('a1').thing).toBe('Bike');
        expect(view.selected).toBeNull();
        const before = patches.length;
        await expect(m.offer.unaccept(waiting)).rejects.toMatchObject({ code: 'RECORD_GONE' });
        expect(patches.length).toBe(before);
    });

    it('a record that is chosen before anybody signs in stays chosen, as a link to one record needs', async () => {
        node = { 'bob@node-1': pub({ b1: { thing: 'Tent' } }) };
        session = null;
        const m = await model(offer('public'));
        const view = m.offer.view();
        await m.offer.load();
        view.select('b1');
        signIn('bob');
        await settle();
        await m.offer.load();
        expect(view.selected.thing).toBe('Tent');
    });
});

describe('get() and the seed the app\'s maker ships', () => {
    const read = async (session_: any) => {
        node = { 'bob@node-1': { seed: { value: { from: 'the maker' }, visibility: 'public', version: 1 } } };
        await model(offer('mine'));
        (globalThis as any).document.querySelector = (q: string) => (q === 'meta[name="aimeat-creator"]' ? { getAttribute: () => 'bob@node-1' } : null);
        session = session_;
        return (globalThis as any).window.AIMEAT.data.get('seed');
    };
    const none = async () => ({ ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } });

    it('is read by a visitor of another node who has the maker\'s name', async () => {
        expect(await read({ owner: 'bob', ghii: 'bob@node-2', jwt: 'j', fetch: none })).toEqual({ from: 'the maker' });
    });
    it('is read by anybody else of this node, and not asked again by the maker', async () => {
        expect(await read({ owner: 'carol', ghii: 'carol@node-1', jwt: 'j', fetch: none })).toEqual({ from: 'the maker' });
        vi.resetModules();
        expect(await read({ owner: 'bob', ghii: 'bob@node-1', jwt: 'j', fetch: none })).toBeNull();
        expect((globalThis as any).fetch).not.toHaveBeenCalled();
    });
});

describe('a write that is answered after the next person signed in', () => {
    const own = (items: Record<string, any>): Record<string, Entry> => ({ 'market.offer': { value: { items }, visibility: 'owner', version: 1 } });
    const things = (m: any) => m.offer.items().map((r: any) => r.thing).sort();
    const start = async (opts?: { rule?: boolean }) => {
        node = { 'bob@node-1': own({ b1: { thing: 'Pay of the director' } }), 'carol@node-1': own({ c1: { thing: 'Tent' } }) };
        const m = await model(offer('mine'));
        if (opts?.rule) m.offer.rule(() => null);
        await m.offer.load();
        return m;
    };
    const writes: [string, (m: any) => Promise<any>][] = [
        ['a new record', (m) => m.offer.save({ thing: 'Secret plan' })],
        ['a changed record', (m) => m.offer.save({ id: 'b1', thing: 'Pay of everybody' })],
        ['a deletion', (m) => m.offer.remove('b1')],
    ];

    it.each([false, true].flatMap((rule) => writes.map(([what, run]) => [what, rule, run] as const)))('%s (a rule: %s) shows the next person their own records alone', async (_what, rule, run) => {
        const m = await start({ rule });
        const release = hold((who, path) => who === 'bob@node-1' && path.includes('market.offer'));
        const writing = run(m).catch(() => null);
        await settle();
        signIn('carol');
        await settle();
        expect(things(m)).toEqual(['Tent']);
        release();
        await writing;
        await settle();
        expect(things(m)).toEqual(['Tent']);
        expect(patches.filter((p) => p.who === 'carol@node-1')).toEqual([]);
        expect(node['carol@node-1']!['market.offer']!.value.items).toEqual({ c1: { thing: 'Tent' } });
    });

    it('a team record saved on a version that had changed is not saved again as the next person', async () => {
        const team: Record<string, any> = { t1: { thing: 'plan', price: 1 } };
        let version = 1;
        const saved: { who: string; value: any }[] = [];
        let release = () => {};
        let wait: Promise<void> | null = null;
        organism = {
            recall: async () => ({ orgId: 'o', wsId: 'A' }),
            read: async () => ({ spaces: [{ namespace: 'offer', items: Object.entries(team).map(([id, v]) => ({ id, latest: { ...v, _version: version } })) }] }),
            publishRecords: async (_o: string, _w: string, _k: string, recs: any[], expected: any) => {
                const stale = expected[recs[0].id] !== version;
                if (!stale) saved.push({ who: session.ghii, value: recs[0].value });
                if (wait) await wait;
                return { results: [stale ? { id: recs[0].id, ok: false, code: 'VERSION_CONFLICT' } : { id: recs[0].id, ok: true }] };
            },
        };
        const m = await model(offer('team'));
        await m.offer.load();
        version = 2;
        wait = new Promise<void>((r) => { release = r; });
        const how = m.offer.save({ id: 't1', thing: 'new plan' }).then(() => 'saved', (e: any) => e.code);
        await settle();
        signIn('carol');
        await settle();
        release();
        expect(await how).toBe('RECORD_CHANGED');
        expect(saved).toEqual([]);
        expect(things(m)).toEqual(['plan']);
    });
});

describe('a stored picture and the workspace it was stored in', () => {
    const MIN = 60_000;
    let team: Record<string, Record<string, any>>;
    let at: { orgId: string; wsId: string };
    const change = (wsId: string) => {
        at = { orgId: 'o', wsId };
        for (const fn of windowHeard['aimeat-workspace-change'] ?? []) fn({ detail: { app: 'market', ...at } });
    };
    beforeEach(() => {
        vi.useFakeTimers();
        team = { A: {}, B: {} };
        at = { orgId: 'o', wsId: 'A' };
        organism = {
            recall: async () => at,
            read: async (_o: string, w: string) => ({ spaces: [{ namespace: 'offer', items: Object.entries(team[w]!).map(([id, v]) => ({ id, latest: { ...v, _version: 1 } })) }] }),
            publishRecords: async (_o: string, w: string, _k: string, recs: any[]) => { for (const r of recs) team[w]![r.id] = structuredClone(r.value); return { results: recs.map((r) => ({ instance: r.id, ok: true })) }; },
            deleteRecords: async (_o: string, w: string, _k: string, ids: string[]) => { for (const id of ids) delete team[w]![id]; return { deleted: ids.map((id) => ({ id })) }; },
        };
    });

    it('is kept while another workspace is open, and a record of the first one still shows it', async () => {
        const m = await model(offer('team'));
        await m.offer.load();
        const photo = await m.offer.upload({ name: 'a.png' } as any);
        await m.offer.save({ thing: 'Bike', photo });
        change('B');
        await vi.advanceTimersByTimeAsync(26 * 60 * MIN);
        expect(removedFiles).toEqual([]);
        change('A');
        await vi.advanceTimersByTimeAsync(26 * 60 * MIN);
        expect(removedFiles).toEqual([]);
        expect(m.offer.items()[0].photo).toBe(photo);
    });

    it.each([['mine', null], ['public', null], ['mine', 'A']])('of a kind stored as %s goes with its record, whatever workspace (%s) the team kind beside it has', async (store, ws) => {
        at = (ws ? { orgId: 'o', wsId: ws } : null) as any;
        const task = { label: 'Task', store: 'team', why: 'x', title: 'thing', fields: { thing: { type: 'text', label: 'Thing' } } };
        const m = await model({ ...offer(store), task });
        await Promise.all([m.offer.load(), m.task.load()]);
        const photo = await m.offer.upload({ name: 'a.png' } as any);
        await m.offer.remove(await m.offer.save({ thing: 'Bike', photo }));
        if (ws) change('B');
        await vi.advanceTimersByTimeAsync(10 * MIN);
        expect(removedFiles).toEqual([photo.split('/')[1]]);
    });

    it('and a save is refused when another workspace is opened under it, so no field of one goes into the other', async () => {
        team = { A: { t1: { id: 't1', thing: 'plan', price: 1 } }, B: { t1: { id: 't1', thing: 'plan', price: 2 } } };
        const m = await model(offer('team'));
        m.offer.rule(() => null);
        await m.offer.load();
        const read = organism.read;
        let release = () => {};
        const wait = new Promise<void>((r) => { release = r; });
        organism.read = async (o: string, w: string) => { const answer = await read(o, w); await wait; return answer; };
        const how = m.offer.save({ id: 't1', thing: 'new plan' }).then(() => 'saved', (e: any) => e.code);
        await settle();
        change('B');
        await settle();
        release();
        expect(await how).toBe('RECORD_CHANGED');
        expect(team).toEqual({ A: { t1: { id: 't1', thing: 'plan', price: 1 } }, B: { t1: { id: 't1', thing: 'plan', price: 2 } } });
    });

    it('goes when its own workspace is open again and no record there shows it', async () => {
        const m = await model(offer('team'));
        await m.offer.load();
        const photo = await m.offer.upload({ name: 'a.png' } as any);
        const rec = await m.offer.save({ thing: 'Bike', photo });
        await m.offer.remove(rec);
        change('B');
        await vi.advanceTimersByTimeAsync(10 * MIN);
        expect(removedFiles).toEqual([]);
        change('A');
        await vi.advanceTimersByTimeAsync(10 * MIN);
        expect(removedFiles).toEqual([photo.split('/')[1]]);
    });
});
