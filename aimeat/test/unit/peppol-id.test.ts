/**
 * @file test/unit/peppol-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Peppol participant id check (src/utils/peppol-id.ts): the general shape, the
 *   Finnish scheme 0216 with its OVT structure and the business id's check digit, and what is stored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/peppol-id.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #5).
 */
import { describe, it, expect } from 'vitest';
import { checkPeppolId } from '../../src/utils/peppol-id.js';

const ok = (raw: unknown) => { const r = checkPeppolId(raw); return r.ok ? r.value : `refused: ${r.message}`; };

describe('checkPeppolId', () => {
    it('accepts the Finnish form Maventa\'s sending guide shows', () => {
        expect(ok('0216:003734782098')).toBe('0216:003734782098');
    });
    it('accepts an OVT code with a suffix of up to five characters', () => {
        expect(ok('0216:00373478209812345')).toBe('0216:00373478209812345');
        expect(ok('0216:003734782098123456')).toMatch(/^refused/);
    });
    it('stores the id without surrounding space and without the directory prefix', () => {
        expect(ok('  0216:003734782098 ')).toBe('0216:003734782098');
        expect(ok('iso6523-actorid-upis::0216:003734782098')).toBe('0216:003734782098');
    });
    it('refuses a Finnish id whose business id has a wrong check digit, and names the digits', () => {
        const r = checkPeppolId('0216:003712345678');
        expect(r.ok).toBe(false);
        expect(r.ok ? '' : r.message).toContain('1234567-8');
    });
    it('refuses a Finnish id that is not an OVT code', () => {
        expect(ok('0216:12345')).toMatch(/^refused/);
        expect(ok('0216:FI34782098')).toMatch(/^refused/);
    });
    it('accepts another scheme on the general shape only', () => {
        expect(ok('0088:7300010000001')).toBe('0088:7300010000001');
        expect(ok('9930:DE123456789')).toBe('9930:DE123456789');
    });
    it('refuses what is not a scheme, a colon and an identifier', () => {
        for (const bad of ['', '003734782098', '216:003734782098', '0216:', '0216: 003734782098', '0216:0037 34782098', 'abcd:123', `0216:${'1'.repeat(60)}`, 42, null]) {
            expect(checkPeppolId(bad).ok, String(bad)).toBe(false);
        }
    });
});
