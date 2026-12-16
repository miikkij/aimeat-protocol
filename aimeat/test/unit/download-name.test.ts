/**
 * @file test/unit/download-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description downloadNameOf (public/js/utils.js): the name a page gives a file it fetched with the
 *   session and hands over itself, read from the answer's Content-Disposition the node wrote: the
 *   RFC 5987 form first (`filename*=UTF-8''…`, the Finnish letters whole), then the plain form, then
 *   the page's own fallback.
 * @usage cd aimeat && pnpm exec vitest run test/unit/download-name.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-06 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';

/* utils.js reaches format.js, display-prefs.js, api.js and auth.js, which read `window` and subscribe
   to an event at module scope; nothing is fetched at import time, so the stubs only have to exist. */
const noop = () => {};
Object.assign(globalThis, {
    addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    document: { documentElement: { lang: '', getAttribute: () => null }, querySelector: () => null },
});
(globalThis as unknown as { window: unknown }).window = globalThis;

let downloadNameOf: (response: unknown, fallback: string) => string;
beforeAll(async () => {
    // @ts-expect-error a browser module under public/ with no declaration file
    ({ downloadNameOf } = await import('../../public/js/utils.js') as { downloadNameOf: typeof downloadNameOf });
});

const answer = (disposition: string | null) => ({ headers: { get: (k: string) => (k === 'Content-Disposition' ? disposition : null) } });

describe('downloadNameOf: the name the node gave a fetched file', () => {
    it('reads the RFC 5987 form, with the Finnish letters whole', () => {
        const name = 'Tarjous T-0001 Keittiöremontti Alice Remontti Oy.pdf';
        expect(downloadNameOf(answer(`attachment; filename="Tarjous T-0001 Keittioremontti Alice Remontti Oy.pdf"; filename*=UTF-8''${encodeURIComponent(name)}`), 'x.pdf')).toBe(name);
    });
    it('reads the plain quoted form when there is no RFC 5987 form', () => {
        expect(downloadNameOf(answer('attachment; filename="Lasku 2026-3 Bob Oy.pdf"'), 'x.pdf')).toBe('Lasku 2026-3 Bob Oy.pdf');
    });
    it('reads an unquoted name', () => {
        expect(downloadNameOf(answer('attachment; filename=report.csv'), 'x.csv')).toBe('report.csv');
    });
    it('falls through to the plain form when the RFC 5987 form is not valid percent-encoding', () => {
        expect(downloadNameOf(answer('attachment; filename="plain.pdf"; filename*=UTF-8\'\'%E0%A4%A'), 'x.pdf')).toBe('plain.pdf');
    });
    it('answers the fallback when the answer names nothing, or there is no answer', () => {
        expect(downloadNameOf(answer(null), 'Lasku.pdf')).toBe('Lasku.pdf');
        expect(downloadNameOf(answer('inline'), 'Lasku.pdf')).toBe('Lasku.pdf');
        expect(downloadNameOf(undefined, 'Lasku.pdf')).toBe('Lasku.pdf');
    });
});
