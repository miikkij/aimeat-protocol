/**
 * @file test/unit/matters.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared matters, the parts that need no server: what waits for each of the two people
 *   (services/matters/view.ts waitsFor) and the hash of an agreement (services/matters/internal/actions.ts
 *   agreementHash). The whole path over MCP, CLI and REST is test/e2e-matters.ts.
 * @structure waitsFor · agreementHash
 * @usage pnpm exec vitest run test/unit/matters.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { waitsFor } from '../../src/services/matters/view.js';
import { agreementHash } from '../../src/services/matters/internal/actions.js';
import type { Matter, MatterBy } from '../../src/services/matters/types.js';

const ALICE = 'alice@node-test';
const BOB = 'bob@node-test';
const AT = '2026-12-01T10:00:00.000Z';
const by = (person: string): MatterBy => ({ person, via: person, ai: false, at: AT });

function matter(over: Partial<Matter> = {}): Matter {
    return {
        id: 'mt_aaaaaaaaaaaaaaaaaaaa', title: 'Cottage week', goal: 'Agree on the week', state: 'open',
        people: [{ ghii: ALICE, name: 'Alice', state: 'in', at: AT }, { ghii: BOB, name: 'Bob', state: 'in', at: AT }],
        points: [], proposal: null, agreement: null, last_rev: 0, created_at: AT, updated_at: AT, ...over,
    };
}
const whats = (m: Matter, who: string) => waitsFor(m, who).map(w => w.what);
const proposal = { rev: 3, summary: 'Week 30', decisions: [], tasks: [], by: by(ALICE), agreed: { [ALICE]: by(ALICE) } };

describe('waitsFor', () => {
    it('asks an invited person only whether they join, whatever else is open', () => {
        const m = matter({ proposal, points: [{ id: 'p_1', kind: 'question', text: 'Which week?', by: by(ALICE) }] });
        m.people[1].state = 'invited';
        expect(whats(m, BOB)).toEqual(['join']);
        expect(whats(m, ALICE)).toEqual([]);
    });

    it('asks the one who has not approved the open proposal, by its revision', () => {
        expect(waitsFor(matter({ proposal }), BOB)).toEqual([{ what: 'agree', text: 'Week 30', rev: 3 }]);
        expect(whats(matter({ proposal }), ALICE)).toEqual([]);
    });

    it('gives a returned proposal back to the one who made it, and asks nobody to approve it', () => {
        const m = matter({ proposal: { ...proposal, agreed: {}, returned: { reason: 'Week 31', by: by(BOB) } } });
        expect(waitsFor(m, ALICE)).toEqual([{ what: 'propose_again', text: 'Week 31', rev: 3 }]);
        expect(whats(m, BOB)).toEqual([]);
    });

    it('asks for an answer from the other side only, and not when it was answered or taken back', () => {
        const q = { kind: 'question' as const, by: by(ALICE) };
        const m = matter({ points: [
            { ...q, id: 'p_1', text: 'Open' },
            { ...q, id: 'p_2', text: 'Answered', answer: { text: 'Yes', by: by(BOB) } },
            { ...q, id: 'p_3', text: '', withdrawn: true },
            { id: 'p_4', kind: 'info', text: 'Told', by: by(ALICE) },
        ] });
        expect(waitsFor(m, BOB)).toEqual([{ what: 'answer', text: 'Open', point_id: 'p_1' }]);
        expect(whats(m, ALICE)).toEqual([]);
    });

    it('lists the tasks of the agreement each person does and has not done', () => {
        const tasks = [
            { id: 't1', what: 'Book it', who: ALICE, due: '2027-01-15' },
            { id: 't2', what: 'Pay half', who: BOB, done_at: AT },
        ];
        const m = matter({ state: 'agreed', agreement: { ...proposal, tasks, at: AT, hash: 'sha256:x' } });
        expect(waitsFor(m, ALICE)).toEqual([{ what: 'task', text: 'Book it', task_id: 't1', due: '2027-01-15' }]);
        expect(whats(m, BOB)).toEqual([]);
    });

    describe('work handed over', () => {
        const work = { text: 'The report', refs: [], claims: [], rests_on: 'I read the sources' };
        const handed = { ...proposal, work };

        it('a draft waits for its sender and is nothing to the other person', () => {
            const m = matter({ state: 'draft', proposal: { ...handed, agreed: {} } });
            m.people[1].state = 'invited';
            expect(waitsFor(m, ALICE)).toEqual([{ what: 'send', text: 'Week 30', rev: 3 }]);
            expect(whats(m, BOB)).toEqual([]);
        });

        it('sent work asks the receiver to take it, also when they have not joined', () => {
            const m = matter({ proposal: handed });
            expect(whats(m, BOB)).toEqual(['take']);
            m.people[1].state = 'invited';
            expect(waitsFor(m, BOB)).toEqual([{ what: 'take', text: 'Week 30', rev: 3 }]);
            expect(whats(m, ALICE)).toEqual([]);
        });

        it('returned work goes back to its sender with the reason', () => {
            const m = matter({ proposal: { ...handed, agreed: {}, returned: { reason: 'No source', why: 'no_source', by: by(BOB) } } });
            expect(waitsFor(m, ALICE)).toEqual([{ what: 'fix', text: 'No source', rev: 3 }]);
            expect(whats(m, BOB)).toEqual([]);
        });
    });

    it('nothing waits in an ended matter, for one who left, or for somebody who is not in it', () => {
        expect(whats(matter({ state: 'ended', proposal }), BOB)).toEqual([]);
        const left = matter({ proposal });
        left.people[1].state = 'left';
        expect(whats(left, BOB)).toEqual([]);
        expect(whats(matter({ proposal }), 'carol@node-test')).toEqual([]);
    });
});

describe('agreementHash', () => {
    const words = { summary: 'Week 30', decisions: ['Bob drives'], tasks: [{ id: 't1', what: 'Book it', who: ALICE, due: '2027-01-15' }] };

    it('is the same after a task is marked done, so the agreement is still the one both approved', () => {
        expect(agreementHash({ ...words, tasks: [{ ...words.tasks[0], done_at: AT }] })).toBe(agreementHash(words));
    });

    it('changes with every word, person and day that was approved', () => {
        const first = agreementHash(words);
        const task = words.tasks[0];
        for (const changed of [
            { ...words, summary: 'Week 31' },
            { ...words, decisions: ['Alice drives'] },
            { ...words, tasks: [{ ...task, what: 'Book two' }] },
            { ...words, tasks: [{ ...task, who: BOB }] },
            { ...words, tasks: [{ ...task, due: '2027-01-16' }] },
        ]) expect(agreementHash(changed)).not.toBe(first);
    });

    it('covers the work that was handed over, down to one source', () => {
        const work = { text: 'The report', refs: [], claims: [{ text: 'It costs 100', source: 'the offer' }], rests_on: 'I read it' };
        const first = agreementHash({ ...words, work });
        expect(first).not.toBe(agreementHash(words));
        for (const changed of [
            { ...work, text: 'Another report' }, { ...work, rests_on: 'I guessed' }, { ...work, claims: [{ text: 'It costs 100' }] },
        ]) expect(agreementHash({ ...words, work: changed })).not.toBe(first);
    });
});
