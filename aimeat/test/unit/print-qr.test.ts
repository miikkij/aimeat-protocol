/**
 * @file test/unit/print-qr.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.print.qr(): the picture holds the code's own squares inside its empty margin, at a
 *   whole number of pixels each, and a text that cannot be a code is refused with what to change.
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import QRCode from 'qrcode';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { qr } from '../../src/static/sdk-libs/print/qr.js';

let drawn: { width: number; height: number; black: string[] };
const before = (globalThis as any).document;

beforeEach(() => {
    drawn = { width: 0, height: 0, black: [] };
    const g = { fillStyle: '', fillRect(x: number, y: number, w: number, h: number) { if (g.fillStyle === '#000000') drawn.black.push([x, y, w, h].join()); } };
    (globalThis as any).document = { createElement: () => Object.defineProperties({ getContext: () => g, toDataURL: () => 'data:image/png;base64,x' }, {
        width: { set: (v) => { drawn.width = v; }, get: () => drawn.width }, height: { set: (v) => { drawn.height = v; }, get: () => drawn.height },
    }) };
});
afterEach(() => { (globalThis as any).document = before; });

describe('a QR code', () => {
    it('draws every dark square of the code inside a margin of four squares', () => {
        const text = 'https://lent-items.apps.example.org/#/items/42';
        expect(qr(text, { size: 200 })).toBe('data:image/png;base64,x');
        const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
        const step = drawn.width / (modules.size + 8);
        expect(Number.isInteger(step) && drawn.width >= 200 && drawn.width === drawn.height).toBe(true);
        const want: string[] = [];
        for (let y = 0; y < modules.size; y++) for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) want.push([(x + 4) * step, (y + 4) * step, step, step].join());
        expect(drawn.black).toEqual(want);
    });
    it('refuses an empty text and one that does not fit', () => {
        expect(() => qr('')).toThrow(/empty/);
        expect(() => qr('a'.repeat(4000))).toThrow(/shorter address/);
    });
});
