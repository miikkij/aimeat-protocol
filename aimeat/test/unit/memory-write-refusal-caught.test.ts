/**
 * @file test/unit/memory-write-refusal-caught.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every page that writes a memory record or a file catches a refusal. js/api.js throws on
 *   `ok: false`, so a write that is awaited with nothing around it ends the handler: a full memory
 *   refused a save on the Memory page, the page said nothing and the console had an uncaught error.
 *   Each call of a write in public/js/services/memory.js, in public/views and public/components, is in a
 *   `try` that has a `catch`, has a `.catch(…)`, or is handed to the Memory page's took() or refusalOf().
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-write-refusal-caught.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { globSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const WRITES = new Set([
    'importMemory', 'bulkDeleteMemory', 'createMemory', 'updateMemory', 'updateMemoryFull', 'updateMemoryVisibility',
    'updateMemoryTags', 'updateFileTags', 'deleteMemory', 'uploadFilePresigned', 'uploadFile', 'updateFileVisibility',
    'deleteFile', 'pullFromHome', 'pushToHome', 'pullFromRemote', 'copyPublicMemory',
]);
/** The Memory page's two helpers that take the write as a function and catch what it throws. */
const TAKES_THE_WRITE = new Set(['took', 'refusalOf']);

const isFunction = (n: ts.Node): boolean => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);

/** Whether what this call throws is caught before its handler ends. */
function caught(call: ts.CallExpression): boolean {
    for (let node: ts.Node = call; node.parent; node = node.parent) {
        const up = node.parent;
        if (ts.isTryStatement(up) && up.tryBlock === node && up.catchClause) return true;
        if (ts.isPropertyAccessExpression(up) && up.name.text === 'catch') return true;
        if (isFunction(node)) return ts.isCallExpression(up) && ts.isIdentifier(up.expression) && TAKES_THE_WRITE.has(up.expression.text);
    }
    return false;
}

/** The writes of a source: how many there are, and where nothing catches one. */
function writesOf(file: string, text: string): { calls: number; uncaught: string[] } {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const all = new Set<string>();
    const named = new Set<string>();
    for (const s of source.statements) {
        if (!ts.isImportDeclaration(s) || (s.moduleSpecifier as ts.StringLiteral).text !== '/js/services/memory.js') continue;
        const names = s.importClause?.namedBindings;
        if (names && ts.isNamespaceImport(names)) all.add(names.name.text);
        else if (names) for (const e of names.elements) if (WRITES.has((e.propertyName ?? e.name).text)) named.add(e.name.text);
    }
    const out = { calls: 0, uncaught: [] as string[] };
    const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
            const to = node.expression;
            const write = ts.isIdentifier(to) ? named.has(to.text)
                : ts.isPropertyAccessExpression(to) && ts.isIdentifier(to.expression) && all.has(to.expression.text) && WRITES.has(to.name.text);
            if (write) {
                out.calls += 1;
                if (!caught(node)) out.uncaught.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${to.getText()}`);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return out;
}

describe('a refused memory write', () => {
    it('is caught by every page that writes', () => {
        const root = new URL('../../public/', import.meta.url);
        const files = globSync(['views/**/*.js', 'components/**/*.js'], { cwd: root });
        const found = files.map(f => writesOf(f.replaceAll('\\', '/'), readFileSync(new URL(f.replaceAll('\\', '/'), root), 'utf8')));
        expect(found.reduce((n, f) => n + f.calls, 0)).toBeGreaterThan(20);
        expect(found.flatMap(f => f.uncaught)).toEqual([]);
    });

    it('is found when nothing catches it', () => {
        const source = (body: string): string => `import * as memory from '/js/services/memory.js';\nasync function save() { ${body} }`;
        expect(writesOf('a.js', source('const r = await memory.updateMemoryFull(k, v); if (r.ok === false) say(r);')).uncaught).toEqual(['a.js:2 memory.updateMemoryFull']);
        expect(writesOf('a.js', source('try { await memory.deleteFile(k); } finally { done(); }')).uncaught).toHaveLength(1);
        expect(writesOf('a.js', source('try { await memory.deleteFile(k); } catch (e) { say(e); }')).uncaught).toEqual([]);
        expect(writesOf('a.js', source('await took(() => memory.deleteFile(k));')).uncaught).toEqual([]);
    });
});
