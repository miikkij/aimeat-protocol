/**
 * @file test/unit/package-shared-parts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A package page is a single file, so the rule of whose workspace it opens is copied into
 *   each page that needs it. The rule is written once, in packages/shared/workspace-choice.js; this test
 *   holds every installed page to that text, and to the words that the text asks for.
 * @structure the shared text in each page · its words in each language of the page
 * @usage pnpm exec vitest run test/unit/package-shared-parts.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial (security review portion 83: P83-17, P83-18).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { getExamplePackages } from '../../src/data/example-packages.js';

const SHARED = readFileSync(new URL('../../../packages/shared/workspace-choice.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Every app of a bundled package that finds a workspace by the contract in its manifest. */
const PAGES = getExamplePackages().flatMap((p) => p.components.filter((c) => c.type === 'app').map((c) => [`${p.name}/${c.id}`, String(c.content)] as const))
    .filter(([, html]) => /\bCONTRACT = '/.test(html));

describe('the rule of whose workspace a package page opens', () => {
    it('is about these pages', () => {
        expect(PAGES.map(([name]) => name).sort()).toEqual(['businesslauncher/app-back-office.html', 'company-brain/app-brain.html', 'digital-signage/app-admin']);
    });

    it.each(PAGES)('%s has the shared text once, as it is written in packages/shared', (_name, html) => {
        expect(html.split(SHARED)).toHaveLength(2);
        expect(html).not.toContain('WORKSPACE-CHOICE\n');
    });

    it.each(PAGES)('%s has the words that the text asks for, in each of its languages', (_name, html) => {
        const asked = [...new Set([...SHARED.matchAll(/\bt\('(\w+)'/g)].map((m) => m[1]))];
        expect(asked.length).toBeGreaterThan(6);
        for (const word of asked) expect(html.match(new RegExp(`\\b${word}: '`, 'g')), word).toHaveLength(3);
    });
});
