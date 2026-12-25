/**
 * @file test/unit/check-import-cycles.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description scripts/check-import-cycles.ts refuses every file in a run-time import cycle and counts
 *   the dynamic imports that close one. The case check:deps could not see is here: a run-time cycle
 *   whose files also have a shorter path through an `import type`.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bestCuts, buildGraph, cyclicComponents, dynamicImportsInCycles, evaluate, importsOf, isServerSource,
  perhapsCyclic, readSources, shortestCycles,
} from '../../scripts/check-import-cycles.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const map = (sources: Record<string, string>): Map<string, string> => new Map(Object.entries(sources));

/** The files in a static cycle and the dynamic imports in a cycle; the filter and a full parse must agree. */
function measure(sources: Record<string, string>): { files: string[]; dynamic: string[] } {
  const s = map(sources);
  const answer = (g: ReturnType<typeof buildGraph>) => ({
    files: cyclicComponents(g, 'static').flat(),
    dynamic: dynamicImportsInCycles(g).map(e => `${e.from}>${e.to}`),
  });
  const filtered = answer(buildGraph(s));
  expect(filtered).toEqual(answer(buildGraph(s, new Set(s.keys()))));
  return filtered;
}

const DIRECT = {
  'a.ts': "import { b } from './b.js';\nexport const a = () => b;",
  'b.ts': "import { a } from './a.js';\nexport const b = () => a;",
};

describe('check:import-cycles, rule 1: static run-time cycles', () => {
  it('finds a direct cycle and leaves out a file that only imports it', () => {
    expect(measure({ ...DIRECT, 'c.ts': "import { a } from './a.js';\nexport const c = a;" }).files).toEqual(['a.ts', 'b.ts']);
  });

  it('finds nothing where the imports go one way', () => {
    expect(measure({
      'a.ts': "import { b } from './b.js';\nimport { c } from './c.js';\nexport const a = [b, c];",
      'b.ts': "import { c } from './c.js';\nexport const b = c;",
      'c.ts': 'export const c = 1;',
    })).toEqual({ files: [], dynamic: [] });
  });

  it.each([
    ['import type { A }', "import type { A } from './a.js';\nexport const b = (x: A) => x;"],
    ['import { type A }', "import { type A } from './a.js';\nexport const b = (x: A) => x;"],
    ['a plain import used only as a type', "import { A } from './a.js';\nexport const b = (x: A): A => x;"],
    ['a plain import used only in typeof, implements and an interface', "import { A } from './a.js';\nexport interface I extends A { x: typeof A }\nexport class b implements A {}"],
    ['export type', "export type { A } from './a.js';\nexport const b = 1;"],
    // Source text with a dynamic one stands in a template literal in this file: check:imports-tracked skips only those.
    ['import() as a type', `export const b = (x: import('./a.js').A) => x;`],
  ])('a cycle is broken by %s', (_name, b) => {
    const a = "import { b } from './b.js';\nexport interface A { x: number }\nexport const a = () => b;";
    expect(measure({ 'a.ts': a, 'b.ts': b })).toEqual({ files: [], dynamic: [] });
    // The same pair is a cycle as soon as b.ts takes a value.
    expect(measure({ 'a.ts': a, 'b.ts': `${b}\nimport { a } from './a.js';\nexport const take = () => a();` }).files).toEqual(['a.ts', 'b.ts']);
  });

  it('finds a run-time cycle whose files also have a shorter path through a type-only import', () => {
    // Run time: a -> b -> c -> d -> a. Each file also has an `import type` of the file before it, so
    // each import has a shorter path back that is not run-time. dependency-cruiser 18.9.1 with the two
    // rules of .dependency-cruiser.cjs reports 0 errors and only warnings on these four files.
    const sources = {
      'a.ts': "import type { D } from './d.js';\nimport { b } from './b.js';\nexport interface A { x: D }\nexport const a = () => b;",
      'b.ts': "import type { A } from './a.js';\nimport { c } from './c.js';\nexport interface B { x: A }\nexport const b = () => c;",
      'c.ts': "import type { B } from './b.js';\nimport { d } from './d.js';\nexport interface C { x: B }\nexport const c = () => d;",
      'd.ts': "import type { C } from './c.js';\nimport { a } from './a.js';\nexport interface D { x: C }\nexport const d = () => a;",
    };
    expect(measure(sources).files).toEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts']);
    const graph = buildGraph(map(sources));
    expect(shortestCycles(graph, ['a.ts', 'b.ts', 'c.ts', 'd.ts']).map(c => c.map(e => e.from))).toEqual([['a.ts', 'b.ts', 'c.ts', 'd.ts']]);
  });

  it.each([
    ['export { } from', "export { a } from './a.js';"],
    ['export * from', "export * from './a.js';"],
    ['export * as ns from', "export * as ns from './a.js';"],
  ])('finds a cycle that closes through %s', (_name, reexport) => {
    expect(measure({ 'a.ts': "import { b } from './b.js';\nexport const a = () => b;", 'b.ts': `${reexport}\nexport const b = 1;` }).files).toEqual(['a.ts', 'b.ts']);
  });

  it('finds a cycle that closes through an import for its side effects, and through a folder index', () => {
    expect(measure({ 'a.ts': "import './b.js';", 'b.ts': "import './a.js';" }).files).toEqual(['a.ts', 'b.ts']);
    expect(measure({ 'a.ts': "import { b } from './b';\nexport const a = () => b;", 'b/index.ts': "import { a } from '../a.js';\nexport const b = () => a;" }).files).toEqual(['a.ts', 'b/index.ts']);
  });
});

describe('check:import-cycles, rule 2: dynamic imports', () => {
  it('counts a dynamic import that closes a cycle in the second number only', () => {
    expect(measure({ 'a.ts': DIRECT['a.ts'], 'b.ts': `export const b = async () => (await import('./a.js')).a;` }))
      .toEqual({ files: [], dynamic: ['b.ts>a.ts'] });
  });

  it('leaves out a dynamic import that closes none', () => {
    expect(measure({ 'a.ts': `export const a = () => import('./b.js');`, 'b.ts': 'export const b = 1;' })).toEqual({ files: [], dynamic: [] });
  });

  it('rises when a static import is rewritten as a dynamic one among files that are in such a cycle already', () => {
    const a = "import { b } from './b.js';\nexport const a = () => b;";
    const c = `export const c = async () => (await import('./a.js')).a;`;
    const before = measure({ 'a.ts': a, 'b.ts': "import { c } from './c.js';\nexport const b = () => c;", 'c.ts': c });
    const after = measure({ 'a.ts': a, 'b.ts': `export const b = async () => (await import('./c.js')).c;`, 'c.ts': c });
    expect(before.dynamic).toEqual(['c.ts>a.ts']);
    expect(after.dynamic).toEqual(['b.ts>c.ts', 'c.ts>a.ts']);
  });
});

describe('check:import-cycles, what counts as a run-time import', () => {
  const names = (text: string) => importsOf('x.ts', text).map(i => i.names.join());

  it('takes a name that an expression uses, and leaves out one that only names a property or a type', () => {
    expect(names("import { a, B, c } from './a.js';\nexport const x: B = { a: 1 }; x.c; a();")).toEqual(['a']);
    expect(names("import { a } from './a.js';\nexport const x = { a };")).toEqual(['a']);
    expect(names("import { Base } from './a.js';\nexport class X extends Base<string> {}")).toEqual(['Base']);
    expect(names("import * as ns from './a.js';\nexport const x: ns.T = 1;")).toEqual([]);
    expect(names("import d, { a as z } from './a.js';\nexport const x = [d, z];")).toEqual(['default,a']);
    expect(names("import { a } from './a.js';\nexport { a };")).toEqual(['a']);
  });
});

describe('check:import-cycles, perhapsCyclic', () => {
  it('keeps an import that stands under a comment with the words `import type`, and drops a path string that is no import', () => {
    const s = map({ ...DIRECT, 'a.ts': `// import type\n${DIRECT['a.ts']}`, 'index.ts': "import './c/d.js';", 'c/d.ts': "export const up = ['..', '../', '../..'];", 'c/index.ts': "import './d.js';" });
    expect([...perhapsCyclic(s)].sort()).toEqual(['a.ts', 'b.ts']);
  });
});

describe('check:import-cycles, the verdict', () => {
  it('refuses a cycle and names the files, the names each import takes and the import to remove', () => {
    const graph = buildGraph(map(DIRECT));
    const v = evaluate(graph, 0);
    const text = v.lines.join('\n');
    expect(v).toMatchObject({ ok: false, staticFiles: 2, dynamicImports: 0 });
    expect(text).toContain('✗ 2 files in src/ are in a run-time import cycle');
    expect(text).toContain('a.ts -> b.ts -> a.ts');
    expect(text).toContain('a.ts -> b.ts { b }');
    expect(text).toContain('2 files: a.ts -> b.ts');
    expect(text).toContain('A dynamic import does not count as a fix');
  });

  it('puts the import that frees the most files first', () => {
    // Two circles share a: a -> b -> a and a -> c -> d -> a.
    const graph = buildGraph(map({
      'a.ts': "import { b } from './b.js';\nimport { c } from './c.js';\nexport const a = () => [b, c];",
      'b.ts': "import { a } from './a.js';\nexport const b = () => a;",
      'c.ts': "import { d } from './d.js';\nexport const c = () => d;",
      'd.ts': "import { a } from './a.js';\nexport const d = () => a;",
    }));
    const [component] = cyclicComponents(graph, 'static');
    const cuts = bestCuts(graph, component!, 10).map(c => `${c.edge.from}>${c.edge.to} ${c.freed}`);
    expect(cuts).toEqual(['a.ts>c.ts 2', 'c.ts>d.ts 2', 'd.ts>a.ts 2', 'a.ts>b.ts 1', 'b.ts>a.ts 1']);
  });

  it('holds the dynamic number: above it is refused by name, below it passes and names the number to set', () => {
    const graph = buildGraph(map({ 'a.ts': DIRECT['a.ts'], 'b.ts': `export const b = () => import('./a.js');` }));
    const above = evaluate(graph, 0);
    expect(above.ok).toBe(false);
    expect(above.lines.join('\n')).toContain('b.ts -> a.ts');
    expect(evaluate(graph, 1).ok).toBe(true);
    const below = evaluate(graph, 3);
    expect(below.ok).toBe(true);
    expect(below.lines.join('\n')).toContain('lower DYNAMIC_IMPORTS_IN_CYCLES in scripts/check-import-cycles.ts to 1');
  });
});

describe('check:import-cycles, the files it reads', () => {
  it('reads server sources and leaves out declarations, tests, src/generated and src/static', () => {
    const root = mkdtempSync(join(tmpdir(), 'import-cycles-'));
    roots.push(root);
    const files = ['a.ts', 'services/x.generated.ts', 'types/t.d.ts', 'a.test.ts', 'b/__tests__/c.ts', 'generated/g.ts', 'static/s.ts', 'a.js'];
    for (const f of files) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), ''); }
    expect([...readSources(root).keys()]).toEqual(['a.ts', 'services/x.generated.ts']);
    expect(files.filter(isServerSource)).toEqual(['a.ts', 'services/x.generated.ts']);
  });
});
