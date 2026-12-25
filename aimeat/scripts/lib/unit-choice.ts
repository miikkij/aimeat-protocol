/**
 * @file scripts/lib/unit-choice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which unit files `pnpm test:changed` runs for a change, in four groups:
 *   1. the change's own test files, all of them;
 *   2. the closest ones by import, at most UNIT_CAP (scripts/lib/unit-use.ts);
 *   3. READERS: tests that read a changed file as data, or list the folder it came to or left;
 *   4. RUNNERS: tests that ran a changed function when they were last green here.
 *
 *   WHY. A test that holds a list or a tree to a rule imports none of it, and the ten closest are few when
 *   a change has a hundred files. Of 27 reds a push brought to main from 2026-12-16 to 2026-12-25 the
 *   first two groups held 1; with the readers and the runners they hold 23. The limits were set on 17 of
 *   the 27. On the 10 others, looked at afterwards, the choice held 6, and 7 with the ORDINARY floor.
 *
 *   READERS come from the record of the test's last green run, which names every file it read
 *   (scripts/lib/unit-green.ts, usesOnRecord), and from its source when there is no record
 *   (scripts/lib/unit-reads.ts). The one whose rarest changed file has the fewest readers comes first:
 *   the test that alone reads a list before the thirty that read all of src/.
 *   RUNNERS come from the record alone. First is the test whose rarest changed function few tests run,
 *   and of those the one that loads little: a test of one module before one that starts a server.
 *   The limits grow with the change, so an ordinary one runs at most about 40 files and a large one about
 *   110. Readers take the places the other groups leave free up to ORDINARY.
 *   A reader or a runner that took more than SLOW_SECONDS waits for CI: security-gates-fail.test.ts runs 57
 *   gates in 262 s, and with it a choice of 29 files took 4.7 minutes instead of about one.
 * @structure ORDINARY · SLOW_SECONDS · readerCap() · runnerCap() · UnitChoice · chooseUnitFiles()
 * @usage
 *   const { run } = chooseUnitFiles({ graph, tests, reached, changed, reads, onRecord });
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { UseOnRecord } from './unit-green.js';
import { closestUnitFiles } from './unit-use.js';

const between = (n: number, low: number, high: number): number => Math.min(high, Math.max(low, n));
/** How many files an ordinary change may run: readers fill up to it when the other groups are small. */
export const ORDINARY = 40;
/** A test this slow is no reader or runner. It runs when the change holds it or is close to it by import. */
export const SLOW_SECONDS = 120;
/** Readers beside the other groups, for a change of `files` files. */
export const readerCap = (files: number): number => between(Math.round(files / 3), 20, 50);
/** Runners beside the other groups, for a change of `sources` files under src/. */
export const runnerCap = (sources: number): number => between(sources, 10, 50);

export interface UnitChoice {
    run: string[];
    /** Reached or reading files that wait for CI. */
    left: number;
    near: string[];
    readers: string[];
    runners: string[];
    /** Readers and runners left to CI for their time alone. */
    slow: string[];
}

/** The tests of `uses`, the one with the rarest use first. A use counts one divided by the tests that have it. */
function byRarity(uses: Map<string, string[]>, size: (test: string) => number): string[] {
    const users = new Map<string, number>();
    for (const of of uses.values()) for (const u of of) users.set(u, (users.get(u) ?? 0) + 1);
    const ranked = [...uses].map(([test, of]) => {
        const weights = of.map(u => 1 / users.get(u)!);
        return { test, rarest: Math.max(...weights) / Math.sqrt(size(test)), sum: weights.reduce((a, b) => a + b, 0) };
    });
    return ranked.sort((a, b) => b.rarest - a.rarest || b.sum - a.sum || (a.test < b.test ? -1 : 1)).map(r => r.test);
}

/**
 * `tests`: every unit file, and `reached`: those whose imports lead to the change, from the package folder.
 * `changed`: the files of the change, from the repository root. `reads`: the changed files the source of a
 * test names and it does not import. `onRecord`: what its last green run used of the change.
 */
export function chooseUnitFiles(o: {
    graph: Map<string, string[]>;
    tests: string[];
    reached: string[];
    changed: string[];
    reads: Map<string, string[]>;
    onRecord: Map<string, UseOnRecord>;
}): UnitChoice {
    const inPackage = o.changed.filter(f => f.startsWith('aimeat/')).map(f => f.slice('aimeat/'.length));
    const own = new Set(o.tests.filter(t => inPackage.includes(t)));
    const near = closestUnitFiles({ files: [...new Set([...o.reached, ...own])], changed: inPackage, graph: o.graph }).run;

    const read = new Map<string, string[]>();
    const ran = new Map<string, string[]>();
    const late: string[] = [];
    for (const t of o.tests) {
        if (own.has(t)) continue;
        const use = o.onRecord.get(t);
        const files = use ? use.read : o.reads.get(t) ?? [];
        if ((use?.seconds ?? 0) > SLOW_SECONDS) { if (files.length || use!.ran.length) late.push(t); continue; }
        if (files.length) read.set(t, files);
        if (use?.ran.length) ran.set(t, use.ran);
    }
    const runners = byRarity(ran, t => o.onRecord.get(t)!.loaded).slice(0, runnerCap(inPackage.filter(f => f.startsWith('src/')).length));
    const readers = byRarity(read, () => 1).slice(0, Math.max(readerCap(o.changed.length), ORDINARY - new Set([...near, ...runners]).size));
    const run = [...new Set([...near, ...readers, ...runners])].sort();
    const possible = new Set([...o.reached, ...own, ...read.keys(), ...ran.keys(), ...late]);
    const slow = late.filter(t => !run.includes(t));
    return { run, left: possible.size - run.length, near, readers, runners, slow };
}
