/**
 * @file scripts/check-jwt-session-row.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A token minted with a session id has its session row. `issueJWT(payload, ttl,
 *   sessionId)` (src/auth/jwt.ts) writes the id into the token as `sid`, and every revocation reads
 *   that row: the owner's Delete, Sign out everywhere and an agent's removal set `revoked` on it. Both
 *   storage providers answer "not revoked" for a session id they have never seen
 *   (`isSessionRevoked`), so a token whose mint wrote no row outlives every revocation until it
 *   expires. It happened twice: device authorization (docs/pitfalls.md §21) and ecosystem apps, whose
 *   bearer kept writing memory after the owner deleted the app (src/routes/ecosystem-apps.ts).
 *
 *   WHAT IS READ. Every `.ts` file under src/ except src/static and src/generated, parsed with the
 *   TypeScript compiler. A call `issueJWT(...)` with a third argument is a mint with a session id;
 *   the function that contains it (the nearest function, method or arrow) must also call one of
 *   SESSION_WRITERS, or be listed in ALLOWED with the sentence that says where its row is written.
 *   The fail-open read stays as it is: making it refuse an unknown id would refuse tokens minted
 *   before their row existed, which removes a use.
 * @usage cd aimeat && pnpm check:jwt-session-row
 * @version-history
 *   v1.0.0 -- 2026-12-16 -- Initial (pitfall review 2026-12-16, group A item 3; docs/pitfalls.md §21).
 */
import ts from 'typescript';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The storage calls that write or renew a session row. */
export const SESSION_WRITERS = new Set(['createSession', 'createOwnerSession', 'rotateSessionRefresh']);

export interface Finding { file: string; line: number; unit: string }

/** `file|unit` → where that mint's row is written. Only shrinks. */
export const ALLOWED: Record<string, string> = {};

export const allowedKey = (f: Finding): string => `${f.file}|${f.unit}`;

function unitName(node: ts.Node, sf: ts.SourceFile): string {
    const n = node as ts.FunctionLikeDeclaration;
    if (n.name && ts.isIdentifier(n.name)) return n.name.text;
    const parent = node.parent;
    if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    if (parent && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
    return `<anonymous@${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}>`;
}

function callName(call: ts.CallExpression): string | undefined {
    const e = call.expression;
    if (ts.isIdentifier(e)) return e.text;
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    return undefined;
}

/** Mints with a session id whose function writes no session row. */
export function sessionRowFindings(file: string, source: string): Finding[] {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const out: Finding[] = [];
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && callName(node) === 'issueJWT' && node.arguments.length >= 3) {
            let unit: ts.Node | undefined = node.parent;
            while (unit && !ts.isFunctionLike(unit)) unit = unit.parent;
            const scope = unit ?? sf;
            let writes = false;
            const look = (n: ts.Node): void => {
                if (writes) return;
                if (ts.isCallExpression(n) && SESSION_WRITERS.has(callName(n) ?? '')) writes = true;
                else ts.forEachChild(n, look);
            };
            look(scope);
            if (!writes) out.push({ file, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, unit: unit ? unitName(unit, sf) : '<module>' });
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return out;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function srcFiles(dir = path.join(ROOT, 'src'), out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
            if (name === 'static' || name === 'generated' || name === 'node_modules') continue;
            srcFiles(full, out);
        } else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(full);
    }
    return out;
}

function main(): void {
    const t0 = performance.now();
    const files = srcFiles();
    const findings = files.flatMap(f => {
        const rel = path.relative(ROOT, f).split(path.sep).join('/');
        if (rel === 'src/auth/jwt.ts') return [];
        return sessionRowFindings(rel, readFileSync(f, 'utf8'));
    });
    const fresh = findings.filter(f => !(allowedKey(f) in ALLOWED));
    const seen = new Set(findings.map(allowedKey));
    const stale = Object.keys(ALLOWED).filter(k => !seen.has(k));
    const cost = `${Math.round(performance.now() - t0)} ms`;
    if (!fresh.length && !stale.length) {
        console.log(`\n  ✓ every token minted with a session id has its session row written in the same function (${files.length} files, ${cost})\n`);
        return;
    }
    if (fresh.length) {
        console.error('\n  A token is minted with a session id, and the function that mints it writes no session row\n');
        for (const f of fresh) console.error(`    ${f.file}:${f.line}  in ${f.unit}`);
        console.error(`\n  ✖ ${fresh.length} mint(s). Revocation reads the row, and an unknown session id reads as "not revoked",`);
        console.error(`    so the token outlives the owner's Delete. Call ${[...SESSION_WRITERS].join(' or ')} in the same function,`);
        console.error('    or list it in ALLOWED in scripts/check-jwt-session-row.ts with where its row is written.\n');
    }
    if (stale.length) {
        console.error('  ALLOWED names a mint that no longer needs it; delete the entry:');
        for (const k of stale) console.error(`    ${k}`);
    }
    process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
