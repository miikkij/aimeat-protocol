/**
 * @file scripts/lib/unit-reads.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which files and folders of the repository a unit test names or reads without importing
 *   them, as its source tells it: the import graph sees none of these, so a test that holds a list, a
 *   tree or a built file to a rule was never chosen for a change to what it reads.
 *
 *   WHAT IS READ FROM THE SOURCE.
 *   - Every path-like word in the text (gate-text-tests.ts namedPaths): `'test/cli-lane-suites.txt'`,
 *     an import, a vi.mock, a comment. `./x.js` is also its TypeScript source.
 *   - Every path the code BUILDS: `join(ROOT, 'src', 'routes')`, `new URL('../../public/', import.meta.url)`,
 *     a template, each through the constants of its file. A part that cannot be read (`join(DIR, name)`)
 *     leaves the folder before it.
 *   - The same for the modules under scripts/ and test/ that the test imports, however far: a list read
 *     through `registeredSuites` of check-denial-coverage.ts is read by the test that calls it.
 *   A folder counts for every file below it when the code lists folders or builds a path under it. The
 *   repository's and the package's own folder count for nothing: they would hold every change.
 *
 *   WHAT IT DOES NOT SEE. A path a module under src/ reads, and one that comes from data. The records of
 *   green runs know those (scripts/lib/unit-green.ts, usesOnRecord).
 * @structure UnitReads · pathsBuilt() · unitReads() · readHits() · withoutImports()
 * @usage
 *   const reads = unitReads(process.cwd(), graph);
 *   const hits = readHits(reads, ['aimeat/test/cli-lane-suites.txt']);   // test → the changed files it reads
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { namedPaths, unitTestFiles } from './gate-text-tests.js';

/** What one file names or reads, from the repository root. */
export interface UnitReads {
    files: Set<string>;
    /** Folders whose every file counts, each with a slash at its end, and starts of names: `aimeat/test/e2e-refusals-`. */
    starts: Set<string>;
    /** The ends of paths whose start is not known: `sdk-libs/atelier/describe-data.js`. */
    tails: Set<string>;
}

/** What stands for a part of a path that the source does not give. */
const UNKNOWN = '\0';
const BUILDERS = new Set(['join', 'resolve']);
const LISTS = /\b(?:readdir|readdirSync|glob|globSync|opendir|opendirSync|walk\w*|ls-files)\b/;
/** Text that has none of these builds no path of the repository. */
const MAY_BUILD = /__dirname|import\.meta|process\.cwd|\b(?:join|resolve)\(/;

/** The absolute paths the source of `file` builds; one with an unknown part ends in UNKNOWN there. */
export function pathsBuilt(file: string, source: string, cwd: string): string[] {
    if (!MAY_BUILD.test(source)) return [];
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, false, ts.ScriptKind.TS);
    const constants = new Map<string, ts.Expression>();
    const collect = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && !constants.has(node.name.text)) constants.set(node.name.text, node.initializer);
        ts.forEachChild(node, collect);
    };
    collect(tree);

    const joined = (parts: (string | null)[], start: string): string | null => {
        let at = start;
        for (const p of parts) {
            if (p === null) return at ? `${at}/${UNKNOWN}` : null;
            const cut = p.indexOf(UNKNOWN);
            const known = cut < 0 ? p : p.slice(0, cut);
            at = path.isAbsolute(known) ? path.normalize(known) : at ? path.join(at, known) : known;
            if (cut >= 0) return cut === 0 || /[\\/]$/.test(known) ? `${at.replace(/[\\/]$/, '')}/${UNKNOWN}` : at + UNKNOWN;
        }
        return at;
    };
    const read = (e: ts.Expression, seen: Set<string>): string | null => {
        if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
        if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) return read(e.expression, seen);
        if (ts.isIdentifier(e)) {
            if (e.text === '__dirname') return path.dirname(file);
            if (e.text === '__filename') return file;
            const value = constants.get(e.text);
            return value && !seen.has(e.text) ? read(value, new Set([...seen, e.text])) : null;
        }
        if (ts.isPropertyAccessExpression(e)) {
            const name = e.name.text;
            if (ts.isMetaProperty(e.expression)) return name === 'dirname' ? path.dirname(file) : name === 'url' || name === 'filename' ? file : null;
            return name === 'href' || name === 'pathname' ? read(e.expression, seen) : null;
        }
        if (ts.isTemplateExpression(e)) {
            let out = e.head.text;
            for (const s of e.templateSpans) { const v = read(s.expression, seen); if (v === null) return out + UNKNOWN; out += v + s.literal.text; if (out.includes(UNKNOWN)) return out; }
            return out;
        }
        if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
            const a = read(e.left, seen);
            return a === null ? null : a.includes(UNKNOWN) ? a : a + (read(e.right, seen) ?? UNKNOWN);
        }
        if (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'URL' && e.arguments?.length === 2) {
            const base = read(e.arguments[1]!, seen);
            return base === null ? null : joined([read(e.arguments[0]!, seen)], /[\\/]$/.test(base) ? base : path.dirname(base));
        }
        if (ts.isCallExpression(e)) {
            const f = e.expression;
            const name = ts.isIdentifier(f) ? f.text : ts.isPropertyAccessExpression(f) ? f.name.text : '';
            if (name === 'cwd' && e.arguments.length === 0) return cwd;
            if (name === 'fileURLToPath' && e.arguments[0]) return read(e.arguments[0], seen);
            if (name === 'dirname' && e.arguments[0]) { const v = read(e.arguments[0], seen); return v === null || v.includes(UNKNOWN) ? v : path.dirname(v); }
            // `['a', 'b'].join('/')` joins no path: a member call counts on a name that is a module's.
            if (BUILDERS.has(name) && !(ts.isPropertyAccessExpression(f) && !/^(?:path|posix|win32)$/.test(ts.isIdentifier(f.expression) ? f.expression.text : ts.isPropertyAccessExpression(f.expression) ? f.expression.name.text : ''))) {
                return joined(e.arguments.map(a => read(a, seen)), name === 'resolve' ? cwd : '');
            }
        }
        return null;
    };
    const out = new Set<string>();
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node)) {
            const v = read(node, new Set());
            if (v && path.isAbsolute(v)) out.add(v);
        }
        ts.forEachChild(node, visit);
    };
    visit(tree);
    return [...out];
}

const isFolder = (p: string): boolean => { try { return statSync(p).isDirectory(); } catch { return false; } }; // absent, as a deleted file is

/** What the source of one file names and builds. */
function readsOf(file: string, aimeat: string): UnitReads {
    const repo = path.dirname(aimeat);
    const found: UnitReads = { files: new Set(), starts: new Set(), tails: new Set() };
    let source: string;
    try { source = readFileSync(file, 'utf8'); } catch { return found; } // deleted and not committed yet
    /** `aimeat/src/routes`: at least one folder below the package or the repository's other folders. */
    const folder = (rel: string): void => { const f = rel.replace(/\/$/, ''); if (f && f !== path.basename(aimeat) && !f.startsWith('..')) found.starts.add(`${f}/`); };
    const { exact, tails } = namedPaths(file, source, aimeat);
    for (const p of exact) {
        // Text alone names a folder when it is two levels below the package: `src/` is in every other comment.
        if (/\.\w+$/.test(p)) { found.files.add(p); if (/\.m?js$/.test(p)) found.files.add(p.replace(/js$/, 'ts')); } else if (p.replace(/\/$/, '').split('/').length >= 3) folder(p);
    }
    for (const t of tails) if (/\.\w+$/.test(t)) found.tails.add(t);
    const lists = LISTS.test(source);
    for (const p of pathsBuilt(file, source, aimeat)) {
        const cut = p.indexOf(UNKNOWN);
        const open = cut >= 0;
        const abs = open ? p.slice(0, cut) : p;
        const rel = path.relative(repo, abs).split(path.sep).join('/');
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || /(?:^|\/)node_modules(?:\/|$)/.test(rel)) continue;
        if (isFolder(abs)) { if (open || lists) folder(rel); }
        else if (!open) found.files.add(rel);
        else if (rel.includes('/')) found.starts.add(rel);
    }
    return found;
}

/**
 * Each of `tests` (every unit test file by default), from the package folder, with what it and the modules
 * under scripts/ and test/ it imports name and read. `graph`: importGraph() of unit-use.ts.
 */
export function unitReads(aimeat: string, graph: Map<string, string[]>, tests = unitTestFiles(aimeat).map(f => path.relative(aimeat, f).split(path.sep).join('/'))): Map<string, UnitReads> {
    const own = new Map<string, UnitReads>();
    const of = (rel: string): UnitReads => {
        if (!own.has(rel)) own.set(rel, readsOf(path.join(aimeat, rel), aimeat));
        return own.get(rel)!;
    };
    const out = new Map<string, UnitReads>();
    for (const test of tests) {
        const seen = new Set([test]);
        for (const at of seen) for (const next of graph.get(at) ?? []) if (/^(?:scripts|test)\//.test(next)) seen.add(next);
        const all: UnitReads = { files: new Set(), starts: new Set(), tails: new Set() };
        for (const at of seen) { const r = of(at); for (const k of ['files', 'starts', 'tails'] as const) for (const p of r[k]) all[k].add(p); }
        out.set(test, all);
    }
    return out;
}

/** Of `changed` (from the repository root), the files each test names or reads. A test that reads none is left out. */
export function readHits(reads: Map<string, UnitReads>, changed: string[]): Map<string, string[]> {
    const looked = changed.filter(f => !f.endsWith('.test.ts')).map(f => {
        const parts = f.split('/');
        return { f, ends: parts.slice(1).map((_, i) => parts.slice(i + 1).join('/')).filter(e => e.includes('/')) };
    });
    const out = new Map<string, string[]>();
    for (const [test, r] of reads) {
        const starts = [...r.starts];
        const hits = looked.filter(c => r.files.has(c.f) || starts.some(s => c.f.startsWith(s)) || c.ends.some(e => r.tails.has(e))).map(c => c.f);
        if (hits.length) out.set(test, hits);
    }
    return out;
}

/** The same hits without the files a test imports: those are the import graph's to choose by. */
export function withoutImports(hits: Map<string, string[]>, graph: Map<string, string[]>): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [test, files] of hits) {
        const loaded = new Set([test]);
        for (const at of loaded) for (const next of graph.get(at) ?? []) loaded.add(next);
        const data = files.filter(f => !loaded.has(f.replace(/^aimeat\//, '')));
        if (data.length) out.set(test, data);
    }
    return out;
}
