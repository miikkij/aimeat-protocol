/**
 * @file test/unit/proposal-scope-check.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A proposed agent's permissions counted from the crew runtime's `crew.menu`: the runtime's
 *   own words after the proposer's ceiling, a tool's words within it, and no count at all from an answer
 *   that has no tool words.
 * @usage pnpm test -- proposal-scope-check
 * @version-history
 *   2026-12-20 — Initial (crewfive recommendation 05).
 */
import { describe, expect, it } from 'vitest';
import { definitionScopes, mergeCounted, type ProposalScopeCheck } from '../../src/services/agent/internal/proposal-scope-check.js';

// The shape crewaimeat 57bc663 answers (crew_invoke.py): required_scopes, a row per tool, the selector heads, the fields.
const MENU = {
    required_scopes: ['memory:read', 'memory:write', 'ai:use'],
    tools: [
        { id: 'memory', purpose: 'p', scopes: ['memory:read', 'memory:write'] },
        { id: 'web', purpose: 'p', scopes: [] },
        { id: 'dm', purpose: 'p', scopes: ['messages:read', 'messages:send'] },
        { id: 'schedule', purpose: 'p', scopes: ['workflow:read', 'task:write'] },
    ],
    selector_tools: { mcp: { scopes: ['mcp:use'] }, function: { scopes: ['work:request', 'ai:use'] } },
    field_scopes: { record_spaces: { scopes: ['organism:read'] } },
};
const doc = (tools: string[], extra: Record<string, unknown> = {}) => ({ agents: [{ role: 'r', tools }], tasks: [], ...extra });
const checked: ProposalScopeCheck = { checked: true, by: 'helper#alice@n', at: 't', added: [], runtime_added: [], left_out: [] };

describe('counting a definition from the runtime\'s menu', () => {
    it('adds every tool\'s words, the selector heads and a set field, each once', () => {
        expect(definitionScopes(MENU, doc(['dm', 'schedule', 'web', 'mcp:orders'], { record_spaces: [{ space: 's' }] })))
            .toEqual({ runtime: ['memory:read', 'memory:write', 'ai:use'], job: ['messages:read', 'messages:send', 'workflow:read', 'task:write', 'mcp:use', 'organism:read'] });
    });

    it('an empty field adds nothing', () => {
        expect(definitionScopes(MENU, doc(['web'], { record_spaces: [] }))?.job).toEqual([]);
    });

    it('does not count an answer without tool words (a runtime older than them)', () => {
        expect(definitionScopes({ required_scopes: ['memory:write'], tools: [{ id: 'dm', purpose: 'p' }] }, doc(['dm']))).toBeNull();
    });

    it('does not count a definition with a tool the runtime has no row for', () => {
        expect(definitionScopes(MENU, doc(['dm', 'brand_new_tool']))).toBeNull();
    });
});

describe('merging the count into the proposal', () => {
    const counted = { check: checked, runtime: ['memory:read', 'memory:write', 'ai:use'], job: ['messages:read', 'messages:send', 'mcp:use'] };

    it('an owner session gets every counted word, and the check names what was added', () => {
        const r = mergeCounted(['memory:read', 'memory:write'], counted, null);
        expect(r.scopes).toEqual(['memory:read', 'memory:write', 'ai:use', 'messages:read', 'messages:send', 'mcp:use']);
        expect(r.check).toMatchObject({ checked: true, runtime_added: ['ai:use'], added: ['messages:read', 'messages:send', 'mcp:use'], left_out: [] });
    });

    it('an agent proposer gives the runtime\'s words, and no tool word beyond its own', () => {
        const r = mergeCounted(['memory:read', 'memory:write'], counted, { scopes: ['memory:read', 'messages:read', 'messages:send'] });
        expect(r.scopes).toEqual(['memory:read', 'memory:write', 'ai:use', 'messages:read', 'messages:send']);
        expect(r.check).toMatchObject({ left_out: ['mcp:use'] });
    });

    it('an unchecked count changes nothing', () => {
        const none = { check: { checked: false as const, reason: 'no_runtime' as const, at: 't' }, runtime: [], job: [] };
        expect(mergeCounted(['memory:read'], none, null)).toEqual({ scopes: ['memory:read'], check: none.check });
    });
});
