/**
 * @file test/unit/document-save-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name a rendered invoice or quote PDF is saved under (utils/document-file-name.ts,
 *   services/finance/invoice-pdf.ts invoiceSaveName, services/quotes/internal/quote-pdf.ts quoteSaveName): the
 *   kind, the number and whose it is, in Finnish, as one legal file name with the Finnish letters
 *   whole. A draft has no number and names the day it was made.
 * @usage cd aimeat && pnpm exec vitest run test/unit/document-save-names.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — The English names of a seller outside Finland. Failed before the change.
 *   v1.0.0 — 2026-12-06 — Initial: the names were saved as "lasku-<n>.pdf" and "tarjous.pdf" before
 *     the branch, and no unit test held the new ones.
 */
import { describe, it, expect } from 'vitest';
import { documentFileName } from '../../src/utils/document-file-name.js';
import { invoiceSaveName } from '../../src/services/finance/invoice-pdf.js';
import { quoteSaveName } from '../../src/services/quotes/internal/quote-pdf.js';

const DAY = new Date(2026, 11, 5, 14, 30);

describe('documentFileName: one legal file name from the parts a service names', () => {
    it('joins the parts with a space and keeps the Finnish letters whole', () => {
        expect(documentFileName(['Tarjous', 'T-0001', 'Keittiöremontti', 'Alice Remontti Oy'], 'pdf'))
            .toBe('Tarjous T-0001 Keittiöremontti Alice Remontti Oy.pdf');
    });
    it('leaves out an empty or missing part', () => {
        expect(documentFileName(['Lasku', '', null, undefined, 'Bob Oy'], 'pdf')).toBe('Lasku Bob Oy.pdf');
    });
    it('removes the characters a file system refuses, and control characters', () => {
        expect(documentFileName(['A/B\\C:D*E?F"G<H>I|J', 'x\u0007y'], 'pdf')).toBe('A B C D E F G H I J x y.pdf');
    });
    it('folds runs of spaces into one and drops a trailing dot or space', () => {
        expect(documentFileName(['  Carol   Oy.  ', ''], 'pdf')).toBe('Carol Oy.pdf');
    });
    it('caps the stem at 120 characters', () => {
        const name = documentFileName(['x'.repeat(300)], 'pdf');
        expect(name).toBe(`${'x'.repeat(120)}.pdf`);
    });
    it('names nothing as "document" rather than ".pdf"', () => {
        expect(documentFileName(['', ' . '], 'pdf')).toBe('document.pdf');
    });
});

describe('invoiceSaveName: the kind, the number and the buyer', () => {
    const inv = (over: Record<string, unknown> = {}) => ({ type: 'invoice', invoiceNumber: '2026-3', buyer: { name: 'Bob Rakennus Oy' }, seller: { name: 'Alice Oy' }, ...over }) as never;
    it('a sent invoice: "Lasku <number> <buyer>"', () => {
        expect(invoiceSaveName(inv(), DAY)).toBe('Lasku 2026-3 Bob Rakennus Oy.pdf');
    });
    it('a credit note says so', () => {
        expect(invoiceSaveName(inv({ type: 'credit_note', invoiceNumber: '2026-4' }), DAY)).toBe('Hyvityslasku 2026-4 Bob Rakennus Oy.pdf');
    });
    it('a draft has no number and names the day it was made', () => {
        expect(invoiceSaveName(inv({ invoiceNumber: null }), DAY)).toBe('Laskuluonnos Bob Rakennus Oy 2026-12-05.pdf');
    });
    it('a seller outside Finland gets the English names, as the mail that carries the PDF is in English', () => {
        const seller = { name: 'Alice Ltd', country: 'IE' };
        expect(invoiceSaveName(inv({ seller }), DAY)).toBe('Invoice 2026-3 Bob Rakennus Oy.pdf');
        expect(invoiceSaveName(inv({ seller, type: 'credit_note' }), DAY)).toBe('Credit note 2026-3 Bob Rakennus Oy.pdf');
        expect(invoiceSaveName(inv({ seller, invoiceNumber: null }), DAY)).toBe('Draft invoice Bob Rakennus Oy 2026-12-05.pdf');
    });
});

describe('quoteSaveName: the kind, the number, the title and the seller', () => {
    const quote = (over: Record<string, unknown> = {}) => ({ quoteNumber: 'T-0001', title: 'Keittiöremontti', buyer: { name: 'Carol Koti' }, seller: { name: 'Alice Remontti Oy' }, ...over }) as never;
    it('a sent quote: "Tarjous <number> <title> <seller>"', () => {
        expect(quoteSaveName(quote(), DAY)).toBe('Tarjous T-0001 Keittiöremontti Alice Remontti Oy.pdf');
    });
    it('a quote with no title names the buyer', () => {
        expect(quoteSaveName(quote({ title: '  ' }), DAY)).toBe('Tarjous T-0001 Carol Koti Alice Remontti Oy.pdf');
    });
    it('a draft names the day it was made', () => {
        expect(quoteSaveName(quote({ quoteNumber: null }), DAY)).toBe('Tarjousluonnos Keittiöremontti 2026-12-05.pdf');
    });
});
