/**
 * @file test/unit/unsafe-app-filename.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app filename test shared by the app read, screenshot and icon routes and the icon
 *   store (utils/unsafe-app-filename.ts; security review portion 22, remark 1): the same names are
 *   refused as by the four copies it replaced, and a name that does not decode is refused instead of
 *   throwing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/unsafe-app-filename.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 22, remark 1).
 */
import { describe, it, expect } from 'vitest';
import { unsafeAppFilename } from '../../src/utils/unsafe-app-filename.js';

describe('unsafeAppFilename', () => {
    it('passes an ordinary filename', () => {
        expect(unsafeAppFilename('alice-shop.html')).toBe(false);
        expect(unsafeAppFilename('kauppa%20uusi.html')).toBe(false);
    });

    it('refuses what the four copies refused', () => {
        for (const bad of ['..', 'a/b.html', 'a\\b.html', '%2e%2e', 'a%2fb.html', 'a%252Fb.html', 'a%255cb.html', 'a%00.html']) {
            expect(unsafeAppFilename(bad)).toBe(true);
        }
    });

    it('refuses a name that does not decode instead of throwing', () => {
        expect(() => unsafeAppFilename('%E0.html')).not.toThrow();
        expect(unsafeAppFilename('%E0.html')).toBe(true);
    });
});
