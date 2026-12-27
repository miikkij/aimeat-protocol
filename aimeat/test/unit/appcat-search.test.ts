/**
 * @file test/unit/appcat-search.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The search and the need groups of the new Apps view (public/views/appcat/app-search.js,
 *   app-needs.js). Designed use: a sentence in Finnish, English or Spanish finds the app that does it,
 *   in an inflected form, in any word order and across the languages of the descriptions. Failure modes:
 *   a word that fits nothing gives an empty list and not a guess, a trial app never leads the results,
 *   and an app no sign fits stands in no group, so it is found under All.
 * @usage cd aimeat && pnpm exec vitest run test/unit/appcat-search.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new Apps view).
 */
import { describe, expect, it } from 'vitest';
// @ts-expect-error a browser module under public/ with no declaration file
import { browseOrder, looksLikeTrial, readyAppsFor, searchApps, stemOf } from '../../public/views/appcat/app-search.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { NEEDS, audienceOf, inNeed, needsOf } from '../../public/views/appcat/app-needs.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { CONCEPTS } from '../../public/views/appcat/app-words.js';

interface Row { owner: string; filename: string; downloads: number; has_screenshot: boolean; open_to: string; manifest: Record<string, unknown> }
const app = (name: string, manifest: Record<string, unknown> = {}, row: Partial<Row> = {}): Row => ({
    owner: 'alice', filename: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.html`, downloads: 40, has_screenshot: true, open_to: 'anyone', ...row,
    manifest: { name, category: 'tool', tags: [], ...manifest },
});
const names = (rows: unknown[]) => (rows as Row[]).map((r) => r.manifest['name']);

const REGISTER = app('Customer Register', { description: 'A CRM for contacts, companies and deals.', tags: ['crm'] });
const BILLS = app('Bills and Due Dates', { description: 'When each bill is due.', descriptions: { fi: 'Milloin mikin lasku erääntyy.', es: 'Cuándo vence cada factura.' }, tags: ['money'] });
const SHOPPING = app('Shopping and Meals', { description: 'One shopping list for the whole home.', category: 'family', tags: ['family'] });
const DECISIONS = app('Päätöshuone', { description: 'Tiimi äänestää ja kirjaa päätöksen.', tags: ['team', 'decision'] });
const BLOCKS = app('Tower Blocks', { description: 'Falling blocks for two.', category: 'game', tags: ['game', 'arcade'] });
const JOURNAL = app('Team Journal', { description: 'A page a day, written together.', tags: ['team', 'journal'] });
const TRIAL = app('Round-trip test', { description: '' }, { downloads: 1, has_screenshot: false });
const ALL = [TRIAL, JOURNAL, BLOCKS, DECISIONS, SHOPPING, BILLS, REGISTER];

describe('the search of the Apps page', () => {
    it.each([
        ['laskut', 'lasku'], ['laskujen', 'lasku'], ['laskuja', 'lasku'],
        ['asiakkaiden', 'asiakas'], ['asiakkaille', 'asiakas'], ['asiakkaat', 'asiakas'],
        ['tarjousten', 'tarjous'], ['tarjouksia', 'tarjous'], ['seurannan', 'seuranta'], ['tiimille', 'tiimi'],
        ['invoices', 'invoice'], ['meetings', 'meeting'], ['facturas', 'factura'],
    ])('compares %s and %s as one word', (written, base) => {
        expect(stemOf(written)).toBe(stemOf(base));
    });

    it.each([
        ['laskujen', 'Bills and Due Dates'],
        ['päätöksiä', 'Päätöshuone'],
        ['pelejä', 'Tower Blocks'],
        ['ostoslista', 'Shopping and Meals'],
        ['shopping lists', 'Shopping and Meals'],
        ['customers', 'Customer Register'],
        ['facturas', 'Bills and Due Dates'],
        ['seguimiento de clientes', 'Customer Register'],
        ['decisiones del equipo', 'Päätöshuone'],
    ])('finds the app for "%s"', (sentence, name) => {
        expect(names(searchApps(sentence, ALL))[0]).toBe(name);
    });

    it('takes the words of a sentence in any order and puts the app that matches most of them first', () => {
        expect(names(searchApps('asiakkaiden ja tarjousten seuranta tiimille', ALL))[0]).toBe('Customer Register');
        expect(names(searchApps('tiimille tarjousten ja asiakkaiden seuranta', ALL))[0]).toBe('Customer Register');
    });

    it('answers an empty list for a word that fits nothing', () => {
        expect(searchApps('zzqx', ALL)).toEqual([]);
        // Two words that begin alike are not one word: a calculator is no invoice.
        expect(names(searchApps('laskimen', ALL))).not.toContain('Bills and Due Dates');
    });

    it('keeps a trial app after the others, and finds it by its own name', () => {
        expect(looksLikeTrial(TRIAL)).toBe(true);
        expect(looksLikeTrial(REGISTER)).toBe(false);
        expect(names(browseOrder(ALL)).at(-1)).toBe('Round-trip test');
        expect(names(searchApps('', ALL))).toHaveLength(ALL.length);
        expect(names(searchApps('round trip', ALL))[0]).toBe('Round-trip test');
    });

    it('offers a ready app only when it fits what is needed', () => {
        expect(names(readyAppsFor('haluan sovelluksen asiakkaiden ja tarjousten seurantaan', ALL))).toEqual(['Customer Register']);
        expect(readyAppsFor('sovellus joka laskee kasvihuoneen lämpötilan', ALL)).toEqual([]);
        expect(readyAppsFor('test', ALL)).toEqual([]);
        expect(readyAppsFor('', ALL)).toEqual([]);
    });
});

describe('the groups of the category buttons', () => {
    it('reads them from the category, the tags and the words', () => {
        expect([...needsOf(REGISTER)]).toEqual(['sales']);
        expect([...needsOf(BILLS)]).toEqual(['money']);
        expect([...needsOf(SHOPPING)]).toEqual(['own']);
        expect([...needsOf(DECISIONS)]).toEqual(['team']);
        expect(needsOf(app('Kanban', { tags: ['kanban'] })).has('work')).toBe(true);
    });

    it('keeps a game among the games only', () => {
        const trader = app('Invoice Tycoon', { category: 'game', tags: ['accounting', 'budget'] });
        expect([...needsOf(trader)]).toEqual(['games']);
        expect([...needsOf(app('My CV', { category: 'portfolio', tags: ['game-design'] }))]).not.toContain('games');
    });

    it('leaves an app no sign fits under All', () => {
        const plain = app('Aurora', { description: 'Draws light.' });
        expect(needsOf(plain).size).toBe(0);
        expect(NEEDS.filter((need: string) => inNeed(plain, need))).toEqual(['all']);
        // One word in a long text is not enough.
        expect(needsOf(app('Aurora', { description: 'Draws light, made by a team.' })).size).toBe(0);
    });

    it('says who an app is for only when the app says it', () => {
        expect(audienceOf(DECISIONS)).toBe('team');
        expect(audienceOf(SHOPPING)).toBe('family');
        expect(audienceOf(app('Plan', {}, { open_to: 'organism:abc' }))).toBe('place');
        expect(audienceOf(app('Aurora', { description: 'Good for a team.' }))).toBe('');
    });

    it('has every word in one row and every group among the buttons', () => {
        const words = CONCEPTS.flatMap((row: string[]) => row[1]!.split(' '));
        expect(words.filter((w: string, i: number) => words.indexOf(w) !== i)).toEqual([]);
        expect(CONCEPTS.map((row: string[]) => row[0]).filter((need: string | undefined) => need && need !== 'how' && !NEEDS.includes(need))).toEqual([]);
    });
});
