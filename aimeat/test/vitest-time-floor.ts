/**
 * @file test/vitest-time-floor.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One time limit for every unit test and hook, long enough that only a hung test reaches
 *   it. A slow machine is no defect: tests that take a second alone took 20 s to 120 s beside other
 *   sessions' runs and turned finished work red (2026-12-23). The limit is a floor: about 700 tests set
 *   a number of their own (`}, 60_000)`), and a smaller one is raised to it when the file is loaded, so
 *   neither those files nor a new test has to know it. A larger number stays.
 *   The waits inside a test (`vi.waitFor`, `expect.poll`) have their own floor in ./vitest-waits.ts.
 * @structure TEST_LIMIT_MS · raiseLimits(code) · timeFloor()
 * @usage plugins: [timeFloor()], test: { testTimeout: TEST_LIMIT_MS, hookTimeout: TEST_LIMIT_MS }
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (Jouni, 2026-12-23).
 */
import ts from 'typescript';

/** The shortest time any test or hook gets. It ends a test that hangs, and nothing else. */
export const TEST_LIMIT_MS = 10 * 60_000;

/** Which argument of a call is its time limit: `it(name, fn, ms)` and `beforeAll(fn, ms)`. */
const LIMIT_AT: Record<string, number> = {
    it: 2, test: 2, describe: 2, beforeAll: 1, afterAll: 1, beforeEach: 1, afterEach: 1, onTestFinished: 1, onTestFailed: 1,
};
/** A file without either has no limit of its own and is not parsed. */
const MAY_SET_ONE = /[)}\]]\s*,\s*[\w.]+\s*,?\s*\)|\b(?:timeout|testTimeout|hookTimeout)\s*:/;

/** The name a call starts with: `it` of `it.skipIf(x).each(rows)(name, fn)`. */
function rootOf(callee: ts.Expression): string | null {
    let e = callee;
    while (!ts.isIdentifier(e)) {
        if (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) e = e.expression;
        else if (ts.isTaggedTemplateExpression(e)) e = e.tag;
        else return null;
    }
    return e.text;
}

/** The source with every shorter limit raised. Line numbers stay. */
export function raiseLimits(code: string, file = 'x.test.ts'): string {
    if (!MAY_SET_ONE.test(code)) return code;
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false);
    const raise: ts.Expression[] = [];
    const named = (o: ts.Expression | undefined, keys: string[]): void => {
        if (!o || !ts.isObjectLiteralExpression(o)) return;
        for (const p of o.properties) if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && keys.includes(p.name.text)) raise.push(p.initializer);
    };
    const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) {
            const root = rootOf(n.expression);
            const at = root === null ? undefined : Object.hasOwn(LIMIT_AT, root) ? LIMIT_AT[root] : undefined;
            const limit = at === undefined ? undefined : n.arguments[at];
            if (limit && !ts.isObjectLiteralExpression(limit) && !ts.isFunctionLike(limit)) raise.push(limit);
            if (at === 2) for (const a of n.arguments.slice(1, 3)) named(a, ['timeout']);
            if (root === 'vi' && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'setConfig') named(n.arguments[0], ['testTimeout', 'hookTimeout']);
        }
        ts.forEachChild(n, visit);
    };
    visit(source);
    let out = code;
    for (const e of raise.sort((a, b) => b.pos - a.pos)) {
        const start = e.getStart(source);
        const text = code.slice(start, e.end);
        if (text === '0') continue; // no limit at all
        out = `${out.slice(0, start)}Math.max(${text}, ${TEST_LIMIT_MS})${out.slice(e.end)}`;
    }
    return out;
}

/** The vite plugin: applies raiseLimits to every test file as it is loaded. */
export function timeFloor(): { name: string; enforce: 'pre'; transform(code: string, id: string): { code: string; map: null } | null } {
    return {
        name: 'aimeat-test-time-floor',
        enforce: 'pre',
        transform(code, id) {
            if (!/\.test\.ts(?:\?|$)/.test(id)) return null;
            const raised = raiseLimits(code, id);
            return raised === code ? null : { code: raised, map: null };
        },
    };
}
