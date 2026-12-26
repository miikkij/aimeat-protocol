/**
 * @file scripts/inventory/atomic-writes-lists.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every code path that takes a record from a LIST read and later writes that record back
 *   with an unconditional write, so a change another request made to it in between is overwritten (a
 *   lost update). The sibling of atomic-writes.ts, which sees a `getMemory` of key K followed by a
 *   write of K and nothing else: the security review of 2026-12-13 (portion 6, coherence findings C4,
 *   C5 and C6) found this shape three times, and that rule saw none of them.
 *
 *   WHAT IT LOOKS FOR. Inside one unit of code (`enclosingUnit`, as atomic-writes.ts), a WRITE whose
 *   record is a RECORD VARIABLE:
 *
 *     write   storage.setMemory({ ...rec, … })  ·  storage.setMemory(rec)  ·  setMemory({ key: rec.key, … })
 *             (also through `const key = rec.key`)
 *             ·  writeMemoryRecord(deps, caller, { key: rec.key, … }) with no expectedVersion
 *             ·  a key wrapper (atomic-writes.ts buildWrappers) called with `rec.key`, or with `rec`
 *                itself as an argument (the `prev` of writeWorkspaceMetaRecord)
 *             ·  a RECORD WRAPPER: a function whose record parameter reaches an unconditional
 *                `setMemory({ ...param, … })` (rewriteRow in services/workspace/operations/place-files.ts)
 *
 *   A record variable is bound, through any chain of the following, from a LIST SOURCE:
 *
 *     source  storage.listAllMemory / listMemory / listMemoryForOwners / getMemoryByKeys /
 *             getMemoryByKeysAnyOwner / getMemoryForOwners / listAllMemoryByKeyShape / searchMemory /
 *             listInboxRows  ·  a READER: a function in src/ whose awaited return type holds a
 *             MemoryRecord and whose body calls a source (listAllMemoryPages, readOrganismMetaCopy,
 *             readWorkspaceMetaRecord, the `read` of workspaceMetaReader), to a fixed point
 *     chain   `.items` · `[i]` · `.find/.filter/.slice/.sort/.at/…(…)` · `for (const rec of …)` ·
 *             `const { items } = …` · `const [rec] = …` · the parameter of a `.find(r => …)`,
 *             `.forEach(r => …)` or `.map(r => …)` callback · `a ?? b`, `c ? a : b` · a call whose
 *             return type holds a MemoryRecord and that is handed a record variable (a picker such
 *             as fresherRec or pickWorkspaceMetaCopy)
 *
 *   A wrapper whose version parameter is optional and that writes unconditionally when it is left out
 *   (`writeWorkspaceMetaRecord(…, prev, ifVersion?)`) is a conditional write only when the call
 *   passes that argument. atomic-writes.ts counts every call of it as conditional; this rule does
 *   not, because C4 was exactly that call without its version.
 *
 *   NOT A HIT: a unit that also writes the same record with a condition (`setMemoryIfVersion` of the
 *   record or of an object spread from it, `writeMemoryRecord` with `expectedVersion`, `updateRecord`
 *   or another conditional wrapper called with `rec.key` or `rec`, the version argument of a wrapper
 *   above); a record variable whose every use in the unit is bookkeeping (`rec.key`, `rec.version`,
 *   `rec.ownerGaii`, as atomic-writes.ts METADATA): the write then replaces the value whole and
 *   carries the version on; a record from `getMemory`, which is atomic-writes.ts's.
 *
 *   MEASURED ON 2026-12-14: 22 hits in 18 files on src/; every one read by hand. 2 false positives,
 *   one shape: a record handed to writeWorkspaceMetaRecord as `prev` while the value is replaced
 *   whole from the request (the wrapper reads only the record's bookkeeping, and a use as an argument
 *   counts as a decision here). 2 more are true pairs that are safe on their facts, and 18 are open.
 *   The C4, C5 and C6 sites were already written on their version when this rule was seeded.
 *   security/atomic-write-list-baseline.json says which entry is which.
 *
 *   WHAT IT CANNOT SEE. A decision taken in the list read's own predicate (`items.filter(r =>
 *   r.value.open)` and then a write of `{ key: r.key, value: … }` reads as bookkeeping only); a record
 *   handed to another function that writes it under a key it builds itself; a reader whose return
 *   type is not a MemoryRecord (readOrganismMetaValue returns the value, and the record's key is then
 *   rebuilt by the caller); `bulkSetMemory`; a record variable reassigned after its declaration (only
 *   the initializer is followed); a wrapper of a record wrapper; a method reader reached through an
 *   interface other than by its method name; a reader whose record type is not named MemoryRecord. A
 *   green run is a statement about this pattern, never about the class.
 * @structure
 *   - recordish · buildReaders · sourceOf / declaredFrom: where a record variable comes from
 *   - versionRules · recordWrappers · listSiteOf: what a write call writes, and whether on a version
 *   - atomicListWriteHits(program, files, root): the hits, keyed by the record variable's text
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (security review portion 6, coherence findings C4, C5 and C6).
 */
import ts from 'typescript';
import { relative } from 'node:path';
import { enclosingUnit } from './entries.js';
import {
    buildWrappers, calleeDecl, inTransaction, insideMetadataProperty, lineOf, METADATA, nearestFn,
    paramIndex, sameKey, siteOf, unwrap, keyText,
    type AtomicWriteHit, type FnLike, type Kind, type Wrapper,
} from './atomic-writes.js';

export type AtomicListWriteHit = AtomicWriteHit;

/** Storage methods that answer with records of several keys or several holders. */
const LIST_READS = new Set([
    'listAllMemory', 'listMemory', 'listMemoryForOwners', 'getMemoryByKeys', 'getMemoryByKeysAnyOwner',
    'getMemoryForOwners', 'listAllMemoryByKeyShape', 'searchMemory', 'listInboxRows',
]);

/** Array methods whose answer holds elements of the array they are called on. */
const PASS_THROUGH = new Set(['find', 'findLast', 'filter', 'slice', 'sort', 'toSorted', 'toReversed', 'reverse', 'at', 'concat', 'pop', 'shift', 'flat']);

/** Array methods whose callback's first parameter is an element. */
const ELEMENT_CALLBACK = new Set(['find', 'findLast', 'filter', 'forEach', 'map', 'flatMap', 'some', 'every', 'sort', 'findIndex']);

/** Does a type hold a MemoryRecord: the record, an array of them, or `{ items }` of them? */
function recordish(checker: ts.TypeChecker, type: ts.Type, depth = 0): boolean {
    if (depth > 4) return false;
    const t = checker.getAwaitedType(type) ?? type;
    if (t.isUnion() || t.isIntersection()) return t.types.some(x => recordish(checker, x, depth + 1));
    if (t.aliasSymbol?.name === 'MemoryRecord' || t.getSymbol()?.name === 'MemoryRecord') return true;
    if (checker.isArrayType(t)) {
        const el = checker.getTypeArguments(t as ts.TypeReference)[0];
        return el !== undefined && recordish(checker, el, depth + 1);
    }
    const items = t.getProperty('items');
    return items !== undefined && items.valueDeclaration !== undefined
        && recordish(checker, checker.getTypeOfSymbolAtLocation(items, items.valueDeclaration), depth + 1);
}

function returnsRecords(checker: ts.TypeChecker, fn: FnLike): boolean {
    const sig = checker.getSignatureFromDeclaration(fn);
    return sig !== undefined && recordish(checker, checker.getReturnTypeOfSignature(sig));
}

interface Readers { fns: Set<ts.Node>; methodNames: Set<string> }

/** Is this call a list source: a listing storage method, or a reader? */
function isSource(checker: ts.TypeChecker, call: ts.CallExpression, readers: Readers): boolean {
    const callee = call.expression;
    if (ts.isPropertyAccessExpression(callee) && LIST_READS.has(callee.name.text)) return true;
    const decl = calleeDecl(checker, call);
    if (decl && readers.fns.has(decl)) return true;
    // `workspaceMetaReader(…).read(…)` resolves to the interface's method signature, not to the
    // object literal's method that holds the body.
    return decl !== undefined && (ts.isMethodSignature(decl) || ts.isPropertySignature(decl))
        && ts.isPropertyAccessExpression(callee) && readers.methodNames.has(callee.name.text)
        && recordish(checker, checker.getTypeAtLocation(call));
}

/** The readers: functions that return records and call a source, to a fixed point. */
function buildReaders(checker: ts.TypeChecker, calls: ts.CallExpression[]): Readers {
    const readers: Readers = { fns: new Set(), methodNames: new Set() };
    for (let round = 0; round < 6; round++) {
        let changed = false;
        for (const call of calls) {
            if (!isSource(checker, call, readers)) continue;
            const fn = nearestFn(call);
            if (!fn || readers.fns.has(fn) || !returnsRecords(checker, fn)) continue;
            // A callback handed to another call is not a function anything calls by name.
            if ((ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parent && ts.isCallExpression(fn.parent)) continue;
            readers.fns.add(fn);
            if (ts.isMethodDeclaration(fn) && ts.isIdentifier(fn.name) && ts.isObjectLiteralExpression(fn.parent)) readers.methodNames.add(fn.name.text);
            changed = true;
        }
        if (!changed) break;
    }
    return readers;
}

/**
 * Where a value comes from, when it comes from a list source: the source call, or undefined. Follows
 * the chain the header lists; `seen` stops a cycle through two declarations.
 */
function sourceOf(checker: ts.TypeChecker, readers: Readers, expr: ts.Expression, seen = new Set<ts.Symbol>()): ts.CallExpression | undefined {
    const e = unwrap(expr);
    if (ts.isCallExpression(e)) {
        if (isSource(checker, e, readers)) return e;
        const callee = e.expression;
        if (ts.isPropertyAccessExpression(callee)) {
            if (PASS_THROUGH.has(callee.name.text)) return sourceOf(checker, readers, callee.expression, seen);
            if (callee.name.text === 'catch') return sourceOf(checker, readers, callee.expression, seen);
        }
        // A picker: handed a record variable, answers a record.
        if (e.arguments.length > 0 && recordish(checker, checker.getTypeAtLocation(e))) {
            for (const a of e.arguments) { const s = sourceOf(checker, readers, a, seen); if (s) return s; }
        }
        return undefined;
    }
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 'items' ? sourceOf(checker, readers, e.expression, seen) : undefined;
    if (ts.isElementAccessExpression(e)) return sourceOf(checker, readers, e.expression, seen);
    if (ts.isConditionalExpression(e)) return sourceOf(checker, readers, e.whenTrue, seen) ?? sourceOf(checker, readers, e.whenFalse, seen);
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(e.operatorToken.kind)) {
        return sourceOf(checker, readers, e.left, seen) ?? sourceOf(checker, readers, e.right, seen);
    }
    if (ts.isArrayLiteralExpression(e)) {
        for (const el of e.elements) if (ts.isSpreadElement(el)) { const s = sourceOf(checker, readers, el.expression, seen); if (s) return s; }
        return undefined;
    }
    if (ts.isIdentifier(e)) {
        const sym = checker.getSymbolAtLocation(e);
        if (!sym || seen.has(sym)) return undefined;
        seen.add(sym);
        const d = sym.valueDeclaration;
        return d ? declaredFrom(checker, readers, d, seen) : undefined;
    }
    return undefined;
}

/** The source a declaration binds its name from: an initializer, a for-of, a pattern, a callback. */
function declaredFrom(checker: ts.TypeChecker, readers: Readers, d: ts.Declaration, seen: Set<ts.Symbol>): ts.CallExpression | undefined {
    if (ts.isVariableDeclaration(d)) {
        const list = d.parent;
        if (ts.isVariableDeclarationList(list) && ts.isForOfStatement(list.parent) && list.parent.initializer === list) {
            return sourceOf(checker, readers, list.parent.expression, seen);
        }
        return d.initializer ? sourceOf(checker, readers, d.initializer, seen) : undefined;
    }
    if (ts.isBindingElement(d)) {
        const pattern = d.parent;
        // `{ items }` and `[first]` hold records; `{ value }` of a record does not.
        if (ts.isObjectBindingPattern(pattern)) {
            const prop = d.propertyName ?? d.name;
            if (!ts.isIdentifier(prop) || prop.text !== 'items') return undefined;
        }
        const holder = pattern.parent;
        if (ts.isVariableDeclaration(holder)) return declaredFrom(checker, readers, holder, seen);
        if (ts.isBindingElement(holder)) return declaredFrom(checker, readers, holder, seen);
        return undefined;
    }
    if (ts.isParameter(d)) {
        const fn = d.parent;
        if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || fn.parameters[0] !== d) return undefined;
        const call = fn.parent;
        if (!call || !ts.isCallExpression(call) || !call.arguments.includes(fn) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
        if (!ELEMENT_CALLBACK.has(call.expression.name.text)) return undefined;
        return sourceOf(checker, readers, call.expression.expression, seen);
    }
    return undefined;
}

/**
 * The version rules of the key wrappers, for this rule only. `optional`: a wrapper whose version
 * parameter is optional and that writes unconditionally without it (writeWorkspaceMetaRecord), or that
 * hands its own optional parameter on as that version. `demoted`: a wrapper atomic-writes.ts counts as
 * conditional whose every conditional write is such a call without the version (`const write = (…) =>
 * writeWorkspaceMetaRecord(…, prev)`), so it always writes unconditionally. Built to a fixed point.
 */
interface VersionRules { optional: Map<ts.Node, number>; demoted: Set<ts.Node> }

const optionalParam = (fn: FnLike, i: number): boolean => {
    const p = i >= 0 ? fn.parameters[i] : undefined;
    return p !== undefined && p.questionToken !== undefined && p.initializer === undefined;
};

function versionRules(checker: ts.TypeChecker, calls: ts.CallExpression[], wrappers: Map<ts.Node, Wrapper>): VersionRules {
    const rules: VersionRules = { optional: new Map(), demoted: new Set() };
    // The calls inside each conditional key wrapper, with their sites, read once.
    const inside = new Map<FnLike, { call: ts.CallExpression; kind: Kind; onKey: boolean }[]>();
    for (const call of calls) {
        const fn = nearestFn(call);
        const w = fn && wrappers.get(fn);
        if (!fn || !w || w.kind !== 'cas') continue;
        const site = siteOf(checker, call, wrappers);
        if (!site || site.kind === 'read') continue;
        const list = inside.get(fn) ?? [];
        list.push({ call, kind: site.kind, onKey: paramIndex(checker, fn, site.key) === w.keyIndex });
        inside.set(fn, list);
    }
    for (const [fn, sites] of inside) {
        const writes = sites.some(s => s.onKey && s.kind === 'write');
        for (const s of sites) {
            const c = s.call.expression;
            if (!writes || s.kind !== 'cas' || !ts.isPropertyAccessExpression(c) || c.name.text !== 'setMemoryIfVersion') continue;
            const vi = paramIndex(checker, fn, s.call.arguments[1]);
            if (optionalParam(fn, vi)) rules.optional.set(fn, vi);
        }
    }
    for (let round = 0; round < 6; round++) {
        let changed = false;
        for (const [fn, sites] of inside) {
            if (rules.demoted.has(fn)) continue;
            const cas = sites.filter(s => s.onKey && s.kind === 'cas');
            let allLeftOut = cas.length > 0;
            for (const s of cas) {
                const decl = calleeDecl(checker, s.call);
                if (decl && rules.demoted.has(decl)) continue;
                const vi = decl ? rules.optional.get(decl) : undefined;
                if (vi === undefined) { allLeftOut = false; continue; }
                const v = s.call.arguments[vi];
                if (!v || (ts.isIdentifier(v) && v.text === 'undefined')) continue;
                allLeftOut = false;
                const own = paramIndex(checker, fn, v);
                if (optionalParam(fn, own) && rules.optional.get(fn) !== own) { rules.optional.set(fn, own); changed = true; }
            }
            if (allLeftOut && !rules.optional.has(fn)) { rules.demoted.add(fn); changed = true; }
        }
        if (!changed) break;
    }
    return rules;
}

/**
 * Record wrappers: a function whose record parameter reaches a write (or a conditional write) whole
 * or as the key of the record written. One level: a wrapper of a record wrapper is not followed.
 */
function recordWrappers(checker: ts.TypeChecker, calls: ts.CallExpression[], wrappers: Map<ts.Node, Wrapper>): Map<ts.Node, { kind: Kind; index: number }> {
    const out = new Map<ts.Node, { kind: Kind; index: number }>();
    for (const call of calls) {
        const site = siteOf(checker, call, wrappers);
        const fn = nearestFn(call);
        if (!site || !fn || site.kind === 'read') continue;
        // `{ ...rec, … }` or `rec` whole, or `{ key: rec.key, … }`: the parameter is the record.
        const k = site.key ? unwrap(site.key) : undefined;
        const named = site.from ?? (k && ts.isPropertyAccessExpression(k) && k.name.text === 'key' ? k.expression : undefined);
        const i = paramIndex(checker, fn, named);
        if (i < 0) continue;
        const prev = out.get(fn);
        if (!prev || (site.kind === 'cas' && prev.kind !== 'cas')) out.set(fn, { kind: site.kind, index: i });
    }
    return out;
}

interface ListSite { kind: 'write' | 'cas'; call: ts.CallExpression; candidates: ts.Expression[] }

/** The write sites of this rule, with the expressions that may name the record written back. */
function listSiteOf(
    checker: ts.TypeChecker, call: ts.CallExpression, wrappers: Map<ts.Node, Wrapper>,
    rules: VersionRules, byRecord: Map<ts.Node, { kind: Kind; index: number }>,
): ListSite | undefined {
    const decl = calleeDecl(checker, call);
    const rw = decl && byRecord.get(decl);
    if (rw && rw.kind !== 'read' && call.arguments[rw.index]) return { kind: rw.kind, call, candidates: [call.arguments[rw.index]] };
    const site = siteOf(checker, call, wrappers);
    if (!site || site.kind === 'read') return undefined;
    let kind: 'write' | 'cas' = site.kind;
    const w = decl && wrappers.get(decl);
    const vi = decl ? rules.optional.get(decl) : undefined;
    if (kind === 'cas' && vi !== undefined) {
        const v = call.arguments[vi];
        if (!v || (ts.isIdentifier(v) && v.text === 'undefined')) kind = 'write';
    }
    if (kind === 'cas' && decl && rules.demoted.has(decl)) kind = 'write';
    const candidates: ts.Expression[] = [];
    if (site.from) candidates.push(site.from);
    if (site.key) {
        let k = unwrap(site.key);
        // `const key = rec.key; … setMemory({ key, … })` names the record as `{ key: rec.key }` does.
        if (ts.isIdentifier(k)) {
            const sym = k.parent && ts.isShorthandPropertyAssignment(k.parent) && k.parent.name === k
                ? checker.getShorthandAssignmentValueSymbol(k.parent) : checker.getSymbolAtLocation(k);
            const d = sym?.valueDeclaration;
            if (d && ts.isVariableDeclaration(d) && d.initializer) k = unwrap(d.initializer);
        }
        if (ts.isPropertyAccessExpression(k) && k.name.text === 'key') candidates.push(k.expression);
    }
    // A wrapper handed the record itself (writeWorkspaceMetaRecord's `prev`).
    if (w) for (const a of call.arguments) { const u = unwrap(a); if (ts.isIdentifier(u)) candidates.push(u); }
    // `setMemoryIfVersion(next, rec.version)`: the version argument names the record too.
    if (kind === 'cas' && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'setMemoryIfVersion' && call.arguments[1]) {
        const v = unwrap(call.arguments[1]);
        if (ts.isPropertyAccessExpression(v) && v.name.text === 'version') candidates.push(v.expression);
    }
    return { kind, call, candidates };
}

/** Is every use of the record variable in `unit` a read of its bookkeeping? */
function onlyBookkeeping(checker: ts.TypeChecker, unit: ts.Node, rec: ts.Expression): boolean {
    const u = unwrap(rec);
    if (!ts.isIdentifier(u)) return false;
    const sym = checker.getSymbolAtLocation(u);
    const decl = sym?.valueDeclaration;
    if (!sym || !decl) return false;
    let uses = 0;
    let only = true;
    const visit = (x: ts.Node): void => {
        if (!only) return;
        if (ts.isIdentifier(x) && x !== (decl as ts.NamedDeclaration).name && checker.getSymbolAtLocation(x) === sym) {
            uses += 1;
            const p = x.parent;
            const access = p && ts.isPropertyAccessExpression(p) && p.expression === x ? p : undefined;
            if (!(access && METADATA.has(access.name.text)) && !insideMetadataProperty(x)) only = false;
        }
        ts.forEachChild(x, visit);
    };
    visit(unit);
    return only && uses > 0;
}

export function atomicListWriteHits(program: ts.Program, files: ts.SourceFile[], root: string): AtomicListWriteHit[] {
    const checker = program.getTypeChecker();
    const calls: ts.CallExpression[] = [];
    const callsOf = new Map<ts.SourceFile, ts.CallExpression[]>();
    for (const source of files) {
        const mine: ts.CallExpression[] = [];
        const visit = (n: ts.Node): void => { if (ts.isCallExpression(n)) mine.push(n); ts.forEachChild(n, visit); };
        visit(source);
        callsOf.set(source, mine);
        calls.push(...mine);
    }
    const wrappers = buildWrappers(checker, calls);
    const rules = versionRules(checker, calls, wrappers);
    const byRecord = recordWrappers(checker, calls, wrappers);
    const readers = buildReaders(checker, calls);

    const hits: AtomicListWriteHit[] = [];
    for (const source of files) {
        const rel = relative(root, source.fileName).split('\\').join('/');
        const units = new Map<ts.Node, { unit: string; sites: ListSite[] }>();
        for (const call of callsOf.get(source) ?? []) {
            const site = listSiteOf(checker, call, wrappers, rules, byRecord);
            if (!site) continue;
            const found = enclosingUnit(call);
            if (!found) continue;
            const u = units.get(found.body) ?? { unit: found.unit, sites: [] };
            u.sites.push(site);
            units.set(found.body, u);
        }
        for (const [body, { unit, sites }] of units) {
            const guards = sites.filter(s => s.kind === 'cas');
            const reported = new Set<string>();
            for (const w of sites) {
                if (w.kind !== 'write') continue;
                for (const rec of w.candidates) {
                    const from = sourceOf(checker, readers, rec);
                    if (!from || from.getStart() > w.call.getStart()) continue;
                    const k = keyText(rec);
                    if (reported.has(k)) continue;
                    if (guards.some(g => g.candidates.some(c => sameKey(checker, c, rec)))) continue;
                    if (onlyBookkeeping(checker, body, rec)) continue;
                    reported.add(k);
                    const line = lineOf(source, w.call);
                    hits.push({
                        file: rel, unit, key: k, readLine: lineOf(from.getSourceFile(), from), writeLine: line,
                        text: source.text.split('\n')[line - 1].trim().slice(0, 140),
                        inTransaction: inTransaction(w.call),
                    });
                }
            }
        }
    }
    return hits.sort((a, b) => a.file.localeCompare(b.file) || a.writeLine - b.writeLine);
}
