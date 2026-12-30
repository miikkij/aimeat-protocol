/**
 * @file test/unit/stored-value.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds the readers of values of unknown origin (src/utils/stored-value.ts): none throws,
 *   whatever it is given, and each answers only its own type and size.
 * @usage pnpm exec vitest run test/unit/stored-value.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { describe, expect, it } from 'vitest';
import {
    cutText, dateValue, flagValue, listValue, numberValue, objectValue, oneOfValue, textList, textValue, wholeValue,
} from '../../src/utils/stored-value.js';

const JUNK: unknown[] = [
    undefined, null, true, 0, -1, 1.5, NaN, Infinity, 1e300, '', 'x'.repeat(100_000), [], [null], [[[]]], {},
    { toString: 5, valueOf: 5 }, Object.create(null), '𝕏'.repeat(300), '\ud800', '我能吞下玻璃而不傷身體', () => 1, Symbol('x'),
];

describe('readers of values of unknown origin', () => {
    it('never throw', () => {
        for (const v of JUNK) {
            expect(() => {
                objectValue(v); textValue(v, 10); cutText(v, 10); numberValue(v); wholeValue(v); flagValue(v);
                oneOfValue(v, ['a', 'b']); dateValue(v); listValue(v, 3, (x) => x); textList(v, 3, 10);
            }).not.toThrow();
        }
    });

    it('take a text of the right length and no other', () => {
        expect(textValue('我能吞下玻璃', 10)).toBe('我能吞下玻璃');
        expect(textValue('', 10)).toBeUndefined();
        expect(textValue('x'.repeat(11), 10)).toBeUndefined();
        expect(textValue(5, 10)).toBeUndefined();
    });

    it('cut a text without splitting a character', () => {
        expect(cutText('abcdef', 3)).toBe('abc');
        expect(cutText('ab𝕏', 3)).toBe('ab');
        expect(cutText('ab𝕏', 4)).toBe('ab𝕏');
        expect(cutText('', 4)).toBe('');
    });

    it('take a finite number within its limits', () => {
        expect(numberValue(1.5, 0, 2)).toBe(1.5);
        expect(numberValue('1', 0, 2)).toBeUndefined();
        expect(numberValue(1e300)).toBeUndefined();
        expect(wholeValue(1.5)).toBeUndefined();
        expect(wholeValue(-1)).toBeUndefined();
        expect(wholeValue(0)).toBe(0);
    });

    it('take a word of the list, a flag and a time', () => {
        expect(oneOfValue('a', ['a', 'b'])).toBe('a');
        expect(oneOfValue('c', ['a', 'b'])).toBeUndefined();
        expect(flagValue(1)).toBeUndefined();
        expect(flagValue(false)).toBe(false);
        expect(dateValue('2026-12-30T20:00:00.000Z')).toBe('2026-12-30T20:00:00.000Z');
        expect(dateValue('soon')).toBeUndefined();
        expect(dateValue(5)).toBeUndefined();
    });

    it('leave out the items that do not fit and stop at the limit', () => {
        expect(textList(['a', 5, null, 'b', 'c'], 2, 10)).toEqual(['a', 'b']);
        expect(textList('a', 2, 10)).toBeUndefined();
    });
});
