/**
 * @file test/unit/suite-hygiene-counts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The ownHarness count of scripts/check-suite-hygiene.ts: a suite counts by the test() or
 *   assert() it defines, and an import from the harness does not clear it.
 * @structure ownHarness
 * @usage cd aimeat && pnpm exec vitest run test/unit/suite-hygiene-counts.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial.
 */
import { describe, expect, it } from 'vitest';
import { suiteCounts } from '../../scripts/check-suite-hygiene.js';

const OWN_TEST = 'async function test(name: string, fn: () => Promise<void>) {\n    await fn();\n}\n';
const own = (source: string) => suiteCounts(source).ownHarness ?? 0;

describe('ownHarness', () => {
    it('counts a suite that takes expectRefusal from the harness and keeps its own test()', () => {
        expect(own(`import { expectRefusal } from './helpers/harness.js';\n${OWN_TEST}`)).toBe(1);
    });
    it('counts each way a test() is written, and an own assert() beside the harness\'s test()', () => {
        expect(own(OWN_TEST)).toBe(1);
        expect(own('const test = async (name: string, fn: () => Promise<void>) => { await fn(); };\n')).toBe(1);
        expect(own("import { test } from './helpers/harness.js';\nfunction assert(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }\n")).toBe(1);
    });
    it('does not count a suite that calls the harness\'s test(), nor its own json()', () => {
        const suite = "import { assert, finish, test } from './helpers/harness.js';\n// its own function test() was here\n"
            + "async function json(path: string) { return fetch(path); }\nawait test('a', async () => { assert(/x/.test('x'), 'm'); });\nfinish();\n";
        expect(own(suite)).toBe(0);
    });
});
