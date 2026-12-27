/**
 * @file test/unit/install-bundle-texts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `texts` block of an install bundle (services/install-set/set-texts.ts): what it may
 *   name, what is refused and with which sentence, and the bundle it gives in each language. The
 *   seeded package business-starter: Finnish and Spanish have every text a person reads, only texts
 *   differ between the languages, and each row fits its own schema.
 * @usage cd aimeat && pnpm exec vitest run test/unit/install-bundle-texts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { bundleOfComponents, parseInstallBundle, type InstallBundle } from '../../src/services/install-set/set-spec.js';
import { bundleForOwner, bundleInLanguage, MAX_TEXTS_BYTES } from '../../src/services/install-set/set-texts.js';
import { placesOfComponents } from '../../src/services/install-set/set-examples.js';
import { businessStarterPackage } from '../../src/data/business-starter-package.js';
import type { Storage } from '../../src/storage/interface.js';

type Obj = Record<string, unknown>;
const doc = (texts?: unknown, language = 'en'): Obj => ({
    spec: 'aimeat.install-bundle/1', name: 'Tool shed', packages: [], agents: [],
    organisms: [{
        key: 'shed', name: 'The shed', description: 'What we lend.',
        workspaces: [{
            key: 'tools', name: 'Tools', readme: '# Tools',
            manifest: { name: 'Tools', summary: 'The tools we lend.', language, objectTypes: [{ name: 'tool', namespace: 'shared.tools', backing: 'rows' }] },
            schemas: { 'shared.tools': { type: 'object', properties: { name: { type: 'string', maxLength: 20 }, state: { type: 'string', enum: ['in', 'out'] }, count: { type: 'integer' } } } },
            rows: { tool: [{ id: 'saw', body: { name: 'Saw', state: 'in', count: 2 } }, { id: 'drill', body: { name: 'Drill', state: 'out', count: 1 } }] },
        }],
    }],
    ...(texts === undefined ? {} : { texts }),
});
const shed = (o: unknown, lang = 'fi') => ({ [lang]: { organisms: { shed: o } } });
const tools = (w: unknown, lang = 'fi') => shed({ workspaces: { tools: w } }, lang);
const saw = (fields: unknown) => tools({ rows: { tool: { saw: fields } } });
const parsed = (raw: Obj): InstallBundle => {
    const p = parseInstallBundle(raw);
    if (!p.ok) throw new Error(p.message);
    return p.value;
};
const place = (b: InstallBundle) => b.organisms[0]!;

describe('the texts block, checked with the bundle', () => {
    it.each<[string, unknown, RegExp]>([
        ['a language AIMEAT does not have', shed({ name: 'Der Schuppen' }, 'de'), /^texts has the language "de"\. The languages are: en, fi, es\.$/],
        ['an organism the bundle does not have', { fi: { organisms: { barn: { name: 'Lato' } } } }, /^texts\.fi\.organisms has "barn"\. It can have: shed\.$/],
        ['a workspace the bundle does not have', shed({ workspaces: { books: { name: 'Kirjat' } } }), /workspaces has "books"\. It can have: tools\.$/],
        ['a space with no example rows', tools({ rows: { loan: {} } }), /rows has "loan"\. It can have: tool\.$/],
        ['a row the bundle does not have', tools({ rows: { tool: { hammer: { name: 'Vasara' } } } }), /rows\.tool has "hammer"\. It can have: saw, drill\.$/],
        ['a field the row does not have', saw({ colour: 'punainen' }), /rows\.tool\.saw has "colour"\. It can have: name, state, count\.$/],
        ['a field that holds a number', saw({ count: '3' }), /saw\.count: the row has no text there/],
        ['a field whose values the schema lists', saw({ state: 'sisällä' }), /saw\.state is a value its schema fixes/],
        ['a text that is not a string', saw({ name: 7 }), /saw\.name is a text of 1 to 20 characters\.$/],
        ['a text longer than its schema allows', saw({ name: 'x'.repeat(21) }), /saw\.name is a text of 1 to 20 characters\.$/],
        ['an empty name', shed({ name: '  ' }), /shed\.name is a text of 1 to 200 characters\.$/],
        ['a readme longer than a readme may be', tools({ readme: 'x'.repeat(20001) }), /readme is a text of 1 to 20000 characters\.$/],
        ['a key of the bundle that is not a text', tools({ schemas: {} }), /tools has "schemas"\. It can have: name, summary, readme, rows\.$/],
        ['a language that is not an object', { fi: 'Vaja' }, /^texts\.fi is an object\.$/],
        ['a block that is not an object', ['fi'], /^texts is an object of texts by language\.$/],
        ['more than the whole block may hold', { fi: { organisms: { shed: { name: 'x'.repeat(MAX_TEXTS_BYTES) } } } }, new RegExp(`^texts is larger than ${MAX_TEXTS_BYTES} bytes\\.$`)],
    ])('refuses %s', (_what, texts, message) => {
        const p = parseInstallBundle(doc(texts));
        expect(p.ok ? 'accepted' : p.message).toMatch(message);
    });

    it('a bundle without the block parses to what it always did, and is the same in every language', () => {
        const b = parsed(doc());
        expect('texts' in b).toBe(false);
        for (const lang of ['en', 'fi', 'es'] as const) expect(bundleInLanguage(b, lang)).toBe(b);
    });
});

describe('the bundle in one language', () => {
    const full = shed({
        name: 'Vaja', description: 'Mitä lainaamme.',
        workspaces: { tools: { name: 'Työkalut', summary: 'Lainattavat työkalut.', readme: '# Työkalut', rows: { tool: { saw: { name: 'Saha' } } } } },
    });

    it('replaces the texts it has and keeps the rest, ids, numbers and values', () => {
        const source = parsed(doc(full));
        const before = JSON.stringify(source);
        const org = place(bundleInLanguage(source, 'fi'));
        const ws = org.workspaces[0]!;
        expect([org.key, org.name, org.description]).toEqual(['shed', 'Vaja', 'Mitä lainaamme.']);
        expect([ws.key, ws.name, ws.readme]).toEqual(['tools', 'Työkalut', '# Työkalut']);
        expect(ws.manifest).toMatchObject({ name: 'Työkalut', summary: 'Lainattavat työkalut.', language: 'fi' });
        expect(ws.rows).toEqual({ tool: [{ id: 'saw', body: { name: 'Saha', state: 'in', count: 2 } }, { id: 'drill', body: { name: 'Drill', state: 'out', count: 1 } }] });
        expect(JSON.stringify(source)).toBe(before);
    });

    it('a language the bundle does not have gives its English', () => {
        const english = parsed(doc(full));
        expect(place(bundleInLanguage(english, 'es')).name).toBe('The shed');
        expect(place(bundleInLanguage(english, 'en')).name).toBe('The shed');
        // Written in Finnish, with English beside it.
        const finnish = parsed(doc(shed({ name: 'The other shed' }, 'en'), 'fi'));
        expect(place(bundleInLanguage(finnish, 'fi')).name).toBe('The shed');
        expect(place(bundleInLanguage(finnish, 'es')).name).toBe('The other shed');
    });

    it('is chosen by the account the place is made for', async () => {
        const b = parsed(doc(full));
        const storage = (locale?: string) => ({ getGHII: async () => ({ locale }), getGHIIByOwner: async () => ({ locale }) }) as unknown as Storage;
        const nameFor = async (locale?: string) => place(await bundleForOwner(storage(locale), 'alice@node', b)).name;
        expect(await nameFor('fi')).toBe('Vaja');
        expect(await nameFor('fi-FI')).toBe('Vaja');
        for (const other of [undefined, '', 'en', 'sv']) expect(await nameFor(other)).toBe('The shed');
        // No account at all.
        expect(place(await bundleForOwner({ getGHII: async () => null } as unknown as Storage, 'bob@node', b)).name).toBe('The shed');
    });
});

describe('business-starter', () => {
    const components = businessStarterPackage().components as Array<{ type: string; content: string }>;
    const parsedStarter = bundleOfComponents(components);
    if (!parsedStarter?.ok) throw new Error(`business-starter does not parse: ${parsedStarter?.message}`);
    const starter = parsedStarter.value;
    const wsIn = (lang: 'en' | 'fi' | 'es') => place(bundleInLanguage(starter, lang)).workspaces[0]!;

    it('names the place before the install as the install names it', () => {
        const names = (lang?: 'fi' | 'es') => placesOfComponents(components, lang).map(p => [p.name, p.workspaces[0]!.name, p.workspaces[0]!.example_rows]);
        expect(names()).toEqual([['My business', 'Business basics', 8]]);
        expect(names('fi')).toEqual([['Oma yritykseni', 'Yrityksen perustiedot', 8]]);
        expect(names('es')).toEqual([['Mi negocio', 'Lo básico del negocio', 8]]);
    });

    it.each(['fi', 'es'] as const)('%s has every text a person reads, and changes nothing else', (lang) => {
        const [en, own] = [wsIn('en'), wsIn(lang)];
        expect(own.readme).not.toBe(en.readme);
        // What stays in every language: how to reach somebody, and what is not a text.
        const same = new Set(['phone', 'email', 'contact']);
        for (const [space, rows] of Object.entries(en.rows!)) {
            const mine = own.rows![space]!;
            expect(mine.map(r => r.id)).toEqual(rows.map(r => r.id));
            rows.forEach((r, i) => {
                expect(Object.keys(mine[i]!.body)).toEqual(Object.keys(r.body));
                for (const [field, value] of Object.entries(r.body)) {
                    if (typeof value === 'string' && !same.has(field)) expect(mine[i]!.body[field], `${lang} ${space}/${r.id}.${field}`).not.toBe(value);
                    else expect(mine[i]!.body[field]).toEqual(value);
                }
            });
        }
        expect({ ...own.manifest, name: '', summary: '', language: '' }).toEqual({ ...en.manifest, name: '', summary: '', language: '' });
        expect(own.schemas).toEqual(en.schemas);
    });

    it.each(['en', 'fi', 'es'] as const)('every example row fits its schema in %s', (lang) => {
        const ws = wsIn(lang);
        const namespace: Record<string, string> = { business: 'shared.business', service: 'shared.services', customer: 'shared.customers' };
        for (const [space, rows] of Object.entries(ws.rows!)) {
            const fits = new Ajv2020().compile(ws.schemas![namespace[space]!]!);
            for (const r of rows) expect(fits(r.body), `${space}/${r.id}: ${JSON.stringify(fits.errors)}`).toBe(true);
        }
    });
});
