/**
 * @file test/unit/check-json-text-compare.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof that `pnpm check:json-text-compare` finds a test that compares two values as
 *   JSON text when an object can be on either side, on the two texts that went red on PostgreSQL
 *   (e2e-help test 12, nightly 2026-12-15; e2e-refusals-ai-3, nightly 2026-12-16), in the three forms
 *   it reads, and stays quiet where key order cannot differ: a list of plain literals, a literal with
 *   no `{`, a `.toContain`, and the sameJson comparison that replaced them. Also proves sameJson
 *   itself: key order no longer counts, and everything else JSON.stringify decides still does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-json-text-compare.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial, with the gate (wish-tarkistus-luokalle-jsonb-key-order-text-compare).
 */
import { describe, it, expect } from 'vitest';
import { jsonTextFindings, compareWithAllowed, allowedKey } from '../../scripts/check-json-text-compare.js';
import { sameJson, canonicalJson } from '../helpers/same-json.js';

const found = (source: string, file = 'test/e2e-x.ts'): string[] => jsonTextFindings(file, source).map(f => `${f.line} ${f.form}${f.negated ? ' not' : ''}`);

describe('check:json-text-compare finds a JSON text comparison an object can be in', () => {
    it('finds e2e-help test 12 as it was before 2026-12-15', () => {
        const old = "assert(JSON.stringify(mcpFigures) === JSON.stringify(restFigures), `the tool's figures differ from REST: ${JSON.stringify(mcpFigures)}`);";
        expect(found(old)).toEqual(['1 compare']);
    });

    it('finds e2e-refusals-ai-3 as it was before 2026-12-16', () => {
        const old = [
            'const after = (await call(owner, "GET", "/v1/themes/" + id)).body.data;',
            "assert(JSON.stringify(after.theme.styles.find((s: any) => s.id === style)) === JSON.stringify(made.body.data.theme.styles[0]), 'the style is unchanged');",
        ].join('\n');
        expect(found(old)).toEqual(['2 compare']);
    });

    it('finds !==, a JSON object literal, the vitest and node:assert forms', () => {
        const src = [
            'if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error("x");',
            "assert(JSON.stringify(row.meta) === '{\"a\":1,\"bb\":2}', 'meta');",
            'expect(JSON.stringify(evt)).toBe(JSON.stringify(sent));',
            'expect(JSON.stringify(evt)).not.toEqual(JSON.stringify(sent));',
            'assert.strictEqual(JSON.stringify(read), JSON.stringify(written));',
            'assert.notEqual(JSON.stringify(read), JSON.stringify(written), "changed");',
        ].join('\n');
        expect(found(src)).toEqual(['1 compare not', '2 compare', '3 expect', '4 expect not', '5 assert', '6 assert not']);
    });

    it('finds a list literal that holds an object, and a list of lists', () => {
        const src = [
            "assert(JSON.stringify(spaces) === JSON.stringify([{ name: 'request' }]), 'spaces');",
            "assert(JSON.stringify(pairs) === JSON.stringify([['EUR', 100]]), 'pairs');",
        ].join('\n');
        expect(found(src)).toEqual(['1 compare', '2 compare']);
    });
});

describe('check:json-text-compare stays quiet where key order cannot differ', () => {
    it('a list of plain literals, a literal with no {, an empty list', () => {
        const src = [
            "assert(JSON.stringify(scopes) === JSON.stringify(['memory:read', 'storage:read']), 'scopes');",
            "assert(JSON.stringify(ids) === '[\"a\",\"b\"]', 'ids');",
            "assert(JSON.stringify(r.body.data.unknown) === '[]', 'none');",
            'assert(JSON.stringify(n) === JSON.stringify(3), "n");',
            'assert(JSON.stringify(t) === JSON.stringify(`x-${id}`), "t");',
        ].join('\n');
        expect(found(src)).toEqual([]);
    });

    it('a part looked for, JSON text compared with itself as a literal, and sameJson', () => {
        const src = [
            "expect(JSON.stringify(logged)).not.toContain('secret');",
            "assert(JSON.stringify(a).includes(JSON.stringify(b)), 'part');",
            "assert('{\"a\":1}' === '{\"a\":1}', 'two literals');",
            "assert(sameJson(read, written), 'same');",
        ].join('\n');
        expect(found(src)).toEqual([]);
    });

    it('records where the comparison is and what it compares', () => {
        const [f] = jsonTextFindings('test/e2e-x.ts', "x(JSON.stringify(a.b) === '{\"k\":1}');");
        expect(f.left).toEqual({ text: 'a.b', literal: false });
        expect(f.right).toEqual({ text: "'{\"k\":1}'", literal: true });
        expect("x(JSON.stringify(a.b) === '{\"k\":1}');".slice(f.start, f.end)).toBe("JSON.stringify(a.b) === '{\"k\":1}'");
    });
});

describe('ALLOWED', () => {
    it('lets a named comparison stay and names an entry nothing uses', () => {
        const findings = jsonTextFindings('test/unit/y.test.ts', 'expect(JSON.stringify(sorted(x))).toBe(JSON.stringify(y));');
        const key = allowedKey(findings[0]);
        expect(compareWithAllowed(findings, { [key]: 'about key order' })).toEqual({ fresh: [], stale: [] });
        expect(compareWithAllowed([], { [key]: 'about key order' }).stale).toEqual([key]);
    });
});

describe('sameJson', () => {
    it('does not count key order, at any depth', () => {
        expect(sameJson({ a: 1, bb: { c: 2, d: [{ e: 1, f: 2 }] } }, { bb: { d: [{ f: 2, e: 1 }], c: 2 }, a: 1 })).toBe(true);
    });

    it('still counts list order, a value, a missing key and a type', () => {
        expect(sameJson([1, 2], [2, 1])).toBe(false);
        expect(sameJson({ a: 1 }, { a: 2 })).toBe(false);
        expect(sameJson({ a: 1, b: null }, { a: 1 })).toBe(false);
        expect(sameJson({ a: '1' }, { a: 1 })).toBe(false);
    });

    it('keeps what JSON.stringify decides: undefined left out, a Date as its text, NaN as null', () => {
        expect(sameJson({ a: 1, b: undefined }, { a: 1 })).toBe(true);
        const d = new Date('2026-12-16T00:00:00.000Z');
        expect(sameJson({ at: d }, { at: '2026-12-16T00:00:00.000Z' })).toBe(true);
        expect(sameJson([NaN], [null])).toBe(true);
        expect(canonicalJson(undefined)).toBeUndefined();
        expect(sameJson(undefined, undefined)).toBe(true);
    });

    it('agrees with JSON text wherever the texts were equal', () => {
        for (const v of [{ z: 1, a: [1, { y: 2, b: 3 }] }, [], 'x', 0, null, { k: { j: { i: 1 } } }]) {
            expect(sameJson(v, JSON.parse(JSON.stringify(v)))).toBe(true);
        }
    });
});
