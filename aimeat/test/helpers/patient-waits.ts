/**
 * @file test/helpers/patient-waits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a developer's machine no wait inside an E2E suite fails because the machine is slow
 *   (Jouni, 2026-12-26). A suite waits for a row, a frame or a process with a limit of its own, often a
 *   few seconds; beside other sessions' runs a healthy node takes longer, and the suite is red with
 *   nothing wrong. There are over 600 such limits in some 250 files, so they are raised where the file
 *   is loaded (patient-waits-load.mjs), and neither those files nor a new suite has to know it.
 *
 *   WHAT IS RAISED. A loop that compares the clock with a time taken before it, a counted loop that
 *   sleeps between its rounds and can end early, a timer that rejects, a timer beside something in a
 *   Promise.race, the time limit of runCli, and AbortSignal.timeout of 30 s or more. Each goes on for up
 *   to EXTRA_MS after its own limit and ends as soon as the awaited thing happens, so a passing suite
 *   costs nothing more.
 *
 *   WHAT IS NOT. A sleep; a loop that only its clock ends; a time measured inside one round (that is a
 *   speed the suite asserts); a wait whose expiry is the expected answer, which the suite wraps in
 *   wholeWait() (whole-wait.ts).
 *
 *   A BROKEN THING STILL ENDS. EXTRA_MS is one allowance for the whole suite, not one for each wait: a
 *   suite whose awaited things never happen is red after its own limits and at most EXTRA_MS more. The
 *   first wait past its own limit says so with its file and line. The allowance is time on the clock:
 *   two waits past their limits at the same moment use it once, not twice.
 *
 *   GitHub's machines run one thing at a time and keep the suites' own limits (run-e2e-lane.ts).
 * @structure EXTRA_MS · extraWaitMs(env) · makeRuntime(now, say) · patientWaits(code, file)
 * @usage loaded by patient-waits-load.mjs; tested by test/unit/patient-waits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 *   v1.0.1 — 2026-12-26 — Waits that run together, and two clock tests on one line, were charged for the
 *     same time again in every round, so the five minutes were gone in seconds.
 */
import ts from 'typescript';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * How long the waits of one suite may go on, together, past the limits written in it: the time a unit
 * test's wait gets (../vitest-waits.ts). AIMEAT_E2E_EXTRA_WAIT_MS changes it for one run; 0 keeps the
 * suites' own limits, for a person who works on a suite that is meant to be red.
 */
export const EXTRA_MS = 5 * 60_000;
export function extraWaitMs(env: NodeJS.ProcessEnv = process.env): number {
    const asked = env.AIMEAT_E2E_EXTRA_WAIT_MS ? Number(env.AIMEAT_E2E_EXTRA_WAIT_MS) : NaN;
    return Number.isFinite(asked) && asked >= 0 ? asked : EXTRA_MS;
}
/** A shorter request limit is a probe ("does anything answer?"), not a wait for a slow answer. */
const PROBE_MS = 30_000;
/** The name the changed code calls. Nothing else on the page is touched. */
export const RUNTIME = '__patientWaits';
/** The words of the line a long wait prints; the runner shows it for a green suite too. */
export const PAST_ITS_LIMIT = 'is past its own limit';

export interface PatientRuntime {
    /** A clock test of a loop: `asIf(ms)` answers it as if the clock stood `ms` earlier. */
    clock(where: string, asIf: (earlierBy: number) => boolean, goesOn: boolean): boolean;
    /** The round test of a counted loop; `loop` is the loop's own memory of when its limit passed. */
    rounds(where: string, more: boolean, loop: { since?: number }): boolean;
    /** setTimeout for a timer that gives up. */
    giveUp(where: string, fn: () => void, ms?: number): NodeJS.Timeout;
    /** The limit of a request. */
    request(ms: number): number;
    /** Runs `fn` with every wait in it at its own limit. */
    whole<T>(fn: () => T): T;
}

export function makeRuntime(now: () => number = Date.now, say: (line: string) => void = console.log, extraMs = extraWaitMs()): PatientRuntime {
    const asWritten = new AsyncLocalStorage<boolean>();
    const said = new Set<string>();
    /** How much of the suite's allowance its waits have used, and the moment up to which it is counted. */
    let used = 0, countedTo = -Infinity;
    const left = (): number => (asWritten.getStore() ? 0 : Math.max(0, extraMs - used));
    const tell = (where: string): void => {
        if (said.has(where)) return;
        said.add(where);
        say(`  … the wait at ${where} ${PAST_ITS_LIMIT}; the machine may be busy, so it goes on.`);
    };
    /** Whether the wait, `over` ms past its limit, may go on. Only time no other wait has used is charged. */
    const goOn = (where: string, over: number): boolean => {
        const at = now();
        const more = Math.max(0, Math.min(over, at - countedTo));
        if (left() === 0 || more > left()) return false;
        used += more;
        countedTo = Math.max(countedTo, at);
        tell(where);
        return true;
    };
    return {
        clock(where, asIf, goesOn) {
            const asked = asIf(0);
            if (asked === goesOn || asIf(extraMs) !== goesOn) return asked;
            // How far past its limit the wait is: the smallest shift that would still go on.
            let lo = 0, hi = extraMs;
            while (hi - lo > 10) { const mid = (lo + hi) / 2; if (asIf(mid) === goesOn) hi = mid; else lo = mid; }
            return goOn(where, hi) ? goesOn : asked;
        },
        rounds(where, more, loop) {
            if (more) return true;
            loop.since ??= now();
            return goOn(where, now() - loop.since);
        },
        giveUp(where, fn, ms = 0) {
            if (left() === 0) return setTimeout(fn, ms);
            const began = now();
            // One interval, so the caller's clearTimeout ends it whenever it is called.
            const timer = setInterval(() => {
                if (goOn(where, Math.max(now() - began - ms, 0))) {
                    // The suite's own work keeps the process alive from here, not this timer.
                    timer.unref();
                    return;
                }
                clearInterval(timer);
                fn();
            }, Math.max(ms, 1));
            return timer;
        },
        request: (ms) => ms + left(),
        whole: (fn) => asWritten.run(true, fn),
    };
}

const isLoop = (n: ts.Node): n is ts.IterationStatement => ts.isIterationStatement(n, false);
const COMPARES = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanEqualsToken, ts.SyntaxKind.GreaterThanEqualsToken]);
const CLOCK = /\b(?:Date|performance)\.now\(\)/g;
const MAY_WAIT = /\.now\(\)|setTimeout|AbortSignal\.timeout|Promise\.race|\bfor\s*\(/;
const SLEEPS = /\bawait\s+(?:new Promise\b|\w*(?:sleep|delay|wait|pause|settle|tick)\w*\s*\()/i;
/** A timer that ends a wait: it rejects, answers "it did not come", or marks a run as timed out. */
const GIVES_UP = /\brej\w*\s*\(|\b(?:resolve|done)\s*\(\s*(?:false|null|'timeout')\s*\)|\btimedOut\s*=\s*true/;

/** The source with every wait's limit raised. Line numbers stay. */
export function patientWaits(code: string, file: string): string {
    if (!MAY_WAIT.test(code)) return code;
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    const edits: { start: number; end: number; text: string }[] = [];
    const textOf = (n: ts.Node): string => n.getText(source);
    const where = (n: ts.Node): string => JSON.stringify(`${file}:${source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1}`);
    const replace = (n: ts.Node, text: string): void => { edits.push({ start: n.getStart(source), end: n.end, text }); };
    /** Everything of a loop's own round: not a nested function, not a nested loop. */
    const ownParts = (loop: ts.Node, see: (n: ts.Node) => boolean | void): void => {
        const walk = (n: ts.Node): void => {
            if (ts.isFunctionLike(n) || isLoop(n)) return;
            if (see(n) !== false) ts.forEachChild(n, walk);
        };
        ts.forEachChild(loop, walk);
    };
    /** Whether something but the clock ends the loop: a return, a break, or a second condition. */
    const endsEarly = (loop: ts.IterationStatement, condition: ts.Expression | undefined): boolean => {
        if (condition && ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return true;
        let early = false;
        const walk = (n: ts.Node, inner: boolean): void => {
            if (ts.isFunctionLike(n)) return;
            if (ts.isReturnStatement(n) || (ts.isBreakStatement(n) && !inner)) early = true;
            ts.forEachChild(n, (c) => walk(c, inner || isLoop(n) || ts.isSwitchStatement(n)));
        };
        walk(loop.statement, false);
        return early;
    };
    const declaredIn = (loop: ts.IterationStatement): Set<string> => {
        const names = new Set<string>();
        ownParts(loop.statement, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) names.add(n.name.text); });
        return names;
    };

    const visitLoop = (loop: ts.IterationStatement): void => {
        const condition = ts.isForStatement(loop) ? loop.condition : ts.isWhileStatement(loop) || ts.isDoStatement(loop) ? loop.expression : undefined;
        const inside = declaredIn(loop);
        const clocks: ts.BinaryExpression[] = [];
        ownParts(loop, (n) => {
            if (!ts.isBinaryExpression(n) || !COMPARES.has(n.operatorToken.kind) || !/\.now\(\)/.test(textOf(n))) return undefined;
            // A time taken inside the round measures the round.
            const names = textOf(n).match(/\b[A-Za-z_]\w*\b/g) ?? [];
            if (!names.some((x) => inside.has(x))) clocks.push(n);
            return false;
        });
        const inCondition = (n: ts.Node): boolean => !!condition && n.pos >= condition.pos && n.end <= condition.end;
        const throwsOnly = clocks.length > 0 && clocks.every((n) => !inCondition(n));
        if (clocks.length && (throwsOnly || endsEarly(loop, condition))) {
            for (const n of clocks) {
                const op = n.operatorToken.kind;
                const nowLeft = /\.now\(\)/.test(textOf(n.left));
                const less = op === ts.SyntaxKind.LessThanToken || op === ts.SyntaxKind.LessThanEqualsToken;
                const shifted = textOf(n).replace(CLOCK, (c) => `(${c} - earlier)`);
                // `now < end` is true while time is left; `end < now` is true when it is out.
                replace(n, `${RUNTIME}.clock(${where(n)}, (earlier) => ${shifted}, ${nowLeft === less})`);
            }
            return;
        }
        if (clocks.length || !ts.isForStatement(loop) || !condition || !loop.initializer || !ts.isVariableDeclarationList(loop.initializer)) return;
        const counter = loop.initializer.declarations[0];
        const first = ts.isBinaryExpression(condition) && condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? leftmost(condition) : condition;
        const sleeps = SLEEPS.test(textOf(loop.statement)) || (loop.incrementor && SLEEPS.test(textOf(loop.incrementor)));
        if (!sleeps || !endsEarly(loop, condition) || !counter || !ts.isIdentifier(counter.name) || (loop.initializer.flags & ts.NodeFlags.Let) === 0) return;
        if (!ts.isBinaryExpression(first) || !COMPARES.has(first.operatorToken.kind) || textOf(first.left) !== counter.name.text) return;
        edits.push({ start: loop.initializer.end, end: loop.initializer.end, text: ', patient$ = {}' });
        replace(first, `${RUNTIME}.rounds(${where(first)}, ${textOf(first)}, patient$)`);
    };

    const visit = (n: ts.Node): void => {
        if (isLoop(n)) visitLoop(n);
        if (ts.isCallExpression(n)) {
            const callee = textOf(n.expression);
            const inRace = ((): boolean => {
                for (let p: ts.Node = n.parent, up = 0; p && up < 6; p = p.parent, up++) {
                    if (ts.isArrayLiteralExpression(p) && ts.isCallExpression(p.parent) && textOf(p.parent.expression) === 'Promise.race') return true;
                }
                return false;
            })();
            const [fn, ms] = n.arguments;
            const long = (x: ts.Expression | undefined): boolean => !!x && ts.isNumericLiteral(x) && Number(x.text) >= 5000;
            if (callee === 'setTimeout' && fn && ms && ((ts.isArrowFunction(fn) && GIVES_UP.test(textOf(fn))) || (inRace && long(ms) && n.arguments.length === 2))) {
                edits.push({ start: n.expression.getStart(source), end: fn.getStart(source), text: `${RUNTIME}.giveUp(${where(n)}, ` });
            } else if (callee === 'sleep' && inRace && long(fn)) {
                replace(n, `new Promise((resolve) => { ${RUNTIME}.giveUp(${where(n)}, resolve, ${textOf(fn!)}); })`);
            } else if (callee === 'AbortSignal.timeout' && fn && ts.isNumericLiteral(fn) && Number(fn.text) >= PROBE_MS) {
                replace(fn, `${RUNTIME}.request(${textOf(fn)})`);
            }
        }
        ts.forEachChild(n, visit);
    };
    visit(source);

    let out = code;
    for (const e of edits.sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
    return out;
}

function leftmost(e: ts.BinaryExpression): ts.Expression {
    let at: ts.Expression = e;
    while (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) at = at.left;
    return at;
}
