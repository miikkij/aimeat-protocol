/**
 * @file test/unit/appcat-access.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sentences on who can open an app now (public/views/appcat/access-words.js), one case
 *   for each state a listing row can say. Failure modes: a row that does not say who may open the app
 *   gets no sentence and not a guess, and an app the operator took away never says that others can open it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appcat-access.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { accessKeys, placeName } from '../../public/views/appcat/access-words.js';

const row = (fields: Record<string, unknown> = {}) => ({ owner: 'alice', filename: 'notes.html', open_to: 'anyone', listing: 'listed', ...fields });
const place = 'organism:11111111-1111-4111-8111-111111111111';

describe('who can open an app now', () => {
    it.each([
        ['anyone with the link', row(), false, ['openTo.anyone']],
        ['an unlisted app opens for whoever has the link', row({ listing: 'unlisted' }), false, ['openTo.anyone', 'focus.access.unlisted']],
        ['an access code is asked as well', row({ protected: true }), false, ['openTo.anyone', 'focus.access.code']],
        ['people signed in here', row({ open_to: 'signed-in' }), false, ['openTo.signedIn']],
        ['a server that shows its content to signed-in people only', row(), true, ['openTo.nodeSignedIn']],
        ['an app opened to the internet on such a server', row({ open_to_internet: true }), true, ['openTo.internet']],
        ['the members of one shared place', row({ open_to: place, listing: 'unlisted' }), false, ['openTo.organism']],
        ['an app the operator took away', row({ operator_hidden: true, protected: true }), false, ['focus.access.hidden']],
        ['a row that does not say', row({ open_to: undefined }), false, []],
    ])('%s', (_name, app, nodeSignedIn, keys) => {
        expect(accessKeys(app, nodeSignedIn)).toEqual(keys);
    });

    it('names the shared place when the person belongs to it, and says nothing when it is unknown', () => {
        const app = row({ open_to: place });
        expect(placeName(app, [{ id: place.slice('organism:'.length), name: 'Book club' }])).toBe('Book club');
        expect(placeName(app, [])).toBe('');
    });

    it('has the words for every sentence in all three languages', () => {
        for (const tag of ['en', 'fi', 'es']) {
            // The locale files hold both flat and nested keys, so they are flattened before a key is read.
            const words: Record<string, unknown> = {};
            const flatten = (node: Record<string, unknown>, at: string) => {
                for (const [key, value] of Object.entries(node)) {
                    if (value && typeof value === 'object') flatten(value as Record<string, unknown>, `${at}${key}.`);
                    else words[at + key] = value;
                }
            };
            flatten(JSON.parse(readFileSync(new URL(`../../locales/${tag}.json`, import.meta.url), 'utf8')) as Record<string, unknown>, '');
            for (const key of ['openTo.anyone', 'openTo.signedIn', 'openTo.organism', 'openTo.organismNamed', 'openTo.nodeSignedIn', 'openTo.internet',
                'focus.access.hidden', 'focus.access.code', 'focus.access.unlisted']) {
                expect(words[`appcat.${key}`], `${tag} ${key}`).toBeTruthy();
            }
        }
    });
});
