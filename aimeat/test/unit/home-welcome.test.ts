/**
 * @file home-welcome.test.ts
 * @description Unit tests for the new account's welcome (src/services/home/welcome.ts): it is open
 *   for a new account until a record says `acknowledged: true`, never for an account older than
 *   WELCOME_DAYS, and a record with any other value keeps it open. Also the one start message of the
 *   new home (src/services/welcome/start-message.ts), which writes the same record.
 * @usage cd aimeat && pnpm exec vitest run test/unit/home-welcome.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — newAccount, and the start message in three languages.
 *   v1.0.0 — 2026-12-10 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { deriveWelcome, welcomeHandbookSection, WELCOME_DAYS, WELCOME_KEY } from '../../src/services/home/welcome.js';
import { buildStartMessage } from '../../src/services/welcome/start-message.js';
import { HELLO_MCP_KEY } from '../../src/services/node-docs/hello-mcp.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const newAccount = new Date(NOW - DAY).toISOString();
const oldAccount = new Date(NOW - (WELCOME_DAYS + 1) * DAY).toISOString();
const rec = (value: unknown) => ({ value, ownerGaii: 'claude#alice@node-1', updatedAt: '2026-12-10T11:00:00Z' });

describe('deriveWelcome', () => {
    it('is open for a new account with no record', () => {
        expect(deriveWelcome(null, newAccount, NOW)).toEqual({ open: true, acknowledgedAt: null, acknowledgedBy: null, newAccount: true });
    });

    it('closes on acknowledged: true and names the writer and the time', () => {
        const w = deriveWelcome(rec({ acknowledged: true, acknowledged_at: '2026-12-10T10:30:00Z' }), newAccount, NOW);
        expect(w).toEqual({ open: false, acknowledgedAt: '2026-12-10T10:30:00Z', acknowledgedBy: 'claude#alice@node-1', newAccount: true });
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
        expect(deriveWelcome(null, oldAccount, NOW).newAccount).toBe(false);
        expect(deriveWelcome(rec({ acknowledged: true }), oldAccount, NOW).newAccount).toBe(false);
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

describe('buildStartMessage', () => {
    const config = { nodeId: 'node-1', baseUrl: 'https://node.example/' } as any;

    it('asks for the proof, the acknowledgement and the interview, in that order, in every language', () => {
        const texts = ['en', 'fi', 'es'].map((lang) => buildStartMessage(config, { lang }));
        expect(new Set(texts).size).toBe(3);
        for (const text of texts) {
            const at = [HELLO_MCP_KEY, 'aimeat_handbook_get', WELCOME_KEY, 'aimeat-guided-journey'].map((w) => text.indexOf(w));
            expect(at.every((i) => i > 0)).toBe(true);
            expect([...at].sort((a, b) => a - b)).toEqual(at);
            expect(text).toContain('"acknowledged": true');
            expect(text).toContain('https://node.example');
            expect(text).not.toContain('https://node.example/ ');
        }
    });

    it('writes a language it does not have in English', () => {
        expect(buildStartMessage(config, { lang: 'sv' })).toBe(buildStartMessage(config, { lang: 'en' }));
    });
});
