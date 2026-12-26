/**
 * @file test/unit/app-function-use-meta.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description appFunctionIds reads the aimeat-functions meta of an app's HTML, and an app's HTML is
 *   the publisher's own input, so the read must stay linear: code scanning alert #1880 (js/polynomial-redos)
 *   named two inputs that ran the old pattern in quadratic time, a `<meta ` followed by many spaces and many
 *   repetitions of `name="aimeat-functions"` with no closing `>`.
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { appFunctionIds } from '../../src/services/app/internal/function-use.js';
import { cpuMs } from '../helpers/thread-cpu.js';

describe('appFunctionIds', () => {
    it('reads the ids of the aimeat-functions meta, whatever the attribute order and case', () => {
        const html = '<html><head><meta charset="utf-8"><META content="aifn:alice/rate-offer, aifn:alice/summarise bogus" NAME=\'aimeat-functions\'></head></html>';
        expect(appFunctionIds(html)).toEqual(['aifn:alice/rate-offer', 'aifn:alice/summarise']);
    });

    it('skips other meta tags and gives nothing without the meta', () => {
        expect(appFunctionIds('<meta name="description" content="aifn:alice/rate-offer"><p>hi</p>')).toEqual([]);
        expect(appFunctionIds('<metadata name="aimeat-functions" content="aifn:alice/rate-offer">')).toEqual([]);
        expect(appFunctionIds('<meta name="x"><meta name="aimeat-functions" content="aifn:bob/one-two">')).toEqual(['aifn:bob/one-two']);
    });

    it('stays linear on the inputs the alert named', () => {
        const inputs = [
            '<meta ' + ' '.repeat(60_000),
            '<meta name="aimeat-functions"' + ' name="aimeat-functions"'.repeat(6_000),
            '<meta '.repeat(20_000) + '>',
        ];
        for (const input of inputs) {
            expect(cpuMs(() => appFunctionIds(input))).toBeLessThan(250);
        }
    });
});
