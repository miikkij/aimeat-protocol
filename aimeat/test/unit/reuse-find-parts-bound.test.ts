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
 *   v1.0.1 — 2026-12-26 — The bound counts the rankings and the text reads bestFirst makes (a spy on
 *     purpose-match), not the milliseconds they took (check:unit-clock-bounds).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-ff406441fb).
 */
import { describe, it, expect, vi } from 'vitest';
import { bestFirst, REUSE_FIND_PARTS_MAX } from '../../src/services/reuse/internal/find.js';
import type { ReuseItem } from '../../src/services/reuse/contract.js';
import { purposeQuery } from '../../src/services/text-match/purpose-match.js';

/** The work bestFirst asks of purpose-match: one rankByPurpose per ranked part, one prepareText per item read. */
const work = vi.hoisted(() => ({ ranks: 0, reads: 0 }));
vi.mock('../../src/services/text-match/purpose-match.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../../src/services/text-match/purpose-match.js')>();
    return {
        ...real,
        rankByPurpose: ((...args: Parameters<typeof real.rankByPurpose>) => { work.ranks++; return real.rankByPurpose(...args); }) as typeof real.rankByPurpose,
        prepareText: ((...args: Parameters<typeof real.prepareText>) => { work.reads++; return real.prepareText(...args); }) as typeof real.prepareText,
    };
});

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
        const q = `forest, metsä, ${many}`;
        // The old shape ranked every part the query held (q.split(...).filter(purposeQuery), one
        // rankByPurpose each, and each ranking read every item's text again): 162 rankings here.
        const oldRanks = q.split(/[,;\n]/).filter(p => purposeQuery(p)).length;
        expect(oldRanks).toBeGreaterThan(REUSE_FIND_PARTS_MAX);
        work.ranks = 0; work.reads = 0;
        bestFirst(found, q);
        const manyWork = { ...work };
        work.ranks = 0; work.reads = 0;
        bestFirst(found, 'forest, metsä, river, joki');
        const fewWork = { ...work };
        // Bounded parts: never more rankings than the bound, so a long query ranks no more often than
        // the bound lets a normal one; an item's text is read once per search, whatever the parts.
        expect(manyWork.ranks).toBeLessThanOrEqual(REUSE_FIND_PARTS_MAX);
        expect(manyWork.ranks).toBeLessThan(oldRanks);
        expect(fewWork.ranks).toBe(4);
        expect(manyWork.reads).toBe(found.length);
        expect(fewWork.reads).toBe(found.length);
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
