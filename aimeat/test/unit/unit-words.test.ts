/**
 * @file test/unit/unit-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A changed locale file runs only the unit files that looked up what changed
 *   (scripts/lib/unit-words.ts): what is noted, what counts as a change, and that the recorder
 *   (test/vitest-unit-record.ts) sees the lookups of the real src/i18n.ts. When i18n.ts starts to read
 *   the files in another way, the last case fails: the recorder then takes each locale file as read
 *   whole, and one changed key runs half of the unit files again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/unit-words.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RawRecord } from '../../scripts/lib/unit-green.js';
import { watchWords, wordsState } from '../../scripts/lib/unit-words.js';

type Words = Record<string, any>;
const WORDS = { 'page.title': 'Flat', page: { title: 'Nested', list: ['a', 'b'], more: { deep: 'x' } }, other: { one: '1' } };
const copy = (change: (w: Words) => void): Words => { const w = structuredClone(WORDS) as Words; change(w); return w; };

/** Whether `now` counts as the same for a test that did `use`. */
function same(use: (w: Words) => unknown, now: unknown): boolean {
    const notes = new Set<string>();
    use(watchWords(structuredClone(WORDS), notes) as Words);
    return wordsState(WORDS, notes) === wordsState(now, notes);
}

describe('the translations a test looked up', () => {
    it('give the same answers as the dictionary itself', () => {
        const w = watchWords(structuredClone(WORDS), new Set()) as Words;
        expect(w['page.title']).toBe('Flat');
        expect(w.page.list).toEqual(['a', 'b']);
        expect(Array.isArray(w.page.list)).toBe(true);
        expect(w.missing).toBeUndefined();
        expect(Object.entries(w.page.more)).toEqual([['deep', 'x']]);
        expect(JSON.parse(JSON.stringify(w))).toEqual(WORDS);
    });
    it('count, and the others do not', () => {
        const title = (w: Words): unknown => w.page.title;
        expect(same(title, copy(w => { w.page.title = 'New'; }))).toBe(false);
        expect(same(title, copy(w => { delete w.page; }))).toBe(false);
        expect(same(title, copy(w => { w.page.more.deep = 'y'; w.other.one = '2'; w.fresh = 'z'; }))).toBe(true);
        expect(same(() => 0, {})).toBe(true); // it only loaded the file
    });
    it('count when one was absent and comes, and when a group becomes a text', () => {
        expect(same(w => w['page.more'], copy(w => { w['page.more'] = 'flat now'; }))).toBe(false);
        expect(same(w => w.page.more, copy(w => { w.page.more = 'text now'; }))).toBe(false);
        expect(same(w => 'late' in w.page, copy(w => { w.page.late = 'here'; }))).toBe(false);
    });
    it('count as a whole group when its keys were listed', () => {
        const list = (w: Words): unknown => Object.entries(w.page);
        expect(same(list, copy(w => { w.page.more.deep = 'y'; }))).toBe(false);
        expect(same(list, copy(w => { w.page.fresh = 'z'; }))).toBe(false);
        expect(same(list, copy(w => { w.other.one = '2'; }))).toBe(true);
        expect(same(w => Object.getOwnPropertyDescriptor(w, 'page')?.value.title, copy(w => { w.page.title = 'New'; }))).toBe(false);
    });
});

describe('the recorder with the real src/i18n.ts', () => {
    it('notes the keys one test looked up, none for a test that only loaded it, and no locale file as read whole', () => {
        const dir = mkdtempSync(join(tmpdir(), 'aimeat-unit-words-'));
        try {
            const tests = ['served-page-locale', 'ai-disclosure-medium'].map(n => `test/unit/${n}.test.ts`);
            // The folder is given here, so the run writes its notes and stores no record of its own.
            const run = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...tests], {
                encoding: 'utf8', timeout: 100_000,
                env: { ...process.env, AIMEAT_UNIT_RECORD: 'off', AIMEAT_UNIT_RECORD_DIR: dir, AIMEAT_UNIT_FILES: '', AIMEAT_VITEST_NO_LOCK: '1' },
            });
            expect(run.status, run.stdout + run.stderr).toBe(0);
            const notes = readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as RawRecord);
            expect(notes.map(n => n.test).sort()).toEqual(tests.map(t => `aimeat/${t}`).sort());
            for (const n of notes) {
                expect(n.read.filter(f => f.startsWith('aimeat/locales/')), n.test).toEqual([]);
                expect(Object.keys(n.words).sort(), n.test).toEqual(['en', 'es', 'fi'].map(l => `aimeat/locales/${l}.json`));
            }
            const of = (name: string): string[] => notes.find(n => n.test.includes(name))!.words['aimeat/locales/en.json']!;
            expect(of('served-page-locale')).toEqual([]);
            expect(of('ai-disclosure-medium').length).toBeGreaterThan(0);
            expect(of('ai-disclosure-medium')).not.toContain('*[]');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);
});
