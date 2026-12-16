/**
 * @file scripts/check-json-text-compare.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description No test under test/ compares two values as JSON text when an object can be on either
 *   side. Defect class jsonb-key-order-text-compare: PostgreSQL stores a JSONB value with its object
 *   keys reordered and SQLite keeps them as written, so `JSON.stringify(read) === JSON.stringify(sent)`
 *   is green on SQLite and red on PostgreSQL while the values are equal (e2e-help test 12, nightly
 *   2026-12-15; e2e-refusals-ai-3, nightly 2026-12-16). Such a test compares with sameJson
 *   (test/helpers/same-json.ts), which sorts the keys and keeps everything else JSON.stringify decides.
 *
 *   WHAT IS READ. Three forms, with JSON.stringify(x) on one side and on the other side another
 *   JSON.stringify(y), or a string literal that starts with `{` or `[`:
 *     1. a comparison: `===`, `!==`, `==`, `!=`;
 *     2. vitest: `expect(JSON.stringify(x)).toBe(...)`, `.toEqual(...)`, `.toStrictEqual(...)`, with or without `.not`;
 *     3. node:assert: `assert.equal`, `strictEqual`, `notEqual`, `notStrictEqual`, `deepEqual`, `deepStrictEqual`,
 *        either argument order.
 *   A side that cannot hold an object makes the comparison safe, because key order cannot differ:
 *   a string or template literal with no `{`, a number, or an array literal of such literals.
 *   `JSON.stringify(x)` against a literal is the same question as against JSON.stringify of it.
 *
 *   WHAT IT DOES NOT READ. `.toContain(JSON.stringify(...))`, `includes`, a regular expression over
 *   JSON text: those look for a part, and a part is the writer's choice. A comparison of two names
 *   that each hold JSON text made earlier (`const a = JSON.stringify(x)`) is not followed.
 * @usage cd aimeat && pnpm check:json-text-compare
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial (wish-tarkistus-luokalle-jsonb-key-order-text-compare). Every
 *     existing comparison was moved to sameJson in the same change, so ALLOWED holds only a test that
 *     is about key order itself.
 */
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type Form = 'compare' | 'expect' | 'assert';
export interface Finding {
    file: string;
    line: number;
    form: Form;
    text: string;
    /** Where the whole comparison starts and ends in the file's text (for the move to sameJson). */
    start: number;
    end: number;
    /** The two compared values: a JSON.stringify argument's text, or a literal's text. */
    left: { text: string; literal: boolean };
    right: { text: string; literal: boolean };
    /** True when the comparison asserts a difference (`!==`, `.not`, `notEqual`). */
    negated: boolean;
}

/**
 * `file:text` → why this comparison stays as it is. An entry no finding uses any more fails the gate,
 * so the list only shrinks.
 */
export const ALLOWED: Record<string, string> = {
    "test/unit/scope-word-snapshot.test.ts:expect(JSON.stringify(sortedWordMap({ b: ['y', 'x', 'x'], a: [] }))).toBe('{\"a\":[],\"b\":[\"x\",\"y\"]}')":
        'The test is about key order: sortedWordMap writes the snapshot file with its keys sorted, and no database is between.',
};

/** This helper and its own proof compare JSON text on purpose. */
const SKIP = new Set(['test/helpers/same-json.ts', 'test/unit/check-json-text-compare.test.ts']);

const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const NEGATED_OPS = new Set([ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken]);
const EXPECT_MATCHERS = new Set(['toBe', 'toEqual', 'toStrictEqual']);
const ASSERT_CALLS = new Set(['equal', 'strictEqual', 'notEqual', 'notStrictEqual', 'deepEqual', 'deepStrictEqual']);

const unwrap = (e: ts.Expression): ts.Expression => {
    let x = e;
    while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x)) x = x.expression;
    return x;
};

/** JSON.stringify(x, ...) → its first argument (x); anything else → undefined. */
function stringifyCall(e: ts.Expression): { arg: ts.Expression | undefined } | undefined {
    const x = unwrap(e);
    if (!ts.isCallExpression(x) || !ts.isPropertyAccessExpression(x.expression)) return undefined;
    const callee = x.expression;
    if (!ts.isIdentifier(callee.expression) || callee.expression.text !== 'JSON' || callee.name.text !== 'stringify') return undefined;
    return { arg: x.arguments[0] };
}

const isTextLiteral = (e: ts.Expression): e is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
    ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e);

/** A JSON text literal: the other side of a comparison with JSON.stringify(x). */
function jsonLiteral(e: ts.Expression): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | undefined {
    const x = unwrap(e);
    return isTextLiteral(x) && /^\s*[{[]/.test(x.text) ? x : undefined;
}

/** A value that cannot hold an object, so its JSON has no key order. */
function objectFree(e: ts.Expression | undefined): boolean {
    if (!e) return true;
    const x = unwrap(e);
    if (isTextLiteral(x)) return !x.text.includes('{');
    if (ts.isTemplateExpression(x)) return ![x.head.text, ...x.templateSpans.map(s => s.literal.text)].some(t => t.includes('{'));
    if (ts.isNumericLiteral(x) || x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.NullKeyword) return true;
    if (ts.isPrefixUnaryExpression(x) && ts.isNumericLiteral(x.operand)) return true;
    if (ts.isArrayLiteralExpression(x)) return x.elements.every(el => !ts.isSpreadElement(el) && !ts.isArrayLiteralExpression(el) && objectFree(el));
    return false;
}

type Side = { text: string; literal: boolean; safe: boolean };

/** One side of a comparison: JSON.stringify(x) or a JSON text literal; undefined for anything else. */
function sideOf(e: ts.Expression, sf: ts.SourceFile): Side | undefined {
    const call = stringifyCall(e);
    if (call) return { text: call.arg ? call.arg.getText(sf) : 'undefined', literal: false, safe: objectFree(call.arg) };
    const lit = jsonLiteral(e);
    if (lit) return { text: lit.getText(sf), literal: true, safe: objectFree(lit) };
    return undefined;
}

/** Both sides when one of them is JSON.stringify and the other is JSON text; undefined otherwise. */
function pair(a: ts.Expression, b: ts.Expression, sf: ts.SourceFile): [Side, Side] | undefined {
    const l = sideOf(a, sf);
    const r = sideOf(b, sf);
    if (!l || !r || (l.literal && r.literal)) return undefined;
    if (l.safe || r.safe) return undefined;
    return [l, r];
}

/** The text comparisons in one file that can differ only by key order. */
export function jsonTextFindings(file: string, source: string): Finding[] {
    if (!source.includes('JSON.stringify')) return [];
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const out: Finding[] = [];
    const add = (n: ts.Node, form: Form, p: [Side, Side], negated: boolean): void => {
        const start = n.getStart(sf);
        out.push({
            file, line: sf.getLineAndCharacterOfPosition(start).line + 1, form,
            text: n.getText(sf).replace(/\s+/g, ' '), start, end: n.getEnd(),
            left: { text: p[0].text, literal: p[0].literal }, right: { text: p[1].text, literal: p[1].literal }, negated,
        });
    };
    const visit = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n) && EQUALITY.has(n.operatorToken.kind)) {
            const p = pair(n.left, n.right, sf);
            if (p) add(n, 'compare', p, NEGATED_OPS.has(n.operatorToken.kind));
        } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.arguments.length === 1) {
            const matcher = n.expression.name.text;
            let target = n.expression.expression;
            let negated = false;
            if (ts.isPropertyAccessExpression(target) && target.name.text === 'not') { negated = true; target = target.expression; }
            if (EXPECT_MATCHERS.has(matcher) && ts.isCallExpression(target) && ts.isIdentifier(target.expression)
                && target.expression.text === 'expect' && target.arguments.length === 1) {
                const p = pair(target.arguments[0], n.arguments[0], sf);
                if (p) add(n, 'expect', p, negated);
            }
        }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ts.isIdentifier(n.expression.expression)
            && n.expression.expression.text === 'assert' && ASSERT_CALLS.has(n.expression.name.text) && n.arguments.length >= 2) {
            const p = pair(n.arguments[0], n.arguments[1], sf);
            if (p) add(n, 'assert', p, n.expression.name.text.startsWith('not'));
        }
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

export const allowedKey = (f: Pick<Finding, 'file' | 'text'>): string => `${f.file}:${f.text}`;

/** Findings ALLOWED does not name, and ALLOWED entries no finding uses any more. */
export function compareWithAllowed(findings: Finding[], allowed: Record<string, string> = ALLOWED): { fresh: Finding[]; stale: string[] } {
    const keys = new Set(findings.map(allowedKey));
    return {
        fresh: findings.filter(f => !(allowedKey(f) in allowed)),
        stale: Object.keys(allowed).filter(k => !keys.has(k)),
    };
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Every test file under test/, as a path from aimeat/ with forward slashes. */
export function testFiles(root = ROOT): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); continue; }
            if (/\.(ts|mts|js|mjs)$/.test(e.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
        }
    };
    walk(path.join(root, 'test'));
    return out.sort();
}

/** Every finding in the tree's tests, the skipped files left out. */
export function treeFindings(root = ROOT): Finding[] {
    return testFiles(root).filter(f => !SKIP.has(f)).flatMap(f => jsonTextFindings(f, readFileSync(path.join(root, f), 'utf8')));
}

function main(): void {
    const t0 = performance.now();
    const files = testFiles();
    const findings = treeFindings();
    const { fresh, stale } = compareWithAllowed(findings);
    const cost = `${Math.round(performance.now() - t0)} ms`;
    if (!fresh.length && !stale.length) {
        console.log(`\n  ✓ no test compares JSON text that an object's key order can change (${files.length} files read in ${cost}, ${Object.keys(ALLOWED).length} allowed)\n`);
        return;
    }
    if (fresh.length) {
        console.error('\n  A test compares two values as JSON text, and an object can be on either side\n');
        for (const f of fresh) console.error(`    ${f.file}:${f.line}  ${f.text.slice(0, 160)}`);
        console.error(`\n  ✖ ${fresh.length} finding(s). PostgreSQL stores a JSONB value with its keys reordered, so the text differs while the values are equal.`);
        console.error("    Compare with sameJson(a, b) from test/helpers/same-json.ts; against a literal, sameJson(x, JSON.parse('...')).");
        console.error('    A test about key order itself goes into ALLOWED in scripts/check-json-text-compare.ts with its reason.\n');
    }
    if (stale.length) {
        console.error('  ALLOWED names a comparison that is no longer there; delete the entry:');
        for (const k of stale) console.error(`    ${k}`);
    }
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
