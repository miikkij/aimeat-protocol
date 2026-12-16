/**
 * @file scripts/check-locale-keys-used.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every key the SPA asks for by name exists in locales/en.json. `t(key)` in
 *   public/js/i18n.js returns the key itself when no language file has it, so a missing key puts the
 *   raw key on the screen and no test notices: `common.remove` was the tooltip of every removable tag
 *   whose page gave no label of its own (public/components/Mark.js, found 2026-12-16), and the
 *   Config tab showed raw keys until 05aff38d8. docs/pitfalls.md §5.
 *
 *   WHAT IS READ. Every .js file under public/ that imports from an i18n.js module, parsed with the
 *   TypeScript compiler, so comments and strings are never mistaken for code. A call `t('a.b', ...)`
 *   whose callee is the bare name `t` and whose first argument is a string literal (or a template
 *   with no `${}`) names a key; the key must be a string leaf of en.json after flattening, the same
 *   flattening i18n.js does.
 *
 *   WHAT IT DOES NOT READ. A key built at run time (`t(`x.${y}`)`, `t(k)`) is not followed; a
 *   plural (`tCount`) and a prefix (`tPrefix`) read several keys and are left to check:locales.
 *   Other languages are not read: a key missing from fi or es falls back to English by design.
 * @usage cd aimeat && pnpm check:locale-keys-used
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial (pitfall review 2026-12-16, group A item 1). The one miss it
 *     found, common.remove, was added to en, fi and es in the same change.
 */
import ts from 'typescript';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Finding { file: string; line: number; key: string }

/** Files the scan skips, each with its reason. */
const SKIP: Record<string, string> = {
    'public/views/_template.js': 'The copy-me template for a new view; its keys are placeholders a new view renames.',
};

/** Missing keys that are allowed, `file|key` → why the raw key is right there. Only shrinks. */
export const ALLOWED: Record<string, string> = {};

/** en.json flattened to dotted keys, string leaves only, as public/js/i18n.js flattens it. */
export function stringLeaves(obj: unknown, prefix = '', out = new Set<string>()): Set<string> {
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
            const full = prefix ? `${prefix}.${k}` : k;
            if (typeof v === 'string') out.add(full);
            else stringLeaves(v, full, out);
        }
    }
    return out;
}

/** The literal keys a file asks t() for, with their lines. */
export function literalKeys(file: string, source: string): Finding[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const out: Finding[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments.length) {
            const a = node.arguments[0];
            if (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) {
                out.push({ file, line: sf.getLineAndCharacterOfPosition(a.getStart(sf)).line + 1, key: a.text });
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

/** The keys a file asks for that en.json does not have. */
export function missingKeys(file: string, source: string, leaves: Set<string>): Finding[] {
    return literalKeys(file, source).filter(f => !leaves.has(f.key));
}

export const allowedKey = (f: Finding): string => `${f.file}|${f.key}`;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const I18N_IMPORT = /from\s+['"][^'"]*\/i18n\.js['"]/;

/** Every .js file under public/ that imports an i18n.js module, as a path from aimeat/. */
export function spaFiles(root = ROOT): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'lib') walk(full); continue; }
            if (!e.name.endsWith('.js')) continue;
            const rel = path.relative(root, full).split(path.sep).join('/');
            if (rel in SKIP) continue;
            if (I18N_IMPORT.test(readFileSync(full, 'utf8'))) out.push(rel);
        }
    };
    walk(path.join(root, 'public'));
    return out.sort();
}

function main(): void {
    const t0 = performance.now();
    const leaves = stringLeaves(JSON.parse(readFileSync(path.join(ROOT, 'locales/en.json'), 'utf8')));
    const files = spaFiles();
    let calls = 0;
    const missing: Finding[] = [];
    for (const f of files) {
        const src = readFileSync(path.join(ROOT, f), 'utf8');
        const keys = literalKeys(f, src);
        calls += keys.length;
        missing.push(...keys.filter(k => !leaves.has(k.key)));
    }
    const fresh = missing.filter(m => !(allowedKey(m) in ALLOWED));
    const seen = new Set(missing.map(allowedKey));
    const stale = Object.keys(ALLOWED).filter(k => !seen.has(k));
    const cost = `${Math.round(performance.now() - t0)} ms`;
    if (!fresh.length && !stale.length) {
        console.log(`\n  ✓ every literal t() key is in locales/en.json (${calls} calls in ${files.length} files, ${cost})\n`);
        return;
    }
    if (fresh.length) {
        console.error('\n  A page asks t() for a key that locales/en.json does not have, so the raw key shows on screen\n');
        for (const m of fresh) console.error(`    ${m.file}:${m.line}  ${m.key}`);
        console.error(`\n  ✖ ${fresh.length} missing key(s). Add each to locales/en.json (and fi, es), or fix the spelling in the call.\n`);
    }
    if (stale.length) {
        console.error('  ALLOWED names a key that is no longer missing; delete the entry:');
        for (const k of stale) console.error(`    ${k}`);
    }
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
