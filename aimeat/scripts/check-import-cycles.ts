/**
 * @file scripts/check-import-cycles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Refuses a run-time import cycle in src/, and counts the dynamic imports that close one.
 *
 *   WHY. Files in a run-time cycle load in an order nobody chose, so a top-level read in one of them
 *   can meet a const of another before it is set, and none of them can be loaded, tested or moved
 *   without all the others. check:deps was meant to refuse such a cycle and could not see most of
 *   them: dependency-cruiser reports ONE path per import, and when that path passes an `import type`
 *   the import goes to the warning rule no-circular-type-only, also when a second path back is
 *   run-time all the way. On 2026-12-25 check:deps reported 0 run-time cycles while 191 files were
 *   in one. This check removes the type-only imports FIRST and then computes the strongly connected
 *   components, so no path can hide another: a file is in a cycle exactly when its component has
 *   more than one file.
 *
 *   WHAT IT HOLDS.
 *   1. Static run-time cycles: the allowed number of files is 0. There is no baseline.
 *   2. Dynamic imports, `import('./x.js')` with a literal path, that close a cycle of static and
 *      dynamic imports: at most DYNAMIC_IMPORTS_IN_CYCLES, which may only fall. It counts the
 *      imports and not the files, because a file that is already in such a cycle would not raise a
 *      count of files, and then `await import()` would be a way round rule 1. Each static import
 *      that is rewritten as a dynamic one to pass rule 1 raises this count by one.
 *
 *   WHICH IMPORT EXISTS AT RUN TIME. tsconfig.json sets neither verbatimModuleSyntax nor
 *   isolatedModules, so tsc (the build) and esbuild (tsx, the dev server and the tests) both remove
 *   an imported name that no expression uses, with or without the word `type`, and the whole import
 *   when no name is left. This check does the same: `import { SomeInterface }` used only in type
 *   positions is no edge, because the emitted file does not have it. It decides that from the syntax
 *   of the one file, without the type checker, which is what esbuild does and keeps the check at a
 *   few seconds. Where syntax cannot decide, the import counts: a re-export without the word `type`,
 *   and a type's name that a local value also has. Write `export type` or `import type` there.
 *   `import './x.js'` and `export * from` always count.
 *
 *   WHAT IT READS. Every .ts file in src/, except src/generated/, declaration files (.d.ts) and test
 *   files (*.test.ts, __tests__/). src/static/ is left out: it is served to the browser and the
 *   server imports nothing from it. A *.generated.ts file inside src/services/ is loaded by the
 *   server and is read like any other file.
 *
 *   WHAT TO DO ON A REFUSAL. Move the constant or the pure function the import takes to a small file
 *   that imports nothing from the cycle, or pass the function in as a parameter. A dynamic import is
 *   not a fix.
 * @structure DYNAMIC_IMPORTS_IN_CYCLES · importsOf(file, text) · perhapsCyclic(sources) ·
 *   buildGraph(sources) · cyclicComponents(graph, kinds) · dynamicImportsInCycles(graph) ·
 *   shortestCycles(graph, component) · bestCuts(graph, component) · evaluate(graph, allowed) ·
 *   readSources(src) · main()
 * @usage
 *   cd aimeat && pnpm check:import-cycles
 * @version-history
 *   v1.0.1 — 2026-12-26 — The allowed number of dynamic imports in a cycle is 0: the last one is gone.
 *   v1.0.0 — 2026-12-25 — Initial, after 191 files had collected in one run-time cycle.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** The number of dynamic imports that may close a cycle (rule 2). It may only fall, so it stays 0. */
export const DYNAMIC_IMPORTS_IN_CYCLES = 0;

/** The most imports of one component that the failure text's two searches try. */
const MAX_EDGES_TRIED = 2000;
const CYCLES_SHOWN = 5;
const CUTS_SHOWN = 5;
const NAMES_SHOWN = 6;

export type EdgeKind = 'static' | 'dynamic';

/** One import as a file writes it. */
export interface RawImport { spec: string; kind: EdgeKind; names: string[] }

/** One import between two files of the graph. At most one per pair; a static one replaces a dynamic one. */
export interface Edge { from: string; to: string; kind: EdgeKind; names: string[] }

/** File name (relative to src/, forward slashes) to its imports of other files in the graph. */
export type Graph = Map<string, Map<string, Edge>>;

/** The imports and re-exports of one file that exist at run time. */
export function importsOf(file: string, text: string): RawImport[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false, ts.ScriptKind.TS);
  const imports: ts.ImportDeclaration[] = [];
  const out: RawImport[] = [];
  const used = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) { used.add(node.text); return; }
    if (ts.isImportDeclaration(node)) { imports.push(node); return; }
    if (ts.isExportDeclaration(node)) { visitExport(node); return; }
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isTypeParameterDeclaration(node)) return;
    if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword) return;
    // `class A extends B<C>`: B is an expression and C is a type, and the node counts as a type node.
    if (ts.isExpressionWithTypeArguments(node)) { visit(node.expression); return; }
    if (ts.isTypeNode(node)) return;
    if (ts.canHaveModifiers(node) && node.modifiers?.some(m => m.kind === ts.SyntaxKind.DeclareKeyword)) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [arg] = node.arguments;
      if (arg && ts.isStringLiteralLike(arg)) out.push({ spec: arg.text, kind: 'dynamic', names: ['import()'] });
    }
    // A property's or a declaration's own name is not a use of an import; `{ name }` in an object is.
    const ownName = ts.isShorthandPropertyAssignment(node) ? undefined : (node as { name?: ts.Node }).name;
    const boundFrom = ts.isBindingElement(node) ? node.propertyName : undefined;
    ts.forEachChild(node, child => {
      if ((child === ownName || child === boundFrom) && ts.isIdentifier(child)) return;
      visit(child);
    });
  };

  const visitExport = (node: ts.ExportDeclaration): void => {
    if (node.isTypeOnly) return;
    const named = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;
    const names = named?.filter(e => !e.isTypeOnly).map(e => (e.propertyName ?? e.name).text);
    if (!node.moduleSpecifier) { for (const n of names ?? []) used.add(n); return; }
    if (named && named.length > 0 && names?.length === 0) return;
    out.push({ spec: (node.moduleSpecifier as ts.StringLiteral).text, kind: 'static', names: names ?? ['*'] });
  };

  visit(sf);

  // After the walk, so that a use above its import (a hoisted function) is known too.
  for (const node of imports) {
    const spec = (node.moduleSpecifier as ts.StringLiteral).text;
    const clause = node.importClause;
    if (!clause) { out.push({ spec, kind: 'static', names: ['side effects'] }); continue; }
    if (clause.isTypeOnly) continue;
    const names: string[] = [];
    if (clause.name && used.has(clause.name.text)) names.push('default');
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) {
      if (used.has(bindings.name.text)) names.push(`* as ${bindings.name.text}`);
    } else if (bindings) {
      for (const e of bindings.elements) if (!e.isTypeOnly && used.has(e.name.text)) names.push((e.propertyName ?? e.name).text);
    }
    if (names.length > 0) out.push({ spec, kind: 'static', names });
  }
  return out;
}

/**
 * The file a relative specifier names: .js to .ts, a folder to its index.ts. A path that ends in '/',
 * '.' or '..' is no import: Node refuses it in an ES module, so the file that has it does not load.
 * Such strings are common in path code, and each one read as an import would link to an index.ts.
 */
function resolveSpec(from: string, spec: string, known: ReadonlyMap<string, unknown>): string | null {
  if (!/^\.{1,2}\//.test(spec) || /(^|\/)\.{0,2}$/.test(spec)) return null;
  const base = path.posix.join(path.posix.dirname(from), spec);
  for (const c of [base.replace(/\.js$/, '.ts'), `${base}.ts`, path.posix.join(base, 'index.ts')]) if (known.has(c)) return c;
  return null;
}

/** `import type ... from './x.js'` and `export type ... from './x.js'`, whole, so that they can be taken out of a text. */
const TYPE_ONLY_STATEMENT = /\b(?:import|export)\s+type\s+(?:\{[^{}'"`;]*\}|\*\s+as\s+\w+|(?!from\b)\w+)\s+from\s*['"][^'"\n]*['"]/g;
const QUOTED_RELATIVE_PATH = /['"`](\.{1,2}\/[^'"`\n]*)['"`]/g;

/**
 * The files that can be in a cycle at all, found without parsing: every quoted relative path outside
 * an `import type` statement counts as an import, also one in a comment or a string. That is never
 * too few imports, so a file outside every cycle of this larger graph is outside every real cycle.
 * On 2026-12-25 it left 250 of 5290 files to parse, and the graph took 2 seconds in place of 14.
 */
export function perhapsCyclic(sources: ReadonlyMap<string, string>): Set<string> {
  const graph: Graph = new Map();
  for (const [from, text] of sources) {
    const edges = new Map<string, Edge>();
    graph.set(from, edges);
    for (const [, spec] of text.replace(TYPE_ONLY_STATEMENT, '').matchAll(QUOTED_RELATIVE_PATH)) {
      const to = resolveSpec(from, spec!, sources);
      if (to && to !== from) edges.set(to, { from, to, kind: 'static', names: [] });
    }
  }
  return new Set(cyclicComponents(graph, 'static').flat());
}

/**
 * The run-time import graph of a set of sources, keyed by file name relative to src/. Only the files
 * in `parsed` get their imports; every other file is in the graph without any.
 */
export function buildGraph(sources: ReadonlyMap<string, string>, parsed: ReadonlySet<string> = perhapsCyclic(sources)): Graph {
  const graph: Graph = new Map();
  for (const [from, text] of sources) {
    const edges = new Map<string, Edge>();
    graph.set(from, edges);
    if (!parsed.has(from)) continue;
    for (const { spec, kind, names } of importsOf(from, text)) {
      const to = resolveSpec(from, spec, sources);
      if (!to || to === from) continue;
      const old = edges.get(to);
      if (old && old.kind === kind) old.names = [...new Set([...old.names, ...names])];
      else if (!old || kind === 'static') edges.set(to, { from, to, kind, names });
    }
  }
  return graph;
}

type Takes = (edge: Edge) => boolean;
const isStatic: Takes = e => e.kind === 'static';

/** Tarjan's strongly connected components over `nodes`, with its own stack; only those of two files or more. */
function components(graph: Graph, nodes: Iterable<string>, takes: Takes): string[][] {
  const within = new Set(nodes);
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const found: string[][] = [];
  const next = (file: string): string[] =>
    [...(graph.get(file)?.values() ?? [])].filter(e => within.has(e.to) && takes(e)).map(e => e.to);
  const open = (file: string): { file: string; to: string[]; at: number } => {
    index.set(file, index.size);
    low.set(file, index.get(file)!);
    stack.push(file);
    onStack.add(file);
    return { file, to: next(file), at: 0 };
  };
  for (const root of within) {
    if (index.has(root)) continue;
    const work = [open(root)];
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      if (frame.at < frame.to.length) {
        const to = frame.to[frame.at++]!;
        if (!index.has(to)) work.push(open(to));
        else if (onStack.has(to)) low.set(frame.file, Math.min(low.get(frame.file)!, index.get(to)!));
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.file, Math.min(low.get(parent.file)!, low.get(frame.file)!));
      if (low.get(frame.file) !== index.get(frame.file)) continue;
      const members = stack.splice(stack.indexOf(frame.file));
      for (const m of members) onStack.delete(m);
      if (members.length > 1) found.push(members.sort());
    }
  }
  return found.sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));
}

/** The groups of files that import each other in a circle, largest first. */
export function cyclicComponents(graph: Graph, kinds: 'static' | 'static+dynamic'): string[][] {
  return components(graph, graph.keys(), kinds === 'static' ? isStatic : () => true);
}

/** The dynamic imports whose two files are in one cycle of static and dynamic imports. */
export function dynamicImportsInCycles(graph: Graph): Edge[] {
  const groupOf = new Map<string, number>();
  cyclicComponents(graph, 'static+dynamic').forEach((files, i) => { for (const f of files) groupOf.set(f, i); });
  return [...graph.values()].flatMap(edges => [...edges.values()])
    .filter(e => e.kind === 'dynamic' && groupOf.has(e.from) && groupOf.get(e.from) === groupOf.get(e.to));
}

/** The static imports between the files of one component, at most MAX_EDGES_TRIED of them. */
function staticEdgesWithin(graph: Graph, component: readonly string[]): Edge[] {
  const within = new Set(component);
  return component.flatMap(f => [...graph.get(f)!.values()].filter(e => isStatic(e) && within.has(e.to))).slice(0, MAX_EDGES_TRIED);
}

/** The shortest static cycles of one component, each as the imports that make it. */
export function shortestCycles(graph: Graph, component: readonly string[], limit = CYCLES_SHOWN): Edge[][] {
  const within = new Set(component);
  const found = new Map<string, Edge[]>();
  for (const first of staticEdgesWithin(graph, component)) {
    // Breadth-first from the import's target back to the file that has the import.
    const cameBy = new Map<string, Edge>();
    const queue = [first.to];
    for (let i = 0; i < queue.length && !cameBy.has(first.from); i++) {
      for (const e of graph.get(queue[i]!)!.values()) {
        if (!isStatic(e) || !within.has(e.to) || e.to === first.to || cameBy.has(e.to)) continue;
        cameBy.set(e.to, e);
        queue.push(e.to);
      }
    }
    const cycle: Edge[] = [];
    for (let at = first.from; at !== first.to; at = cycle[0]!.from) cycle.unshift(cameBy.get(at)!);
    cycle.unshift(first);
    // The same circle is met once per import in it: start it at its first file by name.
    const start = cycle.reduce((best, e, i) => (e.from < cycle[best]!.from ? i : best), 0);
    const turned = [...cycle.slice(start), ...cycle.slice(0, start)];
    found.set(turned.map(e => e.from).join('>'), turned);
  }
  return [...found.entries()].sort(([a, x], [b, y]) => x.length - y.length || a.localeCompare(b)).slice(0, limit).map(([, c]) => c);
}

/** The single static imports of one component whose removal takes the most files out of cycles. */
export function bestCuts(graph: Graph, component: readonly string[], limit = CUTS_SHOWN): { edge: Edge; freed: number }[] {
  return staticEdgesWithin(graph, component)
    .map(edge => {
      const left = components(graph, component, e => isStatic(e) && e !== edge).reduce((n, c) => n + c.length, 0);
      return { edge, freed: component.length - left };
    })
    .filter(c => c.freed > 0)
    .sort((a, b) => b.freed - a.freed || a.edge.from.localeCompare(b.edge.from) || a.edge.to.localeCompare(b.edge.to))
    .slice(0, limit);
}

const namesOf = (e: Edge): string =>
  `{ ${e.names.slice(0, NAMES_SHOWN).join(', ')}${e.names.length > NAMES_SHOWN ? `, and ${e.names.length - NAMES_SHOWN} more` : ''} }`;

/** The verdict on both rules, with the text to print. */
export function evaluate(graph: Graph, allowedDynamic: number): { ok: boolean; lines: string[]; staticFiles: number; dynamicImports: number } {
  const lines: string[] = [];
  const groups = cyclicComponents(graph, 'static');
  const staticFiles = groups.reduce((n, c) => n + c.length, 0);
  const dynamicEdges = dynamicImportsInCycles(graph);
  const dynamicImports = dynamicEdges.length;
  const dynamicOk = dynamicImports <= allowedDynamic;

  if (staticFiles === 0) lines.push(`✓ No file in src/ is in a run-time import cycle (${graph.size} files read).`);
  else {
    lines.push(`✗ ${staticFiles} files in src/ are in a run-time import cycle, in ${groups.length} group(s) of ${groups.slice(0, 10).map(g => g.length).join(', ')}${groups.length > 10 ? ', ...' : ''} files. The allowed number is 0. Paths are relative to aimeat/src.`);
    const cycles = groups.flatMap(g => shortestCycles(graph, g)).sort((a, b) => a.length - b.length).slice(0, CYCLES_SHOWN);
    lines.push('', '  The shortest cycles:');
    for (const cycle of cycles) lines.push(`    ${[...cycle.map(e => e.from), cycle[0]!.from].join(' -> ')}`);
    lines.push('', '  What each import in them takes:');
    for (const e of new Set(cycles.flat())) lines.push(`    ${e.from} -> ${e.to} ${namesOf(e)}`);
    const cuts = groups.flatMap(g => bestCuts(graph, g)).sort((a, b) => b.freed - a.freed).slice(0, CUTS_SHOWN);
    lines.push('', cuts.length > 0 ? '  The single imports whose removal takes the most files out of the cycles:' : '  No single import takes a file out of a cycle when it is removed; more than one has to go.');
    for (const { edge, freed } of cuts) lines.push(`    ${String(freed).padStart(4)} files: ${edge.from} -> ${edge.to} ${namesOf(edge)}`);
  }

  if (!dynamicOk) {
    if (staticFiles > 0) lines.push('');
    lines.push(`✗ ${dynamicImports} dynamic imports close an import cycle, above the ${allowedDynamic} allowed. \`await import()\` is not a fix for a cycle. A new static import can raise the number too, when it closes a cycle with a dynamic import that was there. All of them, the new one included:`);
    for (const e of dynamicEdges) lines.push(`    ${e.from} -> ${e.to}`);
  } else if (dynamicImports < allowedDynamic) {
    lines.push(`✓ ${dynamicImports} dynamic imports close an import cycle, below the ${allowedDynamic} allowed: lower DYNAMIC_IMPORTS_IN_CYCLES in scripts/check-import-cycles.ts to ${dynamicImports}.`);
  } else {
    lines.push(`✓ ${dynamicImports} dynamic imports close an import cycle, at the allowed number, which may only fall.`);
  }

  const ok = staticFiles === 0 && dynamicOk;
  if (!ok) {
    lines.push('',
      '  How to fix it: move the constant or the pure function the import takes to a small file in the same',
      '  domain folder that imports nothing from the cycle, and import it from there; or pass the function in',
      '  as a parameter. A dynamic import does not count as a fix: rule 2 counts it.');
  }
  return { ok, lines, staticFiles, dynamicImports };
}

/** True for a source file the server can load (see WHAT IT READS in the header). */
export function isServerSource(file: string): boolean {
  return file.endsWith('.ts') && !file.endsWith('.d.ts') && !file.endsWith('.test.ts')
    && !file.startsWith('generated/') && !file.startsWith('static/') && !file.split('/').includes('__tests__');
}

/** Every server source under a src/ folder, keyed by its path relative to that folder. */
export function readSources(src: string): Map<string, string> {
  return new Map(readdirSync(src, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(src, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter(isServerSource)
    .sort()
    .map(f => [f, readFileSync(path.join(src, f), 'utf8')]));
}

function main(): void {
  const { ok, lines } = evaluate(buildGraph(readSources(SRC)), DYNAMIC_IMPORTS_IN_CYCLES);
  (ok ? console.log : console.error)(lines.join('\n'));
  if (!ok) process.exit(1);
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
