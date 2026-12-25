/**
 * @file test/unit/ready-unit-use.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the reached unit files pnpm ready runs before the push (scripts/lib/unit-use.ts):
 *   the change's own, what the last run was red for, and at most UNIT_CAP others, the closest ones.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ready-unit-use.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The browser's imports from the site root are in the graph.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { UNIT_CAP, closestUnitFiles, importGraph, importsIn, testsReaching } from '../../scripts/lib/unit-use.js';

const unit = (name: string): string => `test/unit/${name}.test.ts`;
const graph = (edges: Record<string, string[]>): Map<string, string[]> => new Map(Object.entries(edges));

describe('the imports of a source file', () => {
    it('are the relative ones it loads at run time, on one line or on several', () => {
        expect(importsIn([
            "import { a } from './a.js';",
            "import {\n  b,\n  type C,\n} from '../b.js';",
            "import d, { e } from './d.js';",
            "import * as f from './f.js';",
            "import './g.js';",
            "export { h } from './h.js';",
            "export * from './i.js';",
            // In two parts, so that check:imports-tracked does not read the sample as an import of this file.
            `const j = await ${'import'}('./j.js');`,
        ].join('\n')).sort()).toEqual(['../b.js', './a.js', './d.js', './f.js', './g.js', './h.js', './i.js', './j.js']);
    });

    it('are not types and packages', () => {
        expect(importsIn("import type { A } from './a.js';\nexport type { B } from './b.js';\nimport { readFileSync } from 'node:fs';\n")).toEqual([]);
    });
});

describe('the import graph', () => {
    it('follows a test into the browser code, relative and from the site root', () => {
        const aimeat = mkdtempSync(join(tmpdir(), 'aimeat-import-graph-'));
        try {
            const put = (path: string, text: string): void => { mkdirSync(dirname(join(aimeat, path)), { recursive: true }); writeFileSync(join(aimeat, path), text); };
            put(unit('page'), `${'import'} { page } from '../../public/views/page.js';`);
            put('public/views/page.js', `${'import'} { api } from '/js/api.js';\n${'import'} { html } from '/no-module';`);
            put('public/js/api.js', '');
            put(unit('other'), '');
            execFileSync('git', ['init', '-q'], { cwd: aimeat });
            const g = importGraph(aimeat);
            expect(g.get('public/views/page.js')).toEqual(['public/js/api.js']);
            expect([...testsReaching(g, ['public/js/api.js'])]).toEqual([unit('page')]);
        } finally { rmSync(aimeat, { recursive: true, force: true }); }
    });
});

describe('the unit files that run before the push', () => {
    // near.ts is imported by one test directly, and by the server that the many others start.
    const many = Array.from({ length: 200 }, (_, i) => unit(`server-${String(i).padStart(3, '0')}`));
    const edges = graph({
        'src/near.ts': [], 'src/other.ts': [], 'src/server.ts': ['src/near.ts', 'src/other.ts'],
        [unit('near')]: ['src/near.ts'], [unit('other')]: ['src/other.ts'],
        ...Object.fromEntries(many.map(t => [t, ['src/server.ts']])),
    });
    const files = [unit('near'), unit('other'), ...many];

    it('are all of them when they are few', () => {
        const few = [unit('near'), many[0]!];
        expect(closestUnitFiles({ files: few, changed: ['src/near.ts'], graph: edges })).toEqual({ run: few, left: [] });
    });

    it('are at most the limit, and the closest is among them', () => {
        const { run, left } = closestUnitFiles({ files, changed: ['src/near.ts'], graph: edges });
        expect(run).toHaveLength(UNIT_CAP);
        expect(run).toContain(unit('near'));
        expect([...run, ...left].sort()).toEqual([...files].sort());
    });

    it('hold a test of every changed file before two of any', () => {
        expect(closestUnitFiles({ files, changed: ['src/near.ts', 'src/other.ts'], graph: edges, cap: 2 }).run).toEqual([unit('near'), unit('other')]);
    });

    it('hold the change\'s own tests and what was red, beside the limit', () => {
        const { run } = closestUnitFiles({ files, changed: ['src/near.ts', many[150]!], graph: edges, always: [many[190]!], cap: 1 });
        expect(run).toEqual([unit('near'), many[150]!, many[190]!].sort());
    });

    it('prefer, at one distance, the test that loads the least', () => {
        const g = graph({ 'src/a.ts': [], 'src/x.ts': [], 'src/y.ts': [], [unit('a-wide')]: ['src/a.ts', 'src/x.ts', 'src/y.ts'], [unit('b-small')]: ['src/a.ts'] });
        expect(closestUnitFiles({ files: [unit('a-wide'), unit('b-small')], changed: ['src/a.ts'], graph: g, cap: 1 }).run).toEqual([unit('b-small')]);
    });

    it('are the same on the next run of the same change', () => {
        const one = closestUnitFiles({ files, changed: ['src/near.ts'], graph: edges });
        expect(closestUnitFiles({ files: [...files].reverse(), changed: ['src/near.ts'], graph: edges })).toEqual(one);
    });
});
