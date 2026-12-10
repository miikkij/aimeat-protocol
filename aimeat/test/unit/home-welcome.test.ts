/**
 * @file home-welcome.test.ts
 * @description Unit tests for the new account's welcome (src/services/home/welcome.ts): it is open
 *   for a new account until a record says `acknowledged: true`, never for an account older than
 *   WELCOME_DAYS, and a record with any other value keeps it open.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-welcome.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-10 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { deriveWelcome, welcomeHandbookSection, WELCOME_DAYS, WELCOME_KEY } from '../../src/services/home/welcome.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const newAccount = new Date(NOW - DAY).toISOString();
const oldAccount = new Date(NOW - (WELCOME_DAYS + 1) * DAY).toISOString();
const rec = (value: unknown) => ({ value, ownerGaii: 'claude#alice@node-1', updatedAt: '2026-12-10T11:00:00Z' });

describe('deriveWelcome', () => {
    it('is open for a new account with no record', () => {
        expect(deriveWelcome(null, newAccount, NOW)).toEqual({ open: true, acknowledgedAt: null, acknowledgedBy: null });
    });

    it('closes on acknowledged: true and names the writer and the time', () => {
        const w = deriveWelcome(rec({ acknowledged: true, acknowledged_at: '2026-12-10T10:30:00Z' }), newAccount, NOW);
        expect(w).toEqual({ open: false, acknowledgedAt: '2026-12-10T10:30:00Z', acknowledgedBy: 'claude#alice@node-1' });
    });

    it('takes the record time when the AI left out acknowledged_at', () => {
        expect(deriveWelcome(rec({ acknowledged: true }), newAccount, NOW).acknowledgedAt).toBe('2026-12-10T11:00:00Z');
    });

    it('stays open on a record that does not say acknowledged: true', () => {
        for (const value of [{ acknowledged: false }, { acknowledged: 'true' }, {}, 'acknowledged', [true], null]) {
            expect(deriveWelcome(rec(value), newAccount, NOW).open).toBe(true);
        }
    });

    it('is never open for an account older than the window', () => {
        expect(deriveWelcome(null, oldAccount, NOW).open).toBe(false);
    });

    it('treats an account without a readable creation time as new', () => {
        expect(deriveWelcome(null, null, NOW).open).toBe(true);
        expect(deriveWelcome(null, 'not a date', NOW).open).toBe(true);
    });
});

describe('welcomeHandbookSection', () => {
    it('names the home address, the record key and the value to write', () => {
        const text = welcomeHandbookSection('https://node.example/v1/home');
        expect(text).toContain('https://node.example/v1/home');
        expect(text).toContain(`\`${WELCOME_KEY}\``);
        expect(text).toContain('"acknowledged": true');
        expect(text).toContain('aimeat_memory_write');
    });
});
