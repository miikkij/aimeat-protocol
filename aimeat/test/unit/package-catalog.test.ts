/**
 * @file test/unit/package-catalog.test.ts
 * @description The catalogue fields of a package (services/packages/catalogue/package-catalog.ts): the
 *   shape of aimeat-apps' catalog.json is taken as it is written, every problem is named at once, the
 *   catalogue lives in the manifest record beside `expects`, and adding one never loses what else the
 *   manifest holds.
 * @usage pnpm exec vitest run test/unit/package-catalog.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-11 — `guide`: kept per language, read back, and refused as a file name, without English or over its length.
 *   v1.0.0 — 2026-12-03 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { parseCatalog, catalogOf, manifestOf, withCatalog } from '../../src/services/packages/catalogue/package-catalog.js';
import { expectsOf } from '../../src/services/packages/compose/package-expects.js';

// aimeat-apps' example item (catalogue/sovelluskatalogi-suunnitelma.md), with `about` holding the text.
const lattice = {
    spec: 'aimeat-apps.catalog/1',
    app: 'lattice.html',
    name: { en: 'Lattice AI Sheets', fi: 'Lattice AI Sheets' },
    summary: { en: 'Spreadsheets where a cell can ask AI to summarise, sort or translate text.', fi: 'Taulukkolaskenta, jossa solu voi pyytää tekoälyä tiivistämään.' },
    about: { en: '## What you get\nFormulas that ask AI.', fi: '## Mitä saat\nKaavoja, jotka kysyvät tekoälyltä.' },
    demo: 'https://lattice-ai-sheets.apps.aimeat.io/',
    audience: ['team'],
    category: 'business',
    requires: [{ kind: 'ai', why: { en: 'AI formulas use your own AI key or OpenRouter.', fi: 'Tekoälykaavat käyttävät omaa avaintasi.' } }],
    packages: ['yrittajan-peruspaketti'],
};

describe('parseCatalog', () => {
    it('takes the catalog.json item as aimeat-apps writes it, and keeps only the catalogue fields', () => {
        const r = parseCatalog(lattice);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.catalog?.name.fi).toBe('Lattice AI Sheets');
        expect(r.catalog?.audience).toEqual(['team']);
        expect(r.catalog).not.toHaveProperty('app');
        expect(r.catalog).not.toHaveProperty('packages');
    });

    it('own-ai is a need of its own: the person\'s assistant over MCP, not a key here', () => {
        const r = parseCatalog({ ...lattice, requires: [{ kind: 'own-ai', why: { en: 'Your own assistant does the work in a chat.' } }] });
        expect(r.ok && r.catalog?.requires[0]?.kind).toBe('own-ai');
    });

    it('keeps the languages, the support, the setup help and the legal pages', () => {
        const r = parseCatalog({
            ...lattice, languages: ['fi', 'en', 'pt-BR'],
            support: { en: 'Write to support@example.org.', fi: 'Kirjoita osoitteeseen support@example.org.' },
            setup: { en: 'We set it up with you in one call.' },
            legal: [{ kind: 'privacy', url: 'https://example.org/privacy' }, { kind: 'terms', url: 'https://example.org/terms' }],
            changes: { en: 'Sheets open faster.', fi: 'Taulukot aukeavat nopeammin.' },
            stores: { en: 'Your sheets, in your shared space.', fi: 'Taulukkosi yhteisessä työtilassa.' },
        });
        expect(r.ok && r.catalog).toMatchObject({
            stores: { fi: 'Taulukkosi yhteisessä työtilassa.' },
            changes: { fi: 'Taulukot aukeavat nopeammin.' },
            languages: ['fi', 'en', 'pt-BR'], support: { fi: 'Kirjoita osoitteeseen support@example.org.' },
            setup: { en: 'We set it up with you in one call.' }, legal: [{ kind: 'privacy' }, { kind: 'terms' }],
        });
    });

    it('names a bad language tag, a legal page of an unknown kind or on http, and a support text with no English', () => {
        const r = parseCatalog({
            ...lattice, languages: ['finnish'], support: { fi: 'Vain suomeksi' },
            legal: [{ kind: 'cookies', url: 'https://example.org/c' }, { kind: 'privacy', url: 'http://example.org/p' }],
        });
        expect(r.ok).toBe(false);
        const all = r.ok ? '' : r.problems.join(' ');
        for (const bit of ['catalog.languages', 'catalog.support.en', 'catalog.legal[0].kind', 'catalog.legal[1].url']) expect(all).toContain(bit);
    });

    it('keeps the guide to taking it into use per language, and reads it back from the manifest', () => {
        const guide = { en: '1. Open the app.\n2. Connect your AI.', fi: '1. Avaa sovellus.\n2. Yhdistä tekoälysi.' };
        const r = parseCatalog({ ...lattice, guide });
        expect(r.ok && r.catalog?.guide).toEqual(guide);
        if (!r.ok || !r.catalog) throw new Error('expected a catalogue');
        expect(catalogOf(manifestOf({ cortex: [], extensions: [], packs: [] }, r.catalog))?.guide).toEqual(guide);
    });

    it('refuses a guide that names a file, has no English, or is over its length', () => {
        const r = parseCatalog({ ...lattice, guide: { en: 'guide.en.md' } });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.problems.join(' ')).toContain('catalog.guide.en names the file "guide.en.md"');
        const noEn = parseCatalog({ ...lattice, guide: { fi: 'Avaa sovellus.' } });
        expect(!noEn.ok && noEn.problems.join(' ')).toContain('catalog.guide.en is required');
        const long = parseCatalog({ ...lattice, guide: { en: 'x'.repeat(12_001) } });
        expect(!long.ok && long.problems.join(' ')).toContain('catalog.guide.en is 12001 characters, over 12000');
    });

    it('no catalogue is no error', () => {
        expect(parseCatalog(undefined)).toEqual({ ok: true, catalog: null });
        expect(parseCatalog(null)).toEqual({ ok: true, catalog: null });
    });

    it('names every problem at once: English missing, a file path in about, an unknown field, http, a bad kind', () => {
        const r = parseCatalog({
            ...lattice, name: { fi: 'Vain suomeksi' }, about: { en: 'about/en.md' }, colour: 'red',
            demo: 'http://example.org/', audience: ['everyone'], requires: [{ kind: 'money', why: { en: 'x' } }],
        });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        const all = r.problems.join(' ');
        for (const bit of ['catalog.name.en', 'about/en.md', 'catalog.colour', 'catalog.demo', 'catalog.audience', 'catalog.requires[0].kind']) {
            expect(all).toContain(bit);
        }
    });
});

describe('the manifest record', () => {
    it('holds the catalogue beside the expectations, and reads it back', () => {
        const c = parseCatalog(lattice);
        if (!c.ok || !c.catalog) throw new Error('setup');
        const m = manifestOf({ cortex: ['aimeat-cadence'], extensions: [], packs: [] }, c.catalog);
        expect(catalogOf(m)?.demo).toBe('https://lattice-ai-sheets.apps.aimeat.io/');
        expect(expectsOf(m).cortex).toEqual(['aimeat-cadence']);
        expect(manifestOf({ cortex: [], extensions: [], packs: [] }, null)).toBe('');
    });

    it('adding or removing a catalogue keeps every other key, and refuses text that is not a JSON object', () => {
        const c = parseCatalog(lattice);
        if (!c.ok || !c.catalog) throw new Error('setup');
        const base = JSON.stringify({ expects: { cortex: ['x'], extensions: [], packs: [] }, note: 'kept' });
        const added = withCatalog(base, c.catalog)!;
        expect(JSON.parse(added).note).toBe('kept');
        expect(catalogOf(added)?.name.en).toBe('Lattice AI Sheets');
        expect(JSON.parse(withCatalog(added, null)!)).toEqual(JSON.parse(base));
        expect(withCatalog('a free text manifest', c.catalog)).toBeNull();
    });
});
