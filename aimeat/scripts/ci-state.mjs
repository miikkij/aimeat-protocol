#!/usr/bin/env node
/**
 * @file scripts/ci-state.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Prints main's CI state, the nightly sweep's state and the state of the E2E run on main every
 *   three hours. A report: it refuses nothing.
 *
 *   WHY. CI on main was red for eleven days and 236 runs, across a release, and nobody was told:
 *   the rule is not to wait for GitHub, and nothing local read its answer (QA audit P2-01, P4-01,
 *   P8-01). The nightly sweep was red seven nights in a row the same way (P2-03). This prints both
 *   where a session and a person already look: the session-start hook and `git push`.
 *
 *   A RED CI STOPS NO PUSH (Jouni, 2026-12-25). From 2026-10-16 a session's push on top of a red CI
 *   needed a named reason. Main is red often for a cause no pushed commit made (a test that failed
 *   every evening between 22:00 and 24:00 UTC), so finished work waited and nothing was fixed sooner
 *   for it. With --push-check the red state is printed and the push goes on. A release still needs a
 *   green CI (scripts/release-ready.mjs).
 * @usage
 *   node scripts/ci-state.mjs                         # the state, cached up to 10 minutes
 *   node scripts/ci-state.mjs --max-age=0             # read GitHub now
 *   node scripts/ci-state.mjs --json
 *   node scripts/ci-state.mjs --push-check            # the pre-push hook: only a red state is printed
 * @version-history
 *   v2.0.0 -- 2026-12-25 -- A red CI stops no push: the named reason and redFromOthers are gone.
 *   v1.2.0 -- 2026-12-20 -- A push from a green pnpm ready run goes on over a red other sessions made
 *     (redFromOthers).
 *   v1.1.0 -- 2026-11-15 -- A session is also one with AIMEAT_SESSION set (isAgentSession).
 *   v1.0.0 -- 2026-10-16 -- Initial (QA audit W07: P2-01, P4-01, P8-01, P2-03).
 */
import { describeState, readCiState } from './lib/ci-runs.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
    const maxAgeSec = flag('max-age');
    const state = await readCiState({ maxAgeMs: maxAgeSec !== undefined ? Number(maxAgeSec) * 1000 : 600_000 });

    if (args.includes('--json')) {
        console.log(JSON.stringify(state, null, 2));
        return;
    }
    if (!args.includes('--push-check')) {
        for (const line of describeState(state)) console.log(line);
        return;
    }
    if (state.ci?.state !== 'red') return;
    console.error('[pre-push] for information, the push goes on: CI on main is red.');
    for (const l of describeState({ ...state, e2e: undefined })) if (!l.startsWith('Nightly')) console.error(`  ${l}`);
}

main().catch((e) => {
    // A state reader that breaks must not stop a push or a session start: say so and go on.
    console.error(`ci-state: ${e instanceof Error ? e.message : String(e)}`);
});
