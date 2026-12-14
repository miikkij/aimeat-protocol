/**
 * @file scripts/lib/clock-span.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which expressions in a TypeScript file are a span of real (wall-clock) time: a
 *   difference of `Date.now()`, `performance.now()` or `process.hrtime`, and the names in the file that
 *   carry one. Two gates read it: check:unit-clock-bounds (a unit test bounds such a span) and
 *   check:load-dependent-timing (production code charges a work budget with such a span).
 *   `readings` is optional everywhere and empty by default, which is how check:unit-clock-bounds
 *   reads a file; check:load-dependent-timing passes clockReadings(sf), so `end - start` counts.
 * @structure isSpan(e, vars, fns, readings?) · isNowCall(e) · clockReadings(sf) · clockNames(sf, readings?) · boundNames(name)
 * @usage const readings = clockReadings(sf); const { fns, vars } = clockNames(sf, readings); if (isSpan(expr, vars, fns, readings)) ...
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Moved out of check-unit-clock-bounds.ts unchanged, for check:load-dependent-timing;
 *     clockReadings and the optional `readings` added for it.
 */
import ts from 'typescript';

/**
 * Whether an expression's VALUE is a span of real time: `Date.now() - x`, `performance.now() - x`,
 * `process.hrtime(x)` or `process.hrtime.bigint() - x`, through parentheses, `await`, a type
 * assertion, `Number()`/`Math.round()`-style wrappers and arithmetic on it (`(Date.now() - t) / 1000`).
 * A clock difference passed as an argument (`score({ lastSeen: Date.now() - 1000 })`) is not one.
 * With `readings` (names set straight from a clock call, clockReadings), `end - start` with `end`
 * among them is a span too; without it, as check:unit-clock-bounds calls it, it is not.
 */
export function isSpan(e: ts.Expression, vars: Set<string>, fns: Set<string>, readings: ReadonlySet<string> = NONE): boolean {
    while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
    if (ts.isIdentifier(e)) return vars.has(e.text);
    if (ts.isBinaryExpression(e)) {
        const k = e.operatorToken.kind;
        if (k === ts.SyntaxKind.MinusToken && (isNowCall(e.left) || isReading(e.left, readings) || isSpan(e.left, vars, fns, readings))) return true;
        if (k === ts.SyntaxKind.MinusToken || k === ts.SyntaxKind.PlusToken || k === ts.SyntaxKind.SlashToken || k === ts.SyntaxKind.AsteriskToken) {
            return isSpan(e.left, vars, fns, readings) || isSpan(e.right, vars, fns, readings);
        }
        return false;
    }
    if (ts.isPropertyAccessExpression(e)) return isSpan(e.expression, vars, fns, readings);
    if (ts.isElementAccessExpression(e)) return isSpan(e.expression, vars, fns, readings);
    if (ts.isCallExpression(e)) {
        const c = e.expression;
        if (ts.isIdentifier(c)) {
            if (fns.has(c.text)) return true;
            if (c.text === 'Number' || c.text === 'BigInt') return !!e.arguments[0] && isSpan(e.arguments[0], vars, fns, readings);
            return false;
        }
        if (ts.isPropertyAccessExpression(c)) {
            const owner = c.expression.getText();
            if (owner === 'process' && c.name.text === 'hrtime' && e.arguments.length > 0) return true;
            if (owner === 'Math' && e.arguments[0]) return e.arguments.some(a => isSpan(a, vars, fns, readings));
            // `span.toFixed(1)` and the like are still the span.
            return isSpan(c.expression, vars, fns, readings);
        }
    }
    return false;
}

const NONE: ReadonlySet<string> = new Set();

/** Whether an expression is a name in `readings`, through parentheses and `Number()`. */
function isReading(e: ts.Expression, readings: ReadonlySet<string>): boolean {
    if (!readings.size) return false;
    while (ts.isParenthesizedExpression(e)) e = e.expression;
    if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'Number' && e.arguments[0]) return isReading(e.arguments[0], readings);
    return ts.isIdentifier(e) && readings.has(e.text);
}

/**
 * The names in a file set straight from a clock call (`const end = performance.now()`,
 * `t1 = Number(process.hrtime.bigint())`): a reading of the clock, not yet a span. Per file, as clockNames.
 */
export function clockReadings(sf: ts.SourceFile): Set<string> {
    const out = new Set<string>();
    const isNow = (e: ts.Expression): boolean => {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'Number' && e.arguments[0]) return isNow(e.arguments[0]);
        return isNowCall(e);
    };
    const visit = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isNow(n.initializer)) out.add(n.name.text);
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && isNow(n.right)) out.add(n.left.text);
        ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
}

/** `Date.now()`, `performance.now()` (also `globalThis.performance.now()`) or `process.hrtime.bigint()`. */
export function isNowCall(n: ts.Expression): boolean {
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
 * Names are per file, not per scope: a file that reuses `ms` for a span and for something else
 * is rare, and the gate's ALLOWED list takes the false reading.
 */
export function clockNames(sf: ts.SourceFile, readings: ReadonlySet<string> = NONE): { fns: Set<string>; vars: Set<string> } {
    const fns = new Set<string>();
    const vars = new Set<string>();
    let grew = true;
    while (grew) {
        grew = false;
        const visit = (n: ts.Node): void => {
            const fnName = ts.isFunctionDeclaration(n) && n.name ? n.name.text
                : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && isFn(n.initializer) ? n.name.text : null;
            const body = ts.isFunctionDeclaration(n) ? n.body : ts.isVariableDeclaration(n) && isFn(n.initializer) ? n.initializer.body : undefined;
            if (fnName && body && !fns.has(fnName) && returnsSpan(body, vars, fns, readings)) { fns.add(fnName); grew = true; }
            if (ts.isVariableDeclaration(n) && n.initializer && !isFn(n.initializer) && isSpan(n.initializer, vars, fns, readings)) {
                for (const id of boundNames(n.name)) if (!vars.has(id)) { vars.add(id); grew = true; }
            }
            if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && !vars.has(n.left.text) && isSpan(n.right, vars, fns, readings)) {
                vars.add(n.left.text); grew = true;
            }
            ts.forEachChild(n, visit);
        };
        visit(sf);
    }
    return { fns, vars };
}

/** Every identifier a binding pattern declares. */
export function boundNames(name: ts.BindingName): string[] {
    if (ts.isIdentifier(name)) return [name.text];
    return name.elements.flatMap(e => (ts.isOmittedExpression(e) ? [] : boundNames(e.name)));
}

/** Whether a function body returns a span (an expression body, or a `return` in a block, an object holding one included). */
function returnsSpan(body: ts.ConciseBody, vars: Set<string>, fns: Set<string>, readings: ReadonlySet<string>): boolean {
    const local = new Set(vars);
    const holds = (e: ts.Expression): boolean => {
        while (ts.isParenthesizedExpression(e)) e = e.expression;
        if (ts.isObjectLiteralExpression(e)) {
            return e.properties.some(p => (ts.isPropertyAssignment(p) && isSpan(p.initializer, local, fns, readings)) || (ts.isShorthandPropertyAssignment(p) && local.has(p.name.text)));
        }
        return isSpan(e, local, fns, readings);
    };
    if (!ts.isBlock(body)) return holds(body);
    let hit = false;
    const visit = (n: ts.Node): void => {
        if (hit || (n !== body && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)))) return;
        if (ts.isVariableDeclaration(n) && n.initializer && isSpan(n.initializer, local, fns, readings)) for (const id of boundNames(n.name)) local.add(id);
        if (ts.isReturnStatement(n) && n.expression && holds(n.expression)) hit = true;
        ts.forEachChild(n, visit);
    };
    visit(body);
    return hit;
}
