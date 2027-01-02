/**
 * @file test/unit/scope-vocabulary-published.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scope words that openapi.yaml publishes (`x-aimeat-scopes`) are the words the node uses:
 *   the vocabulary (Core AUTHZ-05), the words a wildcard does not cover (AUTHZ-04) and the wider words that
 *   cover a narrower one (AUTHZ-03). Three parts:
 *
 *   - each published list equals its list in the code;
 *   - the published lists are enough: a client that reads only them answers as scopeIsCovered does, for
 *     every pair of a held word and a required word;
 *   - every word a route or a tool asks is published.
 * @usage pnpm exec vitest run test/unit/scope-vocabulary-published.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (Core 2027-02).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { COVERED_BY_WIDER_WORD, SCOPES_OUTSIDE_WILDCARD, scopeIsCovered } from '../../src/utils/scope-coverage.js';
import { SCOPE_VOCABULARY } from '../../src/utils/scope-vocabulary.js';
import { packageReadScope } from '../../src/utils/package-read-scope.js';
import { APP_GRANTABLE_PATTERNS, APP_GRANTABLE_SCOPES } from '../../src/services/app-record/grant-vocabulary.js';
import { ANCHOR_SCOPES } from '../../src/services/agent-record/anchor.js';
import { TOOL_SCOPES } from '../../src/tool-catalog/scopes.js';

interface Published {
    words: string[]; app_words: string[]; connector_words: string[]; ecosystem_words: string[]; patterns: string[];
    outside_wildcard: string[]; covered_by: Record<string, string[]>;
}
const ROOT = join(import.meta.dirname, '..', '..');
const contract = parse(readFileSync(join(ROOT, '..', 'openapi.yaml'), 'utf8')) as { info: { 'x-aimeat-scopes': Published } };
const published = contract.info['x-aimeat-scopes'];
const ANY_PACKAGE = packageReadScope('<name>');
const sorted = (words: readonly string[]): string[] => [...words].sort();
const known = new Set<string>(SCOPE_VOCABULARY);

describe('the scope words in openapi.yaml are the words of the code', () => {
    it('words: the whole vocabulary an owner gives an agent', () => {
        expect(sorted(published.words)).toEqual(sorted(SCOPE_VOCABULARY));
    });

    it('app_words and patterns: what an app can hold beside them', () => {
        expect(sorted(published.app_words)).toEqual(sorted(Object.keys(APP_GRANTABLE_SCOPES).filter((w) => !known.has(w))));
        expect(published.patterns).toEqual(APP_GRANTABLE_PATTERNS.map((p) => p.pattern));
    });

    it('connector_words: what a connector\'s own credential holds beside them', () => {
        expect(published.connector_words).toEqual(ANCHOR_SCOPES.filter((w) => !known.has(w)));
    });

    it('outside_wildcard: the words only the word itself gives', () => {
        expect(sorted(published.outside_wildcard)).toEqual(sorted(SCOPES_OUTSIDE_WILDCARD));
    });

    it('covered_by: the wider words of the code, and the two that cover one data package', () => {
        expect(published.covered_by).toEqual({ ...COVERED_BY_WIDER_WORD, [ANY_PACKAGE]: ['storage:read', 'storage:*'] });
    });
});

describe('the published lists are enough to know what a held word gives', () => {
    /** Core AUTHZ-03, from the published lists alone. */
    const covers = (held: string, wanted: string): boolean => {
        if (held === wanted || published.covered_by[wanted]?.includes(held)) return true;
        if (published.outside_wildcard.includes(wanted)) return false;
        // A word of `patterns` has no domain wildcard: `*`, the word itself and its covered_by words give it.
        return held === '*' || (held === `${wanted.split(':')[0]}:*` && !published.patterns.includes(wanted));
    };
    const all = [...published.words, ...published.app_words, ...published.connector_words, ...published.ecosystem_words, ...published.patterns];
    const held = [...new Set(['*', ...all, ...all.map((w) => `${w.split(':')[0]}:*`)])];

    it('answers every pair as the node does', () => {
        const different: string[] = [];
        // The node reads a real package name, and the published pattern stands for every one.
        const real = (word: string): string => word.replace('<name>', 'open-findings');
        for (const h of held) for (const w of all) if (covers(h, w) !== scopeIsCovered([real(h)], real(w))) different.push(`${h} for ${w}`);
        expect(all.length).toBeGreaterThan(100);
        expect(different).toEqual([]);
    });

    it('a wider word covers one way only', () => {
        for (const [narrow, wide] of Object.entries(published.covered_by)) {
            for (const w of wide) expect(scopeIsCovered([narrow], w), `${narrow} must not give ${w}`).toBe(false);
        }
    });
});

describe('every word that is asked is published', () => {
    const all = new Set([...published.words, ...published.app_words, ...published.connector_words, ...published.ecosystem_words]);

    it('on the routes', () => {
        const asked = new Set<string>();
        for (const entry of readdirSync(join(ROOT, 'src', 'routes'), { recursive: true, withFileTypes: true })) {
            if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
            const text = readFileSync(join(entry.parentPath, entry.name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
            for (const call of text.matchAll(/require(?:Rest)?Scope\(\s*'([a-z-]+:[a-z-]+)'|orScope: '([a-z-]+:[a-z-]+)'/g)) asked.add((call[1] ?? call[2])!);
        }
        expect(asked.size).toBeGreaterThan(50);
        expect([...asked].filter((w) => !all.has(w))).toEqual([]);
    });

    it('on the MCP tools', () => {
        const asked = new Set(Object.values(TOOL_SCOPES).flat().filter((w): w is string => typeof w === 'string' && w.includes(':')));
        expect(asked.size).toBeGreaterThan(40);
        expect([...asked].filter((w) => !all.has(w))).toEqual([]);
    });
});
