/**
 * @file scripts/lib/hollow-tests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Finds the E2E tests that can pass without checking what their name says, from the
 *   suite's syntax tree.
 *
 *     hollowReturn  a `return` under a condition in a test body, whose branch asserts nothing and which
 *                   skips an assertion that stands after it. The run counts the test as passed. A
 *                   precondition the test node cannot meet is `skip('why')` from the harness.
 *     looseOutcome  an assertion that holds for a success and for a refusal alike: one status taken as
 *                   200 or 404, `status < 500`, `status !== 500`, or `body.ok === true || body.error`;
 *                   and one that always holds, `assert(true)` or `x.length >= 0`.
 *     eitherStatus  an assertion that takes two statuses of one call, both a success or both a refusal
 *                   (`s === 200 || s === 201`, `[401, 403].includes(s)`), so the answer can change from
 *                   one to the other and nothing turns red. A callback inside the assertion counts:
 *                   `answers.every(a => a.status === 401 || a.status === 429)`.
 *
 *   NOT COUNTED. A return whose branch asserts, throws or skips first, by itself or through a function
 *   of the suite that asserts. A return inside a loop when only
 *   a failure stands after the loop: that is a poll that found its state. A return in a callback
 *   inside the test, which ends the callback and not the test.
 * @structure hollowTests() and its helpers
 * @usage import { hollowTests } from './lib/hollow-tests.js';
 * @version-history
 *   v1.1.0 -- 2026-12-26 -- eitherStatus, which was a regular expression in check-suite-hygiene.ts and missed the list form.
 *   v1.0.0 -- 2026-12-25 -- Initial.
 */
import ts from 'typescript';

export interface HollowHit { kind: 'hollowReturn' | 'looseOutcome' | 'eitherStatus'; line: number; test: string; text: string }

const ASSERTS = /^(?:assert\w*|expect\w*|ok|equal|strictEqual|deepEqual|deepStrictEqual|fail|must\w*|check\w*|skip)$/;

const isFn = (n: ts.Node): boolean => ts.isFunctionLike(n);

function calleeName(call: ts.CallExpression): string {
    const e = call.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) {
        const root = ts.isIdentifier(e.expression) ? e.expression.text : '';
        return root === 'assert' ? 'assert' : e.name.text;
    }
    return '';
}

/** The suite's own functions that assert, by name; hollowTests() fills it for the file it reads. */
let ownAsserting = new Set<string>();

/** Whether a node asserts, throws or skips anywhere, by itself or through a function of the suite. */
function asserts(node: ts.Node): boolean {
    if (ts.isThrowStatement(node)) return true;
    if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (ASSERTS.test(name) || (ts.isIdentifier(node.expression) && ownAsserting.has(name))) return true;
    }
    return ts.forEachChild(node, c => asserts(c) || undefined) ?? false;
}

/** Whether a function's body calls an assertion. A throw alone is not one: a fetch helper throws too. */
function callsAssertion(node: ts.Node, known: Set<string>): boolean {
    if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (ASSERTS.test(name) || (ts.isIdentifier(node.expression) && known.has(name))) return true;
    }
    return ts.forEachChild(node, c => callsAssertion(c, known) || undefined) ?? false;
}

/** The functions of one file that assert, directly or through another of them. */
function assertingFunctions(sf: ts.SourceFile): Set<string> {
    const bodies = new Map<string, ts.Node>();
    const visit = (n: ts.Node): void => {
        if (ts.isFunctionDeclaration(n) && n.name && n.body) bodies.set(n.name.text, n.body);
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
            && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) bodies.set(n.name.text, n.initializer.body);
        ts.forEachChild(n, visit);
    };
    visit(sf);
    bodies.delete('test');
    const known = new Set<string>();
    for (let grew = true; grew;) {
        grew = false;
        for (const [name, body] of bodies) if (!known.has(name) && callsAssertion(body, known)) { known.add(name); grew = true; }
    }
    return known;
}

/** Whether a statement does nothing but fail: a throw, or an assertion on a literal false. */
function onlyFails(s: ts.Statement): boolean {
    if (ts.isThrowStatement(s)) return true;
    if (!ts.isExpressionStatement(s) || !ts.isCallExpression(s.expression)) return false;
    const name = calleeName(s.expression);
    return name === 'fail' || (ASSERTS.test(name) && s.expression.arguments[0]?.kind === ts.SyntaxKind.FalseKeyword);
}

/** The statements that run after `node` inside `body`, and whether a loop stands between them. */
function whatFollows(node: ts.Node, body: ts.Block): { rest: ts.Statement[]; inLoop: boolean } {
    const rest: ts.Statement[] = [];
    let inLoop = false;
    let at: ts.Node = node;
    while (at !== body) {
        const up = at.parent;
        if (ts.isBlock(up)) rest.push(...up.statements.slice(up.statements.indexOf(at as ts.Statement) + 1));
        if (ts.isIterationStatement(up, false)) { inLoop = true; rest.length = 0; }
        at = up;
    }
    return { rest, inLoop };
}

/** Whether the branch the return stands in asserts before it returns. */
function branchAsserts(ret: ts.ReturnStatement, body: ts.Block): boolean {
    if (ret.expression && asserts(ret.expression)) return true;
    for (let at: ts.Node = ret; at.parent && at !== body; at = at.parent) {
        const up = at.parent;
        if (up === body) return false;
        if (ts.isBlock(up) && up.statements.slice(0, up.statements.indexOf(at as ts.Statement)).some(asserts)) return true;
        if (ts.isIfStatement(up) || ts.isCatchClause(up)) return false;
    }
    return false;
}

const namedStatus = (n: ts.Expression): string | null => (/(?:^|\.|\b)\w*status\w*$/i.test(n.getText()) ? n.getText() : null);

/** Any expression a status code is compared with: a suite keeps the status in `s` or `code` too. */
const anyName = (n: ts.Expression): string => n.getText();

/** The codes a condition accepts for each status expression, from its `===` and `includes` parts. */
function acceptedCodes(cond: ts.Expression, out: Map<string, Set<number>>, statusOf: (n: ts.Expression) => string | null = namedStatus): void {
    const add = (key: string, code: number) => { out.set(key, (out.get(key) ?? new Set()).add(code)); };
    const visit = (n: ts.Node): void => {
        if (ts.isBinaryExpression(n)) {
            const op = n.operatorToken.kind;
            if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken) {
                const key = statusOf(n.left);
                if (key && ts.isNumericLiteral(n.right)) add(key, Number(n.right.text));
                return;
            }
            if (op === ts.SyntaxKind.BarBarToken) { visit(n.left); visit(n.right); }
            return;
        }
        if (ts.isParenthesizedExpression(n)) { visit(n.expression); return; }
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'includes') {
            const list = n.expression.expression;
            const key = n.arguments[0] ? statusOf(n.arguments[0]) : null;
            if (key && ts.isArrayLiteralExpression(list)) for (const e of list.elements) if (ts.isNumericLiteral(e)) add(key, Number(e.text));
        }
    };
    visit(cond);
}

/** Whether a condition holds for a success and a refusal of the same call, or whatever happened. */
function looseOutcome(cond: ts.Expression): boolean {
    if (cond.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (ts.isBinaryExpression(cond) && cond.operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken
        && /\.(?:length|size)$/.test(cond.left.getText()) && cond.right.getText() === '0') return true;
    const codes = new Map<string, Set<number>>();
    acceptedCodes(cond, codes);
    for (const set of codes.values()) {
        if ([...set].some(c => c >= 200 && c < 300) && [...set].some(c => c >= 400)) return true;
    }
    if (ts.isBinaryExpression(cond)) {
        const op = cond.operatorToken.kind;
        const right = ts.isNumericLiteral(cond.right) ? Number(cond.right.text) : null;
        if (namedStatus(cond.left) && right !== null) {
            if (op === ts.SyntaxKind.LessThanToken && right > 400) return true;
            if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken && right >= 500) return true;
        }
        if (op === ts.SyntaxKind.BarBarToken) {
            const t = cond.getText();
            if (/\.ok === true/.test(t) && (/\.error/.test(t) || /status === [45]\d\d/.test(t))) return true;
        }
    }
    return false;
}

/** Whether a condition, or a part of it, accepts two statuses of one call. */
function eitherStatus(cond: ts.Expression): boolean {
    const visit = (n: ts.Node): boolean => {
        if (ts.isBinaryExpression(n) || ts.isCallExpression(n)) {
            const codes = new Map<string, Set<number>>();
            acceptedCodes(n, codes, anyName);
            for (const set of codes.values()) if ([...set].filter(c => c >= 100 && c <= 599).length > 1) return true;
        }
        return ts.forEachChild(n, c => visit(c) || undefined) ?? false;
    };
    return visit(cond);
}

/** Every hollow test in one suite's source. */
export function hollowTests(text: string, fileName = 'suite.ts'): HollowHit[] {
    const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
    ownAsserting = assertingFunctions(sf);
    const hits: HollowHit[] = [];
    const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
    const add = (kind: HollowHit['kind'], n: ts.Node, test: string): void => {
        hits.push({ kind, line: lineOf(n), test, text: n.getText(sf).replace(/\s+/g, ' ').slice(0, 160) });
    };

    const inBody = (n: ts.Node, body: ts.Block, test: string): void => {
        if (ts.isReturnStatement(n)) {
            const { rest, inLoop } = whatFollows(n, body);
            const conditional = n.parent !== body;
            const pollFound = inLoop && rest.every(s => onlyFails(s) || !asserts(s));
            if (conditional && rest.some(asserts) && !pollFound && !branchAsserts(n, body)) add('hollowReturn', n.parent.parent && ts.isIfStatement(n.parent.parent) ? n.parent.parent : n.parent, test);
            return;
        }
        if (isFn(n)) return;
        ts.forEachChild(n, c => inBody(c, body, test));
    };
    const visit = (n: ts.Node, test: string): void => {
        let name = test;
        if (ts.isCallExpression(n)) {
            const callee = calleeName(n);
            const fn = n.arguments[1];
            if (callee === 'test' && fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
                name = n.arguments[0].getText(sf).replace(/^['"`]|['"`]$/g, '');
                if (ts.isBlock(fn.body)) { const b = fn.body; ts.forEachChild(b, c => inBody(c, b, name)); }
            } else if (callee === 'assert' && n.arguments[0]) {
                if (looseOutcome(n.arguments[0])) add('looseOutcome', n, test);
                else if (eitherStatus(n.arguments[0])) add('eitherStatus', n, test);
            }
        }
        ts.forEachChild(n, c => visit(c, name));
    };
    visit(sf, '');
    return hits;
}
