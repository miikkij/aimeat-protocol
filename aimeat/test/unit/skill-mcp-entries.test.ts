/**
 * @file skill-mcp-entries.test.ts
 * @description The skill:// addresses of the MCP Skills extension (services/skill/mcp-entries.ts):
 *   every registry scope round-trips from ref to address and back, a file keeps its path, and an
 *   address that would leave a skill's folder, use an unknown prefix, carry a malformed escape or a
 *   version pin names nothing. Also the frontmatter: metadata values that are not strings are sent
 *   as their JSON text, as the spec's string map requires.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-mcp-entries.test.ts
 * @version-history
 *   v1.0.0 — 2026-11-29 — Initial (wish-skills-over-mcp-noden-skillit-mcp-n-skills-laajennuksena).
 */
import { describe, it, expect } from 'vitest';
import { parseSkillUri, skillFileUri, skillFrontmatter, skillMdUri } from '../../src/services/skill/mcp-entries.js';
import { parseSkillRef } from '../../src/services/skill/refs.js';
import type { SkillSummary } from '../../src/services/skill/types.js';

describe('skill:// addresses', () => {
    it.each([
        ['node:aimeat-writing', 'skill://node/aimeat-writing/SKILL.md'],
        ['user:alice/notes-guide', 'skill://user/alice/notes-guide/SKILL.md'],
        ['ws:org-1/ws-abc/team-guide', 'skill://ws/org-1/ws-abc/team-guide/SKILL.md'],
    ])('%s has the address %s and reads back to the same ref', (ref, uri) => {
        expect(skillMdUri(parseSkillRef(ref)!)).toBe(uri);
        expect(parseSkillUri(uri)).toEqual({ ref, path: 'SKILL.md' });
    });

    it('a file keeps its path, an escaped character included', () => {
        const ref = parseSkillRef('user:alice/notes-guide')!;
        const uri = skillFileUri(ref, 'references/Q&A notes.md');
        expect(uri).toBe('skill://user/alice/notes-guide/references/Q%26A%20notes.md');
        expect(parseSkillUri(uri)).toEqual({ ref: 'user:alice/notes-guide', path: 'references/Q&A notes.md' });
    });

    it.each([
        'skill://user/alice/notes-guide/../other/SKILL.md',
        'skill://user/alice/notes-guide/./SKILL.md',
        'skill://user/alice/notes-guide/%2E%2E/SKILL.md',
        'skill://user/alice/notes-guide/a%2Fb.md',
        'skill://user/alice/SKILL.md',
        'skill://node/aimeat-writing',
        'skill://nowhere/x/SKILL.md',
        'skill://node/aimeat-writing/%ZZ.md',
        'skill://node/aimeat-writing@1.0.0/SKILL.md',
        'skill://node/Bad_Name/SKILL.md',
        'file:///etc/passwd',
    ])('%s names nothing', (uri) => {
        expect(parseSkillUri(uri)).toBeNull();
    });
});

describe('frontmatter', () => {
    it('sends a non-string metadata value as its JSON text and leaves out an empty one', () => {
        const fm = skillFrontmatter({
            name: 'x', description: 'Use when x.', license: 'MIT',
            metadata: { audience: 'agent', entry_point: true, tags: ['a'], gone: null },
        } as unknown as SkillSummary);
        expect(fm).toEqual({ name: 'x', description: 'Use when x.', license: 'MIT', metadata: { audience: 'agent', entry_point: 'true', tags: '["a"]' } });
    });
});
