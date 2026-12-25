/**
 * @file test/unit/cli-lane-lists.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI surface lane's two lists hold every MCP suite once. A registered E2E suite whose
 *   tool calls go through the shared callTool (test/helpers/mcp-session.ts) is either in
 *   test/cli-lane-suites.txt, which the nightly runs with every call made through the tool's CLI
 *   dispatch handler (pnpm test:e2e:cli-lane:sqlite), or in test/cli-lane-excluded.txt with the reason
 *   it cannot run there. Without this, a new MCP suite would stay off the lane in silence, and the
 *   third surface would again go untested for the tools it adds.
 * @version-history
 *   v1.1.0 — 2026-12-25 — A suite that loads the shared callTool with `await import` counts too: two such
 *     suites were on neither list, and two listed ones read as unknown.
 *   v1.0.0 — 2026-12-15 — Initial (the CLI surface lane).
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { registeredSuites } from '../../scripts/check-denial-coverage.js';

const ROOT = join(__dirname, '..', '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf-8');
/** Suite names of a list file: one a line, `#` lines are comments; an excluded line is `<suite>  <reason>`. */
const names = (p: string): Array<{ name: string; reason: string }> => read(p).split(/\r?\n/)
    .map(l => l.trim()).filter(l => l && !l.startsWith('#'))
    .map(l => { const [name, ...rest] = l.split(/\s+/); return { name: name!, reason: rest.join(' ') }; });

/** A suite that starts its own node sets its environment first and then loads the helper with `await import`. */
const SHARED_CALLTOOL = /\{[^}]*\bcallTool\b[^}]*\}\s*(?:from\s*|=\s*await\s+import\(\s*)'\.\/helpers\/mcp-session\.js'/;

describe('the CLI surface lane lists', () => {
    const registered = registeredSuites(read('test/run-e2e-ci.ts'));
    const onHelper = registered
        .filter(s => existsSync(join(ROOT, s)) && SHARED_CALLTOOL.test(read(s)))
        .map(s => s.replace(/^test\//, '').replace(/\.ts$/, ''))
        .filter(s => s !== 'e2e-cli-mcp-parity');
    const lane = names('test/cli-lane-suites.txt');
    const excluded = names('test/cli-lane-excluded.txt');

    it('every MCP suite on the shared callTool is in exactly one of the two lists', () => {
        const both = lane.filter(l => excluded.some(e => e.name === l.name)).map(l => l.name);
        const neither = onHelper.filter(s => !lane.some(l => l.name === s) && !excluded.some(e => e.name === s));
        expect(both).toEqual([]);
        expect(neither).toEqual([]);
    });

    it('every listed suite is registered and still on the shared callTool', () => {
        const unknown = [...lane, ...excluded].map(e => e.name).filter(n => !onHelper.includes(n));
        expect(unknown).toEqual([]);
    });

    it('every excluded suite says why it cannot run in the lane', () => {
        expect(excluded.filter(e => e.reason.length < 10).map(e => e.name)).toEqual([]);
    });
});
