/**
 * @file scripts/check-unit-clock-bounds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A unit test never passes or fails on how long real time took. It asserts what the code
 *   did (a count of operations, a budget the code reports, a timer it set under fake timers), never
 *   that the machine finished inside some milliseconds.
 *
 *   WHY THIS IS A GATE. Vitest runs the unit files in parallel, and `pnpm ready` runs them while other
 *   sessions' runs share the machine. A bound such as "saves within a second" measures that load as
 *   much as the code: test/unit/workflow-integrity.test.ts read 1069 to 2423 ms against a 1000 ms
 *   bound and opened eight [unit-flaky] incidents from 2026-12-09 to 2026-12-13, each green alone.
 *   html-script-blocks-linear (500 ms), classification-regex-safety (20 ms) and others did the same.
 *   "Red in the parallel run, green alone" was the largest unanswered defect class in the history
 *   analysis of 2026-12-14.
 *
 *   WHAT IS A FINDING, in test/unit/ and in src/**\/__tests__/ (the unit project's include): an upper
 *   bound asserted on elapsed real time.
 *   - `expect(E).toBeLessThan(N)` or `.toBeLessThanOrEqual(N)`, where E reads the clock: it holds
 *     `Date.now() - x`, `performance.now() - x` or `process.hrtime`, or names a variable set from one,
 *     or calls (or reads a field of the result of) a function in the same file that returns one.
 *   - `expect(E < N).toBe(true)`, `assert.ok(E < N)` and `assert(E < N)` with such an E.
 *   A lower bound (`toBeGreaterThan`) is not a finding: real time never runs backwards, so it cannot
 *   go red under load. Comments and string fixtures are not code.
 *
 *   HOW TO FIX ONE. Count the work instead (the code's own counter, a spy's call count), drive the
 *   clock with vi.useFakeTimers() or an injected `now`, or await the event instead of racing a sleep.
 *   A property that truly is about speed on real hardware belongs in a benchmark, not the unit run.
 * @structure clockBoundFindings(file, source) · compareWithAllowed(findings, allowed) · ALLOWED · main()
 * @usage cd aimeat && pnpm check:unit-clock-bounds
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial (wish-ep-vakaiden-testien-juurisyy-kelloon-sidotut-aikarajat-pois-).
 */
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Finding { file: string; line: number; text: string }

/**
 * `file:line-text` → why this wall-clock bound stays. A file holds its entries until it is fixed;
 * an entry no finding uses any more fails the gate, so the list only shrinks.
 */
export const ALLOWED: Record<string, string> = {};

const UPPER = new Set(['toBeLessThan', 'toBeLessThanOrEqual']);

/**
 * Whether an expression's VALUE is a span of real time: `Date.now() - x`, `performance.now() - x`,
 * `process.hrtime(x)` or `process.hrtime.bigint() - x`, through parentheses, `await`, a type
 * assertion, `Number()`/`Math.round()`-style wrappers and arithmetic on it (`(Date.now() - t) / 1000`).
 * A clock difference passed as an argument (`score({ lastSeen: Date.now() - 1000 })`) is not one.
 */
function isSpan(e: ts.Expression, vars: Set<string>, fns: Set<string>): boolean {
    while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    if (ts.isIdentifier(e)) return vars.has(e.text);
    if (ts.isBinaryExpression(e)) {
        const k = e.operatorToken.kind;
        if (k === ts.SyntaxKind.MinusToken && (isNowCall(e.left) || isSpan(e.left, vars, fns))) return true;
        if (k === ts.SyntaxKind.MinusToken || k === ts.SyntaxKind.PlusToken || k === ts.SyntaxKind.SlashToken || k === ts.SyntaxKind.AsteriskToken) {
            return isSpan(e.left, vars, fns) || isSpan(e.right, vars, fns);
        }
        return false;
    }
    if (ts.isPropertyAccessExpression(e)) return isSpan(e.expression, vars, fns);
    if (ts.isElementAccessExpression(e)) return isSpan(e.expression, vars, fns);
    if (ts.isCallExpression(e)) {
        const c = e.expression;
        if (ts.isIdentifier(c)) {
            if (fns.has(c.text)) return true;
            if (c.text === 'Number' || c.text === 'BigInt') return !!e.arguments[0] && isSpan(e.arguments[0], vars, fns);
            return false;
        }
        if (ts.isPropertyAccessExpression(c)) {
            const owner = c.expression.getText();
            if (owner === 'process' && c.name.text === 'hrtime' && e.arguments.length > 0) return true;
            if (owner === 'Math' && e.arguments[0]) return e.arguments.some(a => isSpan(a, vars, fns));
            // `span.toFixed(1)` and the like are still the span.
            return isSpan(c.expression, vars, fns);
        }
    }
    return false;
}

/** `Date.now()`, `performance.now()` (also `globalThis.performance.now()`) or `process.hrtime.bigint()`. */
function isNowCall(n: ts.Expression): boolean {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return false;
    const text = n.expression.getText();
    if (text === 'process.hrtime.bigint') return true;
    if (n.expression.name.text !== 'now') return false;
    const target = n.expression.expression;
    const name = ts.isIdentifier(target) ? target.text : ts.isPropertyAccessExpression(target) ? target.name.text : '';
    return name === 'Date' || name === 'performance';
}

const isFn = (e: ts.Expression | undefined): e is ts.ArrowFunction | ts.FunctionExpression => !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e));

/**
 * The names in a file that carry a span of real time: functions that return one, and variables (or
 * destructured fields) set to one. Repeated until nothing new joins, so a chain of helpers is followed.
 * Names are per file, not per scope: a test file that reuses `ms` for a span and for something else
 * is rare, and ALLOWED takes the false reading.
 */
function clockNames(sf: ts.SourceFile): { fns: Set<string>; vars: Set<string> } {
    const fns = new Set<string>();
    const vars = new Set<string>();
    let grew = true;
    while (grew) {
        grew = false;
        const visit = (n: ts.Node): void => {
            const fnName = ts.isFunctionDeclaration(n) && n.name ? n.name.text
                : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && isFn(n.initializer) ? n.name.text : null;
            const body = ts.isFunctionDeclaration(n) ? n.body : ts.isVariableDeclaration(n) && isFn(n.initializer) ? n.initializer.body : undefined;
            if (fnName && body && !fns.has(fnName) && returnsSpan(body, vars, fns)) { fns.add(fnName); grew = true; }
            if (ts.isVariableDeclaration(n) && n.initializer && !isFn(n.initializer) && isSpan(n.initializer, vars, fns)) {
                for (const id of boundNames(n.name)) if (!vars.has(id)) { vars.add(id); grew = true; }
            }
            if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && !vars.has(n.left.text) && isSpan(n.right, vars, fns)) {
                vars.add(n.left.text); grew = true;
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return { fns, vars };
}

/** Every identifier a binding pattern declares. */
function boundNames(name: ts.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap(e => (ts.isOmittedExpression(e) ? [] : boundNames(e.name)));
}

/** Whether a function body returns a span (an expression body, or a `return` in a block, an object holding one included). */
function returnsSpan(body: ts.ConciseBody, vars: Set<string>, fns: Set<string>): boolean {
    const local = new Set(vars);
    const holds = (e: ts.Expression): boolean => {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (ts.isObjectLiteralExpression(e)) {
            return e.properties.some(p => (ts.isPropertyAssignment(p) && isSpan(p.initializer, local, fns)) || (ts.isShorthandPropertyAssignment(p) && local.has(p.name.text)));
        }
        return isSpan(e, local, fns);
    };
    if (!ts.isBlock(body)) return holds(body);
    let hit = false;
    const visit = (n: ts.Node): void => {
        if (hit || (n !== body && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)))) return;
        if (ts.isVariableDeclaration(n) && n.initializer && isSpan(n.initializer, local, fns)) for (const id of boundNames(n.name)) local.add(id);
        if (ts.isReturnStatement(n) && n.expression && holds(n.expression)) hit = true;
        ts.forEachChild(n, visit);
    };
    visit(body);
    return hit;
}

/** Every upper bound on elapsed real time in one unit test file. Pure: a source string in, a list out. */
export function clockBoundFindings(file: string, source: string): Finding[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const { fns, vars } = clockNames(sf);
    const elapsed = (e: ts.Expression): boolean => isSpan(e, vars, fns);
    const lessThan = (e: ts.Expression): boolean => ts.isBinaryExpression(e)
        && (e.operatorToken.kind === ts.SyntaxKind.LessThanToken || e.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken) && elapsed(e.left);
    const out: Finding[] = [];
    const add = (n: ts.Node): void => {
        const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
        out.push({ file, line, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 120) });
    };
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
            const callee = n.expression;
            // expect(E).toBeLessThan(N) / expect(E, msg).toBeLessThanOrEqual(N)
            if (ts.isPropertyAccessExpression(callee) && UPPER.has(callee.name.text)) {
                const inner = callee.expression;
                if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === 'expect' && inner.arguments[0] && elapsed(inner.arguments[0])) add(n);
            }
            // expect(E < N).toBe(true) / toBeTruthy()
            if (ts.isPropertyAccessExpression(callee) && (callee.name.text === 'toBe' || callee.name.text === 'toBeTruthy')) {
                const inner = callee.expression;
                if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === 'expect' && inner.arguments[0] && lessThan(inner.arguments[0])) add(n);
            }
            // assert(E < N) / assert.ok(E < N)
            const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? `${callee.expression.text}.${callee.name.text}` : '';
            if ((name === 'assert' || name === 'assert.ok') && n.arguments[0] && lessThan(n.arguments[0])) add(n);
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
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

/** This gate's own test: its fixtures are the old texts this gate refuses, written out on purpose. */
const OWN_TEST = 'test/unit/check-unit-clock-bounds.test.ts';

/** Every file the unit project runs: test/unit/**\/*.test.ts and src/**\/__tests__/**\/*.test.ts. */
function unitFiles(root: string): string[] {
    const out: string[] = [];
    const walk = (dir: string, inTests: boolean): void => {
        let names: string[];
        try { names = readdirSync(dir); } catch { return; }
        for (const name of names) {
            if (name === 'node_modules') continue;
            const full = path.join(dir, name);
            if (statSync(full).isDirectory()) walk(full, inTests || name === '__tests__');
            else if (inTests && name.endsWith('.test.ts')) out.push(path.relative(root, full).replace(/\\/g, '/'));
        }
    };
    walk(path.join(root, 'test', 'unit'), true);
    walk(path.join(root, 'src'), false);
    return out.filter(f => f !== OWN_TEST).sort();
}

function main(): void {
    const root = process.cwd();
    const files = unitFiles(root);
    const findings = files.flatMap(f => clockBoundFindings(f, readFileSync(path.join(root, f), 'utf-8')));
    const { fresh, stale } = compareWithAllowed(findings, ALLOWED);
    if (!fresh.length && !stale.length) {
        console.log(`\n  ✓ no unit test bounds real elapsed time (${files.length} files read, ${Object.keys(ALLOWED).length} allowed)\n`);
        return;
    }
    if (fresh.length) {
        console.error('\n  Unit tests that assert an upper bound on real elapsed time\n');
        for (const f of fresh) console.error(`    ${f.file}:${f.line}  ${f.text}`);
        console.error(`\n  ✖ ${fresh.length} wall-clock bound(s). The unit files run in parallel, often beside other`);
        console.error('    sessions\' runs, so a millisecond bound measures the machine\'s load and goes red only there.');
        console.error('    Count the work the code did (its own counter, a spy), use vi.useFakeTimers() or an injected');
        console.error('    clock, or await the event instead of racing a sleep.\n');
    }
    if (stale.length) {
        console.error('  ALLOWED names a bound no file asserts any more; delete the entry:');
        for (const k of stale) console.error(`    ${k}`);
    }
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
