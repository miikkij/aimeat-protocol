/**
 * @file test/unit/token-presets.test.ts
 * @description The access token's ready choices (services/scope/token-presets.ts) and packages:publish
 *   (wish-p-syavain-joka-saa-vain-julkaista-paketit): the read-only and assistant presets are the Agents
 *   page's presets of the same names, every preset word is a vocabulary word, the publish preset opens no
 *   memory and installs nothing, packages:write covers packages:publish, and the list a token may be
 *   given follows the node's ceiling and offers the operator's families to an operator only.
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-05 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { TOKEN_PRESETS, presetById, presetsFor, tokenScopeFamilies } from '../../src/services/scope/token-presets.js';
import { isVocabularyWord } from '../../src/utils/scope-vocabulary.js';
import { scopeIsCovered } from '../../src/utils/scope-coverage.js';
import { getAimeatToolDefinition as getTool } from '../../src/tool-catalog/definitions.js';
// The Agents page's scope model has no imports, so a unit test may execute it (its own header says so).
// @ts-expect-error a browser module under public/ with no declaration file
import { SCOPE_TEMPLATES } from '../../public/views/profile/agents/scope-model.js';

const sorted = (a: readonly string[]) => [...a].sort();

describe('token presets', () => {
    it('read-only and assistant are the Agents page presets of the same names', () => {
        expect(sorted(presetById('read-only')!.scopes)).toEqual(sorted(SCOPE_TEMPLATES.readonly));
        expect(sorted(presetById('assistant')!.scopes)).toEqual(sorted(SCOPE_TEMPLATES.standard));
    });

    it('every preset word is a word of the vocabulary', () => {
        for (const p of TOKEN_PRESETS) for (const w of p.scopes) expect(isVocabularyWord(w), `${p.id}: ${w}`).toBe(true);
    });

    it('the publish preset reaches no memory and installs nothing', () => {
        const words = presetById('publish')!.scopes;
        for (const denied of ['memory:read', 'memory:write', 'memory:delete', 'packages:write', 'storage:read', 'messages:read-as-owner']) {
            expect(scopeIsCovered(words, denied), denied).toBe(false);
        }
        for (const allowed of ['packages:publish', 'skills:write', 'publish:public']) expect(scopeIsCovered(words, allowed), allowed).toBe(true);
        expect(presetById('publish')!.expires_in).toBe(86_400);
    });

    it('an unknown id is no preset', () => {
        expect(presetById('everything')).toBeNull();
        expect(presetById(undefined)).toBeNull();
    });

    it('a preset with a word above the ceiling is not offered', () => {
        expect(presetsFor(['*']).map((p) => p.id)).toEqual(['publish', 'test-app', 'read-only', 'assistant']);
        expect(presetsFor(['memory:*', 'storage:*', 'catalogue:read', 'social:read']).map((p) => p.id)).toEqual(['test-app', 'read-only']);
    });

    it('the list follows the ceiling and offers the operator families to an operator only', () => {
        const all = tokenScopeFamilies(['*'], false).map((f) => f.family);
        expect(all).toContain('packages');
        for (const f of ['operator', 'compliance', 'site']) expect(all, f).not.toContain(f);
        expect(tokenScopeFamilies(['*'], true).map((f) => f.family)).toContain('operator');
        const narrow = tokenScopeFamilies(['memory:read', 'packages:*'], false);
        expect(narrow.map((f) => f.family)).toEqual(['memory', 'packages']);
        expect(narrow.find((f) => f.family === 'packages')!.words.map((w) => w.word)).toEqual(['packages:read', 'packages:publish', 'packages:write', 'packages:install-code']);
    });
});

describe('packages:publish, split out of packages:write', () => {
    it('is covered by packages:write, packages:*, the wildcard and itself', () => {
        for (const held of [['packages:write'], ['packages:*'], ['*'], ['packages:publish']]) expect(scopeIsCovered(held, 'packages:publish'), held[0]).toBe(true);
    });

    it('covers neither install nor app publishing', () => {
        expect(scopeIsCovered(['packages:publish'], 'packages:write')).toBe(false);
        expect(scopeIsCovered(['packages:publish'], 'app:write')).toBe(false);
        expect(scopeIsCovered(['app:write'], 'packages:publish')).toBe(false);
    });

    it('the publishing tools ask it, and the install tools still ask packages:write', () => {
        for (const t of ['aimeat_package_publish', 'aimeat_package_compose', 'aimeat_package_compose_set', 'aimeat_package_withdraw', 'aimeat_package_status_set']) {
            expect(getTool(t)?.scope, t).toBe('packages:publish');
        }
        for (const t of ['aimeat_package_install', 'aimeat_package_pull', 'aimeat_package_update']) expect(getTool(t)?.scope, t).toBe('packages:write');
    });
});
