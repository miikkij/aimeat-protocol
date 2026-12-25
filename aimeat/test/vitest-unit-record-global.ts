/**
 * @file test/vitest-unit-record-global.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description vitest's global setup that turns the notes of a run (test/vitest-unit-record.ts) into
 *   records of its green test files (scripts/lib/unit-green.ts). Every run on a developer's machine is
 *   recorded, a session's own as much as `pnpm ready`'s, so a file one of them saw green is not run
 *   again by the other while nothing it used has changed.
 *
 *   NOT RECORDED: CI, a coverage run (it uses the same profiler), a run with a test name filter or a
 *   file with `.only` (part of the file did not run), a run with an error outside its tests, and
 *   AIMEAT_UNIT_RECORD=off.
 * @structure default setup(project)
 * @usage vitest.config.ts: test.globalSetup
 * @version-history
 *   v1.1.0 — 2026-12-25 — The record holds the file's seconds, so a choice of tests can leave out a slow one.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { cleanTree, kindOf, saveGreen, type RawRecord } from '../scripts/lib/unit-green.js';

export default function setup(project: TestProject): (() => void) | undefined {
    const { vitest } = project;
    if (process.env.CI || process.env.AIMEAT_UNIT_RECORD === 'off') return undefined;
    if (vitest.config.coverage.enabled || vitest.config.testNamePattern) return undefined;
    const kind = kindOf(process.env);
    if (!kind) return undefined;
    const aimeat = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'aimeat-unit-record-'));
    const started = Date.now();
    process.env.AIMEAT_UNIT_RECORD_DIR = dir;
    return () => {
        try {
            if (vitest.state.getUnhandledErrors().length > 0) return;
            const green = new Set<string>();
            const seconds = new Map<string, number>();
            for (const m of vitest.state.getTestModules()) {
                if (m.state() !== 'passed' || /\.only\b/.test(readFileSync(m.moduleId, 'utf8'))) continue;
                const file = m.relativeModuleId.replace(/\\/g, '/');
                green.add(file);
                seconds.set(file, Math.round(m.diagnostic().duration / 1000));
            }
            if (green.size === 0) return;
            const raw = readdirSync(dir).map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')) as RawRecord);
            saveGreen({ aimeat, kind, raw, green, seconds, started, tree: cleanTree(aimeat) });
        } catch (e) {
            // The tests are judged already: a record that could not be stored costs a run later, no more.
            console.error(`[unit-record] this run is not recorded: ${e instanceof Error ? e.message : String(e)}`);
        } finally {
            delete process.env.AIMEAT_UNIT_RECORD_DIR;
            rmSync(dir, { recursive: true, force: true });
        }
    };
}
