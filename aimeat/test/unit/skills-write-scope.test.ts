/**
 * @file test/unit/skills-write-scope.test.ts
 * @description skills:write, split out of memory:write on 2026-12-04 (wish-skills-write-a-key-that-writes-
 *   skills-without-opening-all-me): a key that publishes packages, apps and their skills no longer needs a
 *   word that opens all memory. Whoever held memory:write, or memory:*, writes skills as before.
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { scopeIsCovered } from '../../src/utils/scope-coverage.js';
import { intersectScopes } from '../../src/auth/effective-scopes.js';
import { isVocabularyWord } from '../../src/utils/scope-vocabulary.js';
import { getAimeatToolDefinition as getTool } from '../../src/tool-catalog/definitions.js';

describe('skills:write, split out of memory:write', () => {
    it('is covered by memory:write, memory:*, the wildcard and itself', () => {
        for (const held of [['memory:write'], ['memory:*'], ['*'], ['skills:write'], ['skills:*']]) {
            expect(scopeIsCovered(held, 'skills:write'), held[0]).toBe(true);
        }
    });

    it('is not covered by reading memory, and it covers no memory word', () => {
        expect(scopeIsCovered(['memory:read'], 'skills:write')).toBe(false);
        for (const word of ['memory:write', 'memory:read', 'memory:delete']) expect(scopeIsCovered(['skills:write'], word), word).toBe(false);
    });

    it('at the door a token holding memory:write and a record narrowed to skills:write leaves skills:write', () => {
        expect(intersectScopes(['memory:write'], ['skills:write'])).toEqual(['skills:write']);
        expect(intersectScopes(['skills:write'], ['memory:write'])).toEqual(['skills:write']);
    });

    it('is a word of the vocabulary, and the three writing skill tools ask it', () => {
        expect(isVocabularyWord('skills:write')).toBe(true);
        for (const tool of ['aimeat_skill_publish', 'aimeat_skill_update', 'aimeat_skill_delete']) expect(getTool(tool)?.scope, tool).toBe('skills:write');
        for (const tool of ['aimeat_skill_link', 'aimeat_skill_unlink']) expect(getTool(tool)?.scope, tool).toBe('memory:write');
    });
});
