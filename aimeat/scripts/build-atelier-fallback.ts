/**
 * @file scripts/build-atelier-fallback.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes the Atelier kit's colour fallback for browsers without color-mix() (Safari
 *   before 16.2) or relative colour syntax such as `oklch(from …)` (Safari before 16.4), which is
 *   iOS 15 and macOS Monterey's Safari 15 among the browsers the node supports (the floor is Safari
 *   15.4, test/unit/safari-floor.test.ts).
 *
 *   WHY A FALLBACK AND NOT A REWRITE. The kit composes every colour from the theme tokens with
 *   color-mix(), on purpose (the contract's header). An older browser drops a plain declaration it
 *   cannot parse, so the previous one in the cascade applies, and it keeps a custom property whose
 *   value it cannot use, so every `var()` of it becomes invalid where it is used: the primary button
 *   had no background and its white text vanished, chord maps lost their strokes, accent chips went
 *   blank (BrowserStack walk, 2026-12-14). The fallback re-declares each such declaration inside
 *   `@supports not (…)` with a plain value, so a browser that has the functions never reads it.
 *
 *   THE PLAIN VALUE. color-mix(in <space>, A p%, B q%) becomes its heavier colour (A when p ≥ q);
 *   a mix with `transparent` becomes the other colour only when that colour carries 85% or more,
 *   otherwise `transparent`, so a faint wash disappears rather than turning solid. A tint of 10% or
 *   more over a ground colour (the page or a surface) becomes the theme's border grey
 *   (--color-base-300), because the ground alone vanishes into the card under it: an off switch's
 *   track and a badge stay visible. A relative colour
 *   `<fn>(from X …)` becomes X. Nested functions resolve from the outside in. The result is the
 *   palette's own colour without the tint, the same token the mix started from.
 *
 *   WHERE IT GOES. The imported sheets' fallbacks are one generated sheet, aimeat-atelier/
 *   colour-fallback.css, imported last in aimeat-atelier.css, so each fallback rule follows the rule
 *   it repeats, with the same selector and so the same specificity. The contract's own rules in
 *   aimeat-atelier.css come after every import and sit at :where() zero specificity, so their
 *   fallback is written at the end of that file between two marker comments, after the contract.
 * @usage cd aimeat && pnpm build:atelier-fallback   (test/unit/safari-floor.test.ts holds both fresh)
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (Safari 15 walk of 64 apps, wish
 *     wish-safari-15-atelier-kit-colours-family-together-and-katabasis-).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FALLBACK_SHEET = 'aimeat-atelier/colour-fallback.css';
export const MAIN_SHEET = 'aimeat-atelier.css';
export const BEGIN_MARK = '/* ── BEGIN generated colour fallback (pnpm build:atelier-fallback; do not edit by hand) ── */';
export const END_MARK = '/* ── END generated colour fallback ── */';

const MIX = 'color-mix(';
const RELATIVE = /\b(oklch|oklab|lch|lab|rgb|rgba|hsl|hsla|hwb|color)\(\s*from\s/i;
const HAS_MIX = /color-mix\(/i;
const SUPPORTS_MIX = '(color: color-mix(in oklab, red, blue))';
const SUPPORTS_RELATIVE = '(color: oklch(from red l c h))';
/** A ground colour of the kit: the page, a surface, or the theme's base the kit reads them from. */
const GROUND = /^var\(\s*--(ak-bg|ak-surface|ak-surface-2|color-base-100|color-base-200)\b/;
/** What a tint over a ground becomes: the theme's border grey, light and dark alike. */
const TINT_ON_GROUND = 'var(--color-base-300, #d7dce4)';

interface Block { prelude: string; decls: string[]; children: Block[] }

/** Comments become spaces of the same length, so offsets and line breaks stay. */
function stripComments(css: string): string {
    return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

/** Parse a sheet into nested blocks: at-rules and rules with their declarations, in source order. */
export function parseSheet(css: string): Block {
    const src = stripComments(css);
    let i = 0;
    function block(prelude: string): Block {
        const out: Block = { prelude, decls: [], children: [] };
        let buf = '';
        let depth = 0;
        let quote = '';
        for (; i < src.length; i++) {
            const ch = src[i];
            if (quote) { buf += ch; if (ch === '\\') { buf += src[++i] ?? ''; } else if (ch === quote) quote = ''; continue; }
            if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
            if (ch === '(') { depth++; buf += ch; continue; }
            if (ch === ')') { depth--; buf += ch; continue; }
            if (depth > 0) { buf += ch; continue; }
            if (ch === '{') { i++; const child = block(buf.trim()); out.children.push(child); buf = ''; continue; }
            if (ch === '}') { const d = buf.trim(); if (d) out.decls.push(d); return out; }
            if (ch === ';') { const d = buf.trim(); if (d && !d.startsWith('@')) out.decls.push(d); buf = ''; continue; }
            buf += ch;
        }
        const d = buf.trim();
        if (d && !d.startsWith('@')) out.decls.push(d);
        return out;
    }
    return block('');
}

/** Split at commas outside parentheses. */
function splitTop(s: string, sep = ','): string[] {
    const parts: string[] = [];
    let depth = 0, cur = '';
    for (const ch of s) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === sep && depth === 0) { parts.push(cur); cur = ''; continue; }
        cur += ch;
    }
    parts.push(cur);
    return parts.map((p) => p.trim());
}

/** Index of the parenthesis that closes the one opened just before `from`. */
function closeParen(s: string, from: number): number {
    let depth = 1;
    for (let j = from; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')') { depth--; if (depth === 0) return j; }
    }
    return s.length;
}

/** One color-mix() stop: its colour and its percentage, when it names one. */
function stop(arg: string): { colour: string; pct: number | null } {
    const words = splitTop(arg, ' ').filter(Boolean);
    let pct: number | null = null;
    const rest: string[] = [];
    for (const w of words) {
        const m = /^(\d+(?:\.\d+)?)%$/.exec(w);
        if (m && pct === null) pct = Number(m[1]); else rest.push(w);
    }
    return { colour: rest.join(' '), pct };
}

/** The plain colour for one color-mix() argument list (the text between its parentheses). */
function plainMix(args: string): string {
    const [, a = '', b = ''] = splitTop(args);
    const sa = stop(a), sb = stop(b);
    let pa = sa.pct, pb = sb.pct;
    if (pa === null && pb === null) { pa = 50; pb = 50; } else if (pa === null) pa = 100 - (pb as number); else if (pb === null) pb = 100 - pa;
    const isClear = (c: string) => /^transparent$/i.test(c);
    if (isClear(sa.colour) || isClear(sb.colour)) {
        const [other, weight] = isClear(sa.colour) ? [sb.colour, pb as number] : [sa.colour, pa as number];
        return weight >= 85 ? plainValue(other) : 'transparent';
    }
    const [heavy, light, lightWeight] = (pa as number) >= (pb as number) ? [sa.colour, sb.colour, pb as number] : [sb.colour, sa.colour, pa as number];
    // A tint over a ground (an off switch's track, a badge, a skeleton line): the ground alone would
    // vanish into the card under it, so it takes the theme's border grey, which follows the mode.
    if (GROUND.test(heavy) && !GROUND.test(light) && lightWeight >= 10) return TINT_ON_GROUND;
    return plainValue(heavy);
}

/** The origin colour of a relative colour's argument list (`from X l c h` gives X). */
function plainRelative(args: string): string {
    const body = args.replace(/^\s*from\s+/i, '');
    const origin = splitTop(body, ' ').filter(Boolean)[0] ?? 'currentColor';
    return plainValue(origin);
}

/** A declaration value with every color-mix() and relative colour replaced by its plain colour. */
export function plainValue(value: string): string {
    let out = '';
    let rest = value;
    for (;;) {
        const mixAt = rest.toLowerCase().indexOf(MIX);
        const rel = RELATIVE.exec(rest);
        const relAt = rel ? rel.index : -1;
        if (mixAt < 0 && relAt < 0) return out + rest;
        if (mixAt >= 0 && (relAt < 0 || mixAt <= relAt)) {
            const open = mixAt + MIX.length;
            const close = closeParen(rest, open);
            out += rest.slice(0, mixAt) + plainMix(rest.slice(open, close));
            rest = rest.slice(close + 1);
        } else {
            const open = rest.indexOf('(', relAt) + 1;
            const close = closeParen(rest, open);
            out += rest.slice(0, relAt) + plainRelative(rest.slice(open, close));
            rest = rest.slice(close + 1);
        }
    }
}

/** Which @supports test a declaration needs: the functions it uses that a browser may lack. */
function condition(decl: string): string | null {
    const mix = HAS_MIX.test(decl), rel = RELATIVE.test(decl);
    if (mix && rel) return `not (${SUPPORTS_MIX} and ${SUPPORTS_RELATIVE})`;
    if (mix) return `not ${SUPPORTS_MIX}`;
    if (rel) return `not ${SUPPORTS_RELATIVE}`;
    return null;
}

interface Fallback { context: string[]; decls: string[] }

/**
 * The fallback rules of one parsed sheet, grouped by @supports test, in source order. A rule
 * inside @supports is skipped (it already chose its browsers), and a @keyframes with one such
 * declaration is repeated whole, because a later @keyframes of the same name replaces it.
 */
function collect(root: Block, groups: Map<string, Fallback[]>): void {
    function walk(b: Block, context: string[]): void {
        if (/^@supports\b/i.test(b.prelude)) return;
        if (/^@(-webkit-)?keyframes\b/i.test(b.prelude)) {
            const conds = new Set<string>();
            for (const step of b.children) for (const d of step.decls) { const c = condition(d); if (c) conds.add(c); }
            if (conds.size === 0) return;
            const cond = [...conds].sort()[0];
            const steps = b.children.map((s) => `${s.prelude} { ${s.decls.map(plainDecl).join('; ')} }`);
            push(groups, cond, { context: [...context, b.prelude], decls: steps.map((s) => `\u0000${s}`) });
            return;
        }
        const here = b.prelude ? [...context, b.prelude] : context;
        const byCond = new Map<string, string[]>();
        for (const d of b.decls) {
            const c = condition(d);
            if (!c) continue;
            if (!byCond.has(c)) byCond.set(c, []);
            byCond.get(c)!.push(plainDecl(d));
        }
        for (const [c, decls] of byCond) push(groups, c, { context: here, decls });
        for (const child of b.children) walk(child, here);
    }
    walk(root, []);
}

function push(groups: Map<string, Fallback[]>, cond: string, f: Fallback): void {
    if (!groups.has(cond)) groups.set(cond, []);
    groups.get(cond)!.push(f);
}

function plainDecl(decl: string): string {
    const at = decl.indexOf(':');
    const name = decl.slice(0, at).trim();
    const value = decl.slice(at + 1).trim();
    return oneLine(`${name}: ${plainValue(value)}`);
}

/** Collapse the whitespace of a selector or an at-rule prelude to one line. */
function oneLine(s: string): string {
    return s.replace(/\s+/g, ' ').trim();
}

/** Write the grouped fallbacks as CSS: one @supports block per test, one line per rule. */
function render(groups: Map<string, Fallback[]>): string {
    const lines: string[] = [];
    for (const cond of [...groups.keys()].sort()) {
        lines.push(`@supports ${cond} {`);
        for (const f of groups.get(cond)!) {
            // The last context is the rule's selector (or the @keyframes prelude); the ones before it
            // are the at-rules around it, written around it in the same order.
            const ctx = f.context.map(oneLine);
            const keyframes = f.decls[0]?.startsWith('\u0000');
            const inner = keyframes ? f.decls.map((d) => d.slice(1)).join(' ') : f.decls.join('; ');
            let text = `${ctx[ctx.length - 1] ?? ':root'} { ${inner} }`;
            for (let k = ctx.length - 2; k >= 0; k--) text = `${ctx[k]} { ${text} }`;
            lines.push(`  ${text}`);
        }
        lines.push('}');
    }
    return lines.join('\n');
}

/** The sheets aimeat-atelier.css imports, in order, without the fallback sheet itself. */
export function importedSheets(mainCss: string): string[] {
    const out: string[] = [];
    for (const m of stripComments(mainCss).matchAll(/@import\s+url\(\s*['"]?\.\/([^'")]+)['"]?\s*\)/g)) {
        if (m[1] !== FALLBACK_SHEET) out.push(m[1]);
    }
    return out;
}

/** The main sheet without its generated block, so the generator never reads its own output. */
export function withoutBlock(mainCss: string): string {
    const a = mainCss.indexOf(BEGIN_MARK);
    if (a < 0) return mainCss;
    const b = mainCss.indexOf(END_MARK, a);
    return mainCss.slice(0, a).trimEnd() + '\n' + (b < 0 ? '' : mainCss.slice(b + END_MARK.length).replace(/^\n+/, ''));
}

const SHEET_HEADER = `/*
 * @file aimeat-atelier/colour-fallback.css
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GENERATED by scripts/build-atelier-fallback.ts (pnpm build:atelier-fallback); do not
 *   edit by hand. The plain colours for a browser without color-mix() or relative colour syntax
 *   (Safari 15): each rule repeats a kit rule whose colour uses one of them, with the same selector,
 *   inside @supports not (…), so a browser that has the functions never reads this sheet. Imported
 *   last in aimeat-atelier.css. test/unit/safari-floor.test.ts fails when it is stale.
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial.
 */
`;

export interface AtelierFallback { sheet: string; mainBlock: string }

/** Build both outputs from the kit's sources under `libDir` (public/lib). */
export function buildAtelierFallback(libDir: string): AtelierFallback {
    const mainCss = withoutBlock(readFileSync(join(libDir, MAIN_SHEET), 'utf8'));
    const sheetGroups = new Map<string, Fallback[]>();
    for (const rel of importedSheets(mainCss)) collect(parseSheet(readFileSync(join(libDir, rel), 'utf8')), sheetGroups);
    const mainGroups = new Map<string, Fallback[]>();
    collect(parseSheet(mainCss), mainGroups);
    return {
        sheet: SHEET_HEADER + render(sheetGroups) + '\n',
        mainBlock: `${BEGIN_MARK}\n${render(mainGroups)}\n${END_MARK}\n`,
    };
}

/** The main sheet with its generated block replaced (or appended at the end the first time). */
export function mainWithBlock(mainCss: string, block: string): string {
    return withoutBlock(mainCss).trimEnd() + '\n\n' + block;
}

function main(): void {
    const libDir = resolve(process.cwd(), 'public', 'lib');
    const { sheet, mainBlock } = buildAtelierFallback(libDir);
    writeFileSync(join(libDir, FALLBACK_SHEET), sheet);
    const mainPath = join(libDir, MAIN_SHEET);
    writeFileSync(mainPath, mainWithBlock(readFileSync(mainPath, 'utf8'), mainBlock));
    console.log(`build:atelier-fallback: ${sheet.split('\n').length} lines in ${FALLBACK_SHEET}, ${mainBlock.split('\n').length} in ${MAIN_SHEET}`);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main();
