/**
 * @file test/unit/check-registry-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A plain `pnpm check:fast` runs a slow check when the change holds a file the check reads
 *   (`reach` in scripts/lib/check-registry.mjs). A list that misses such a file lets a red through to main,
 *   so the lists are held to what the checks load.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { AUDIT_CHECKS, FAST_CHECKS, FIELD_REACH_INPUTS, TEST_TYPES_INPUTS, reaches } from '../../scripts/lib/check-registry.mjs';
import { importGraph } from '../../scripts/lib/unit-use.js';

/** `file` and every file its imports lead to, from the repository root. */
function loadedBy(file: string): string[] {
    const graph = importGraph(process.cwd());
    const seen = new Set([file]);
    for (const at of seen) for (const next of graph.get(at) ?? []) seen.add(next);
    return [...seen].map(f => `aimeat/${f}`);
}

describe('the files a slow check reads', () => {
    it('are named for every check that waits for GitHub otherwise', () => {
        const without = [...FAST_CHECKS, ...AUDIT_CHECKS].filter(c => c.githubOnly && !c.reach?.length).map(c => c.script);
        expect(without).toEqual([]);
    });

    it('hold every module check:field-reach and check:test-types load', () => {
        const field = loadedBy('scripts/check-field-reach.ts');
        expect(field.length).toBeGreaterThan(100); // it loads the MCP tools of the server
        // A served library and a browser bundle the server loads name no request field, route or tool.
        expect(field.filter(f => !reaches(FIELD_REACH_INPUTS, f) && !/^aimeat\/(?:src\/static|public)\//.test(f))).toEqual([]);
        // A test that calls a script is type-checked against it, so the scripts count too.
        expect([...loadedBy('scripts/check-test-types.ts'), ...loadedBy('test/unit/red-left.test.ts')].filter(f => !reaches(TEST_TYPES_INPUTS, f))).toEqual([]);
    });

    it('are the server source, the contract and the query for check:field-reach, not a page, a served library or a test', () => {
        for (const f of ['aimeat/src/routes/memory.ts', 'aimeat/src/mcp/tools.ts', 'openapi.yaml', 'aimeat/scripts/inventory/codeql/field-reach-facts.ql', 'aimeat/security/field-reach-exemptions.json']) expect(reaches(FIELD_REACH_INPUTS, f), f).toBe(true);
        for (const f of ['aimeat/public/js/api.js', 'aimeat/src/static/sdk-libs/onto/index.js', 'aimeat/src/services/__tests__/a.test.ts', 'aimeat/test/unit/a.test.ts', 'docs/openapi.yaml', 'aimeat/locales/fi.json']) expect(reaches(FIELD_REACH_INPUTS, f), f).toBe(false);
    });

    it('are the TypeScript of src/, test/ and scripts/ for check:test-types', () => {
        for (const f of ['aimeat/src/routes/memory.ts', 'aimeat/test/unit/a.test.ts', 'aimeat/test/e2e-a.ts', 'aimeat/scripts/lib/check-registry.d.mts', 'aimeat/tsconfig.tests.json', 'aimeat/security/test-types-baseline.json']) expect(reaches(TEST_TYPES_INPUTS, f), f).toBe(true);
        for (const f of ['aimeat/public/js/api.js', 'aimeat/scripts/lib/check-registry.mjs', 'aimeat/test/list.txt', 'openapi.yaml']) expect(reaches(TEST_TYPES_INPUTS, f), f).toBe(false);
    });
});
