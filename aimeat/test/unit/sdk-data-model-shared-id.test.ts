/**
 * @file test/unit/sdk-data-model-shared-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One id that the app gives to everybody in a public kind (a poll: id `poll1`, one answer each).
 *   Each person's save makes or changes their own record, whatever number of people answered before, every
 *   answer has an id of its own with the app's id beside it, and a save that means somebody else's record
 *   is refused (sdk-libs/data/model-stores.js, model-claim.js).
 *
 *   FIRST FAIL: with the library before 2026-12-26 the second person's save is refused with NOT_YOURS and
 *   the third person's is stored, two people with the same answer are one record, and a record's id for the
 *   others changes when a second person answers.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 56, the poll).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Entry = { value: any; visibility: string; version: number };
/** The node's memory: person → key → entry. */
let node: Record<string, Record<string, Entry>>;
let session: any;

const merge = (t: any, p: any): any => {
    const out = { ...(t ?? {}) };
    for (const [k, v] of Object.entries(p)) { if (v === null) delete out[k]; else out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k], v) : v; }
    return out;
};
const full = (name: string) => name + '@node-1';

const person = (name: string) => {
    const who = full(name);
    return {
        owner: name, ghii: who, jwt: 'j',
        fetch: async (path: string, o: { method?: string; body?: string } = {}) => {
            const url = new URL(path, 'https://node.test');
            const mine = (node[who] ??= {});
            if (url.pathname === '/v1/memory/discover') {
                return { ok: true, data: { items: Object.entries(node).filter(([w]) => w !== who).flatMap(([w, keys]) => Object.entries(keys).filter(([, e]) => e.visibility === 'public').map(([key, e]) => ({ key, owner_gaii: w, visibility: 'public', version: e.version }))) } };
            }
            if (url.pathname === '/v1/memory') {
                const wanted = url.searchParams.get('visibility');
                return { ok: true, data: { items: Object.entries(mine).filter(([, e]) => !wanted || e.visibility === wanted).map(([key, e]) => ({ key, owner_gaii: who, visibility: e.visibility, value: structuredClone(e.value), version: e.version })) } };
            }
            const key = decodeURIComponent(url.pathname.slice('/v1/memory/'.length));
            const entry = mine[key];
            if (o.method !== 'PATCH') return entry ? { ok: true, data: { key, value: structuredClone(entry.value), version: entry.version } } : { ok: false, status: 404, error: { code: 'NOT_FOUND', message: 'none' } };
            const body = JSON.parse(o.body!);
            if (body.if_version !== undefined && body.if_version !== (entry?.version ?? 0)) return { ok: false, status: 409, error: { code: 'VERSION_CONFLICT', message: 'changed' } };
            mine[key] = { value: merge(entry?.value, body.patch), visibility: body.visibility ?? entry?.visibility ?? 'private', version: (entry?.version ?? 0) + 1 };
            return { ok: true, data: { key, version: mine[key]!.version } };
        },
    };
};

const vote = { label: 'Vote', store: 'public', why: 'x', title: 'answer', fields: { answer: { type: 'text', label: 'Answer', required: true }, note: { type: 'text', label: 'Note' } } };

/** The app's page as this person opens it, with nothing kept from the page before. */
async function open(name: string, opts: { rule?: boolean; load?: boolean; kinds?: any } = {}): Promise<any> {
    vi.resetModules();
    session = person(name);
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'poll', what: 'x', usedFor: 'y', kinds: opts.kinds ?? { vote } }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: { auth: { getSession: () => session, getLang: () => 'en', on() {}, off() {} } },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test', defaultLocale: 'en' }, dispatchEvent() {}, location: g.location, addEventListener() {},
    };
    g.fetch = vi.fn(async (url: string) => {
        const [who, key] = new URL(url).pathname.slice('/v1/memory/'.length).split('/').map(decodeURIComponent);
        const e = node[who!]?.[key!];
        return { ok: true, status: 200, json: async () => ({ ok: true, data: { key, value: e ? structuredClone(e.value) : null } }) };
    });
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    const m = g.window.AIMEAT.data.model();
    if (opts.rule) m.vote.rule(() => null);
    if (opts.load !== false) await m.vote.load();
    return m;
}
const stored = (name: string) => node[full(name)]?.['poll.vote']?.value.items;
const old = (items: any): Record<string, Entry> => ({ 'poll.vote': { value: { items }, visibility: 'public', version: 1 } });
const answers = (m: any) => m.vote.items().filter((r: any) => r._givenId === 'poll1').map((r: any) => r.answer).sort();
const ids = (m: any) => m.vote.items().map((r: any) => r.id).sort();
const refused = { code: 'NOT_YOURS', message: 'Only the person who added this can change it.' };

beforeEach(() => { node = {}; });

describe.each([false, true])('one id for everybody in a public kind (a rule on the kind: %s)', (rule) => {
    it('one, two and three people save it, and each has an answer of their own', async () => {
        for (const [n, name] of (['alice', 'bob', 'carol'] as const).entries()) {
            const m = await open(name, { rule });
            const saved = await m.vote.save({ id: 'poll1', answer: name + ' says yes' });
            expect(saved).toMatchObject({ id: 'poll1', answer: name + ' says yes', _givenId: 'poll1' });
            expect(m.vote.owns(saved)).toBe(true);
            const wanted = ['alice says yes', 'bob says yes', 'carol says yes'].slice(0, n + 1);
            expect(answers(m)).toEqual(wanted);
            const shown = ids(m);
            await m.vote.load();
            expect(answers(m)).toEqual(wanted);
            expect(ids(m)).toEqual(shown);
        }
        for (const name of ['alice', 'bob', 'carol']) {
            const m = await open(name, { rule });
            expect(answers(m)).toEqual(['alice says yes', 'bob says yes', 'carol says yes']);
            expect(m.vote.get('poll1').answer).toBe(name + ' says yes');
        }
    });

    it('the same answer from three people is three answers', async () => {
        for (const name of ['alice', 'bob', 'carol']) await (await open(name, { rule })).vote.save({ id: 'poll1', answer: 'yes' });
        for (const name of ['alice', 'dave']) expect((await open(name)).vote.tally({ by: 'answer' }).groups[0]).toMatchObject({ key: 'yes', count: 3 });
    });

    it('a later save changes the person\'s own answer and nobody else\'s', async () => {
        for (const name of ['alice', 'bob', 'carol']) await (await open(name, { rule })).vote.save({ id: 'poll1', answer: 'yes', note: name });
        const m = await open('bob', { rule });
        await m.vote.save({ id: 'poll1', answer: 'no' });
        expect(answers(m)).toEqual(['no', 'yes', 'yes']);
        expect(stored('bob')).toEqual({ poll1: { answer: 'no', note: 'bob', id: 'poll1', _givenId: 'poll1' } });
        expect([stored('alice'), stored('carol')].map((s) => s.poll1)).toMatchObject([{ answer: 'yes', note: 'alice' }, { answer: 'yes', note: 'carol' }]);
        expect(answers(await open('alice'))).toEqual(['no', 'yes', 'yes']);
    });

    it('a page that has read nothing yet stores the same as one that has', async () => {
        await (await open('alice')).vote.save({ id: 'poll1', answer: 'yes' });
        const m = await open('bob', { rule, load: false });
        await m.vote.save({ id: 'poll1', answer: 'no' });
        expect(answers(m)).toEqual(['no', 'yes']);
        const again = await open('bob', { rule, load: false });
        await again.vote.save({ id: 'poll1', answer: 'maybe' });
        expect(answers(again)).toEqual(['maybe', 'yes']);
        expect(Object.keys(stored('bob'))).toEqual(['poll1']);
    });

    it('removing one\'s own leaves the others\', and its Undo gives it back', async () => {
        for (const name of ['alice', 'bob', 'carol']) await (await open(name)).vote.save({ id: 'poll1', answer: name });
        const m = await open('bob', { rule });
        const mine = m.vote.get('poll1');
        await m.vote.remove('poll1');
        expect(answers(m)).toEqual(['alice', 'carol']);
        expect(stored('bob')).toEqual({});
        await m.vote.save(mine);
        expect(answers(m)).toEqual(['alice', 'bob', 'carol']);
        await m.vote.remove(mine);
        const again = await open('bob');
        expect(answers(again)).toEqual(['alice', 'carol']);
        // With no answer of one's own the id names nobody's, and a deletion by it touches nothing.
        expect(await again.vote.remove('poll1')).toBeNull();
        expect(answers(again)).toEqual(['alice', 'carol']);
    });

    it('a save of somebody else\'s answer is refused, with one other answer there and with two', async () => {
        await (await open('alice')).vote.save({ id: 'poll1', answer: 'yes' });
        for (const others of [1, 2]) {
            if (others === 2) await (await open('carol')).vote.save({ id: 'poll1', answer: 'no' });
            const m = await open('bob', { rule });
            const hers = m.vote.items().find((r: any) => r.answer === 'yes');
            expect(m.vote.owns(hers)).toBe(false);
            await expect(m.vote.save({ ...hers, answer: 'no' })).rejects.toMatchObject(refused);
            await expect(m.vote.save({ id: hers.id, answer: 'no' })).rejects.toMatchObject(refused);
            await expect(m.vote.checked(hers)).rejects.toMatchObject(refused);
            expect(stored('bob')).toBeUndefined();
        }
    });

    it('an answer from before the change does not stop the next person\'s, and stays', async () => {
        node = { [full('alice')]: old({ poll1: { answer: 'yes' } }) };
        const m = await open('bob', { rule });
        const hers = m.vote.get('poll1');
        expect(hers).toMatchObject({ id: 'poll1', answer: 'yes' });
        // Her record handed back is a change of hers; so is one the save says to be a change.
        await expect(m.vote.save({ ...hers, answer: 'no' })).rejects.toMatchObject(refused);
        await expect(m.vote.save({ id: 'poll1', answer: 'no' }, { change: true })).rejects.toMatchObject(refused);
        await expect(m.vote.checked(hers)).rejects.toMatchObject(refused);
        // A new record is checked whole: nothing of hers fills it.
        await expect(m.vote.save({ id: 'poll1', note: 'x' })).rejects.toMatchObject({ code: 'INVALID_RECORD', field: 'answer' });
        await m.vote.save({ id: 'poll1', answer: 'yes' });
        expect(answers(m)).toEqual(['yes', 'yes']);
        expect(m.vote.get(full('alice') + '@@poll1').answer).toBe('yes');
        expect(stored('alice')).toEqual({ poll1: { answer: 'yes' } });
    });

    it('the id of a record that the library made is that record\'s: a save with it is refused', async () => {
        const made = await (await open('alice')).vote.save({ answer: 'yes' });
        expect(made).not.toHaveProperty('_givenId');
        const m = await open('bob', { rule });
        expect(m.vote.get(made.id).answer).toBe('yes');
        await expect(m.vote.save({ id: made.id, answer: 'no' })).rejects.toMatchObject(refused);
        expect(stored('bob')).toBeUndefined();
    });
});

describe('the ids and links of such records', () => {
    it('an answer has the same id for the others when it is the only one and when it is not', async () => {
        await (await open('alice')).vote.save({ id: 'poll1', answer: 'yes' });
        const alone = ids(await open('dave'));
        await (await open('bob')).vote.save({ id: 'poll1', answer: 'yes' });
        expect(alone).toEqual([full('alice') + '@@poll1']);
        expect(ids(await open('dave'))).toEqual([full('alice') + '@@poll1', full('bob') + '@@poll1']);
    });

    it('a link by the app\'s id opens the only record that has it, and by the whole id each one, also for its maker', async () => {
        await (await open('alice')).vote.save({ id: 'bike', answer: 'yes' });
        expect((await open('dave')).vote.get('bike').answer).toBe('yes');
        const alice = await open('alice');
        expect(alice.vote.get(full('alice') + '@@bike')).toMatchObject({ id: 'bike', answer: 'yes' });
        await alice.vote.save({ id: full('alice') + '@@bike', answer: 'no' });
        expect(stored('alice')).toEqual({ bike: { id: 'bike', answer: 'no', _givenId: 'bike' } });
        await (await open('bob')).vote.save({ id: 'bike', answer: 'maybe' });
        const dave = await open('dave');
        expect(dave.vote.get('bike')).toBeNull();
        expect(dave.vote.get(full('bob') + '@@bike').answer).toBe('maybe');
    });

    it('an id the app takes from a record of another kind works the same', async () => {
        const poll = '019b5c1e-0000-7000-8000-000000000001';
        for (const name of ['alice', 'bob', 'carol']) await (await open(name)).vote.save({ id: poll, answer: 'yes' });
        expect((await open('dave')).vote.items({ where: { _givenId: poll } })).toHaveLength(3);
    });

    it('a deleted record whose id the library made comes back as it was', async () => {
        const m = await open('alice');
        const made = await m.vote.save({ answer: 'yes' });
        const before = structuredClone(stored('alice'));
        await m.vote.remove(made);
        await m.vote.save(made);
        expect(stored('alice')).toEqual(before);
    });

    it('a copy of another person\'s record is a new one with an id of its own', async () => {
        await (await open('alice')).vote.save({ id: 'poll1', answer: 'yes' });
        const m = await open('bob');
        const copy = await m.vote.save({ ...m.vote.items()[0], id: undefined });
        expect(copy.id).not.toContain('poll1');
        expect(copy).not.toHaveProperty('_givenId');
    });

    it('a record that another one points at is found by either of its ids', async () => {
        const kinds = { vote, talk: { label: 'Talk', store: 'public', why: 'x', title: 'text', fields: { text: { type: 'text', label: 'Text' }, on: { type: 'ref', to: 'vote', label: 'On' } } } };
        const alice = await open('alice', { kinds });
        await alice.vote.save({ id: 'bike', answer: 'yes' });
        await alice.talk.save({ text: 'mine', on: 'bike' });
        const bob = await open('bob', { kinds });
        await bob.talk.load();
        await bob.talk.save({ text: 'his', on: bob.vote.items()[0].id });
        for (const name of ['alice', 'bob']) {
            const m = await open(name, { kinds });
            await m.talk.load();
            expect(m.vote.usedBy(m.vote.items()[0]).map((r: any) => r.text).sort()).toEqual(['his', 'mine']);
            expect(m.talk.tally({ by: 'on' }).groups).toMatchObject([{ label: 'yes', count: 2 }]);
            expect(m.talk.items({ where: { on: m.vote.items()[0].id } })).toHaveLength(2);
        }
        await expect((await open('alice', { kinds })).vote.removeUnused('bike')).rejects.toMatchObject({ code: 'INVALID_RECORD' });
    });
});
