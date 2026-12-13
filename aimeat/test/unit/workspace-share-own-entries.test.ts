/**
 * @file test/unit/workspace-share-own-entries.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description isDocPublicAt opens a page or a space only by the share's own entries. With `in`, a
 *   space named after a key every object inherits (`constructor`, `toString`) read as shared with no
 *   entry in the share, in the records and documents feeds (security review portion 6, F-2a3ddeb8d8,
 *   the twin of the calendar feed's fix).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-share-own-entries.test.ts
 * @version-history
 *   2026-12-13 — Initial (security review portion 6).
 */
import { describe, it, expect } from 'vitest';
import { isDocPublicAt, resolveShare } from '../../src/services/workspace/share.js';

describe('isDocPublicAt reads only the share\'s own entries', () => {
    it('a space named after an inherited key is not shared when the share names nothing', () => {
        const share = resolveShare({ docs: {}, spaces: {} } as never);
        for (const name of ['constructor', 'toString', 'hasOwnProperty']) {
            expect(isDocPublicAt(share, name, ''), name).toBe(false);
            expect(isDocPublicAt(share, name, 'p1'), name).toBe(false);
        }
    });

    it('USE KEPT: a space and a page the share names are open, and the whole-workspace share still opens the rest', () => {
        const share = resolveShare({ docs: { 'notes/p1': true }, spaces: { pages: true } } as never);
        expect(isDocPublicAt(share, 'notes', 'p1')).toBe(true);
        expect(isDocPublicAt(share, 'pages', 'any')).toBe(true);
        expect(isDocPublicAt(share, 'notes', 'p2')).toBe(false);
        const whole = resolveShare({ public: true, docs: {}, spaces: {} } as never);
        expect(isDocPublicAt(whole, 'constructor', 'x')).toBe(true);
    });
});
