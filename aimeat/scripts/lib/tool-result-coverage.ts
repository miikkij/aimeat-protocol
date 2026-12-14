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
 *     `expectRefusal(…)` call;
 *   - an assertion on a call's variable is STRONG success (`!r.isError`, `r.ok === true`, a 2xx or 3xx
 *     status), REFUSAL (`r.isError`, a 4xx, `ok === false`, an error code, `expectRefusal(r, …)`), or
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
 * @structure
 *   - CoverageLevel, ToolCoverage: one row per tool
 *   - judge(): how an assertion treats one variable
 *   - analyzeSuite(): the hits of one suite's text
 *   - toolResultCoverage(): every catalog tool's level over every E2E suite
 * @version-history
 *   v1.0.0 — 2026-12-14 — From the analyzer of the 94-tool coverage round, made a gate library. Fixed
 *     while moving: `<harness>.test(` is a test block, a variable derived from a non-tool read counts as
 *     a read, any non-refusal assertion naming the read counts (`after - before === 25`), and a value
 *     derived from the tool's own answer is never its read-back.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type * as TS from 'typescript';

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
export interface Hit { file: string; line: number; cls: HitClass; readBack: boolean }

const RANK: Record<CoverageLevel, number> = { none: 0, named: 1, 'refusal-only': 2, success: 3, 'success-readback': 4 };

/** The parity suite calls every tool with made-up input and compares two surfaces; it is not coverage. */
const SKIP = new Set(['e2e-cli-mcp-parity.ts']);

const esc = (v: string): string => v.replace(/[$]/g, '\\$');
const named = (cond: string, v: string): boolean => new RegExp(`(?<![.\\w$])${esc(v)}\\b`).test(cond);

/**
 * How an assertion condition treats variable `v`: 'strong' success, 'refusal', 'weak' success, 'named'
 * (it names v in neither shape: `after - before === 25`, `typeof v`), or null (not about v).
 */
export function judge(cond: string, v: string): 'strong' | 'refusal' | 'weak' | 'named' | null {
    if (!named(cond, v)) return null;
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
        new RegExp(`expectRefusal\\(\\s*${e}\\b`),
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
    const isStrong = strong.some(r => r.test(cond));
    const isNeg = neg.some(r => r.test(cond));
    const isPos = pos.some(r => r.test(cond));
    if (isStrong && !isNeg) return 'strong';
    if (isNeg && !isPos) return 'refusal';
    if (isPos && !isNeg) return 'weak';
    if (isPos && isNeg) return new RegExp(`!\\s*${chain}\\.isError`).test(cond) ? 'weak' : 'refusal';
    return 'named';
}

interface Call { name: string; pos: number; tools: string[]; node: TS.Node; root: Call | null }

/** Every hit of the catalog tools in one suite's source. */
export function analyzeSuite(file: string, text: string, tools: Set<string>, destructive: Set<string> = new Set()): Map<string, Hit[]> {
    const toolRe = /\baimeat_[a-z0-9_]+\b/g;
    const toolsIn = (s: string): string[] => [...new Set((s.match(toolRe) ?? []).filter(t => tools.has(t)))];
    const out = new Map<string, Hit[]>();
    const add = (tool: string, h: Hit): void => { if (!out.has(tool)) out.set(tool, []); out.get(tool)!.push(h); };
    if (!toolsIn(text).length) return out;

    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line + 1;
    const blocks: Array<{ start: number; end: number }> = [];
    const calls: Call[] = [];
    const asserts: Array<{ cond: string; pos: number }> = [];
    const loose: Array<{ tool: string; pos: number }> = [];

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
        const src = calls.filter(c => c.pos < n.getStart() && named(init, c.name)).sort((a, b) => b.pos - a.pos)[0];
        if (src) for (const name of names) calls.push({ name, pos: n.getStart(), tools: src.tools, node: n, root: src.root });
    };

    const visit = (n: TS.Node): void => {
        // A named helper that runs a flow and asserts it (`async function agentConnects(…)`) is a block too.
        if (ts.isFunctionDeclaration(n) && n.body) blocks.push({ start: n.getStart(), end: n.getEnd() });
        if (ts.isCallExpression(n)) {
            const callee = n.expression.getText(sf);
            if (/^(?:test|it|[A-Za-z_$][\w$]*\.test)$/.test(callee) && n.arguments.length >= 2 && isFn(n.arguments[1])) {
                blocks.push({ start: n.getStart(), end: n.getEnd() });
            }
            if (/^(?:assert|assert\.ok|expect)$/.test(callee) && n.arguments[0]) asserts.push({ cond: n.arguments[0].getText(sf), pos: n.getStart() });
            if (callee === 'expectRefusal') asserts.push({ cond: `expectRefusal(${n.arguments.map(a => a.getText(sf)).join(', ')})`, pos: n.getStart() });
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

    const blockOf = (pos: number) => blocks.filter(b => b.start <= pos && pos <= b.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    /** The latest declaration of `name` at or before pos: an assertion is about that one. */
    const latest = (name: string, pos: number) => calls.filter(c => c.name === name && c.pos <= pos).sort((a, b) => b.pos - a.pos)[0];
    const about = (c: Call, from: number, to: number) => asserts.filter(a => a.pos > from && a.pos <= to && latest(c.name, a.pos) === c);

    for (const c of calls) {
        if (!c.tools.length) continue;
        const next = calls.filter(o => o.name === c.name && o.pos > c.pos).sort((a, b) => a.pos - b.pos)[0];
        // A value taken out of the answer (`const id = JSON.parse(toolText(r)).request?.id`) that is checked
        // at all is a field of the answer checked: weak success, as `r.request.id` would be.
        const kinds = new Set(about(c, c.pos, next ? next.pos - 1 : Number.MAX_SAFE_INTEGER)
            .map(a => judge(a.cond, c.name)).map(k => (k === 'named' && c.root !== c ? 'weak' : k)));
        const cls: HitClass = kinds.has('strong') ? 'success' : kinds.has('refusal') ? 'refusal' : kinds.has('weak') ? 'success' : 'unasserted';
        let readBack = false;
        const blk = cls === 'success' ? blockOf(c.pos) : undefined;
        if (blk) {
            // After a removal, a read that is refused or finds nothing IS the read-back, unless it is the
            // same tool asked again (`again = delete(x)` → NOT_FOUND proves the answer, not the store).
            const removes = c.tools.some(t => destructive.has(t));
            readBack = calls.some(o => o.root !== c.root && o.pos > c.pos && o.pos <= blk.end && (() => {
                const ks = about(o, o.pos, blk.end).map(a => judge(a.cond, o.name));
                if (ks.includes('refusal')) return removes && !o.tools.some(t => c.tools.includes(t));
                return ks.some(k => k === 'strong' || k === 'weak' || k === 'named');
            })())
                // Or a read inside the assertion itself: `assert((await listed(t)).stopped === false, …)`,
                // or of the state an outside stand-in recorded: `assert(up.stats.sends === before + 1, …)`.
                || asserts.some(a => {
                    if (a.pos <= c.pos || a.pos > blk.end || c.tools.some(t => a.cond.includes(t))) return false;
                    if (!removes && /\b40\d\b|isError(?!\s*(?:===\s*false|!==\s*true))|\.ok\s*===\s*false/.test(a.cond.replace(/!\s*\(?[\w.?]*isError/g, ''))) return false;
                    if (/\bawait\b/.test(a.cond)) return true;
                    const own = calls.filter(o => o.root === c.root && o.pos <= a.pos).map(o => o.name);
                    return !own.some(n => named(a.cond, n)) && !calls.some(o => o.pos > c.pos && o.pos < a.pos && named(a.cond, o.name))
                        && /[\w$\]]\??\.[A-Za-z_$]|[\w$]\[/.test(a.cond);
                });
        }
        for (const t of c.tools) add(t, { file, line: lineOf(c.node.getStart()), cls, readBack });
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
