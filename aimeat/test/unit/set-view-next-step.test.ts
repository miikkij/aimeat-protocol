/**
 * @file test/unit/set-view-next-step.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The next step a set install's state gives the person's AI (services/install/set-view.ts
 *   nextStepOf). A package with no example rows and nothing written is a fresh install: the step says
 *   nothing is written yet and names the fill skill. The ninth walk (15.12.2026) saw it say the place
 *   "holds your owner's own details" right after the install. The E2E case is
 *   test/e2e-package-workspace-component.ts test 16.
 * @version-history
 *   v1.0.1 — 2026-12-20 — A package that makes no shared place is not told its places are gone.
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { nextStepOf, FILL_SKILL, type SetPlaceState } from '../../src/services/install/set-view.js';

const place = { key: 'home', id: 'org-1', name: 'Vieras Testi Oy', exists: true, shared: false, members: 1, other_workspaces: 0, workspaces: [], open_path: '' } as SetPlaceState;

describe('nextStepOf', () => {
    it('a package with no example rows and nothing written: nothing is written yet, load the fill skill', () => {
        const s = nextStepOf('none', 0, 0, [place]);
        expect(s).toBe(`Nothing is written yet in "Vieras Testi Oy". Load the skill ${FILL_SKILL} (aimeat_skill_get) and write your owner's own details.`);
        expect(s).not.toMatch(/holds your owner's own details/);
    });

    it('a package with no example rows where the person has written: the place holds their details', () => {
        expect(nextStepOf('none', 0, 3, [place])).toBe('"Vieras Testi Oy" holds your owner\'s own details. Keep it current through the workspace tools.');
    });

    it('the other states keep their words', () => {
        expect(nextStepOf('examples', 8, 0, [place])).toMatch(/^8 example rows are still in "Vieras Testi Oy"/);
        expect(nextStepOf('empty', 0, 0, [place])).toMatch(/^The examples are gone and nothing is written yet/);
        expect(nextStepOf('filled', 0, 2, [place])).toMatch(/holds your owner's own details/);
        expect(nextStepOf('none', 0, 0, [{ ...place, exists: false }])).toMatch(/^The places this install made are gone/);
    });

    it('a package that makes no shared place: says so, and never that places are gone', () => {
        const s = nextStepOf('none', 0, 0, []);
        expect(s).toMatch(/^This package makes no shared place or workspace when it is installed/);
        expect(s).toMatch(/not a fault/);
        expect(s).not.toMatch(/gone/);
        expect(s).not.toMatch(/install the package again/);
    });
});
