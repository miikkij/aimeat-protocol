/**
 * @file scripts/check-load-dependent-timing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Production code under src/ does not let its result or its budget depend on how busy
 *   the machine is. Defect class load-dependent-timing: code that passes alone and fails under load.
 *
 *   WHY THIS IS A GATE. Two such defects reached the parallel unit run on 2026-12-14, and both were in
 *   production code, not in the tests (doc-mxmqjs3ohnif):
 *   - the PDF and ZIP readers inflated in zlib's 16 KB output steps. Each step is a thread-pool round
 *     trip that waits for a turn on the event loop, so the PDF decode budget took 65 s of wall time
 *     for 0.8 s of CPU on a busy machine (pdf-decode-budget.test.ts and package-zip.test.ts red in
 *     the parallel run, green alone);
 *   - the classification rule budgets were charged with performance.now() differences, so a pause of
 *     the process used an item's budget up with no rule at fault.
 *   check:unit-clock-bounds covers the test half (a test bounding elapsed time); this gate covers the
 *   code half, so the same defect cannot come back in a new reader or a new budget.
 *
 *   WHAT IS A FINDING, in src/**\/*.ts outside __tests__:
 *   1. inflate-step: an asynchronous zlib decompression (createInflate, createInflateRaw,
 *      createGunzip, createUnzip, createBrotliDecompress, createZstdDecompress, and the one-shot
 *      inflate, inflateRaw, gunzip, unzip, brotliDecompress, zstdDecompress), imported from
 *      node:zlib, whose options have no `chunkSize`, or a `chunkSize` that is a number below 1 MB.
 *      The step is inflateStep(bound) from src/services/compression/inflate-step.ts. A
 *      `new DecompressionStream(...)` is a finding too: it cannot take a step at all. The *Sync
 *      forms are not findings: one synchronous call makes no round trips.
 *   2. zip-entry-inflate: `.openReadStream(...)` in a file that imports yauzl. yauzl makes its own
 *      16 KB inflate with no way to pass a step; openEntryStream in inflate-step.ts is the one
 *      place that calls it.
 *   3. wall-clock-charge: a span of real time (a `Date.now()`, `performance.now()` or
 *      `process.hrtime` difference, `end - start` of two clock readings, or a name set from one;
 *      lib/clock-span.ts) that is
 *      a. added to a running total (`spent += took`) that the same file compares (`<`, `<=`, `>`,
 *         `>=`), or
 *      b. passed to a function whose name says it charges a budget (charge*, spend*, debit*,
 *         consume*, deduct*, or a name holding Budget or Quota).
 *      A total that is only reported (an average latency, a profiler's sum) is not compared and is
 *      not a finding. A deadline, a timeout, a rate window or an expiry compares the clock once and
 *      accumulates nothing, so none of them is a finding.
 *   4. wall-clock-work-loop: a `while`, `do` or `for` loop with no `await` in it that stops on the
 *      clock: its condition calls the clock (`while (Date.now() < deadline) step()`), or an `if`
 *      in it that calls the clock breaks, returns or throws (`if (performance.now() > end) break`). It does the work the thread got in the
 *      time, so a busy machine changes its answer. A loop that awaits (a poll, a retry, a drain) is
 *      waiting for something outside, and its deadline is a timeout: not a finding.
 *
 *   WHAT IT DOES NOT CATCH, on purpose (each measured on the tree of 2026-12-14):
 *   - any `+=` of a span, compared or not: three hits, all reports (tunnel-traffic's average
 *     latency, perf-trace's sums), none a budget;
 *   - a span compared with a name holding budget, quota or cpu: one hit, quota-alarm's rate
 *     window, which is right on the wall clock;
 *   - a stream `highWaterMark`: no reader in src/ sets one, and a small read step costs reads, not
 *     a budget;
 *   - code outside src/ (the browser libraries under src/static run in the visitor's browser, and
 *     scripts/ is tooling);
 *   - a budget charged through a name that hides it (a span stored in a field and summed elsewhere),
 *     or summed as `spent = spent + took` rather than `+=`;
 *   - a decompression whose options object is built elsewhere and passed by name (not judged);
 *   - a clock loop whose test reads a name set earlier (`const now = Date.now(); if (now > end)
 *     break`): the clock call must be in the loop's condition or in the `if` that leaves it, on
 *     one line, so that this gate stays cheap.
 *
 *   HOW TO FIX ONE. Inflate with `chunkSize: inflateStep(bound)`, or read a ZIP entry with
 *   openEntryStream. Charge a work budget with the thread's CPU time (process.threadCpuUsage, as
 *   classification/detect.ts threadCpuMs does) or with a count of the work done; keep the wall clock
 *   for deciding when a window is over. A real exception goes into ALLOWED with its reason.
 * @structure loadTimingFindings(file, source) · compareWithAllowed(findings, allowed) · ALLOWED · main()
 * @usage cd aimeat && pnpm check:load-dependent-timing
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial (wish-tarkistus-luokalle-load-dependent-timing).
 */
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clockNames, clockReadings, isNowCall, isSpan } from './lib/clock-span.js';

export type Rule = 'inflate-step' | 'zip-entry-inflate' | 'wall-clock-charge' | 'wall-clock-work-loop';
export interface Finding { file: string; line: number; rule: Rule; text: string }

/**
 * `file:text` → why this code stays as it is. An entry no finding uses any more fails the gate, so
 * the list only shrinks. Empty on 2026-12-14: the review of every hit found none to keep.
 */
export const ALLOWED: Record<string, string> = {};

/** The one module that inflates a ZIP entry: it calls yauzl's openReadStream itself. */
const ZIP_HOME = 'src/services/compression/inflate-step.ts';

/** A literal step below this is a finding (inflate-step.ts INFLATE_STEP). */
export const STEP_FLOOR = 1 << 20;

const STREAMS = new Set(['createInflate', 'createInflateRaw', 'createGunzip', 'createUnzip', 'createBrotliDecompress', 'createZstdDecompress']);
const ONE_SHOT = new Set(['inflate', 'inflateRaw', 'gunzip', 'unzip', 'brotliDecompress', 'zstdDecompress']);
const DECOMPRESS = new Set([...STREAMS, ...ONE_SHOT]);
const CHARGE = /^(charge|spend|debit|consume|deduct)|^budget|^quota|Budget|Quota/;
const RELATIONAL = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken]);
/** Cheap text tests before parsing: a file that fails them has no finding of that kind. */
/** Every finding's file holds one of these strings (the text tests below each need one of them). */
const MARKERS = ['now()', 'hrtime', 'zlib', 'yauzl', 'DecompressionStream'];
/** An import or require of node:zlib or yauzl, or a DecompressionStream: what rules 1 and 2 read. */
const INFLATE_TEXT = /from\s+['"](node:)?zlib['"]|require\(\s*['"](node:)?zlib['"]|from\s+['"]yauzl['"]|require\(\s*['"]yauzl['"]|new\s+DecompressionStream\b/;
/** A clock difference, a clock reading kept in a name, or hrtime: what every span starts from. */
const CLOCK_TEXT = /(Date|performance)\.now\(\)\s*-|=\s*(Date|performance)\.now\(\)|hrtime/;
/** A loop condition that calls the clock, or an `if` that calls it and leaves at once. */
const LOOP_CLOCK_TEXT = /\b(while|for)\s*\([^)]*(now\(\)|hrtime)|if\s*\([^)]*(now\(\)|hrtime)[^)]*\)+\s*\{?\s*(break|return|throw)\b/;
/** A running total (`+=`) or a call whose name charges a budget (the CHARGE names, in their cases). */
const CHARGE_TEXT = /\+=\s*[\w(]|\b(charge|spend|debit|consume|deduct)\w*\s*\(|(Budget|Quota|budget|quota)\w*\s*\(/;

const isZlib = (spec: string): boolean => spec === 'zlib' || spec === 'node:zlib';

/** What a file imports from node:zlib: local name → zlib export, and the names bound to the module itself. */
function zlibImports(sf: ts.SourceFile): { named: Map<string, string>; modules: Set<string>; yauzl: boolean } {
    const named = new Map<string, string>();
    const modules = new Set<string>();
    let yauzl = false;
    const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
            const spec = n.moduleSpecifier.text;
            if (spec === 'yauzl') yauzl = true;
            const clause = n.importClause;
            if (isZlib(spec) && clause) {
                if (clause.name) modules.add(clause.name.text);
                const b = clause.namedBindings;
                if (b && ts.isNamespaceImport(b)) modules.add(b.name.text);
                if (b && ts.isNamedImports(b)) for (const el of b.elements) named.set(el.name.text, (el.propertyName ?? el.name).text);
            }
        }
        // const zlib = require('node:zlib') / const { createGunzip } = require('zlib')
        if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && ts.isIdentifier(n.initializer.expression)
            && n.initializer.expression.text === 'require' && n.initializer.arguments[0] && ts.isStringLiteral(n.initializer.arguments[0])) {
            const spec = n.initializer.arguments[0].text;
            if (spec === 'yauzl') yauzl = true;
            if (isZlib(spec)) {
                if (ts.isIdentifier(n.name)) modules.add(n.name.text);
                else if (ts.isObjectBindingPattern(n.name)) {
                    for (const el of n.name.elements) if (ts.isIdentifier(el.name)) named.set(el.name.text, el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text);
                }
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return { named, modules, yauzl };
}

/** A numeric constant expression's value (`65536`, `64 * 1024`, `1 << 16`), or null when it is not one. */
function constValue(e: ts.Expression): number | null {
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isNumericLiteral(e)) return Number(e.text.replace(/_/g, ''));
    if (ts.isBinaryExpression(e)) {
        const l = constValue(e.left);
        const r = constValue(e.right);
        if (l === null || r === null) return null;
        switch (e.operatorToken.kind) {
            case ts.SyntaxKind.AsteriskToken: return l * r;
            case ts.SyntaxKind.LessThanLessThanToken: return l << r;
            case ts.SyntaxKind.PlusToken: return l + r;
            default: return null;
        }
    }
    return null;
}

/** Whether a decompression call's options give a step of at least STEP_FLOOR, or one computed at run time. */
function hasStep(call: ts.CallExpression, oneShot: boolean): boolean {
    const opts = call.arguments[oneShot ? 1 : 0];
    // `gunzip(buf, callback)`: the second argument is the callback, so there are no options.
    if (!opts || ts.isArrowFunction(opts) || ts.isFunctionExpression(opts)) return false;
    if (!ts.isObjectLiteralExpression(opts)) return true; // options built elsewhere: not judged
    for (const p of opts.properties) {
        if (ts.isSpreadAssignment(p)) return true;
        if (!p.name || p.name.getText() !== 'chunkSize') continue;
        if (ts.isShorthandPropertyAssignment(p)) return true;
        if (ts.isPropertyAssignment(p)) {
            const v = constValue(p.initializer);
            return v === null || v >= STEP_FLOOR;
        }
    }
    return false;
}

/** The node:zlib export a call names (`createGunzip(...)`, `zlib.createGunzip(...)`), or null. */
function zlibCallee(call: ts.CallExpression, imports: ReturnType<typeof zlibImports>): string | null {
    const c = call.expression;
    if (ts.isIdentifier(c)) return imports.named.get(c.text) ?? null;
    if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && imports.modules.has(c.expression.text)) return c.name.text;
    return null;
}

/** The text a running total is named by (`spent`, `this.spent`, `s.ms`). */
const totalName = (e: ts.Expression): string | null => (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e) ? e.getText() : null);

/** Every name that appears as an operand, or inside one, of a relational comparison in the file. */
function comparedNames(sf: ts.SourceFile): Set<string> {
    const out = new Set<string>();
    const collect = (n: ts.Node): void => {
        if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) out.add(n.getText(sf));
        ts.forEachChild(n, collect);
    };
    const visit = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n) && RELATIONAL.has(n.operatorToken.kind)) { collect(n.left); collect(n.right); }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

/** Whether an expression calls the clock (`Date.now()`, `performance.now()`, `process.hrtime.bigint()`). */
function readsClock(e: ts.Node): boolean {
    if (ts.isCallExpression(e) && isNowCall(e)) return true;
    return !!ts.forEachChild(e, c => (readsClock(c) ? true : undefined));
}

/** Whether a statement leaves the loop it is in: `break`, `return` or `throw`, alone or in a block. */
const leaves = (s: ts.Statement): boolean => ts.isBreakStatement(s) || ts.isReturnStatement(s) || ts.isThrowStatement(s)
    || (ts.isBlock(s) && s.statements.some(x => ts.isBreakStatement(x) || ts.isReturnStatement(x) || ts.isThrowStatement(x)));

/**
 * A loop that never awaits and stops on the clock: its condition reads the clock, or an `if` in its
 * body that reads the clock leaves it. Such a loop does as much work as the thread got in the time,
 * so under load it does less and its answer changes. A loop that awaits is waiting for something
 * outside (a poll, a retry, a drain), and its deadline is a timeout.
 */
function isClockBoundSyncLoop(loop: ts.IterationStatement): boolean {
    let awaits = false;
    const condition = ts.isForStatement(loop) ? loop.condition : ts.isWhileStatement(loop) || ts.isDoStatement(loop) ? loop.expression : undefined;
    let stopsOnClock = !!condition && readsClock(condition);
    const visit = (n: ts.Node): void => {
        if (awaits || ts.isFunctionLike(n)) return;
        if (ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && n.awaitModifier)) { awaits = true; return; }
        if (ts.isIfStatement(n) && leaves(n.thenStatement) && readsClock(n.expression)) stopsOnClock = true;
        ts.forEachChild(n, visit);
    };
    visit(loop);
    return stopsOnClock && !awaits;
}

/** The last name of a callee: `chargeScope` for `chargeScope(...)` and for `this.meter.chargeScope(...)`. */
const calleeName = (c: ts.Expression): string => (ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '');

/**
 * Every load-dependent timing finding in one source file. Pure: a source string in, a list out.
 * Cheap first: a file is parsed only when its text can hold a finding, and the span names
 * (clockNames, the slow part) are worked out only for a file that has a running total or a charge
 * call to judge.
 */
export function loadTimingFindings(file: string, source: string): Finding[] {
    const mayInflate = INFLATE_TEXT.test(source);
    const mayCharge = CLOCK_TEXT.test(source) && CHARGE_TEXT.test(source);
    const mayLoop = LOOP_CLOCK_TEXT.test(source);
    if (!mayInflate && !mayCharge && !mayLoop) return [];
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const imports = mayInflate ? zlibImports(sf) : { named: new Map<string, string>(), modules: new Set<string>(), yauzl: false };
    const out: Finding[] = [];
    const add = (n: ts.Node, rule: Rule): void => {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        out.push({ file, line, rule, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 120) });
    };
    /** Nodes that charge a budget if one of their expressions is a span; judged after the walk. */
    const charges: { node: ts.Node; total: string | null; exprs: ts.Expression[] }[] = [];
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
            if (mayInflate) {
                const fn = zlibCallee(n, imports);
                if (fn && DECOMPRESS.has(fn) && !hasStep(n, ONE_SHOT.has(fn))) add(n, 'inflate-step');
                if (imports.yauzl && file !== ZIP_HOME && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'openReadStream') add(n, 'zip-entry-inflate');
            }
            if (mayCharge && n.arguments.length && CHARGE.test(calleeName(n.expression))) charges.push({ node: n, total: null, exprs: [...n.arguments] });
        }
        if (mayInflate && ts.isNewExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'DecompressionStream') add(n, 'inflate-step');
        if (mayLoop && ts.isIterationStatement(n, false) && isClockBoundSyncLoop(n)) add(n, 'wall-clock-work-loop');
        if (mayCharge && ts.isBinaryExpression(n)) {
            const k = n.operatorToken.kind;
            const total = totalName(n.left);
            // spent += took
            if (k === ts.SyntaxKind.PlusEqualsToken && total) charges.push({ node: n, total, exprs: [n.right] });
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    if (charges.length) {
        const compared = comparedNames(sf);
        const judged = charges.filter(c => c.total === null || compared.has(c.total));
        if (judged.length) {
            const readings = clockReadings(sf);
            const { fns, vars } = clockNames(sf, readings);
            for (const c of judged) if (c.exprs.some(e => isSpan(e, vars, fns, readings))) add(c.node, 'wall-clock-charge');
        }
    }
    return out.sort((a, b) => a.line - b.line);
}

export function allowedKey(f: Finding): string { return `${f.file}:${f.text}`; }

/** Findings ALLOWED does not cover, and ALLOWED entries no finding uses any more. */
export function compareWithAllowed(findings: Finding[], allowed: Record<string, string>): { fresh: Finding[]; stale: string[] } {
    const used = new Set(findings.map(allowedKey));
    return {
        fresh: findings.filter(f => !(allowedKey(f) in allowed)),
        stale: Object.keys(allowed).filter(k => !used.has(k)),
    };
}

/** Every production TypeScript file: src/**\/*.ts outside __tests__, declarations left out. */
function sourceFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const d of readdirSync(dir, { withFileTypes: true })) {
            if (d.name === 'node_modules' || d.name === '__tests__') continue;
            const full = path.join(dir, d.name);
            if (d.isDirectory()) walk(full);
            else if (d.name.endsWith('.ts') && !d.name.endsWith('.d.ts')) out.push(path.relative(root, full).replace(/\\/g, '/'));
        }
    };
    walk(path.join(root, 'src'));
    return out.sort();
}

const HOW: Record<Rule, string> = {
    'inflate-step': 'inflate with chunkSize: inflateStep(bound) (src/services/compression/inflate-step.ts); 16 KB steps make a decode wait for the event loop once per step',
    'zip-entry-inflate': 'read the entry with openEntryStream (src/services/compression/inflate-step.ts); yauzl inflates in 16 KB steps',
    'wall-clock-charge': 'charge the budget with the thread\'s CPU time (process.threadCpuUsage) or a work count; the wall clock also counts the time the thread did not run',
    'wall-clock-work-loop': 'bound the loop by a count of the work, or by the thread\'s CPU time; a loop that stops on the wall clock does less work when the machine is busy',
};

function main(): void {
    const root = process.cwd();
    // The run's own cost, said in CPU time too: on a busy machine the wall clock says more about the
    // machine than about this scan, which is this gate's own subject.
    const t0 = performance.now();
    const c0 = process.threadCpuUsage();
    const files = sourceFiles(root);
    // src/ is some 50 MB of text: a byte search drops the files that cannot hold a finding before
    // they are decoded, which is most of this gate's time saved.
    const findings = files.flatMap(f => {
        const bytes = readFileSync(path.join(root, f));
        return MARKERS.some(m => bytes.includes(m)) ? loadTimingFindings(f, bytes.toString('utf-8')) : [];
    });
    const { fresh, stale } = compareWithAllowed(findings, ALLOWED);
    const c1 = process.threadCpuUsage(c0);
    const cost = `${Math.round(performance.now() - t0)} ms, ${Math.round((c1.user + c1.system) / 1000)} ms CPU`;
    if (!fresh.length && !stale.length) {
        console.log(`\n  ✓ no production code times its work by how busy the machine is (${files.length} files read in ${cost}, ${Object.keys(ALLOWED).length} allowed)\n`);
        return;
    }
    if (fresh.length) {
        console.error('\n  Production code whose result or budget depends on how busy the machine is\n');
        for (const f of fresh) console.error(`    ${f.file}:${f.line}  [${f.rule}]  ${f.text}`);
        console.error(`\n  ✖ ${fresh.length} finding(s). Such code passes alone and fails under load (doc-mxmqjs3ohnif).`);
        for (const rule of new Set(fresh.map(f => f.rule))) console.error(`    ${rule}: ${HOW[rule]}.`);
        console.error('    A real exception goes into ALLOWED in scripts/check-load-dependent-timing.ts with its reason.\n');
    }
    if (stale.length) {
        console.error('  ALLOWED names code that is no longer there; delete the entry:');
        for (const k of stale) console.error(`    ${k}`);
    }
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
