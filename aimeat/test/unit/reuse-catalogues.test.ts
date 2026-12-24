/**
 * @file test/unit/reuse-catalogues.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The open data catalogues content reuse asks: what leaves this server (the search words and
 *   nothing about the person), how their answers become items, and a catalogue the operator turned off,
 *   which no request reaches. The catalogues are stand-ins here; the shapes are those they answered on
 *   2026-12-24, an organisation's name written as JSON text inside the JSON among them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reuse-catalogues.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const asked: Array<{ url: string; init: unknown }> = [];
let answer: (url: string) => Response;
vi.mock('../../src/utils/url-validator.js', async (original) => ({
    ...(await original<Record<string, unknown>>()),
    safeFetch: async (url: string, init: unknown) => { asked.push({ url: String(url), init }); return answer(String(url)); },
}));
const { cataloguesOf, forgetCatalogueAnswers, readCatalogueItem, searchCatalogue } = await import('../../src/services/reuse/catalogues.js');

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
const dataset = {
    name: 'rent-index', title_translated: { fi: 'Vuokraindeksi', en: 'Rent index' }, notes_translated: { fi: '<b>Vuokrat</b> kaupungeittain' },
    license_id: 'CC-BY-4.0', metadata_modified: '2026-12-01T08:00:00',
    organization: { title: 'Kaupunki', title_translated: '{"fi": "Kaupungin toimiala", "en": "", "sv": ""}' },
    resources: [{ name: 'csv', format: 'csv', url: 'https://example.org/rent.csv' }, { name: 'bad', format: 'x', url: 'javascript:alert(1)' }],
};
beforeEach(() => { asked.length = 0; forgetCatalogueAnswers(); });

describe('open data catalogues', () => {
    it('sends the search words only', async () => {
        answer = () => json({ result: { results: [dataset] } });
        await searchCatalogue('avoindata', ['rent', 'vuokra']);
        expect(asked).toHaveLength(1);
        const url = new URL(asked[0]!.url);
        expect(url.hostname).toBe('avoindata.suomi.fi');
        expect([...url.searchParams.keys()].sort()).toEqual(['mm', 'q', 'rows']);
        expect(url.searchParams.get('q')).toBe('rent vuokra');
        expect(JSON.stringify((asked[0]!.init as { headers: unknown }).headers)).toBe('{"Accept":"application/json"}');
    });

    it('reads the maker, the licence and the words out of one answer', async () => {
        answer = () => json({ result: { results: [dataset, { name: '../etc' }] } });
        const items = await searchCatalogue('avoindata', ['rent']);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ id: 'avoindata:rent-index', title: 'Vuokraindeksi / Rent index', maker: 'Kaupungin toimiala', description: 'Vuokrat kaupungeittain', price: null });
        expect(items[0]!.terms).toMatchObject({ licence: 'CC-BY-4.0', attribution: true, uses: { publish: 'yes', commercial: 'yes' } });
    });

    it('a file\'s address that is no web address is left out', async () => {
        answer = () => json({ result: dataset });
        const read = await readCatalogueItem('avoindata', 'rent-index');
        expect(read!.files.map(f => f.url)).toEqual(['https://example.org/rent.csv']);
    });

    it('files under two licences give only what both give', async () => {
        const dist = (id: string) => ({ license: { id }, format: { label: 'CSV' } });
        answer = () => json({ result: { results: [{ id: 'mixed', title: { en: 'Mixed' }, distributions: [dist('CC_BY_4_0'), dist('CC_BYNC_4_0')] }] } });
        const [item] = await searchCatalogue('europa', ['mixed']);
        expect(item!.terms.uses.commercial).not.toBe('yes');
        expect(item!.terms.uses.publish).toBe('yes');
    });

    it('an error of the catalogue is an error, and no item is an empty answer', async () => {
        answer = () => json({}, 503);
        await expect(searchCatalogue('europa', ['x'])).rejects.toThrow('503');
        answer = () => json({}, 404);
        expect(await readCatalogueItem('avoindata', 'gone')).toBeNull();
    });

    it('the operator\'s list decides which are asked, and an unknown name adds none', () => {
        expect(cataloguesOf({ reuseCatalogues: ['avoindata'] } as never)).toEqual(['avoindata']);
        expect(cataloguesOf({ reuseCatalogues: [] } as never)).toEqual([]);
        expect(cataloguesOf({ reuseCatalogues: ['evil.example', 'europa'] } as never)).toEqual(['europa']);
    });
});
