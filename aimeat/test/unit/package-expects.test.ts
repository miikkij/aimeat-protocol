/**
 * @file test/unit/package-expects.test.ts
 * @description What a package names in `expects` (services/packages/compose/package-expects.ts), the
 *   `packages` list in particular: only well-formed group ids are kept, the list is absent when empty so
 *   a package that names none keeps the manifest bytes it had, and the manifest builders keep it.
 * @usage pnpm exec vitest run test/unit/package-expects.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (expects.packages).
 */
import { describe, it, expect } from 'vitest';
import { expectsOf, hasExpects, manifestWithExpects } from '../../src/services/packages/compose/package-expects.js';
import { manifestOf } from '../../src/services/packages/catalogue/package-catalog.js';

const empty = { cortex: [], extensions: [], packs: [] };

describe('expects.packages', () => {
    it('keeps group ids of the form name::author, once each, and drops anything else', () => {
        const e = expectsOf(JSON.stringify({ expects: { ...empty, packages: ['core::alice', 'core::alice', 'no-author', '::alice', 'a::b::c', 'with space::alice', 42] } }));
        expect(e.packages).toEqual(['core::alice']);
    });

    it('is absent when the package names none, so the manifest has no packages key', () => {
        const e = expectsOf(JSON.stringify({ expects: { ...empty, cortex: ['kit'] } }));
        expect('packages' in e).toBe(false);
        expect(manifestWithExpects(e)).toBe(JSON.stringify({ expects: { ...empty, cortex: ['kit'] } }));
    });

    it('alone is something to write, and the manifest builders keep it', () => {
        const only = { ...empty, packages: ['core::alice'] };
        expect(hasExpects(only)).toBe(true);
        expect(hasExpects(empty)).toBe(false);
        expect(expectsOf(manifestWithExpects(only)).packages).toEqual(['core::alice']);
        expect(expectsOf(manifestOf(only, null)).packages).toEqual(['core::alice']);
    });

    it('keeps at most 20', () => {
        const many = Array.from({ length: 30 }, (_, i) => `p${i}::alice`);
        expect(expectsOf({ expects: { packages: many } }).packages).toHaveLength(20);
    });
});
