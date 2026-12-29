/**
 * @file test/unit/stored-files-owner-target.test.ts
 * @description Where a file upload lands (services/stored-files/owner-target.ts): the caller's own
 *   namespace by default; the owner's only for an agent holding storage:write-as-owner, which no
 *   wildcard and no other as-owner word carries; refused for an ecosystem app, a visitor and the
 *   anonymous principal; a no-op for a caller already in the owner's namespace.
 * @usage pnpm exec vitest run test/unit/stored-files-owner-target.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall data/owner-files-via-owner-signed-app).
 */
import { describe, it, expect } from 'vitest';
import { resolveFileWriteTarget, type FileTargetCaller } from '../../src/services/stored-files/owner-target.js';
import { scopeIsCovered, isOutsideWildcard, STORAGE_WRITE_AS_OWNER_SCOPE } from '../../src/utils/scope-coverage.js';

const BASE = 'https://node.example';
const agent = (scopes: string[]): FileTargetCaller => ({ principal: 'crew#alice@n1', ownerGhii: 'alice@n1', kind: 'agent', scopes });

describe('resolveFileWriteTarget', () => {
    it('without owner_scope the file is the caller\'s own, whatever it holds', () => {
        expect(resolveFileWriteTarget(agent([STORAGE_WRITE_AS_OWNER_SCOPE]), false, BASE)).toEqual({ gaii: 'crew#alice@n1', asOwner: false });
    });

    it('an agent holding the word lands under its own owner', () => {
        expect(resolveFileWriteTarget(agent(['storage:write', STORAGE_WRITE_AS_OWNER_SCOPE]), true, BASE)).toEqual({ gaii: 'alice@n1', asOwner: true });
    });

    it('an agent without the word is refused SCOPE_DENIED, naming the word and the agent\'s page', () => {
        const r = resolveFileWriteTarget(agent(['storage:write']), true, BASE);
        expect('deny' in r && r.deny.status).toBe(403);
        if (!('deny' in r)) throw new Error('not refused');
        expect(r.deny.code).toBe('SCOPE_DENIED');
        expect(r.deny.message).toContain(STORAGE_WRITE_AS_OWNER_SCOPE);
        expect(r.deny.details?.allow_url).toContain('agent=crew');
    });

    it('no wildcard and no other as-owner word carries it', () => {
        for (const scopes of [['*'], ['storage:*'], ['memory:write-as-owner'], ['*', 'memory:write-as-owner', 'memory:write-reserved']]) {
            const r = resolveFileWriteTarget(agent(scopes), true, BASE);
            expect('deny' in r && r.deny.code, scopes.join(',')).toBe('SCOPE_DENIED');
        }
        expect(isOutsideWildcard(STORAGE_WRITE_AS_OWNER_SCOPE)).toBe(true);
        expect(scopeIsCovered(['*'], STORAGE_WRITE_AS_OWNER_SCOPE)).toBe(false);
    });

    it('a caller already in the owner\'s namespace (in person, an app grant) gets its own namespace', () => {
        expect(resolveFileWriteTarget({ principal: 'alice@n1', ownerGhii: 'alice@n1', kind: 'owner', scopes: [] }, true, BASE)).toEqual({ gaii: 'alice@n1', asOwner: false });
        expect(resolveFileWriteTarget({ principal: 'alice@n1', ownerGhii: 'alice@n1', kind: 'app', scopes: ['storage:write'] }, true, BASE)).toEqual({ gaii: 'alice@n1', asOwner: false });
    });

    it('an ecosystem app, a visitor and the anonymous principal are refused FORBIDDEN even with the word', () => {
        const word = [STORAGE_WRITE_AS_OWNER_SCOPE];
        for (const c of [
            { principal: 'eco:news#alice@n1', ownerGhii: 'alice@n1', kind: 'ecosystem' as const, scopes: word },
            { principal: 'bob@other', ownerGhii: 'bob@n1', kind: 'visitor' as const, scopes: word, visitor: true },
            { principal: 'anon#anonymous@n1', ownerGhii: 'anonymous@n1', kind: 'agent' as const, scopes: word, anonymous: true },
        ]) {
            const r = resolveFileWriteTarget(c, true, BASE);
            expect('deny' in r && r.deny.code, c.principal).toBe('FORBIDDEN');
        }
    });
});
