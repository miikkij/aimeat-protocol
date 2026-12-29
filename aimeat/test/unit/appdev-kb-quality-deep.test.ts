/**
 * @file test/unit/appdev-kb-quality-deep.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two quality checks of the learned appdev knowledge base that leaked
 *   (services/appdev/internal/kb-quality.ts): the similarity score also reads the resolution, the
 *   evidence and the source files they name, and never scores a pair lower than before; the check
 *   that an entry is about one app also reads the evidence (a path of this repository is no app),
 *   and with the node's own names finds an account address and an app named in plain words.
 *
 *   WHY. In the review of 2026-12-29 three same-trap pairs scored 0.17 to 0.31 against the 0.35
 *   threshold, and three shared entries named an app's file only in their evidence; one public entry
 *   carried the node owner's account address.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appdev-kb-quality-deep.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, E5).
 */
import { describe, it, expect } from 'vitest';
import {
    similarityScore, SIMILARITY_THRESHOLD, pitfallTokens, aboutOneApp, namesThisNode, type NodeNames,
} from '../../src/services/appdev/internal/kb-quality.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';

// One trap told twice in other words: a run with no caller reads only row spaces. Invented wording.
const scheduleA = {
    title: 'Move intake submissions from a member request, not from a timer',
    symptom: 'An unattended timer run of the extension finds nothing in the records space it was meant to drain.',
    resolution: 'Give the move action no timer. Call it when a member opens the page, so it runs with the member rights; the run reaches row spaces only.',
    evidence: 'aimeat/src/services/extension/internal/workspace.ts:251 and a sandbox reproduction',
};
const scheduleB = {
    title: 'Put what a timed extension run needs into its own memory first',
    symptom: 'An action works when the app calls it and finds nothing when the cron fires it.',
    resolution: 'A run with no caller cannot read workspace records as anyone; it reads only row spaces and the extension memory. Let a run with a caller write what the timer needs.',
    evidence: 'src/services/extension/internal/workspace.ts:251',
};

describe('the similarity score reads more of an entry', () => {
    it('scores a pair higher when their resolutions and evidence agree, never lower', () => {
        const before = similarityScore({ title: scheduleA.title, symptom: scheduleA.symptom }, { title: scheduleB.title, symptom: scheduleB.symptom });
        const after = similarityScore(scheduleA, scheduleB);
        expect(after).toBeGreaterThan(before);
    });

    it('adds the shared source file, read without the repository folders', () => {
        const withPath = similarityScore(scheduleA, scheduleB);
        const withoutPath = similarityScore({ ...scheduleA, evidence: 'a sandbox reproduction' }, { ...scheduleB, evidence: 'steps' });
        expect(withPath).toBeGreaterThan(withoutPath);
    });

    it('reads nothing more when one side has neither resolution nor evidence (a curated entry)', () => {
        const curated = { title: scheduleB.title, symptom: scheduleB.symptom };
        expect(similarityScore(scheduleA, curated)).toBe(similarityScore({ title: scheduleA.title, symptom: scheduleA.symptom }, curated));
    });

    it('stays symmetric, 1 for an entry against itself, and 0 for empty texts', () => {
        expect(similarityScore(scheduleA, scheduleB)).toBe(similarityScore(scheduleB, scheduleA));
        expect(similarityScore(scheduleA, scheduleA)).toBe(1);
        expect(similarityScore({ title: '', symptom: '', resolution: '', evidence: '' }, scheduleA)).toBe(0);
    });

    it('lets "space" meet "spaces" and "schedule" meet "scheduled" in the deeper score only', () => {
        const a = { title: 'Rows on a timer', symptom: 'a space', resolution: 'schedule it', evidence: 'steps' };
        const b = { title: 'Rows on a timer', symptom: 'the spaces', resolution: 'scheduled', evidence: 'steps' };
        expect(similarityScore({ title: a.title, symptom: a.symptom }, { title: b.title, symptom: b.symptom })).toBeLessThan(1);
        expect(similarityScore(a, b)).toBe(1);
        // The title-and-symptom words are as before: "space" and "spaces" stay two words there.
        expect([...pitfallTokens('space')]).not.toEqual([...pitfallTokens('spaces')]);
    });

    it('keeps the curated registry apart, as before (at most two pairs reach the threshold)', () => {
        const cur = getAppdevPitfalls({ includeOutdated: true });
        let over = 0;
        for (let i = 0; i < cur.length; i++) for (let j = i + 1; j < cur.length; j++) if (similarityScore(cur[i], cur[j]) >= SIMILARITY_THRESHOLD) over++;
        expect(over).toBeLessThanOrEqual(2);
    });
});

describe('an entry about one app', () => {
    it('is found by an app file named only in its evidence', () => {
        expect(aboutOneApp({ title: 'A trap', symptom: 'it breaks', resolution: 'fix it', evidence: 'seen in alice/notes.html on 4.7.0' })).toBe(true);
    });

    it('is not found by a path of this repository in the evidence', () => {
        expect(aboutOneApp({ title: 'A trap', symptom: 'it breaks', resolution: 'fix it', evidence: 'aimeat/public/spa.html:12 and src/static/sdk-libs/atelier/list.js' })).toBe(false);
    });

    // Invented app names: a fixture never carries the name of a real app.
    const names: NodeNames = { nodeId: 'test-node', appFiles: ['budget-loop', 'notes', 'aimeat-app-builder', 'lab2'], appNames: ['NOVA DESK', 'Sales Pipeline', 'ORBITA'] };

    it.each([
        ['an account address of this node', 'reported by carol@test-node after the publish'],
        ['an app file name with a dash', 'the budget-loop count was one too few'],
        ['an app file name with a digit', 'opened lab2 and pressed save'],
        ['a display name in capitals', 'NOVA DESK 1.9.0: the tests passed'],
        ['a one-word display name in capitals', 'ORBITA failed eight tests'],
    ])('is found by %s with the node names', (_name, text) => {
        expect(namesThisNode(text, names)).toBe(true);
        expect(aboutOneApp({ title: 'A trap', symptom: text, resolution: 'fix it' }, names)).toBe(true);
    });

    it.each([
        ['an ordinary word that is an app name', 'the notes field is empty'],
        ['a display name in ordinary case', 'a sales pipeline shows the deals'],
        ['a platform stem', 'load aimeat-app-builder first'],
        ['an app name inside a longer word', 'a budget-looping run'],
        ['an address of another node', 'carol@other-node said so'],
        ['a version pin', 'three@0.185.1 is served'],
    ])('is not found by %s', (_name, text) => {
        expect(namesThisNode(text, names)).toBe(false);
    });

    it('reads no node names when none are given, as a listing does', () => {
        expect(aboutOneApp({ title: 'A trap', symptom: 'the budget-loop count', resolution: 'fix it' })).toBe(false);
    });
});
