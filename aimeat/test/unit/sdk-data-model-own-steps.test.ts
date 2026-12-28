/**
 * @file test/unit/sdk-data-model-own-steps.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A step of the model taken from the app's own code (sdk-libs/data/model-step.js), the steps
 *   extend() adds beside those of the block, a moment counted from now in a condition, a step and a default,
 *   and the defaults a proposal gets when it becomes a record (model-origin.js).
 *   A step keeps what it writes over (model-kept.js).
 * @version-history
 *   v1.2.0 — 2026-12-28 — Undo of a step on a text in several languages, and a `keeps` list that names a field many times.
 *   v1.1.0 — 2026-12-28 — `keeps`: the earlier decision stays when a person decides again.
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = new Date('2026-12-28T12:00:00.000Z');
const ago = (hours: number): string => new Date(NOW.getTime() - hours * 3600000).toISOString();
const task = {
    label: 'Task', store: 'app', why: 'x', title: 'name', writers: ['person', 'ai'],
    conditions: { quiet: { label: 'Quiet', tone: 'warn', when: { state: 'taken', heard: { before: 'now-4h' } } } },
    fields: {
        name: { type: 'text', label: 'Task', required: true }, left: { type: 'text', label: 'What is left' },
        maker: { type: 'person', label: 'Maker', readonly: true }, adder: { type: 'person', label: 'Added by', default: 'me' },
        heard: { type: 'datetime', label: 'Heard', readonly: true }, answer: { type: 'datetime', label: 'Answer by', default: 'now+1d' },
        state: {
            type: 'choice', label: 'State', readonly: true, default: 'free', options: { free: 'Free', taken: 'In progress', review: 'Waits for a yes', done: 'Done' },
            moves: [
                { id: 'take', label: 'Take', from: 'free', to: 'taken', set: { maker: 'me', heard: 'now' } },
                { id: 'leave', label: 'Hand over', from: 'taken', to: 'free', ask: [{ name: 'left', required: true }], set: { maker: null } },
                { id: 'ready', label: 'Ready', from: 'taken', to: 'review' },
                { id: 'accept', label: 'Accept', from: 'review', to: 'done', by: 'person' },
            ],
        },
    },
};
const text = {
    label: 'Text', store: 'app', why: 'x', title: 'name',
    fields: {
        name: { type: 'text', label: 'Name', required: true }, answer: { type: 'text', label: 'Answer', readonly: true, languages: ['en', 'fi'] },
        earlier: { type: 'lines', label: 'Earlier', readonly: true, keeps: 'answer', fields: { answer: { type: 'text', label: 'Answer', languages: ['en', 'fi'] } } },
        state: { type: 'choice', label: 'State', readonly: true, default: 'open', options: { open: 'Open', decided: 'Decided' }, moves: [{ id: 'decide', label: 'Decide', from: 'open', to: 'decided', ask: ['answer'], by: 'person' }] },
    },
};
const question = {
    label: 'Question', store: 'app', why: 'x', title: 'name',
    fields: {
        name: { type: 'text', label: 'Question', required: true }, note: { type: 'text', label: 'Note' },
        answer: { type: 'text', label: 'Answer', readonly: true }, decider: { type: 'person', label: 'Who', readonly: true }, day: { type: 'date', label: 'Day', readonly: true },
        earlier: { type: 'lines', label: 'Earlier', readonly: true, keeps: ['answer', 'decider'], fields: { answer: { type: 'text', label: 'Answer' }, decider: { type: 'person', label: 'Who' }, day: { type: 'date', label: 'Day' } } },
        state: { type: 'choice', label: 'State', readonly: true, default: 'open', options: { open: 'Open', decided: 'Decided' }, moves: [
            { id: 'decide', label: 'Decide', from: 'open', to: 'decided', ask: ['answer'], by: 'person', set: { decider: 'me', day: 'today' } },
            { id: 'again', label: 'Ask again', from: 'decided', to: 'open', by: 'person' },
        ] },
    },
};
let kept: any[];
let asked: any[];
let texts: any[];
let m: any;

beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.resetModules();
    kept = [{ id: 'a', name: 'Book the hall', state: 'free' }];
    asked = [{ id: 'q', name: 'How much may it cost?', state: 'open' }];
    texts = [{ id: 't', name: 'Greeting', state: 'open', answer: { en: 'One', fi: 'Yksi' } }];
    const g = globalThis as any;
    g.document = { querySelector: () => null, getElementById: (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify({ app: 'tasks', what: 'x', usedFor: 'y', kinds: { task, question, text } }) } : null), addEventListener() {}, documentElement: { lang: 'en', getAttribute: () => 'en' } };
    g.location = { origin: 'https://node.test', href: 'https://node.test/', protocol: 'https:', pathname: '/', search: '', hash: '' };
    g.window = {
        AIMEAT: { auth: { getSession: () => ({ owner: 'alice', ghii: 'alice@node-1' }), getLang: () => 'en' } },
        __AIMEAT_SDK_CFG__: { nodeId: 'node-1', baseUrl: 'https://node.test' }, location: g.location, dispatchEvent() {}, addEventListener() {},
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/data/index.js');
    m = g.window.AIMEAT.data.model({
        load: async () => ({ task: structuredClone(kept), question: structuredClone(asked), text: structuredClone(texts) }),
        save: async (k: string, r: any) => { if (k === 'question') asked = [structuredClone(r)]; else if (k === 'text') texts = [structuredClone(r)]; else kept = kept.filter((x) => x.id !== r.id).concat(structuredClone(r)); return r; },
        remove: async (_k: string, r: any) => { kept = kept.filter((x) => x.id !== r.id); },
    });
    await m.task.load();
});
afterEach(() => { vi.useRealTimers(); });
const ids = (list: any[]) => list.map((x) => x.id);

describe('a step taken from the app\'s own code', () => {
    it('stores what the step sets with the new state', async () => {
        await m.task.step('take', 'a');
        expect(kept[0]).toMatchObject({ state: 'taken', heard: NOW.toISOString(), maker: expect.stringMatching(/^alice/) });
    });
    it('is refused when the record cannot take it now, and nothing is stored', async () => {
        await expect(m.task.step('ready', 'a')).rejects.toMatchObject({ code: 'STEP_NOT_OPEN' });
        expect(kept[0].state).toBe('free');
        await expect(m.task.step('take', 'gone')).rejects.toMatchObject({ code: 'RECORD_GONE' });
        await expect(m.task.step('grab', 'a')).rejects.toThrow('It has: take, leave, ready, accept');
    });
    it('needs the answers the step says are required', async () => {
        await m.task.step('take', 'a');
        for (const values of [undefined, { left: '  ' }]) await expect(m.task.step('leave', 'a', values)).rejects.toMatchObject({ code: 'INVALID_RECORD', field: 'left' });
        expect(kept[0].state).toBe('taken');
        await m.task.step('leave', 'a', { left: 'Ask for the price' });
        expect(kept[0]).toMatchObject({ state: 'free', left: 'Ask for the price' });
        expect(kept[0].maker ?? null).toBeNull();
    });
});

describe('the steps extend() adds', () => {
    it('join those of the block, and one of the same name takes its place', () => {
        m.task.extend({ moves: { state: [{ id: 'drop', label: 'Drop', from: 'free', to: 'done' }, { id: 'take', label: 'Mine', from: 'free', to: 'taken' }] } });
        expect(ids(m.task.moves())).toEqual(['take', 'leave', 'ready', 'accept', 'drop']);
        expect(m.task.moves().find((x: any) => x.id === 'take').label).toBe('Mine');
        m.task.extend({});
        expect(ids(m.task.moves())).toEqual(['take', 'leave', 'ready', 'accept']);
    });
});

describe('what a step writes over', () => {
    const decide = (answer: string) => m.question.step('decide', 'q', { answer });
    it('stays as an earlier line, each decision in turn, and an edit adds none', async () => {
        await m.question.load();
        await decide('At most 100');
        expect(asked[0]).not.toHaveProperty('earlier');
        await m.question.step('again', 'q');
        await m.question.save({ id: 'q', note: 'Prices went up' });
        expect(asked[0]).not.toHaveProperty('earlier');
        await decide('At most 200');
        expect(asked[0]).toMatchObject({ answer: 'At most 200', earlier: [{ answer: 'At most 100', decider: 'alice', day: '2026-12-28' }] });
        await m.question.step('again', 'q');
        await decide('At most 300');
        expect(asked[0].earlier.map((e: any) => e.answer)).toEqual(['At most 100', 'At most 200']);
    });
    it('goes back with an Undo, which stores the values before the step', async () => {
        await m.question.load();
        await decide('At most 100');
        await m.question.save({ id: 'q', state: 'open', answer: null, decider: null, day: null });
        expect(asked[0]).not.toHaveProperty('earlier');
        await decide('At most 100');
        await m.question.step('again', 'q');
        await decide('At most 200');
        await m.question.save({ id: 'q', state: 'open', answer: 'At most 100', decider: 'alice', day: '2026-12-28' });
        expect(asked[0].earlier ?? []).toEqual([]);
    });
    it('goes back also when the step changed one language of a text', async () => {
        await m.text.load();
        await m.text.step('decide', 't', { answer: { en: 'Two', fi: 'Yksi' } });
        expect(texts[0].earlier).toMatchObject([{ answer: { en: 'One', fi: 'Yksi' } }]);
        await m.text.save({ id: 't', state: 'open', answer: { en: 'One' } });
        expect(texts[0].answer).toEqual({ en: 'One', fi: 'Yksi' });
        expect(texts[0].earlier ?? []).toEqual([]);
    });
    it('compares each field once, however often the model names it', async () => {
        // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
        const { keptOf } = await import('../../src/static/sdk-libs/data/model-kept.js');
        let read = 0;
        const was = { get answer() { read++; return { en: 'One' }; } };
        const fields = { answer: question.fields.answer, earlier: { ...question.fields.earlier, keeps: Array(5000).fill('answer') } };
        expect(keptOf({ raw: { fields } }, was, { answer: { en: 'One' } }, { step: 'decide' })).toEqual({});
        expect(read).toBeLessThan(10);
    });
});

describe('a moment counted from now', () => {
    it('is compared in a condition, and the page hears when it comes true', async () => {
        await m.task.save({ id: 'a', state: 'taken', heard: ago(3.9) });
        expect(m.task.is(m.task.get('a'), 'quiet')).toBe(false);
        let told = 0;
        m.task.on(() => { told++; });
        vi.advanceTimersByTime(60000);
        const first = told;
        vi.advanceTimersByTime(60000);
        expect(told).toBe(first);
        vi.advanceTimersByTime(10 * 60000);
        expect(told).toBe(first + 1);
        expect(m.task.is(m.task.get('a'), 'quiet')).toBe(true);
    });
    it('is written out as a default', async () => {
        expect((await m.task.save({ name: 'Ask the caterer' })).answer).toBe(ago(-24));
    });
});

describe('a proposal that is accepted', () => {
    it('begins like any new record, and Undo takes it back', async () => {
        await m.task.propose([{ name: 'Print the signs' }], { by: 'ai', source: 'notes.txt' });
        const [waits] = m.task.proposals.items();
        await m.task.accept(waits);
        const made = m.task.items().find((r: any) => r.name === 'Print the signs');
        expect(made).toMatchObject({ state: 'free', answer: ago(-24), adder: expect.stringMatching(/^alice/) });
        expect(ids(m.task.moves(made))).toEqual(['take']);
        await m.task.unaccept(made);
        expect(m.task.items().some((r: any) => r.name === 'Print the signs')).toBe(false);
        expect(m.task.proposals.items()).toHaveLength(1);
        expect(kept.find((r) => r.name === 'Print the signs')).not.toHaveProperty('answer');
    });
});
