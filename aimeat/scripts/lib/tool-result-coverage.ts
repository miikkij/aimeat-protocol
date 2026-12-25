/**
 * @file scripts/lib/tool-result-coverage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How far an E2E suite takes each catalog tool: named only, asserted refused, run to a
 *   successful result, or run to a result that a later read in the same test confirms. The second
 *   question of `pnpm check:mcp-test-calls` (scripts/check-mcp-test-calls.ts) reads it.
 *
 *   WHY. A tool that a suite names, or only calls and checks the tool's own answer for, proves little:
 *   on 2026-12-14 the MCP test of a domain removal stayed green with the removal disabled, because it
 *   read only what the tool said it had done. The coverage report of that day (Platform Development
 *   Notes doc-mxndmf2pkvmo) found 26 tools no suite ran to success and 68 write tools no suite read
 *   back, and every one of them was written by hand.
 *
 *   HOW IT READS A SUITE. The TypeScript syntax tree of each test/e2e-*.ts file, never its runtime:
 *   - a CALL is a variable bound from an awaited expression (`const r = await callTool(s, 'aimeat_x')`,
 *     `const { body } = await …`), or a variable derived without `await` from such a variable
 *     (`const data = toolText(r.body)`), which keeps the tools and the root call of its source;
 *   - an ASSERTION is the first argument of `assert`, `assert.ok`, `expect`, or a whole
 *     `expectRefusal(…)` or `refusedWith(…)` (test/helpers/surface.ts) call;
 *   - an assertion on a call's variable is STRONG success (`!r.isError`, `r.ok === true`, a 2xx or 3xx
 *     status), REFUSAL (`r.isError`, a 4xx, `ok === false`, an error code, `expectRefusal(r, …)`, `refusedWith(r, …)`), or
 *     WEAK success (a field of the answer is read, which a refusal's text also has);
 *   - a tool is RUN TO SUCCESS where a call naming it is asserted strong or weak success and never
 *     refused, and READ BACK when, later in the same test block, another call whose root is not the
 *     tool's own call is asserted without being refused, or an assertion itself awaits a read.
 *   A test block is `test(name, fn)`, `it(name, fn)`, `<harness>.test(name, fn)`, or a named function
 *   declaration (a helper that runs a flow and asserts it). A read of the state an outside stand-in
 *   recorded (`up.stats.sends === before + 1`) counts too: it is the read of what the tool did.
 *
 *   WHAT IT CANNOT SEE. A read through a helper that asserts inside itself, or a read in another test
 *   block, is invisible; such a tool is listed with the place its read-back is (an ANSWER), so the
 *   list says where to look.
 *
 *   RULE 2B MODE (`rule2b: true`, scripts/check-test-readbacks.ts). The keys are write routes and write
 *   tools (`keysOf`), and the reading differs where Rule 2b asks more or the suites were read by hand:
 *   - a refused write needs a later read too (one that shows nothing changed);
 *   - the read may sit in the next test block of the same flow;
 *   - a read is a call that names no write key, an awaited call of a suite helper that asserts inside
 *     itself, or, after a write done, a refused call of another write (the effect of the write: an
 *     opt-out followed by OPTED_OUT, a disable followed by 403);
 *   - `assert.equal(a, b)` and its kin are assertions;
 *   - a write in a test named `Setup…`, `Seed…`, `Fixture: …`, `Cleanup…` or `Teardown…` (a number before the
 *     word is allowed), or outside every test block (a helper's own body), is no row:
 *     a fixture is not the subject, and a helper's write is counted where the helper is called;
 *   - a call is one row, whatever number of variables hold its answer;
 *   - what the window of two tests does not show is looked for further away, linked by resource
 *     (scripts/lib/readback-links.ts), and the hit then carries the `form` and the line of its proof.
 *   A call whose answer is bound as `{ status }` and asserted on that alone is no row: it never was one.
 * @structure
 *   - CoverageLevel, ToolCoverage: one row per tool
 *   - judge(): how an assertion treats one variable
 *   - analyzeSuite(): the hits of one suite's text
 *   - toolResultCoverage(): every catalog tool's level over every E2E suite
 * @version-history
 *   v1.2.0 — 2026-12-25 — Rule 2b mode: proofs linked by resource (readback-links.ts), one row per call, more
 *     fixture titles, a helper that throws. The tool mode reads as before.
 *   v1.1.3 — 2026-12-25 — `refusedWith(r, …)` (test/helpers/surface.ts) is read as the refusal it asserts.
 *   v1.1.2 — 2026-12-16 — A variable name goes into its pattern through utils/regex-literal, which
 *     escapes the backslash too; the old escape covered `$` only (CodeQL js/incomplete-sanitization 1889).
 *   v1.1.1 — 2026-12-15 — A test named `Cleanup…` or `Teardown…` is a fixture test, as `Setup…` is.
 *   v1.1.0 — 2026-12-15 — Rule 2b mode for check:test-readbacks (AnalyzeOptions); the tool mode reads
 *     as before.
 *   v1.0.0 — 2026-12-14 — From the analyzer of the 94-tool coverage round, made a gate library. Fixed
 *     while moving: `<harness>.test(` is a test block, a variable derived from a non-tool read counts as
 *     a read, any non-refusal assertion naming the read counts (`after - before === 25`), and a value
 *     derived from the tool's own answer is never its read-back.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type * as TS from 'typescript';
import { regexLiteral } from '../../src/utils/regex-literal.js';
import { linkReader, type LinkForm } from './readback-links.js';

const require = createRequire(import.meta.url);
const ts = require('typescript') as typeof TS;

/** none < named < refusal-only < success < success-readback. */
export type CoverageLevel = 'none' | 'named' | 'refusal-only' | 'success' | 'success-readback';

export interface ToolCoverage {
    tool: string;
    level: CoverageLevel;
    /** `file:line` of the strongest hit, or null. */
    at: string | null;
}

/** How a hit treats its tool. */
export type HitClass = 'success' | 'refusal' | 'unasserted';
/** One place a suite names a tool: how it treats it, and whether a later read confirms the result. */
export interface Hit { file: string; line: number; cls: HitClass; readBack: boolean; /** Rule 2b: the linked proof further away, when the window held no read. */ form?: LinkForm; at?: number }

const RANK: Record<CoverageLevel, number> = { none: 0, named: 1, 'refusal-only': 2, success: 3, 'success-readback': 4 };

/** The parity suite calls every tool with made-up input and compares two surfaces; it is not coverage. */
const SKIP = new Set(['e2e-cli-mcp-parity.ts']);

const esc = regexLiteral;
/** The words of a condition that can be a variable: not a field after a dot. */
const WORDS = /(?<![.\w$])[\w$]+/g;
const spoken = new Map<string, Set<string>>();
const named = (cond: string, v: string): boolean => {
    let words = spoken.get(cond);
    if (!words) spoken.set(cond, words = new Set(cond.match(WORDS)));
    return words.has(v);
};

interface Shapes { strong: RegExp[]; neg: RegExp[]; pos: RegExp[]; notError: RegExp }
const shapes = new Map<string, Shapes>();
/** The shapes an assertion on variable `v` can have, built once per name. */
function shapesOf(v: string): Shapes {
    const known = shapes.get(v);
    if (known) return known;
    const e = esc(v);
    const chain = `(?<![.\\w$])${e}(?:\\??\\.\\w+)*\\??`;
    const strong = [
        new RegExp(`!\\s*${chain}\\.isError`),
        new RegExp(`${chain}\\.isError\\s*(?:===\\s*false|!==\\s*true)`),
        new RegExp(`${chain}\\.ok\\s*(?:===\\s*true|!==\\s*false)`),
        new RegExp(`${chain}\\.status\\s*(?:===|<)\\s*[23]\\d\\d`),
    ];
    const neg = [
        new RegExp(`(?<![!])${chain}\\.isError\\b(?!\\s*===\\s*false)(?!\\s*!==\\s*true)`),
        new RegExp(`${chain}\\.ok\\s*===\\s*false`),
        new RegExp(`${chain}\\.status\\s*===\\s*4\\d\\d`),
        new RegExp(`${chain}\\.status\\s*>=\\s*400`),
        new RegExp(`!!\\s*${chain}\\.error\\b`),
        new RegExp(`${chain}\\.(?:error|code)\\b[^,]*===\\s*'[A-Z_]+'`),
        new RegExp(`(?:expectRefusal|refusedWith)\\(\\s*${e}\\b`),
        // A refusal read from the text: r.text.includes('NOT_FOUND'), /SCOPE_DENIED/.test(r.text).
        new RegExp(`${chain}\\.(?:text|message)\\??\\.includes\\(\\s*['"\`][A-Z][A-Z_]{3,}`),
        new RegExp(`/[^/]*\\b[A-Z][A-Z_]{4,}\\b[^/]*/[a-z]*\\.test\\(\\s*${e}\\b`),
    ];
    const pos = [
        ...strong,
        new RegExp(`(?<![.\\w$])${e}\\s*\\.(?:length|includes|some|every|find)\\b`),
        // Any field of the answer read in the condition (`result.deleted === true`, `(d.links ?? []).some`).
        new RegExp(`(?<![.\\w$])${e}(?:\\??\\.\\w+)+`),
        // A field read through a wrapper: `JSON.parse(toolText(signed)).request`.
        new RegExp(`(?<![.\\w$])${e}(?:\\??\\.\\w+)*\\s*\\)+\\s*\\??\\.\\w+`),
    ];
    const built = { strong, neg, pos, notError: new RegExp(`!\\s*${chain}\\.isError`) };
    shapes.set(v, built);
    return built;
}

/**
 * How an assertion condition treats variable `v`: 'strong' success, 'refusal', 'weak' success, 'named'
 * (it names v in neither shape: `after - before === 25`, `typeof v`), or null (not about v).
 */
export function judge(cond: string, v: string): 'strong' | 'refusal' | 'weak' | 'named' | null {
    if (!named(cond, v)) return null;
    const { strong, neg, pos, notError } = shapesOf(v);
    const isStrong = strong.some(r => r.test(cond));
    const isNeg = neg.some(r => r.test(cond));
    const isPos = pos.some(r => r.test(cond));
    if (isStrong && !isNeg) return 'strong';
    if (isNeg && !isPos) return 'refusal';
    if (isPos && !isNeg) return 'weak';
    if (isPos && isNeg) return notError.test(cond) ? 'weak' : 'refusal';
    return 'named';
}

interface Call { name: string; pos: number; tools: string[]; node: TS.Node; root: Call | null }

/** How analyzeSuite reads: the keys a piece of text names, and the Rule 2b mode (see the header). */
export interface AnalyzeOptions { keysOf?: (s: string) => string[]; rule2b?: boolean }

/** Every hit of the catalog tools (or of `opts.keysOf`'s keys) in one suite's source. */
export function analyzeSuite(file: string, text: string, tools: Set<string>, destructive: Set<string> = new Set(), opts: AnalyzeOptions = {}): Map<string, Hit[]> {
    const toolRe = /\baimeat_[a-z0-9_]+\b/g;
    const toolsIn = opts.keysOf ?? ((s: string): string[] => [...new Set((s.match(toolRe) ?? []).filter(t => tools.has(t)))]);
    const r2b = opts.rule2b === true;
    const out = new Map<string, Hit[]>();
    const add = (tool: string, h: Hit): void => { if (!out.has(tool)) out.set(tool, []); out.get(tool)!.push(h); };
    if (!toolsIn(text).length) return out;

    // Rule 2b: a `status` taken out of the answer (`const { status, body } = …`) is read as `r.status`.
    const verdicts = new Map<string, ReturnType<typeof judge>>();
    const judged = (cond: string, v: string): ReturnType<typeof judge> => {
        const id = `${v} ${cond}`;
        if (!verdicts.has(id)) {
            verdicts.set(id, r2b && /^status$|Status$/.test(v)
                ? judge(cond.replace(new RegExp(`(?<![.\\w$])${esc(v)}\\b`, 'g'), `${v}.status`), v) : judge(cond, v));
        }
        return verdicts.get(id)!;
    };
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const blocks: Array<{ start: number; end: number; setup?: boolean; title?: string }> = [];
    const calls: Call[] = [];
    const asserts: Array<{ cond: string; pos: number; node: TS.CallExpression }> = [];
    const loose: Array<{ tool: string; pos: number }> = [];
    // Rule 2b: the suite's helpers that assert inside themselves, and every awaited call of a named function.
    const assertingHelpers = new Set<string>();
    const throwingHelpers = new Set<string>();
    const helperCalls: Array<{ name: string; pos: number; text: string; node: TS.Node }> = [];

    const isFn = (n: TS.Node | undefined): boolean => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n));
    const record = (names: string[], init: string, n: TS.Node): void => {
        if (/\bawait\b|\.then\(/.test(init)) {
            for (const name of names) {
                const c: Call = { name, pos: n.getStart(), tools: toolsIn(init), node: n, root: null };
                c.root = c;
                calls.push(c);
            }
            return;
        }
        // A value derived from an earlier answer: `const data = JSON.parse(body.result…)`, `toolText(link.body)`.
        const said = new Set(init.match(WORDS));
        const src = said.size ? calls.filter(c => said.has(c.name) && c.pos < n.getStart()).sort((a, b) => b.pos - a.pos)[0] : undefined;
        if (src) for (const name of names) calls.push({ name, pos: n.getStart(), tools: src.tools, node: n, root: src.root });
    };

    const visit = (n: TS.Node): void => {
        // A named helper that runs a flow and asserts it (`async function agentConnects(…)`) is a block too;
        // in Rule 2b mode its writes are counted where it is called, and only its asserting is recorded.
        if (ts.isFunctionDeclaration(n) && n.body) {
            if (!r2b) blocks.push({ start: n.getStart(), end: n.getEnd() });
            else if (n.name && /\b(?:assert(?:\.\w+)?|expect|expectRefusal|refusedWith)\s*\(/.test(n.body.getText(sf))) assertingHelpers.add(n.name.text);
            else if (n.name && /\bthrow\b/.test(n.body.getText(sf))) throwingHelpers.add(n.name.text);
        }
        if (r2b && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isFn(n.initializer)
            && /\b(?:assert(?:\.\w+)?|expect|expectRefusal|refusedWith)\s*\(/.test(n.initializer.getText(sf))) assertingHelpers.add(n.name.text);
        else if (r2b && ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isFn(n.initializer) && /\bthrow\b/.test(n.initializer.getText(sf))) throwingHelpers.add(n.name.text);
        if (r2b && ts.isAwaitExpression(n) && ts.isCallExpression(n.expression) && ts.isIdentifier(n.expression.expression)) {
            helperCalls.push({ name: n.expression.expression.text, pos: n.getStart(), text: n.getText(sf), node: n });
        }
        if (ts.isCallExpression(n)) {
            const callee = n.expression.getText(sf);
            if (/^(?:test|it|[A-Za-z_$][\w$]*\.test)$/.test(callee) && n.arguments.length >= 2 && isFn(n.arguments[1])) {
                // A test whose name says it sets up (`Setup: …`) makes fixtures: its writes are not its subject.
                blocks.push({ start: n.getStart(), end: n.getEnd(), title: n.arguments[0]!.getText(sf), setup: /^['"`]\s*(?:[A-Z]?\d+\w?\.\s*)?(?:(?:setup|cleanup|teardown|seed)\b|fixture:)/i.test(n.arguments[0]!.getText(sf)) });
            }
            if (/^(?:assert|assert\.ok|expect)$/.test(callee) && n.arguments[0]) asserts.push({ cond: n.arguments[0].getText(sf), pos: n.getStart(), node: n });
            // node:assert's comparisons read both sides: `assert.equal(list.length, 2)`.
            if (r2b && /^assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|match)$/.test(callee) && n.arguments.length >= 2) {
                asserts.push({ cond: `${n.arguments[0]!.getText(sf)} === ${n.arguments[1]!.getText(sf)}`, pos: n.getStart(), node: n });
            }
            if (callee === 'expectRefusal' || callee === 'refusedWith') asserts.push({ cond: `${callee}(${n.arguments.map(a => a.getText(sf)).join(', ')})`, pos: n.getStart(), node: n });
        }
        if (ts.isVariableDeclaration(n) && n.initializer) {
            const names = ts.isIdentifier(n.name) ? [n.name.text]
                : ts.isObjectBindingPattern(n.name) ? n.name.elements.map(e => e.name).filter(ts.isIdentifier).map(i => i.text) : [];
            record(names, n.initializer.getText(sf), n);
        }
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) {
            const init = n.right.getText(sf);
            if (/\bawait\b/.test(init)) record([n.left.text], init, n);
        }
        if (ts.isStringLiteral(n) && tools.has(n.text)) loose.push({ tool: n.text, pos: n.getStart() });
        ts.forEachChild(n, visit);
    };
    visit(sf);

    const ownBlock = (pos: number) => blocks.filter(b => b.start <= pos && pos <= b.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    // Rule 2b: the read may sit in the next test of the same flow, so the window runs to that test's end.
    const blockOf = (pos: number) => {
        const b = ownBlock(pos);
        if (!b || !r2b) return b;
        const nextB = blocks.filter(o => o.start > b.end).sort((x, y) => x.start - y.start)[0];
        return { start: b.start, end: nextB ? nextB.end : b.end, setup: b.setup };
    };
    /** The latest declaration of `name` at or before pos: an assertion is about that one. */
    const byName = new Map<string, Call[]>();
    for (const c of calls) byName.set(c.name, [...(byName.get(c.name) ?? []), c]);
    for (const list of byName.values()) list.sort((a, b) => b.pos - a.pos);
    const latest = (name: string, pos: number) => byName.get(name)!.find(c => c.pos <= pos);
    const speaking = new Map<string, typeof asserts>();
    /** The assertions that name a variable. */
    const naming = (name: string) => {
        if (!speaking.has(name)) speaking.set(name, asserts.filter(a => named(a.cond, name)));
        return speaking.get(name)!;
    };
    const about = (c: Call, from: number, to: number) => naming(c.name).filter(a => a.pos > from && a.pos <= to && latest(c.name, a.pos) === c);

    // A value taken out of the answer (`const id = JSON.parse(toolText(r)).request?.id`) that is checked
    // at all is a field of the answer checked: weak success, as `r.request.id` would be.
    const kindsOf = (c: Call, read: typeof judge = judged): Set<ReturnType<typeof judge>> => {
        const next = byName.get(c.name)!.filter(o => o.pos > c.pos).at(-1);
        return new Set(about(c, c.pos, next ? next.pos - 1 : Number.MAX_SAFE_INTEGER)
            .map(a => read(a.cond, c.name)).map(k => (k === 'named' && c.root !== c ? 'weak' : k)));
    };
    const classOf = (kinds: Set<ReturnType<typeof judge>>): HitClass => (kinds.has('strong') ? 'success' : kinds.has('refusal') ? 'refusal' : kinds.has('weak') ? 'success' : 'unasserted');
    /** Two variables of one answer. In Rule 2b mode `const { status, body } = await …` is one answer too. */
    const sameAnswer = (o: Call, c: Call): boolean => (r2b ? o.root!.node === c.root!.node : o.root === c.root);
    /** Is there a read in the window: the same test, and in Rule 2b mode the next one? */
    const windowRead = (c: Call, cls: HitClass): boolean => {
        const blk = cls === 'success' || (r2b && cls === 'refusal') ? blockOf(c.pos) : undefined;
        if (!blk) return false;
        // After a removal, a read that is refused or finds nothing IS the read-back, unless it is the
        // same tool asked again (`again = delete(x)` → NOT_FOUND proves the answer, not the store).
        const removes = cls === 'success' && c.tools.some(t => destructive.has(t));
        return calls.some(o => !sameAnswer(o, c) && o.pos > c.pos && o.pos <= blk.end && (() => {
            const ks = about(o, o.pos, blk.end).map(a => judged(a.cond, o.name));
            // Rule 2b: another write is no read, except the refusal that shows a done write took effect.
            if (r2b && o.tools.length) return cls === 'success' && ks.includes('refusal') && !o.tools.some(t => c.tools.includes(t));
            if (ks.includes('refusal')) return removes && !o.tools.some(t => c.tools.includes(t));
            return ks.some(k => k === 'strong' || k === 'weak' || k === 'named');
        })())
            // Rule 2b: an awaited suite helper that asserts inside itself and names no write (`await readKey(k, v)`).
            || (r2b && helperCalls.some(h => h.pos > c.node.getEnd() && h.pos <= blk.end && assertingHelpers.has(h.name) && !toolsIn(h.text).length))
            // Or a read inside the assertion itself: `assert((await listed(t)).stopped === false, …)`,
            // or of the state an outside stand-in recorded: `assert(up.stats.sends === before + 1, …)`.
            || asserts.some(a => {
                if (a.pos <= c.pos || a.pos > blk.end || c.tools.some(t => a.cond.includes(t))) return false;
                if (!removes && /\b40\d\b|isError(?!\s*(?:===\s*false|!==\s*true))|\.ok\s*===\s*false/.test(a.cond.replace(/!\s*\(?[\w.?]*isError/g, ''))) return false;
                if (/\bawait\b/.test(a.cond)) return true;
                const own = calls.filter(o => sameAnswer(o, c) && o.pos <= a.pos).map(o => o.name);
                return !own.some(n => named(a.cond, n)) && !calls.some(o => o.pos > c.pos && o.pos < a.pos && named(a.cond, o.name))
                    && /[\w$\]]\??\.[A-Za-z_$]|[\w$]\[/.test(a.cond);
            });
    };
    if (!r2b) {
        for (const c of calls) {
            if (!c.tools.length) continue;
            const cls = classOf(kindsOf(c));
            const readBack = windowRead(c, cls);
            for (const t of c.tools) add(t, { file, line: lineOf(c.node.getStart()), cls, readBack });
        }
    } else {
        // Rule 2b: one row per call. Every variable bound to its answer, and every value taken out of it,
        // says how the call was asserted; a value taken out of the answer is no second write.
        const statements = new Map<TS.Node, Call[]>();
        for (const c of calls) if (c.tools.length) statements.set(c.root!.node, [...(statements.get(c.root!.node) ?? []), c]);
        const proofOf = linkReader({
            sf, calls, asserts, helperCalls, blocks, destructive, judge: judged, keysIn: toolsIn,
            checks: h => assertingHelpers.has(h) || throwingHelpers.has(h),
            about: c => about(c, c.pos, Number.MAX_SAFE_INTEGER),
        });
        for (const [node, vars] of statements) {
            // Only a write inside a test that is not a setup test is a subject.
            const own = ownBlock(vars[0]!.pos);
            if (!own || own.setup) continue;
            // A call asserted on a bare `status` alone was never a row, and the list may not grow: it stays none.
            if (classOf(new Set(vars.flatMap(v => [...kindsOf(v, judge)]))) === 'unasserted') continue;
            const cls = classOf(new Set(vars.flatMap(v => [...kindsOf(v)])));
            const readBack = vars.some(v => windowRead(v, cls));
            for (const t of vars[0]!.tools) {
                const proof = readBack || cls === 'unasserted' ? null : proofOf(vars[0]!, cls, t);
                add(t, { file, line: lineOf(node.getStart()), cls, readBack: readBack || !!proof, ...(proof ? { form: proof.form, at: lineOf(proof.pos) } : {}) });
            }
        }
    }
    // A tool named in an assertion itself: an inline call.
    for (const a of asserts) {
        for (const t of toolsIn(a.cond)) {
            const cls: HitClass = /!\s*\(?\s*await/.test(a.cond) && /isError/.test(a.cond) ? 'success' : /isError/.test(a.cond) ? 'refusal' : 'unasserted';
            add(t, { file, line: lineOf(a.pos), cls, readBack: false });
        }
    }
    // Any other mention: a call whose answer no variable holds, or a name in a list.
    for (const l of loose) {
        if (calls.some(c => c.tools.includes(l.tool) && l.pos >= c.pos && l.pos <= c.node.getEnd())) continue;
        if (asserts.some(a => l.pos >= a.pos && toolsIn(a.cond).includes(l.tool))) continue;
        add(l.tool, { file, line: lineOf(l.pos), cls: 'unasserted', readBack: false });
    }
    return out;
}

/**
 * Every tool's level over the E2E suites in `testDir` (test/e2e-*.ts). `destructive` names the tools
 * whose catalog annotation says they remove something: for them a refused or empty read is the read-back.
 */
export function toolResultCoverage(tools: string[], testDir: string, destructive: Set<string> = new Set()): ToolCoverage[] {
    const set = new Set(tools);
    const hits = new Map<string, Hit[]>();
    for (const f of readdirSync(testDir).filter(n => /^e2e-.*\.ts$/.test(n) && !SKIP.has(n)).sort()) {
        for (const [t, hs] of analyzeSuite(f, readFileSync(join(testDir, f), 'utf-8'), set, destructive)) {
            hits.set(t, [...(hits.get(t) ?? []), ...hs]);
        }
    }
    return [...set].sort().map(tool => {
        let level: CoverageLevel = 'none';
        let at: string | null = null;
        for (const h of hits.get(tool) ?? []) {
            const l: CoverageLevel = h.cls === 'success' ? (h.readBack ? 'success-readback' : 'success') : h.cls === 'refusal' ? 'refusal-only' : 'named';
            if (RANK[l] > RANK[level]) { level = l; at = `${h.file}:${h.line}`; }
        }
        return { tool, level, at };
    });
}

/** Is `have` at least `need`? */
export const reaches = (have: CoverageLevel, need: CoverageLevel): boolean => RANK[have] >= RANK[need];
