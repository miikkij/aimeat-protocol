/**
 * @file test/unit/seeded-text.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The texts AIMEAT ships in English and stores as data (the bundled packages, the AI
 *   functions, the basic agents) in the reader's language. The locale files: every shipped text has a
 *   `seeded.*` key, its English value is the shipped text to the letter (public/js/services/seeded-text.js
 *   compares the two, so one changed word would show the English again), Finnish and Spanish have it,
 *   and no key is left behind by a text that is gone. The helper: the shipped text is translated, a
 *   text its owner changed and a text without a key are shown as stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/seeded-text.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The outcome and the prompts of a package's sheet are shipped texts too.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { getExamplePackages } from '../../src/data/example-packages.js';
import { BASIC_AGENTS } from '../../src/data/basic-agents.js';
import { sheetOfManifest } from '../../src/services/packages/compose/package-sheet.js';

function flatten(o: Record<string, unknown>, p = '', out: Record<string, string> = {}): Record<string, string> {
    for (const [k, v] of Object.entries(o)) {
        const key = p ? `${p}.${k}` : k;
        if (v && typeof v === 'object') flatten(v as Record<string, unknown>, key, out); else out[key] = String(v);
    }
    return out;
}
const locale = (lang: string) => flatten(JSON.parse(readFileSync(new URL(`../../locales/${lang}.json`, import.meta.url), 'utf8')) as Record<string, unknown>);
const files: Record<string, Record<string, string>> = { en: locale('en'), fi: locale('fi'), es: locale('es') };

const FUNCTIONS_PACKAGE = 'aimeat-functions';
interface ShippedFunction {
    name: string; title: string; summary: string; situation: string;
    input: { properties: Record<string, { description?: string }> }; dataMap: { what: string; usedFor: string };
}
const functions: ShippedFunction[] = getExamplePackages().find((p) => p.name === FUNCTIONS_PACKAGE)!
    .components.map((c) => JSON.parse(c.content) as ShippedFunction);

/** Every shipped text a person reads, by its key. */
function shippedTexts(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const p of getExamplePackages()) {
        const key = `seeded.package.${p.name}`;
        out[`${key}.title`] = p.templateListing.title;
        out[`${key}.summary`] = p.description;
        out[`${key}.description`] = p.templateListing.description;
        const sheet = sheetOfManifest(p.manifest);
        if (sheet.outcome) out[`${key}.sheet.outcome`] = sheet.outcome;
        sheet.prompts.forEach((prompt, i) => { out[`${key}.sheet.prompt.${i + 1}`] = prompt; });
        // A part of the functions package is a function, whose title is its label.
        if (p.name !== FUNCTIONS_PACKAGE) for (const c of p.components) out[`${key}.part.${c.id}`] = c.label;
    }
    for (const f of functions) {
        const key = `seeded.fn.${f.name}`;
        out[`${key}.title`] = f.title;
        out[`${key}.summary`] = f.summary;
        out[`${key}.situation`] = f.situation;
        out[`${key}.usedFor`] = f.dataMap.usedFor;
        for (const [field, schema] of Object.entries(f.input.properties)) if (schema.description) out[`${key}.in.${field}`] = schema.description;
    }
    for (const a of BASIC_AGENTS) out[`seeded.agent.${a.name}.description`] = a.description;
    return out;
}
const shipped = shippedTexts();

describe('the seeded.* keys of the locale files', () => {
    it('reads the shipped definitions', () => {
        expect(functions).toHaveLength(10);
        expect(Object.keys(shipped).length).toBeGreaterThan(80);
    });

    it('en is the shipped text to the letter', () => {
        const differs = Object.entries(shipped).filter(([k, text]) => files.en[k] !== text).map(([k]) => k);
        expect(differs).toEqual([]);
    });

    it.each(['fi', 'es'])('%s has every text, in its own words', (lang) => {
        const missing = Object.entries(shipped).filter(([k, text]) => !files[lang][k]?.trim() || files[lang][k] === text).map(([k]) => k);
        expect(missing).toEqual([]);
    });

    it.each(['en', 'fi', 'es'])('%s has no key whose text is no longer shipped', (lang) => {
        expect(Object.keys(files[lang]).filter((k) => k.startsWith('seeded.') && !(k in shipped))).toEqual([]);
    });

    it('a function\'s data map says what its summary says, so the page shows it with the same key', () => {
        expect(functions.filter((f) => f.dataMap.what !== f.summary).map((f) => f.name)).toEqual([]);
    });
});

vi.mock('/js/i18n.js', () => ({
    t: (k: string) => files.fi[k] ?? files.en[k] ?? k,
    tEn: (k: string) => files.en[k] ?? k,
}));
// @ts-expect-error a browser module under public/ with no declaration file
const { packageText, packageName, packageSummary, packagePart, packageSheetText, functionText, basicAgentText } = await import('../../public/js/services/seeded-text.js');

describe('seeded-text.js', () => {
    const iam = getExamplePackages().find((p) => p.name === 'aimeat-iam')!;

    it('shows the shipped text in the page\'s language, for the bundled copy and a person\'s own copy', () => {
        for (const group of ['aimeat-iam::system', 'aimeat-iam::alice', 'aimeat-iam']) {
            expect(packageText(group, 'title', iam.templateListing.title)).toBe(files.fi['seeded.package.aimeat-iam.title']);
        }
        expect(packageSummary('aimeat-iam::system', iam.description)).toBe(files.fi['seeded.package.aimeat-iam.summary']);
        expect(packageSummary('aimeat-iam::system', iam.templateListing.description)).toBe(files.fi['seeded.package.aimeat-iam.description']);
        expect(packagePart('businesslauncher::system', 'app-shop.html', 'Shop')).toBe(files.fi['seeded.package.businesslauncher.part.app-shop.html']);
        expect(packagePart('aimeat-functions::system', 'classify', 'Classify a text')).toBe(files.fi['seeded.fn.classify.title']);
        expect(functionText('aifn:alice@node/classify', 'in.text', 'The text to classify.')).toBe(files.fi['seeded.fn.classify.in.text']);
        expect(basicAgentText('concierge', BASIC_AGENTS.find((a) => a.name === 'concierge')!.description)).toBe(files.fi['seeded.agent.concierge.description']);
    });

    it('shows the sheet of a bundled package in the page\'s language, and a changed prompt as stored', () => {
        const starter = getExamplePackages().find((p) => p.name === 'business-starter')!;
        const sheet = sheetOfManifest(starter.manifest);
        expect(sheet.prompts).toHaveLength(2);
        const key = 'seeded.package.business-starter.sheet';
        expect(packageSheetText('business-starter::system', sheet)).toEqual({
            outcome: files.fi[`${key}.outcome`], prompts: [files.fi[`${key}.prompt.1`], files.fi[`${key}.prompt.2`]],
        });
        expect(packageSheetText('business-starter::alice', { outcome: 'Ours.', prompts: ['Show our prices.'] })).toEqual({ outcome: 'Ours.', prompts: ['Show our prices.'] });
        expect(packageSheetText('bobs-package::bob', undefined).prompts).toEqual([]);
    });

    it('names a bundled package by its title when the record holds only its identifier', () => {
        for (const p of getExamplePackages()) {
            expect(packageName(`${p.name}::system`, p.name)).toBe(files.fi[`seeded.package.${p.name}.title`]);
        }
        expect(packageName('digital-signage::alice', 'digital-signage')).toBe('digital-signage');
        expect(packageName('digital-signage::system', 'Our screens')).toBe('Our screens');
        expect(packageName('bobs-package::system', 'bobs-package')).toBe('bobs-package');
    });

    it('shows a text its owner or author changed as stored', () => {
        expect(packageText('aimeat-iam::alice', 'title', 'Our roles')).toBe('Our roles');
        expect(packageSummary('aimeat-iam::alice', `${iam.description} Changed.`)).toBe(`${iam.description} Changed.`);
        expect(functionText('aifn:alice@node/classify', 'title', 'Sort our tickets')).toBe('Sort our tickets');
        expect(basicAgentText('concierge', 'Answers the phone.')).toBe('Answers the phone.');
    });

    it('shows a text without a key, and an empty one, as stored', () => {
        expect(packageText('bobs-package::bob', 'title', 'Bob\'s package')).toBe('Bob\'s package');
        expect(functionText('ext:classify:run', 'title', 'Classify a text')).toBe('Classify a text');
        expect(functionText('aifn:alice@node/classify', 'in.other', 'Another field')).toBe('Another field');
        expect(basicAgentText('concierge', '')).toBe('');
        expect(packageText('', 'title', undefined)).toBeUndefined();
    });
});
