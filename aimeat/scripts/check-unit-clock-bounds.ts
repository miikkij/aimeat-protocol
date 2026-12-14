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
 *   Which expressions are a span of real time is decided in lib/clock-span.ts, which
 *   check:load-dependent-timing reads too.
 * @structure clockBoundFindings(file, source) · compareWithAllowed(findings, allowed) · ALLOWED · main()
 * @usage cd aimeat && pnpm check:unit-clock-bounds
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial (wish-ep-vakaiden-testien-juurisyy-kelloon-sidotut-aikarajat-pois-).
 *   v1.0.1 -- 2026-12-14 -- The span reading moved unchanged to lib/clock-span.ts (wish-tarkistus-luokalle-load-dependent-timing).
 */
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clockNames, isSpan } from './lib/clock-span.js';

export interface Finding { file: string; line: number; text: string }

/**
 * `file:line-text` → why this wall-clock bound stays. A file holds its entries until it is fixed;
 * an entry no finding uses any more fails the gate, so the list only shrinks.
 */
export const ALLOWED: Record<string, string> = {};

const UPPER = new Set(['toBeLessThan', 'toBeLessThanOrEqual']);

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
