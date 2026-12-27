/**
 * @file test/unit/focus-menu.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The settings menu of the new view (public/views/profile/focus-menu.js) against the menu
 *   both views share (SIDEBAR_GROUPS). Designed use: every page has one place, twelve with Messages are
 *   in sight, and the operator's pages reach an operator alone. Failure mode: a page added to
 *   SIDEBAR_GROUPS and to no list here still has a place, so no page is ever lost.
 *
 *   Both modules import by absolute browser paths, so the lists are read from their source and the one
 *   function that has no import, focusPlaces, is built from its text.
 * @usage cd aimeat && pnpm exec vitest run test/unit/focus-menu.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view, the settings menu).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

type Places = { top: string[]; groups: Array<{ key: string; titleKey: string; ids: string[] }> };
const source = read('public/views/profile/focus-menu.js');
const pure = source.slice(source.indexOf('export const FOCUS_TOP'), source.indexOf('/** The group a page stands in')).replaceAll('export ', '');
const { FOCUS_TOP, FOCUS_GROUPS, FOCUS_ELSEWHERE, focusPlaces } = new Function(`${pure}; return { FOCUS_TOP, FOCUS_GROUPS, FOCUS_ELSEWHERE, focusPlaces };`)() as {
    FOCUS_TOP: string[];
    FOCUS_ELSEWHERE: Record<string, { href: string; row: boolean }>;
    FOCUS_GROUPS: Array<{ key: string; ids: string[]; operator?: boolean }>;
    focusPlaces: (ids: string[], opts?: { top?: Iterable<string>; operator?: boolean }) => Places;
};

const cards = read('public/views/profile/landing-page.cards.js');
const body = cards.slice(cards.indexOf('export const SIDEBAR_GROUPS'), cards.indexOf('\n];', cards.indexOf('export const SIDEBAR_GROUPS')));
const EVERY = [...body.matchAll(/\{ id: '([^']+)', labelKey/g)].map((m) => m[1]!);
/** A page shown on another page has no row of its own; its address says where it is. */
const MERGED = Object.keys(FOCUS_ELSEWHERE).filter((id) => !FOCUS_ELSEWHERE[id]!.row);
const MENU = EVERY.filter((id) => !MERGED.includes(id));
const OPERATOR = ['federation', 'nodes', 'security'];
const everywhere = (p: Places) => [...p.top, ...p.groups.flatMap((g) => g.ids)];

describe('the settings menu of the new view', () => {
    it('gives every page of the menu exactly one place, named in a list', () => {
        expect(MENU.length).toBeGreaterThan(50);
        const listed = [...FOCUS_TOP, ...FOCUS_GROUPS.flatMap((g) => g.ids)];
        expect([...listed].sort()).toEqual([...MENU].sort());
        expect(everywhere(focusPlaces(EVERY, { operator: true })).sort()).toEqual([...MENU].sort());
    });

    it('a page without a row is on the Agents page, and the search still names it', () => {
        expect(MERGED).toEqual(['fleet']);
        for (const place of Object.values(FOCUS_ELSEWHERE)) expect(place.href).toMatch(/^\/v1\/home\?agents=1/);
        expect(EVERY).toEqual(expect.arrayContaining(Object.keys(FOCUS_ELSEWHERE)));
        expect(source).toContain('...Object.keys(FOCUS_ELSEWHERE).filter((id) => !FOCUS_ELSEWHERE[id].row)].map(item)');
    });

    it('shows eleven pages after Messages, and the operator group to an operator alone', () => {
        const person = focusPlaces(MENU);
        expect(person.top).toEqual(FOCUS_TOP);
        expect(person.top).toHaveLength(11);
        expect(person.groups.map((g) => g.key)).toEqual(['own', 'company', 'builder']);
        expect(everywhere(person).filter((id) => OPERATOR.includes(id))).toEqual([]);
        expect(focusPlaces(MENU, { operator: true }).groups.at(-1)!.ids).toEqual(OPERATOR);
    });

    it('keeps a page no list names: it stands in the first group', () => {
        const places = focusPlaces([...MENU, 'brand-new']);
        expect(places.groups[0]!.ids).toContain('brand-new');
    });

    it('with a node\'s own short list, the usual pages it leaves out open in the first group', () => {
        const places = focusPlaces(MENU, { top: new Set(['organisms', 'memory', 'agents', 'mcp', 'ai', 'apps', 'access']) });
        expect(places.top).toContain('ai');
        expect(places.groups[0]!.ids).toEqual(expect.arrayContaining(['contacts', 'email', 'dataWallet']));
        const all = everywhere(places);
        expect(new Set(all).size).toBe(all.length);
        expect(all.sort()).toEqual(MENU.filter((id) => !OPERATOR.includes(id)).sort());
    });
});
