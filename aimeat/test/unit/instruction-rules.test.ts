/**
 * @file test/unit/instruction-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The text rules of `pnpm check:instructions` (scripts/lib/instruction-rules.mjs), on the
 *   sentences the instruction review of 2026-11-14 found and on the ones that must pass.
 * @version-history
 *   v1.2.0 -- 2026-12-25 -- The commands and the runs removed that day are refused.
 *   v1.0.0 -- 2026-11-15 -- Initial.
 *   v1.1.0 -- 2026-12-14 -- The size ceiling of AGENTS.md (agentsSizeProblems).
 */
import { describe, expect, it } from 'vitest';
import { AGENTS_CEILING_BYTES, agentsSizeProblems, instructionPathProblems, liveCountProblems, missingAgentsRules, supersededProblems } from '../../scripts/lib/instruction-rules.mjs';

describe('a live count in CLAUDE.md', () => {
    it('refuses the counts that went stale', () => {
        expect(liveCountProblems('the **Platform Development Notes** workspace (`ws-mslunjvcgxj`, 166 documents)', 'CLAUDE.md')).toHaveLength(2);
        expect(liveCountProblems('**App Development Notes** (`ws-mslr8u99kzk`, 44).', 'CLAUDE.md')).toHaveLength(1);
        expect(liveCountProblems('so they are current: 57 live on aimeat.io', 'CLAUDE.md')).toHaveLength(1);
        expect(liveCountProblems('43 archived notes discuss MongoDB', 'CLAUDE.md')[0]).toContain('CLAUDE.md:1');
    });

    it('passes a rule, a size, a date and a small fixed number', () => {
        const fine = [
            'a subject of at most 72 characters and a body of at most 600',
            'listing every app origin passed with 2 apps and took down every app subdomain at 76',
            'Up to eight Claude Code sessions; three owners; port 40050; on 2026-11-04',
        ].join('\n');
        expect(liveCountProblems(fine, 'CLAUDE.md')).toEqual([]);
    });
});

describe('what AGENTS.md has to carry', () => {
    it('names each rule it leaves out', () => {
        expect(missingAgentsRules('# AGENTS.md\nRead CLAUDE.md.')).toHaveLength(3);
    });

    it('passes when every rule is there', () => {
        const text = '## This repository is public\nNothing names an organisation node.\nAsk first: release tags and CI builds.\n'
            + 'Finished work reaches `main` through `pnpm ready`, and nobody is asked.';
        expect(missingAgentsRules(text)).toEqual([]);
    });
});

describe('the size of AGENTS.md', () => {
    it('refuses a file over the ceiling and names the ceiling', () => {
        const problems = agentsSizeProblems(AGENTS_CEILING_BYTES + 1);
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(String(AGENTS_CEILING_BYTES));
    });

    it('passes a file at the ceiling or under it', () => {
        expect(agentsSizeProblems(AGENTS_CEILING_BYTES)).toEqual([]);
        expect(agentsSizeProblems(0)).toEqual([]);
    });
});

describe('a rule CLAUDE.md has replaced', () => {
    it('refuses the sentences that stood in AGENTS.md and the guides on 2026-11-25', () => {
        const old = [
            'then `pnpm ready` from `aimeat/`, which runs the full E2E sweep and the builds on GitHub on a',
            '`ready/<session>` branch and puts the work on `main` only when green.',
            '- **Ask first** before release tags, CI builds and the full E2E sweep (about two hours; it runs only',
            'Run `pnpm gate` once on the finished change. A green gate is what "done" needs; do not wait for',
            '| The full E2E sweep | Only when the maintainer asks for it |',
            ' *   work is finished, `pnpm gate` is what says whether it holds.',
        ].join('\n');
        const problems = supersededProblems(old, 'AGENTS.md');
        expect(problems.map((p) => p.split(' ')[0])).toEqual([
            'AGENTS.md:1', 'AGENTS.md:2', 'AGENTS.md:3', 'AGENTS.md:4', 'AGENTS.md:4', 'AGENTS.md:5', 'AGENTS.md:6',
        ]);
        expect(problems[0]).toContain('Now: `pnpm ready` runs on this machine');
    });

    it('refuses the commands and the runs that are gone since 2026-12-25', () => {
        const old = [
            '`pnpm gate` is the same picture without the push, for a look of your own.',
            '`pnpm gate:full` runs the whole unit suite.',
            '`--full` and `--no-merge` test on this machine in the old way.',
            'For a look without the push: `pnpm ready --no-merge`.',
            '| The full E2E sweep | Never by hand: `pnpm ready` runs it when the change needs it |',
            '**`pnpm ready` runs the suites the change can reach before `main`**.',
        ];
        for (const line of old) expect(supersededProblems(line, 'AGENTS.md'), line).toHaveLength(1);
        expect(supersededProblems(old[0]!, 'AGENTS.md')[0]).toContain('`pnpm test:e2e:reach`');
    });

    it('passes the rule as CLAUDE.md states it', () => {
        const now = [
            'Finished work reaches `main` through `pnpm ready`, and nobody is asked.',
            'A green `pnpm ready` is what "done" needs; never run a sweep beside it.',
            '| The full E2E sweep | Never by hand: the nightly runs it |',
            '`pnpm ready` runs no E2E suite; `pnpm test:e2e:reach --run` runs the ones the change reaches.',
            'Never add `--fresh` to be sure.',
        ].join('\n');
        expect(supersededProblems(now, 'docs/coding-guidelines/x.md')).toEqual([]);
    });
});

describe('a backticked repository path', () => {
    const tree = new Set(['scripts/git-commit.sh', 'src/tool-dispatch/index.ts', '.claude/rules']);
    const exists = (p: string) => tree.has(p);

    it('refuses a path that names nothing', () => {
        const problems = instructionPathProblems('the wrapper is in `src/cli/connect/tool-call.ts:120`.', '.claude/agents/x.md', exists);
        expect(problems).toEqual(['.claude/agents/x.md:1 names `src/cli/connect/tool-call.ts`, which is not in the repository.']);
    });

    it('passes a real path and everything that is not a path', () => {
        const text = [
            '`bash scripts/git-commit.sh <file>` and `scripts/git-commit.sh`, `src/tool-dispatch/index.ts:165`, `.claude/rules/`',
            '`https://example.com/x`, `node:aimeat-dev-session`, `user:alice/skill`, `/v1/mcp`, `~/.claude/projects`',
            '`origin/main`, `.worktrees/<name>`, `src/**/x.ts`, `{a,b}/c`, `cc-<owner>-<tag>`, `../docs/internal/`',
        ].join('\n');
        expect(instructionPathProblems(text, 'AGENTS.md', exists)).toEqual([]);
    });
});
