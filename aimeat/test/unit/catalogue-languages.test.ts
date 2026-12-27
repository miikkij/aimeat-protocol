/**
 * @file test/unit/catalogue-languages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The languages of an entry's own screens in Get apps (wish-app-catalogue-cards-show-the-app-s-languages):
 *   - the AI's list line of aimeat_package_repository (default-repository.ts catalogueLine) names them, and
 *     a set that names none takes the ones all its packages share;
 *   - the browser's twin (public/views/profile/packages/get-state.js) reads them the same way, names them in the
 *     reader's language with the reader's own first, shortens more than three to tags on a card, and its
 *     facts row says so when the reader's language is not among them.
 * @usage pnpm exec vitest run test/unit/catalogue-languages.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { languagesOf as serverLanguagesOf, catalogueLine } from '../../src/services/packages/catalogue/default-repository.js';

let locale = 'en';
vi.mock('../../public/js/i18n.js', () => ({
    getLocale: () => locale,
    t: (key: string) => key,
}));
// @ts-expect-error a browser module under public/ with no declaration file
const browser = await import('../../public/views/profile/packages/get-state.js');

type Entry = { group_id: string; name: string; version: string; source: string; catalog?: { languages?: string[] } | null; includes?: string[] };
const entry = (id: string, languages?: string[], includes?: string[]): Entry => ({
    group_id: `${id}::alice`, name: id, version: 'v1', source: 'repository',
    catalog: languages ? { languages } : {},
    ...(includes ? { includes: includes.map(i => `${i}::alice`) } : {}),
});

const one = entry('notes', ['fi', 'en']);
const two = entry('board', ['fi']);
const three = entry('cadence', ['fi', 'en', 'es']);
const set = entry('office', undefined, ['notes', 'board', 'cadence']);
const setOwn = entry('office-own', ['fi', 'en'], ['board']);
const setMissing = entry('office-missing', undefined, ['notes', 'nowhere']);
const all = [one, two, three, set, setOwn, setMissing];

for (const [side, languagesOf] of [['server', serverLanguagesOf], ['browser', browser.languagesOf]] as const) {
    describe(`${side}: the languages of an entry`, () => {
        it('are what its catalogue fields say', () => {
            expect(languagesOf(three, all)).toEqual(['fi', 'en', 'es']);
        });
        it('of a set that names none are the ones all its packages share', () => {
            expect(languagesOf(set, all)).toEqual(['fi']);
            expect(languagesOf(entry('pair', undefined, ['notes', 'cadence']), all)).toEqual(['fi', 'en']);
        });
        it('of a set that names its own are its own', () => {
            expect(languagesOf(setOwn, all)).toEqual(['fi', 'en']);
        });
        it('of a set with a package the list does not carry are none', () => {
            expect(languagesOf(setMissing, all)).toEqual([]);
        });
        it('of an entry without catalogue languages are none', () => {
            expect(languagesOf(entry('bare'), all)).toEqual([]);
        });
    });
}

describe('the AI list line of aimeat_package_repository', () => {
    it('carries the languages, a set\'s from the whole list', () => {
        expect(catalogueLine(one as never, all as never).languages).toEqual(['fi', 'en']);
        expect(catalogueLine(set as never, all as never).languages).toEqual(['fi']);
    });
});

describe('the languages in words', () => {
    beforeEach(() => { locale = 'en'; });

    it('names them in the reader\'s language, the reader\'s own first', () => {
        expect(browser.languagesWord(['fi', 'en'])).toBe('English, Finnish');
        locale = 'fi';
        expect(browser.languagesWord(['en', 'fi'])).toBe('suomi, englanti');
        locale = 'es';
        expect(browser.languagesWord(['fi', 'en', 'es'])).toBe('español, finés, inglés');
    });
    it('shortens more than three to their tags on a card, and only there', () => {
        const four = ['fi', 'en', 'es', 'de'];
        expect(browser.languagesWord(four, true)).toBe('EN, FI, ES, DE');
        expect(browser.languagesWord(four)).toBe('English, Finnish, Spanish, German');
        expect(browser.languagesWord(['fi', 'en'], true)).toBe('English, Finnish');
    });
    it('the facts row says when the reader\'s language is not among them', () => {
        locale = 'es';
        const row = browser.languagesRow(one, all, 'none');
        expect(row.v).toBe('finés, inglés');
        expect(row.sub).toBe('pkpage.cat.notInMyLanguage');
        expect(row.subTone).toBe('notice');
        locale = 'fi';
        expect(browser.languagesRow(one, all, 'none').sub).toBeUndefined();
    });
    it('the facts row without languages is the given word, or left out', () => {
        expect(browser.languagesRow(entry('bare'), all, 'none').v).toBe('none');
        expect(browser.languagesRow(entry('bare'), all, null)).toBeNull();
    });
});
