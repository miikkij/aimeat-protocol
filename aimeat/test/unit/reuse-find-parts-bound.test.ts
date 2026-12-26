/**
 * @file test/unit/reuse-find-parts-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a reuse search between commas are alternatives (two languages at once). The
 *   query is cut to 500 characters, and every part ranked every found item again, so a query of a
 *   hundred and fifty short parts cost a hundred and fifty rankings of everything this node and the
 *   catalogues found, on the event loop every other account's requests wait on (security review
 *   portion 70, F-ff406441fb). The parts are bounded, and an item's text is read once.
 * @usage AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/reuse-find-parts-bound.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-ff406441fb).
 */
import { describe, it, expect } from 'vitest';
import { bestFirst, REUSE_FIND_PARTS_MAX } from '../../src/services/reuse/find.js';
import type { ReuseItem } from '../../src/services/reuse/contract.js';

const WORDS = ['forest', 'river', 'city', 'price', 'weather', 'school', 'traffic', 'energy', 'water', 'housing', 'sauna', 'lake'];

function item(i: number): ReuseItem {
    const a = WORDS[i % WORDS.length]!, b = WORDS[(i * 7 + 3) % WORDS.length]!;
    return {
        id: `pkg:alice/set-${i}`, title: `${a} ${b} table ${i}`, description: `Counts of ${a} and ${b} by month, region ${i % 40}`,
        kind: 'data', where: 'aimeat-local-001-dev', maker: 'alice', terms: { licence: 'CC-BY-4.0' } as never,
        price: null, updated: '2026-12-01T00:00:00.000Z',
    };
}

describe('reuse find: the alternatives of a query', () => {
    it('a query of many short parts costs no more than one of a few parts', () => {
        const found = Array.from({ length: 3000 }, (_, i) => item(i));
        const many = Array.from({ length: 160 }, (_, i) => `${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + ((i * 5) % 26))}`).join(',');
        expect(many.length).toBeLessThanOrEqual(500);
        const t0 = performance.now();
        bestFirst(found, `forest, metsä, ${many}`);
        const manyMs = performance.now() - t0;
        const t1 = performance.now();
        bestFirst(found, 'forest, metsä, river, joki');
        const fewMs = performance.now() - t1;
        // Bounded parts: within a small multiple of a normal two-language query, never a hundred times it.
        expect(manyMs).toBeLessThan(Math.max(fewMs * 8, 400));
    });

    it('a two-language query still ranks by the part an item answers best', () => {
        const both: ReuseItem = { ...item(1), id: 'pkg:alice/both', title: 'Weather forecast sääennuste', description: '' };
        const one: ReuseItem = { ...item(2), id: 'pkg:alice/one', title: 'Sääennuste', description: 'Kunnittain' };
        const order = bestFirst([both, one, ...Array.from({ length: 20 }, (_, i) => item(i + 100))], 'weather forecast, sääennuste').map(i => i.id);
        expect(order.slice(0, 2).sort()).toEqual(['pkg:alice/both', 'pkg:alice/one']);
    });

    it('a repeated part does not take the place of another part', () => {
        const target: ReuseItem = { ...item(5), id: 'pkg:alice/sauna-only', title: 'Saunat', description: 'Yleiset saunat' };
        const parts = ['metsä', 'metsä', 'joki', 'saunat'];
        // A repeated part does not take the place of another one.
        expect(bestFirst([target, item(9)], parts.join(', ')).map(i => i.id)).toContain('pkg:alice/sauna-only');
        expect(REUSE_FIND_PARTS_MAX).toBeGreaterThanOrEqual(4);
    });
});
