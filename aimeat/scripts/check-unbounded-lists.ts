/**
 * @file scripts/check-unbounded-lists.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A storage list method that returns everything it matches, with nothing to bound it,
 *   and the code that reads a whole table through one, may only become fewer.
 *
 *   WHY. "Test at the size production has" (CLAUDE.md) is a rule about what grows with the data, and
 *   until this gate nothing counted where the node reads without a bound. The QA audit of 2026-10-16
 *   (P7-10) found `listOwners()` on every registration and on every sign-in, and `listAgents()` read
 *   whole to pick one owner's agents; those two were fixed, and nothing stopped the next one. A list
 *   that is fine at 70 agents is a timeout at 70 000, and no test at fixture size can see it.
 *
 *   WHAT IT READS (scripts/inventory/storage-methods.ts gives the methods):
 *   - UNBOUNDED METHODS: every `list*` or `getAll*` method of the `Storage` composite none of whose
 *     parameters bounds the result. The parameter's TYPE decides (typedStorageRepositories, one
 *     TypeScript program over the repository files): an options object bounds the list when its type
 *     has a limit, cursor, after, before, since or page field (BOUND_PROPERTY); a number, string or
 *     date parameter bounds it when its name says so (BOUND_SCALAR: `limit`, `sinceIso`). An owner or
 *     an id scopes a list to one account and does not bound it, because one account's data grows
 *     too. Until 2026-11-04 the NAME decided, and a parameter called opts, query or filter counted as
 *     a bound whatever its type held (codebase analysis 2026-11-03, item C1). A new one fails the
 *     gate; a listed one that has gained a bound, or is gone, fails until its entry is deleted, so the
 *     list only shrinks.
 *   - WHOLE-TABLE CALLS: every call outside src/storage/ of a list method with no parameters at all
 *     (`storage.listOwners()`), counted per file. A file whose count rises fails, and a file whose
 *     count falls fails until the baseline is lowered to match.
 *   - TAKE-FIRST READS WITHOUT A LIMIT: every Kysely chain in the Postgres provider that orders its
 *     rows and ends in `executeTakeFirst()` with no `.limit(...)` in the chain. Kysely adds no LIMIT
 *     for a take-first, so Postgres sends every matching row and the driver holds them all before the
 *     first is kept. The allowance is zero, so this part has no baseline.
 *     WHY: on 2026-10-23 at 06:56, `getApp` read all 503 versions of one app, 1 041 MB with their
 *     content, on each open of that app; aimeat.io went from 1.2 GB to 6.1 GB in five minutes and
 *     stopped answering.
 *   - APP LISTS THAT READ THE CONTENT: every storage method, in either provider, that reads every
 *     column of App or AppDraft (the app's bytes included) as a list: `selectFrom('App')...selectAll()`
 *     run with `.execute()`, or `SELECT * FROM apps` run with `.all()`. Allowed only for the methods
 *     named in the baseline's `contentLists`, each with the reason it needs the bytes.
 *     WHY: GET /v1/apps/:owner/:filename/versions answered anybody through listAppVersions, which read
 *     every version with its content; the take-first rule above did not see an `.execute()` (codebase
 *     analysis 2026-11-03, item A1).
 *   - EXTENSION LISTS THAT READ THE CODE: every call outside src/storage/ of `listExtensions(...)`
 *     without `lean: true` in an object literal, which parses every action script of every
 *     extension (up to 32 MB each). Allowed only in the files named in the baseline's
 *     `extensionCodeLists`, each with the reason it needs the scripts.
 *     WHY: GET /v1/extensions answered anybody, signed in or not, through the full read, and so did
 *     the install quota, the MCP list and the home dashboard's count (security review portion 27,
 *     F-fdfde3c3bf and C5).
 *   The baseline is security/unbounded-lists-baseline.json. Its entries are seeded `DEBT`: a known
 *   unbounded read nobody has judged yet. Answering one means bounding it, or replacing DEBT with the
 *   reason it cannot grow (a node-wide table of fixed size, for instance).
 * @structure parameterBounds(checker, param) · typedStorageRepositories(root) · unboundedMethods(repos) · wholeTableCalls(file, source, names) · takeFirstWithoutLimit(file, source) · contentListReads(file, source) · extensionCodeReads(file, source) · compare(...) · compareContentLists(...) · compareExtensionCodeLists(...) · main()
 * @usage
 *   cd aimeat && pnpm check:unbounded-lists          # the gate
 *   cd aimeat && pnpm check:unbounded-lists --seed   # rewrite the baseline from today's code (ask first)
 * @version-history
 *   v1.0.0 — 2026-10-20 — Initial (QA audit P7-10): 64 unbounded list methods, 10 of them whole-table,
 *     and 122 whole-table calls in 91 files.
 *   v1.1.0 — 2026-10-23 — Take-first reads without a limit in the Postgres provider, zero allowed
 *     (the aimeat.io outage of 2026-10-23: ten such reads, four of them on the App table).
 *   v1.2.0 — 2026-11-04 — App lists that read the content, in both providers, allowed only for the
 *     methods named in contentLists (codebase analysis 2026-11-03, item A1).
 *   v1.3.0 — 2026-11-04 — A parameter bounds a list by its type, not its name (parameterBounds,
 *     typedStorageRepositories); the baseline rose from 69 to 96 methods, each new one DEBT
 *     (codebase analysis 2026-11-03, item C1).
 *   2026-12-17 — Extension lists that read every action script (extensionCodeReads), allowed only in
 *     the files named in extensionCodeLists (security review portion 27, F-fdfde3c3bf and C5).
 */
import ts from 'typescript';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { storageRepositories, type StorageRepository } from './inventory/storage-methods.js';

const BASELINE = 'security/unbounded-lists-baseline.json';

/** A parameter name that bounds what a list returns, for a method whose parameter types were not read. */
export const BOUND = /limit|cursor|opts|options|query|filter|page|max|since|before|after|range|window|params|args|criteria|select/i;

/** A property of an options type that bounds what a list returns. `maxFlags` is a filter, so `max` is matched whole. */
export const BOUND_PROPERTY = /^(limit|cursor|after|before|since|page|pageSize|perPage|first|take|top|max|maxResults|maxRows|maxItems)$/i;

/** The name of a scalar parameter (a number, a string or a date) that bounds what a list returns. */
export const BOUND_SCALAR = /^(limit|max\w*|cursor|after\w*|before\w*|since\w*|page\w*|first|take|top|window|range)$/i;

export interface UnboundedMethod { name: string; repository: string; params: string[]; wholeTable: boolean }

/** A storage method whose parameters were read with their types: `bounds[i]` says whether parameter i bounds the list. */
export interface TypedStorageMethod { name: string; params: string[]; bounds?: boolean[] }
export interface TypedStorageRepository { name: string; file: string; methods: TypedStorageMethod[] }

/**
 * Whether one parameter bounds a list, decided from its TYPE (codebase analysis 2026-11-03, item C1).
 * An options object bounds the list when its type has a bound property (`limit`, `cursor`, `after`, …);
 * a scalar bounds it when its name says so (`limit: number`, `sinceIso: string`). Until 2026-11-04 the
 * NAME decided, so `opts?: { prefix?: string }` counted as a bound and the four memory listings, with
 * 24 more, were invisible to this gate.
 */
export function parameterBounds(checker: ts.TypeChecker, param: ts.ParameterDeclaration): boolean {
    const name = ts.isIdentifier(param.name) ? param.name.text : '';
    const type = checker.getNonNullableType(checker.getTypeAtLocation(param));
    const parts = type.isUnion() ? type.types : [type];
    const scalarFlags = ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike | ts.TypeFlags.BigIntLike;
    let scalar = true;
    for (const t of parts) {
        if (t.flags & scalarFlags) continue;
        if (t.getSymbol()?.getName() === 'Date') continue;
        scalar = false;
        const objectLike = (t.flags & ts.TypeFlags.Object) !== 0 || t.isIntersection();
        if (objectLike && !checker.isArrayType(t) && checker.getPropertiesOfType(t).some(p => BOUND_PROPERTY.test(p.getName()))) return true;
    }
    return scalar && BOUND_SCALAR.test(name);
}

/**
 * The Storage composite's repositories (scripts/inventory/storage-methods.ts) with each parameter's
 * bound read from its type through one TypeScript program over the repository files.
 */
export function typedStorageRepositories(root: string): TypedStorageRepository[] {
    const repos = storageRepositories(root);
    const cfg = ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, root);
    const files = repos.map(r => path.join(root, r.file));
    const program = ts.createProgram({ rootNames: files, options: { ...parsed.options, noEmit: true } });
    const checker = program.getTypeChecker();
    return repos.map(r => {
        const sf = program.getSourceFile(path.join(root, r.file));
        const decl = sf?.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === r.name);
        const byName = new Map<string, boolean[]>();
        for (const m of decl?.members ?? []) {
            const nameOf = m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) ? m.name.text : '';
            const params = ts.isMethodSignature(m) ? m.parameters
                : ts.isPropertySignature(m) && m.type && ts.isFunctionTypeNode(m.type) ? m.type.parameters : null;
            if (nameOf && params) byName.set(nameOf, params.map(p => parameterBounds(checker, p)));
        }
        return { ...r, methods: r.methods.map(m => (byName.has(m.name) ? { ...m, bounds: byName.get(m.name) } : m)) };
    });
}

export interface Baseline {
    note: string;
    /** method name → DEBT or the reason it cannot grow */
    methods: Record<string, string>;
    /** file → method → count of whole-table calls */
    wholeTableCalls: Record<string, Record<string, number>>;
    /** storage method → the reason it may list app rows with their content (contentListReads) */
    contentLists?: Record<string, string>;
    /** source file → the reason it may read the extension list with every action script (extensionCodeReads) */
    extensionCodeLists?: Record<string, string>;
}

/** Every list method of the composite that nothing bounds: by the parameters' types where they were read, else by their names. */
export function unboundedMethods(repos: Array<StorageRepository | TypedStorageRepository>): UnboundedMethod[] {
    return repos.flatMap(r => (r.methods as TypedStorageMethod[])
        .filter(m => /^(list|getAll)/.test(m.name) && !(m.bounds ? m.bounds.some(Boolean) : m.params.some(p => BOUND.test(p))))
        .map(m => ({ name: m.name, repository: r.name, params: m.params, wholeTable: m.params.length === 0 })))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** Calls with no arguments of the named methods in one source file: method → count. */
export function wholeTableCalls(file: string, source: string, names: ReadonlySet<string>): Record<string, number> {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: Record<string, number> = {};
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.arguments.length === 0) {
            const name = n.expression.name.text;
            if (names.has(name)) out[name] = (out[name] ?? 0) + 1;
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

/** The 1-based line of every ordered `executeTakeFirst()` chain with no `.limit(...)` in one source file. */
export function takeFirstWithoutLimit(file: string, source: string): number[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: number[] = [];
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)
            && /^executeTakeFirst(OrThrow)?$/.test(n.expression.name.text)) {
            const chain = new Set<string>();
            let e: ts.Expression = n.expression.expression;
            while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
                chain.add(e.expression.name.text);
                e = e.expression.expression;
            }
            if (chain.has('orderBy') && !chain.has('limit')) out.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

/**
 * The 1-based line of every `listExtensions(...)` call in one source file that does not pass
 * `lean: true` in an object literal: a read that parses every action script of every extension.
 * A call whose argument is a variable is counted too, because the gate cannot see what it holds.
 */
export function extensionCodeReads(file: string, source: string): number[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: number[] = [];
    const isLean = (arg: ts.Expression | undefined): boolean => !!arg && ts.isObjectLiteralExpression(arg)
        && arg.properties.some(p => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'lean'
            && p.initializer.kind === ts.SyntaxKind.TrueKeyword);
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'listExtensions'
            && !isLean(n.arguments[0])) {
            out.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

/** Full extension list reads against the baseline's exemptions, per file: the files no entry names, and the entries no read needs. */
export function compareExtensionCodeLists(reads: Array<{ file: string; line: number }>, exempt: Record<string, string>): { refused: Array<{ file: string; line: number }>; stale: string[]; emptyReasons: string[] } {
    const files = new Set(reads.map(r => r.file));
    return {
        refused: reads.filter(r => !(r.file in exempt)),
        stale: Object.keys(exempt).filter(f => !files.has(f)),
        emptyReasons: Object.entries(exempt).filter(([, reason]) => !reason.trim()).map(([f]) => f),
    };
}

/** The tables whose rows carry an app's content (the `data` column). */
const CONTENT_TABLES_PG = new Set(['App', 'AppDraft']);
const CONTENT_SELECT_SQLITE = /\bSELECT\s+\*\s+FROM\s+(apps|app_drafts)\b/i;

/** The name of the method (object literal or class) that holds `n`, or null. */
function enclosingMethod(n: ts.Node): string | null {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
        if ((ts.isMethodDeclaration(p) || ts.isPropertyAssignment(p)) && ts.isIdentifier(p.name)) return p.name.text;
    }
    return null;
}

/** The calls of one chain, innermost first stopped at the root expression: names, and the root. */
function chainOf(e: ts.Expression): { names: string[]; calls: ts.CallExpression[]; root: ts.Expression } {
    const names: string[] = [];
    const calls: ts.CallExpression[] = [];
    while (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) {
        names.push(e.expression.name.text);
        calls.push(e);
        e = e.expression.expression;
    }
    return { names, calls, root: e };
}

/** True when the chain selects every column of a content table (`selectFrom('App')...selectAll()`). */
function selectsAllContent(chain: { names: string[]; calls: ts.CallExpression[] }): boolean {
    if (!chain.names.includes('selectAll')) return false;
    return chain.calls.some((c, i) => chain.names[i] === 'selectFrom'
        && c.arguments.length > 0 && ts.isStringLiteral(c.arguments[0]!) && CONTENT_TABLES_PG.has((c.arguments[0] as ts.StringLiteral).text));
}

/**
 * Storage methods that read every column of the App or AppDraft table, content included, for a LIST:
 * in the Postgres provider a `selectFrom('App')...selectAll()` chain run with `.execute()` (directly
 * or through a variable the chain was put in); in the SQLite provider a `SELECT * FROM apps` or
 * `app_drafts` statement run with `.all()` or `.iterate()`. A by-key read (`executeTakeFirst`, `.get`)
 * is one row and is not counted. Answers one entry per method and line.
 */
export function contentListReads(file: string, source: string): Array<{ method: string; line: number }> {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: Array<{ method: string; line: number }> = [];
    const contentVars = new Map<string, Set<string>>(); // method -> variables holding a content chain
    const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const hit = (n: ts.Node) => { const m = enclosingMethod(n); if (m) out.push({ method: m, line: lineOf(n) }); };
    const remember = (n: ts.Node, name: string) => {
        const m = enclosingMethod(n) ?? '';
        if (!contentVars.has(m)) contentVars.set(m, new Set());
        contentVars.get(m)!.add(name);
    };
    const visit = (n: ts.Node): void => {
        // A content chain put in a variable: `let q = this.db.selectFrom('App').selectAll()...`.
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && selectsAllContent(chainOf(n.initializer))) remember(n, n.name.text);
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
            const name = n.expression.name.text;
            if (name === 'execute') {
                const chain = chainOf(n.expression.expression);
                const vars = contentVars.get(enclosingMethod(n) ?? '');
                if (selectsAllContent(chain) || (ts.isIdentifier(chain.root) && vars?.has(chain.root.text))) hit(n);
            }
            if ((name === 'all' || name === 'iterate') && ts.isCallExpression(n.expression.expression)) {
                const prep = n.expression.expression;
                const sql = prep.arguments[0];
                if (ts.isPropertyAccessExpression(prep.expression) && prep.expression.name.text === 'prepare' && sql
                    && (ts.isStringLiteral(sql) || ts.isNoSubstitutionTemplateLiteral(sql)) && CONTENT_SELECT_SQLITE.test(sql.text)) hit(n);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

export interface Verdict {
    newMethods: UnboundedMethod[];
    staleMethods: string[];
    emptyReasons: string[];
    risen: Array<{ file: string; method: string; was: number; now: number }>;
    fallen: Array<{ file: string; method: string; was: number; now: number }>;
}

/** Today's code against the baseline. */
export function compare(methods: UnboundedMethod[], calls: Record<string, Record<string, number>>, base: Baseline): Verdict {
    const names = new Set(methods.map(m => m.name));
    const v: Verdict = {
        newMethods: methods.filter(m => !(m.name in base.methods)),
        staleMethods: Object.keys(base.methods).filter(n => !names.has(n)),
        emptyReasons: Object.entries(base.methods).filter(([, r]) => !r.trim()).map(([n]) => n),
        risen: [], fallen: [],
    };
    const files = new Set([...Object.keys(calls), ...Object.keys(base.wholeTableCalls)]);
    for (const file of files) {
        const now = calls[file] ?? {};
        const was = base.wholeTableCalls[file] ?? {};
        for (const method of new Set([...Object.keys(now), ...Object.keys(was)])) {
            const a = was[method] ?? 0;
            const b = now[method] ?? 0;
            if (b > a) v.risen.push({ file, method, was: a, now: b });
            else if (b < a) v.fallen.push({ file, method, was: a, now: b });
        }
    }
    return v;
}

function sourceFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
            const full = path.join(dir, name);
            const rel = path.relative(root, full).replace(/\\/g, '/');
            if (statSync(full).isDirectory()) {
                if (['src/storage', 'src/static', 'src/generated'].includes(rel) || name === '__tests__' || name === 'node_modules') continue;
                walk(full);
            } else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(rel);
        }
    };
    walk(path.join(root, 'src'));
    return out.sort();
}

const POSTGRES_PROVIDER = 'src/storage/providers/postgres-kysely';
const SQLITE_PROVIDER = 'src/storage/providers/sqlite';

function providerFiles(root: string, provider: string): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const name of readdirSync(dir)) {
            const full = path.join(dir, name);
            if (statSync(full).isDirectory()) walk(full);
            else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(path.relative(root, full).replace(/\\/g, '/'));
        }
    };
    walk(path.join(root, provider));
    return out.sort();
}

const postgresProviderFiles = (root: string): string[] => providerFiles(root, POSTGRES_PROVIDER);

/** Content list reads against the baseline's exemptions: the reads no entry names, and the entries no read needs. */
export function compareContentLists(reads: Array<{ at: string; method: string }>, exempt: Record<string, string>): { refused: Array<{ at: string; method: string }>; stale: string[]; emptyReasons: string[] } {
    const methods = new Set(reads.map(r => r.method));
    return {
        refused: reads.filter(r => !(r.method in exempt)),
        stale: Object.keys(exempt).filter(m => !methods.has(m)),
        emptyReasons: Object.entries(exempt).filter(([, reason]) => !reason.trim()).map(([m]) => m),
    };
}

function main(): void {
    const root = process.cwd();
    const methods = unboundedMethods(typedStorageRepositories(root));
    const whole = new Set(methods.filter(m => m.wholeTable).map(m => m.name));
    const calls: Record<string, Record<string, number>> = {};
    for (const f of sourceFiles(root)) {
        const c = wholeTableCalls(f, readFileSync(path.join(root, f), 'utf-8'), whole);
        if (Object.keys(c).length) calls[f] = c;
    }
    const totalCalls = Object.values(calls).reduce((s, c) => s + Object.values(c).reduce((a, b) => a + b, 0), 0);

    if (process.argv.includes('--seed')) {
        const prev: Partial<Baseline> = (() => { try { return JSON.parse(readFileSync(path.join(root, BASELINE), 'utf-8')); } catch { return {}; } })();
        const base: Baseline = {
            note: prev.note ?? '',
            methods: Object.fromEntries(methods.map(m => [m.name, prev.methods?.[m.name]
                ?? `DEBT: ${m.repository}.${m.name}(${m.params.join(', ')}) ${m.wholeTable ? 'reads the whole table' : 'returns every match for its scope'}, with no limit or cursor`])),
            wholeTableCalls: calls,
            ...(prev.contentLists ? { contentLists: prev.contentLists } : {}),
            ...(prev.extensionCodeLists ? { extensionCodeLists: prev.extensionCodeLists } : {}),
        };
        writeFileSync(path.join(root, BASELINE), JSON.stringify(base, null, 2) + '\n');
        console.log(`seeded ${BASELINE}: ${methods.length} methods, ${totalCalls} whole-table calls in ${Object.keys(calls).length} files`);
        return;
    }

    const base = JSON.parse(readFileSync(path.join(root, BASELINE), 'utf-8')) as Baseline;
    const v = compare(methods, calls, base);
    const takeFirst = postgresProviderFiles(root).flatMap(f =>
        takeFirstWithoutLimit(f, readFileSync(path.join(root, f), 'utf-8')).map(line => `${f}:${line}`));
    const contentReads = [...postgresProviderFiles(root), ...providerFiles(root, SQLITE_PROVIDER)].flatMap(f =>
        contentListReads(f, readFileSync(path.join(root, f), 'utf-8')).map(r => ({ at: `${f}:${r.line}`, method: r.method })));
    const content = compareContentLists(contentReads, base.contentLists ?? {});
    const extReads = sourceFiles(root).flatMap(f => extensionCodeReads(f, readFileSync(path.join(root, f), 'utf-8')).map(line => ({ file: f, line })));
    const extCode = compareExtensionCodeLists(extReads, base.extensionCodeLists ?? {});
    const debt = Object.values(base.methods).filter(r => r.startsWith('DEBT')).length;
    console.log(`\n  Unbounded storage lists`);
    console.log(`  ───────────────────────`);
    console.log(`  list methods with nothing to bound them  ${String(methods.length).padStart(4)}   of which read the whole table ${whole.size}`);
    console.log(`  whole-table calls outside src/storage    ${String(totalCalls).padStart(4)}   in ${Object.keys(calls).length} files`);
    console.log(`  baseline entries still DEBT              ${String(debt).padStart(4)}`);
    console.log(`  Postgres take-first reads with no limit  ${String(takeFirst.length).padStart(4)}   allowed 0`);
    console.log(`  app lists that read the content          ${String(contentReads.length).padStart(4)}   allowed only for the ${Object.keys(base.contentLists ?? {}).length} methods named in contentLists`);
    console.log(`  extension lists that read every script   ${String(extReads.length).padStart(4)}   allowed only in the ${Object.keys(base.extensionCodeLists ?? {}).length} files named in extensionCodeLists`);
    const bad = v.newMethods.length + v.staleMethods.length + v.emptyReasons.length + v.risen.length + v.fallen.length + takeFirst.length
        + content.refused.length + content.stale.length + content.emptyReasons.length
        + extCode.refused.length + extCode.stale.length + extCode.emptyReasons.length;
    if (!bad) { console.log('\n  ✓ no new unbounded list, no new whole-table read, no take-first read without a limit, no new app list with content and no new extension list with scripts; the list only shrinks\n'); return; }

    if (extCode.refused.length) {
        console.error('\n  ✖ Extension lists that read every action script (listExtensions without lean: true):');
        for (const r of extCode.refused) console.error(`    ${r.file}:${r.line}`);
        console.error('    Pass { lean: true } (and installedBy or status to scope it): the scripts stay in the database.');
        console.error('    A file that truly runs or copies the code goes into extensionCodeLists with the reason.');
    }
    if (extCode.stale.length || extCode.emptyReasons.length) {
        console.error(`\n  ✖ ${BASELINE} extensionCodeLists no longer describes the code:`);
        for (const f of extCode.stale) console.error(`    ${f}: no longer reads the extension list with scripts, delete its entry`);
        for (const f of extCode.emptyReasons) console.error(`    ${f}: an entry without a reason`);
    }

    if (content.refused.length) {
        console.error('\n  ✖ App lists that read every version\'s content (selectAll / SELECT * on App or AppDraft, run as a list):');
        for (const r of content.refused) console.error(`    ${r.at}  ${r.method}()`);
        console.error('    Select the columns the caller uses, by name (listAppVersionSummaries, listAppVersionSizes and');
        console.error('    listApps show how). A method that truly needs the bytes goes into contentLists with the reason.');
    }
    if (content.stale.length || content.emptyReasons.length) {
        console.error(`\n  ✖ ${BASELINE} contentLists no longer describes the code:`);
        for (const m of content.stale) console.error(`    ${m}: no longer reads app content as a list, delete its entry`);
        for (const m of content.emptyReasons) console.error(`    ${m}: an entry without a reason`);
    }

    if (takeFirst.length) {
        console.error('\n  ✖ Ordered take-first reads with no limit (Kysely adds none, so Postgres sends every matching row):');
        for (const at of takeFirst) console.error(`    ${at}`);
        console.error('    Put .limit(1) in the chain before .executeTakeFirst().');
    }

    if (v.newMethods.length) {
        console.error('\n  ✖ New list methods with nothing to bound them:');
        for (const m of v.newMethods) console.error(`    ${m.repository}.${m.name}(${m.params.join(', ')})`);
        console.error('    Give it a limit and a cursor (or an options object that carries them). A list that');
        console.error('    cannot grow goes into the baseline with the reason, never DEBT.');
    }
    if (v.risen.length) {
        console.error('\n  ✖ More whole-table reads than the baseline allows:');
        for (const r of v.risen) console.error(`    ${r.file}  ${r.method}()  ${r.was} → ${r.now}`);
        console.error('    Read the rows you need through a scoped or paged method instead of the whole table.');
    }
    if (v.staleMethods.length || v.fallen.length || v.emptyReasons.length) {
        console.error(`\n  ✖ ${BASELINE} no longer describes the code; lower it so the number cannot rise again:`);
        for (const n of v.staleMethods) console.error(`    method ${n}: bounded or gone, delete its entry`);
        for (const f of v.fallen) console.error(`    ${f.file}  ${f.method}()  ${f.was} → ${f.now}: lower the count`);
        for (const n of v.emptyReasons) console.error(`    method ${n}: an entry without a reason`);
    }
    console.error('');
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
