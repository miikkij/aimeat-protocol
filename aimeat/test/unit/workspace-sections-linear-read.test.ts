/**
 * @file workspace-sections-linear-read.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading a stored section index takes time in proportion to its size (security audit
 *   2026-12-13, F-8f628ee7ce). A workspace restore wrote an archive's index at any size, and every read
 *   of the workspace repairs the index it reads (readStoredSections, normalizeSectionTree). The repair
 *   walked every parent chain once per cycle, so an index of a long chain followed by many two-section
 *   cycles cost the cube of its size and held the event loop. Here the same index shape is read at two
 *   sizes, n and 4n: a cubic read takes about 64 times as long for the larger one, a linear read about
 *   four times. The use kept: a cycle is still broken and every other parent link is kept.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-sections-linear-read.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-14 — Both reads are timed in the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-13 — Initial (security audit 2026-12-13, F-8f628ee7ce).
 */
import { describe, it, expect } from 'vitest';
import { readStoredSections, storedSectionsBoundError, MAX_SECTIONS } from '../../src/services/workspace/operations/sections.js';
import { cpuMs } from '../helpers/thread-cpu.js';

/** The shape from the finding: a parent chain of n/3 sections listed first, then n/3 two-section cycles. */
function hostileIndex(n: number): { sections: Array<{ id: string; name: string; parentId: string | null; documents: string[] }> } {
    const third = Math.floor(n / 3);
    const sections: Array<{ id: string; name: string; parentId: string | null; documents: string[] }> = [];
    for (let i = 0; i < third; i++) sections.push({ id: `c${i}`, name: `c${i}`, parentId: i + 1 < third ? `c${i + 1}` : null, documents: [] });
    for (let i = 0; i < third; i++) {
        sections.push({ id: `a${i}`, name: `a${i}`, parentId: `b${i}`, documents: [] });
        sections.push({ id: `b${i}`, name: `b${i}`, parentId: `a${i}`, documents: [] });
    }
    return { sections };
}

/** Thread CPU milliseconds one read takes; waiting for a core under parallel load is not counted. */
function timeRead(value: unknown): number {
    return cpuMs(() => readStoredSections(value));
}

describe('reading a stored section index', () => {
    it('takes time in proportion to its size, not its cube (n against 4n)', () => {
        const n = 300;
        timeRead(hostileIndex(n));                       // warm up the code path
        const small = Math.min(timeRead(hostileIndex(n)), timeRead(hostileIndex(n)));
        const large = timeRead(hostileIndex(4 * n));
        // Linear: about 4x. Cubic: about 64x. 16x plus a generous floor for a slow or busy machine.
        expect(large, `n=${n} took ${small.toFixed(1)} ms, 4n took ${large.toFixed(1)} ms`).toBeLessThan(16 * small + 150);
    }, 120_000);

    it('use kept: every cycle is broken and every other parent link stays', () => {
        const got = readStoredSections(hostileIndex(30));
        const byId = new Map(got.map(s => [s.id, s]));
        for (let i = 0; i < 10; i++) {
            expect(byId.get(`c${i}`)!.parentId).toBe(i + 1 < 10 ? `c${i + 1}` : null);
            const a = byId.get(`a${i}`)!, b = byId.get(`b${i}`)!;
            // Exactly one link of each two-section cycle is cleared, so both still show, one inside the other.
            expect([a.parentId, b.parentId].filter(p => p === null)).toHaveLength(1);
        }
        // No parent chain returns to where it started.
        for (const s of got) {
            const seen = new Set<string>([s.id]);
            let p = s.parentId;
            while (p) { expect(seen.has(p)).toBe(false); seen.add(p); p = byId.get(p)?.parentId ?? null; }
        }
    });

    it('a stored index past the size a request may send is named, one within it is not', () => {
        const many = { sections: Array.from({ length: MAX_SECTIONS + 1 }, (_, i) => ({ id: `s${i}`, name: '', parentId: null, documents: [] })) };
        expect(storedSectionsBoundError(many)).toMatch(/at most 500 sections/);
        expect(storedSectionsBoundError(hostileIndex(30))).toBeNull();
        expect(storedSectionsBoundError(null)).toBeNull();
    });
});
