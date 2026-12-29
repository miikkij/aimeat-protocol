/**
 * @file test/unit/reuse-catalogue-answers-kept.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answers of the open data catalogues a node keeps for ten minutes
 *   (reuse/internal/catalogues.ts) are bounded by their size together, and an old one goes when a new one
 *   is kept. The same search within the ten minutes asks the catalogue once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-catalogue-answers-kept.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const asked: string[] = [];
let notes = '';
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string) => {
        asked.push(new URL(String(url)).searchParams.get('q')!);
        return new Response(JSON.stringify({ result: { results: [{ name: 'rents', title: 'Rents', notes, license_id: 'cc-by-4.0', resources: [] }] } }));
    },
}));
const { catalogueAnswersHeld, forgetCatalogueAnswers, searchCatalogue } = await import('../../src/services/reuse/internal/catalogues.js');

const MB = 1024 * 1024;
beforeEach(() => { asked.length = 0; notes = 'Rents by city'; forgetCatalogueAnswers(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the answers kept of the catalogues', () => {
    it('are bounded by their size, and the oldest goes first', async () => {
        notes = 'a'.repeat(MB);
        for (let i = 0; i < 100; i++) await searchCatalogue('avoindata', [`word${i}`]);
        asked.length = 0;
        await searchCatalogue('avoindata', ['word99']);
        expect(asked).toEqual([]);
        await searchCatalogue('avoindata', ['word0']);
        expect(asked).toEqual(['word0']);
        expect(catalogueAnswersHeld().bytes).toBeLessThanOrEqual(50 * MB);
    }, 30_000);

    it('go when they are too old to use, at the next one that is kept', async () => {
        for (const w of ['rent', 'water', 'traffic']) await searchCatalogue('avoindata', [w]);
        expect(catalogueAnswersHeld().answers).toBe(3);
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60_000);
        // One asked again is new again, and is not taken for the oldest.
        await searchCatalogue('avoindata', ['rent']);
        expect(catalogueAnswersHeld().answers).toBe(1);
        expect(asked).toEqual(['rent', 'water', 'traffic', 'rent']);
    });

    it('serve the same search again for ten minutes', async () => {
        const first = await searchCatalogue('avoindata', ['rent']);
        expect(first).toMatchObject([{ id: 'avoindata:rents', title: 'Rents', description: 'Rents by city' }]);
        expect(await searchCatalogue('avoindata', ['rent'])).toEqual(first);
        expect(asked).toEqual(['rent']);
    });
});
