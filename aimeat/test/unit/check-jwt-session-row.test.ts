/**
 * @file test/unit/check-jwt-session-row.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof that `pnpm check:jwt-session-row` finds a token minted with a session id in a
 *   function that writes no session row (the shape the ecosystem-app and device-authorization mints
 *   had before their fixes), and stays quiet when the same function writes the row, when the mint
 *   passes no session id, and when the row is renewed by refresh rotation.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-jwt-session-row.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial, with the gate (pitfall review 2026-12-16, group A item 3).
 */
import { describe, it, expect } from 'vitest';
import { sessionRowFindings } from '../../scripts/check-jwt-session-row.js';

const found = (src: string): string[] => sessionRowFindings('src/routes/x.ts', src).map(f => `${f.line} ${f.unit}`);

describe('check:jwt-session-row', () => {
    it('finds a mint with a session id and no row, as the ecosystem-app token was', () => {
        const old = [
            'async function mintAppToken(owner: string) {',
            '  const sessionId = randomUUID();',
            "  return issueJWT({ sub: 'eco:x#' + owner, owner, node: 'n', roles: ['agent'] }, 3600, sessionId);",
            '}',
        ].join('\n');
        expect(found(old)).toEqual(['3 mintAppToken']);
    });

    it('names an arrow function by its variable and a method by its name', () => {
        const src = [
            'const approve = async () => { await issueJWT(p, 60, sid); };',
            'class A { async grant() { await issueJWT(p, 60, sid); } }',
        ].join('\n');
        expect(found(src)).toEqual(['1 approve', '2 grant']);
    });

    it('is quiet when the same function writes the row, renews it, or passes no session id', () => {
        const src = [
            'async function a() { await storage.createSession({ sessionId }); return issueJWT(p, 60, sessionId); }',
            'async function b() { await storage.createOwnerSession({ sessionId }); return issueJWT(p, 60, sessionId); }',
            'async function c() { await storage.rotateSessionRefresh(sessionId, u); return issueJWT(p, 60, sessionId); }',
            'async function d() { return issueJWT(p, 60); }',
        ].join('\n');
        expect(found(src)).toEqual([]);
    });

    it('reads a mint inside a comment or a string as nothing', () => {
        expect(found("// issueJWT(p, 60, sid)\nconst s = 'issueJWT(p, 60, sid)';")).toEqual([]);
    });
});
